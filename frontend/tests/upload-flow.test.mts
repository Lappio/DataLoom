import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {
  PendingAttachment,
  UploadFileFn,
} from "../src/lib/pending-uploads";

type ResolveHook = (
  specifier: string,
  context: { parentURL?: string },
  nextResolve: (specifier: string, context: { parentURL?: string }) => unknown
) => unknown;

// Allow Node's native TypeScript runner to resolve extensionless relative imports
// inside frontend/src/lib/*.ts (e.g. `import ... from "./api"`).
const moduleWithHooks = module as unknown as {
  registerHooks?: (hooks: { resolve: ResolveHook }) => void;
};

moduleWithHooks.registerHooks?.({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const candidate = path.resolve(parentDir, `${specifier}.ts`);
        if (fs.existsSync(candidate)) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
      throw err;
    }
  },
});

const apiMod = await import("../src/lib/api");
const serverLocalTokenMod = await import("../src/lib/server-local-token");
const uploadsMod = await import("../src/lib/pending-uploads");

const {
  UploadFileError,
  getSessionFileUrl,
  listSavedSessions,
  resetLocalAuthTokenCache,
  uploadSessionFile,
} = apiMod;
const {
  FILE_PROXY_CSP,
  buildAttachmentContentDisposition,
  isLoopbackHost,
  validateLocalRequest,
} = serverLocalTokenMod;
const {
  EMPTY_FILE_ERROR_MESSAGE,
  buildSendMessagePayload,
  createPendingAttachment,
  createPendingAttachments,
  hasBlockingPendingAttachments,
  isAttachmentUploadedForSession,
  isRetryableAttachmentError,
  reconcilePendingAttachmentsAfterUpload,
  resolvePostSendDraft,
  snapshotDraftFiles,
  uploadPendingAttachmentsForSend,
  uploadSinglePendingAttachment,
} = uploadsMod;

function makeFile(name: string, content: string): File {
  return new File([content], name, { type: "text/csv" });
}

it("switching chats preserves staged files and never replays an interrupted overwrite", () => {
  const item = createPendingAttachment(makeFile("raw.csv", "id"));
  const completed: PendingAttachment = { ...item, status: "uploaded", uploadedSessionId: "A" };
  const pending: PendingAttachment = { ...item, id: "next", status: "uploading", conflictPolicy: "overwrite" };
  const saved = snapshotDraftFiles([completed, pending]);
  assert.ok(isAttachmentUploadedForSession(saved[0], "A"));
  assert.ok(!isAttachmentUploadedForSession(saved[0], "B"));
  assert.equal(saved[1].status, "pending");
  assert.equal(saved[1].file, pending.file);
  assert.equal(saved[1].conflictPolicy, undefined);
  assert.equal(pending.status, "uploading");
});

describe("frontend package version", () => {
  it("is bumped to 0.4.0", () => {
    const pkgPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../package.json"
    );
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      version: string;
    };
    assert.equal(pkg.version, "0.4.0");
  });
});

describe("uploadSessionFile API helper", () => {
  it("passes filename, workspaceDir, and conflict query params and parses 200 response", async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          filename: "销售 样本 (1).csv",
          originalFilename: "销售 样本.csv",
          resolution: "renamed",
          size_bytes: 12,
          workspaceDir: "/tmp/ws",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    try {
      const file = makeFile("销售 样本.csv", "col\n1\n");
      const res = await uploadSessionFile("sess_1", file, {
        workspaceDir: "/tmp/ws",
        conflict: "rename",
      });
      const parsedUrl = new URL(capturedUrl);
      assert.equal(parsedUrl.pathname, "/api/sessions/sess_1/upload");
      assert.equal(parsedUrl.searchParams.get("filename"), "销售 样本.csv");
      assert.equal(parsedUrl.searchParams.get("workspaceDir"), "/tmp/ws");
      assert.equal(parsedUrl.searchParams.get("conflict"), "rename");
      assert.equal(res.filename, "销售 样本 (1).csv");
      assert.equal(res.resolution, "renamed");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws structured UploadFileError on 409 FILE_EXISTS", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "File already exists",
          code: "FILE_EXISTS",
          filename: "销售 样本.csv",
          suggestedFilename: "销售 样本 (1).csv",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    try {
      await assert.rejects(
        () => uploadSessionFile("sess_1", makeFile("销售 样本.csv", "a,b\n1,2\n")),
        (err: unknown) => {
          assert.ok(err instanceof UploadFileError);
          assert.equal(err.status, 409);
          assert.equal(err.code, "FILE_EXISTS");
          assert.equal(err.filename, "销售 样本.csv");
          assert.equal(err.suggestedFilename, "销售 样本 (1).csv");
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws structured UploadFileError on 400 EMPTY_FILE", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Uploaded file is empty",
          code: "EMPTY_FILE",
          filename: "empty.csv",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    try {
      await assert.rejects(
        () => uploadSessionFile("sess_1", makeFile("empty.csv", "x")),
        (err: unknown) => {
          assert.ok(err instanceof UploadFileError);
          assert.equal(err.status, 400);
          assert.equal(err.code, "EMPTY_FILE");
          assert.equal(err.filename, "empty.csv");
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("pending upload orchestration (Bug 1 & Bug 2)", () => {
  it("1) upload failure preserves draft & attachments, marks error, never calls streamSessionChat", async () => {
    let draft = "请帮我分析这份销售数据";
    let pending: PendingAttachment[] = createPendingAttachments([
      makeFile("sales.csv", "a,b\n1,2\n"),
    ]);
    let chatCalls = 0;

    const update = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      pending = pending.map((item) => (item.id === id ? updater(item) : item));
    };

    const failingUploader: UploadFileFn = async () => {
      throw new UploadFileError({
        status: 500,
        message: "Disk full",
        filename: "sales.csv",
      });
    };

    const res = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_err",
      uploader: failingUploader,
      onUpdate: update,
    });

    if (res.ok) {
      draft = "";
      pending = [];
      chatCalls += 1;
    }

    assert.equal(res.ok, false);
    assert.deepEqual(res.uploadedNames, []);
    assert.equal(chatCalls, 0);
    assert.equal(draft, "请帮我分析这份销售数据");
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, "error");
    assert.equal(pending[0].errorMessage, "Disk full");
    assert.equal(isRetryableAttachmentError(pending[0]), true);
  });

  it("2) partial failure (A succeeds, B fails): per-file retry only uploads B, then send uses both filenames without re-uploading", async () => {
    let draft = "对比两份数据";
    let pending: PendingAttachment[] = createPendingAttachments([
      makeFile("A.csv", "k,v\n1,10\n"),
      makeFile("B.csv", "k,v\n2,20\n"),
    ]);
    const uploadCalls: Array<{ name: string; conflict?: string }> = [];
    let failB = true;

    const update = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      pending = pending.map((item) => (item.id === id ? updater(item) : item));
    };

    const uploader: UploadFileFn = async (_sid, file, options) => {
      uploadCalls.push({ name: file.name, conflict: options?.conflict });
      if (file.name === "B.csv" && failB) {
        throw new Error("Network timeout");
      }
      return {
        filename: file.name,
        resolution: "created",
        size_bytes: file.size,
        workspaceDir: "/tmp/ws",
      };
    };

    // First send attempt: A succeeds, B fails -> send aborted, draft preserved
    const firstSend = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_partial",
      uploader,
      onUpdate: update,
    });

    assert.equal(firstSend.ok, false);
    assert.equal(draft, "对比两份数据");
    assert.equal(pending[0].status, "uploaded");
    assert.equal(pending[0].uploadedFilename, "A.csv");
    assert.equal(pending[1].status, "error");
    assert.match(pending[1].errorMessage ?? "", /Network timeout/);
    assert.equal(uploadCalls.length, 2);

    // Retry ONLY file B
    failB = false;
    const retryRes = await uploadSinglePendingAttachment({
      item: pending[1],
      sessionId: "sess_partial",
      uploader,
      onUpdate: update,
    });

    assert.equal(retryRes.ok, true);
    assert.equal(pending[1].status, "uploaded");
    assert.equal(pending[1].uploadedFilename, "B.csv");
    assert.equal(draft, "对比两份数据");
    // Only B was retried; A was NOT re-uploaded
    assert.deepEqual(
      uploadCalls.map((c) => c.name),
      ["A.csv", "B.csv", "B.csv"]
    );

    // Second send: both already uploaded for sess_partial -> zero new upload requests
    const secondSend = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_partial",
      uploader,
      onUpdate: update,
    });

    assert.equal(secondSend.ok, true);
    assert.deepEqual(secondSend.uploadedNames, ["A.csv", "B.csv"]);
    assert.equal(uploadCalls.length, 3);

    const payload = buildSendMessagePayload(draft, secondSend.uploadedNames);
    assert.deepEqual(payload.attachments, ["A.csv", "B.csv"]);
    assert.match(payload.finalPrompt, /A\.csv, B\.csv/);
    assert.match(payload.finalPrompt, /对比两份数据/);
    draft = "";
    assert.equal(draft, "");
  });

  it("3) duplicate 409 FILE_EXISTS: blocks send, supports rename (另存) with server filename and overwrite (确认覆盖)", async () => {
    const draft = "分析重复上传文件";
    let pending: PendingAttachment[] = createPendingAttachments([
      makeFile("销售 样本.csv", "col\nB\n"),
    ]);
    const uploadCalls: Array<{ name: string; conflict?: string }> = [];

    const update = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      pending = pending.map((item) => (item.id === id ? updater(item) : item));
    };

    const uploader: UploadFileFn = async (_sid, file, options) => {
      uploadCalls.push({ name: file.name, conflict: options?.conflict });
      if (!options?.conflict || options.conflict === "reject") {
        throw new UploadFileError({
          status: 409,
          code: "FILE_EXISTS",
          filename: file.name,
          suggestedFilename: "销售 样本 (1).csv",
          message: "File already exists",
        });
      }
      if (options.conflict === "rename") {
        return {
          filename: "销售 样本 (1).csv",
          originalFilename: file.name,
          resolution: "renamed",
          size_bytes: file.size,
          workspaceDir: "/tmp/ws",
        };
      }
      return {
        filename: file.name,
        resolution: "overwritten",
        size_bytes: file.size,
        workspaceDir: "/tmp/ws",
      };
    };

    // Initial send hits 409 FILE_EXISTS
    const firstAttempt = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_dup",
      uploader,
      onUpdate: update,
    });

    assert.equal(firstAttempt.ok, false);
    assert.equal(pending[0].status, "conflict");
    assert.equal(pending[0].errorCode, "FILE_EXISTS");
    assert.equal(pending[0].suggestedFilename, "销售 样本 (1).csv");
    assert.equal(hasBlockingPendingAttachments(pending), true);
    assert.equal(draft, "分析重复上传文件");

    // Attempting send again while conflict is unresolved must NOT call uploader or succeed
    const blockedAttempt = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_dup",
      uploader,
      onUpdate: update,
    });
    assert.equal(blockedAttempt.ok, false);
    assert.equal(uploadCalls.length, 1);

    // Choose 「另存为新文件」 (conflict: "rename")
    const renameRes = await uploadSinglePendingAttachment({
      item: pending[0],
      sessionId: "sess_dup",
      conflict: "rename",
      uploader,
      onUpdate: update,
    });
    assert.equal(renameRes.ok, true);
    assert.equal(pending[0].status, "uploaded");
    assert.equal(pending[0].uploadedFilename, "销售 样本 (1).csv");
    assert.equal(pending[0].resolution, "renamed");
    assert.equal(hasBlockingPendingAttachments(pending), false);

    // Now send uses the server-returned renamed filename without re-uploading
    const sendAfterRename = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_dup",
      uploader,
      onUpdate: update,
    });
    assert.equal(sendAfterRename.ok, true);
    assert.deepEqual(sendAfterRename.uploadedNames, ["销售 样本 (1).csv"]);
    assert.equal(uploadCalls.length, 2);
    assert.equal(uploadCalls[1].conflict, "rename");

    // Also verify 「确认覆盖」 (conflict: "overwrite") path
    let overwritePending = createPendingAttachments([
      makeFile("销售 样本.csv", "col\nC\n"),
    ]);
    const updateOverwrite = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      overwritePending = overwritePending.map((item) =>
        item.id === id ? updater(item) : item
      );
    };
    await uploadPendingAttachmentsForSend({
      items: overwritePending,
      sessionId: "sess_dup",
      uploader,
      onUpdate: updateOverwrite,
    });
    assert.equal(overwritePending[0].status, "conflict");

    const overwriteRes = await uploadSinglePendingAttachment({
      item: overwritePending[0],
      sessionId: "sess_dup",
      conflict: "overwrite",
      uploader,
      onUpdate: updateOverwrite,
    });
    assert.equal(overwriteRes.ok, true);
    assert.equal(overwritePending[0].status, "uploaded");
    assert.equal(overwritePending[0].uploadedFilename, "销售 样本.csv");
    assert.equal(overwritePending[0].resolution, "overwritten");
  });

  it("4) empty 0-byte file and server EMPTY_FILE are blocked with clear message and never sent", async () => {
    const pending = createPendingAttachments([
      makeFile("销售 样本.csv", ""),
      makeFile("valid.csv", "a,b\n1,2\n"),
    ]);

    assert.equal(pending[0].status, "error");
    assert.equal(pending[0].errorCode, "EMPTY_FILE");
    assert.equal(pending[0].errorMessage, EMPTY_FILE_ERROR_MESSAGE);
    assert.equal(isRetryableAttachmentError(pending[0]), false);
    assert.equal(pending[1].status, "pending");
    assert.equal(hasBlockingPendingAttachments(pending), true);

    const uploadedFiles: string[] = [];
    let state = [...pending];
    const res = await uploadPendingAttachmentsForSend({
      items: state,
      sessionId: "sess_empty",
      uploader: async (_sid, file) => {
        uploadedFiles.push(file.name);
        return {
          filename: file.name,
          resolution: "created",
          size_bytes: file.size,
          workspaceDir: "/tmp/ws",
        };
      },
      onUpdate: (id, updater) => {
        state = state.map((item) => (item.id === id ? updater(item) : item));
      },
    });

    assert.equal(res.ok, false);
    assert.ok(!uploadedFiles.includes("销售 样本.csv"));
    assert.equal(state[0].status, "error");
    assert.equal(state[0].errorCode, "EMPTY_FILE");

    // Also verify server-returned EMPTY_FILE error classification
    let serverEmpty = [createPendingAttachment(makeFile("remote_empty.csv", "x"))];
    const serverRes = await uploadSinglePendingAttachment({
      item: serverEmpty[0],
      sessionId: "sess_empty",
      uploader: async () => {
        throw new UploadFileError({
          status: 400,
          code: "EMPTY_FILE",
          filename: "remote_empty.csv",
          message: "Empty file",
        });
      },
      onUpdate: (id, updater) => {
        serverEmpty = serverEmpty.map((item) =>
          item.id === id ? updater(item) : item
        );
      },
    });
    assert.equal(serverRes.ok, false);
    assert.equal(serverEmpty[0].status, "error");
    assert.equal(serverEmpty[0].errorCode, "EMPTY_FILE");
    assert.equal(serverEmpty[0].errorMessage, EMPTY_FILE_ERROR_MESSAGE);
    assert.equal(isRetryableAttachmentError(serverEmpty[0]), false);
  });

  it("5) respects session boundary for already-uploaded files and cleans up status on abort", async () => {
    let items = createPendingAttachments([makeFile("data.csv", "x\n1\n")]);
    const update = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      items = items.map((item) => (item.id === id ? updater(item) : item));
    };

    const ac = new AbortController();
    const abortRes = await uploadSinglePendingAttachment({
      item: items[0],
      sessionId: "sess_a",
      signal: ac.signal,
      uploader: async (_sid, _file, options) => {
        ac.abort();
        if (options?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        return {
          filename: "data.csv",
          size_bytes: 4,
          workspaceDir: "/tmp/ws",
        };
      },
      onUpdate: update,
    });

    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.aborted, true);
    assert.equal(items[0].status, "pending");

    // Upload to sess_a succeeds
    await uploadSinglePendingAttachment({
      item: items[0],
      sessionId: "sess_a",
      uploader: async () => ({
        filename: "data.csv",
        resolution: "created",
        size_bytes: 4,
        workspaceDir: "/tmp/ws",
      }),
      onUpdate: update,
    });
    assert.equal(isAttachmentUploadedForSession(items[0], "sess_a"), true);
    assert.equal(isAttachmentUploadedForSession(items[0], "sess_b"), false);

    // Non-FILE_EXISTS 409 (e.g. TARGET_IS_DIRECTORY) should be classified as error, not duplicate conflict
    let dirCollision = createPendingAttachments([makeFile("reports", "x")]);
    const dirRes = await uploadSinglePendingAttachment({
      item: dirCollision[0],
      sessionId: "sess_a",
      uploader: async () => {
        throw new UploadFileError({
          status: 409,
          code: "TARGET_IS_DIRECTORY",
          filename: "reports",
          message: "Target path is a directory",
        });
      },
      onUpdate: (id, updater) => {
        dirCollision = dirCollision.map((item) =>
          item.id === id ? updater(item) : item
        );
      },
    });
    assert.equal(dirRes.ok, false);
    assert.equal(dirCollision[0].status, "error");
    assert.equal(dirCollision[0].errorCode, "TARGET_IS_DIRECTORY");
  });

  it("6) ignores stale conflictPolicy (e.g. overwrite) from another session", async () => {
    let items = createPendingAttachments([makeFile("销售 样本.csv", "col\n1\n")]);
    const update = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      items = items.map((item) => (item.id === id ? updater(item) : item));
    };

    // Resolve in sess_a with explicit overwrite
    const sessARes = await uploadSinglePendingAttachment({
      item: items[0],
      sessionId: "sess_a",
      conflict: "overwrite",
      uploader: async (_sid, file) => ({
        filename: file.name,
        resolution: "overwritten",
        size_bytes: file.size,
        workspaceDir: "/tmp/ws-a",
      }),
      onUpdate: update,
    });
    assert.equal(sessARes.ok, true);
    assert.equal(items[0].uploadedSessionId, "sess_a");
    assert.equal(items[0].conflictPolicy, "overwrite");

    // Re-uploading the same attachment into sess_b must NOT inherit conflict: "overwrite"
    const seenConflicts: Array<string | undefined> = [];
    const sessBRes = await uploadPendingAttachmentsForSend({
      items,
      sessionId: "sess_b",
      uploader: async (_sid, file, options) => {
        seenConflicts.push(options?.conflict);
        throw new UploadFileError({
          status: 409,
          code: "FILE_EXISTS",
          filename: file.name,
          suggestedFilename: "销售 样本 (1).csv",
          message: "File already exists",
        });
      },
      onUpdate: update,
    });

    assert.equal(sessBRes.ok, false);
    assert.deepEqual(seenConflicts, [undefined]);
    assert.equal(items[0].status, "conflict");
    assert.equal(items[0].conflictPolicy, undefined);
    assert.equal(items[0].uploadedSessionId, undefined);
    assert.equal(items[0].uploadedFilename, undefined);
  });

  it("7) sends on first click even when React defers the uploaded state flush", async () => {
    const initial = createPendingAttachments([makeFile("sales.csv", "a,b\n1,2\n")]);
    let committed = initial;
    const queuedUpdates: Array<() => void> = [];

    // Simulate React 18/19 deferred setState(prev => ...) where the "uploading" update
    // flushes while awaiting the HTTP request, but the final "uploaded" update has not
    // flushed yet when uploadPendingAttachmentsForSend resolves.
    const deferredOnUpdate = (
      id: string,
      updater: (prev: PendingAttachment) => PendingAttachment
    ) => {
      queuedUpdates.push(() => {
        committed = committed.map((item) =>
          item.id === id ? updater(item) : item
        );
      });
    };

    const uploadResult = await uploadPendingAttachmentsForSend({
      items: initial,
      sessionId: "sess_first_click",
      uploader: async () => {
        // Flush only the "uploading" transition while network I/O is in flight
        while (queuedUpdates.length > 0) {
          queuedUpdates.shift()?.();
        }
        assert.equal(committed[0].status, "uploading");
        return {
          filename: "sales (1).csv",
          resolution: "renamed",
          size_bytes: 8,
          workspaceDir: "/tmp/ws",
        };
      },
      onUpdate: deferredOnUpdate,
    });

    assert.equal(uploadResult.ok, true);
    // Final onUpdate is still queued, so committed state still reads "uploading"
    assert.equal(committed[0].status, "uploading");
    assert.equal(uploadResult.uploadedAttachments.length, 1);
    assert.equal(uploadResult.uploadedAttachments[0].uploadedFilename, "sales (1).csv");

    const reconciled = reconcilePendingAttachmentsAfterUpload({
      snapshot: initial,
      latestPending: committed,
      uploadedAttachments: uploadResult.uploadedAttachments,
      sessionId: "sess_first_click",
    });
    assert.equal(reconciled.ok, true);
    assert.deepEqual(reconciled.uploadedNames, ["sales (1).csv"]);
    assert.deepEqual(reconciled.uploadedIds, [initial[0].id]);

    // Mid-upload removal still blocks sending
    const removedResult = reconcilePendingAttachmentsAfterUpload({
      snapshot: initial,
      latestPending: [],
      uploadedAttachments: uploadResult.uploadedAttachments,
      sessionId: "sess_first_click",
    });
    assert.equal(removedResult.ok, false);

    // Mid-upload addition of another pending file still blocks premature sending
    const extraFile = createPendingAttachment(makeFile("extra.csv", "x\n1\n"));
    const addedResult = reconcilePendingAttachmentsAfterUpload({
      snapshot: initial,
      latestPending: [...committed, extraFile],
      uploadedAttachments: uploadResult.uploadedAttachments,
      sessionId: "sess_first_click",
    });
    assert.equal(addedResult.ok, false);
  });

  it("8) resolves post-send draft safely when user edits input during async upload", async () => {
    // 1) Draft unchanged during upload -> cleared to ""
    assert.equal(resolvePostSendDraft("请分析销售趋势", "请分析销售趋势"), "");
    assert.equal(resolvePostSendDraft("  请分析销售趋势  ", "  请分析销售趋势  "), "");
    assert.equal(resolvePostSendDraft("   ", "   "), "");
    assert.equal(resolvePostSendDraft("", ""), "");

    // 2) Draft edited during upload -> new draft preserved while original prompt is sent
    let liveDraft = "请分析销售趋势";
    const sentDraft = liveDraft;
    let pending = createPendingAttachments([makeFile("sales.csv", "a,b\n1,2\n")]);

    const uploadRes = await uploadPendingAttachmentsForSend({
      items: pending,
      sessionId: "sess_draft_edit",
      uploader: async (_sid, file) => {
        // User modifies the composer input while the file is uploading
        liveDraft = "下一轮请对比华东和华南地区";
        return {
          filename: file.name,
          resolution: "created",
          size_bytes: file.size,
          workspaceDir: "/tmp/ws",
        };
      },
      onUpdate: (id, updater) => {
        pending = pending.map((item) => (item.id === id ? updater(item) : item));
      },
    });

    assert.equal(uploadRes.ok, true);
    liveDraft = resolvePostSendDraft(liveDraft, sentDraft);
    const payload = buildSendMessagePayload(
      sentDraft.trim(),
      uploadRes.uploadedNames
    );
    assert.match(payload.finalPrompt, /请分析销售趋势/);
    assert.doesNotMatch(payload.finalPrompt, /下一轮请对比华东和华南地区/);
    assert.equal(liveDraft, "下一轮请对比华东和华南地区");

    // 3) Empty initial draft (file-only send) + user types new text during upload -> preserved
    let fileOnlyDraft = "";
    const fileOnlySentDraft = fileOnlyDraft;
    let fileOnlyPending = createPendingAttachments([
      makeFile("metrics.csv", "k,v\n1,2\n"),
    ]);

    const fileOnlyRes = await uploadPendingAttachmentsForSend({
      items: fileOnlyPending,
      sessionId: "sess_file_only_draft",
      uploader: async (_sid, file) => {
        fileOnlyDraft = "顺便帮我检查异常值";
        return {
          filename: file.name,
          resolution: "created",
          size_bytes: file.size,
          workspaceDir: "/tmp/ws",
        };
      },
      onUpdate: (id, updater) => {
        fileOnlyPending = fileOnlyPending.map((item) =>
          item.id === id ? updater(item) : item
        );
      },
    });

    assert.equal(fileOnlyRes.ok, true);
    fileOnlyDraft = resolvePostSendDraft(fileOnlyDraft, fileOnlySentDraft);
    const fileOnlyPayload = buildSendMessagePayload(
      fileOnlySentDraft.trim(),
      fileOnlyRes.uploadedNames
    );
    assert.equal(fileOnlyPayload.userContent, "已上传数据集：metrics.csv");
    assert.equal(fileOnlyDraft, "顺便帮我检查异常值");

    // Also preserve new edits when initial draft was whitespace-only
    assert.equal(resolvePostSendDraft("   新问题", "   "), "   新问题");
  });
});

describe("frontend C-1 local auth & same-origin file proxy helpers", () => {
  it("validates loopback Host headers and Sec-Fetch-Site strictly", () => {
    assert.equal(isLoopbackHost("localhost:3000"), true);
    assert.equal(isLoopbackHost("127.0.0.1:3000"), true);
    assert.equal(isLoopbackHost("[::1]:3000"), true);
    assert.equal(isLoopbackHost("localhost"), true);

    assert.equal(isLoopbackHost(""), false);
    assert.equal(isLoopbackHost(null), false);
    assert.equal(isLoopbackHost("evil.com"), false);
    assert.equal(isLoopbackHost("localhost.evil.com:3000"), false);
    assert.equal(isLoopbackHost("127.0.0.1:99999"), false);

    const okSameOrigin = validateLocalRequest(
      new Request("http://localhost:3000/api/local-token", {
        headers: { host: "localhost:3000", "sec-fetch-site": "same-origin" },
      })
    );
    assert.equal(okSameOrigin.ok, true);

    const okNoSecFetch = validateLocalRequest(
      new Request("http://127.0.0.1:3000/api/local-token", {
        headers: { host: "127.0.0.1:3000" },
      })
    );
    assert.equal(okNoSecFetch.ok, true);

    const badHost = validateLocalRequest(
      new Request("http://evil.example/api/local-token", {
        headers: { host: "evil.example", "sec-fetch-site": "same-origin" },
      })
    );
    assert.equal(badHost.ok, false);

    const badSecFetch = validateLocalRequest(
      new Request("http://localhost:3000/api/local-token", {
        headers: { host: "localhost:3000", "sec-fetch-site": "cross-site" },
      })
    );
    assert.equal(badSecFetch.ok, false);
  });

  it("builds same-origin Next.js proxy URLs in getSessionFileUrl without exposing tokens", () => {
    const url = getSessionFileUrl("sess_1", "./figures/chart 1.png", "/tmp/my ws");
    assert.equal(
      url,
      "/api/sessions/sess_1/files/figures/chart%201.png?workspaceDir=%2Ftmp%2Fmy%20ws"
    );
    assert.ok(!url.startsWith("http"));
    assert.ok(!url.includes("token"));
  });

  it("encodes CJK/non-ASCII download filenames via RFC 5987 and defines sandbox CSP", () => {
    const headerValue = buildAttachmentContentDisposition("销售 样本 (1).csv");
    const headers = new Headers();
    headers.set("Content-Disposition", headerValue);
    assert.equal(headers.get("Content-Disposition"), headerValue);
    assert.match(headerValue, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
    assert.ok(headerValue.includes(encodeURIComponent("销售 样本")));
    assert.ok(FILE_PROXY_CSP.includes("sandbox"));
    assert.ok(FILE_PROXY_CSP.includes("default-src 'none'"));
  });

  it("attaches X-PiLab-Token on backend REST calls and retries once on 401 rotation", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {};
    resetLocalAuthTokenCache();

    let tokenCalls = 0;
    const seenTokens: Array<string | null> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/local-token") {
        tokenCalls += 1;
        return new Response(
          JSON.stringify({ token: tokenCalls === 1 ? "tok-old" : "tok-new" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      const headers = new Headers(init?.headers);
      const tok = headers.get("X-PiLab-Token");
      seenTokens.push(tok);
      if (tok === "tok-old") {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ sessions: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const sessions = await listSavedSessions();
      assert.deepEqual(sessions, []);
      assert.deepEqual(seenTokens, ["tok-old", "tok-new"]);
      assert.equal(tokenCalls, 2);
    } finally {
      resetLocalAuthTokenCache();
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
    }
  });
});
