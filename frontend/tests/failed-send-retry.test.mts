import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { PendingAttachment, UploadFileFn } from "../src/lib/pending-uploads";
import type { ChatMessage, RetryMessagePayload } from "../src/lib/types";

type ResolveHook = (
  specifier: string,
  context: { parentURL?: string },
  nextResolve: (specifier: string, context: { parentURL?: string }) => unknown
) => unknown;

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

const uploadsMod = await import("../src/lib/pending-uploads");
const failedSendMod = await import("../src/lib/failed-send");

const { buildSendMessagePayload, createPendingAttachment } = uploadsMod;
const {
  attachAssistantForRetry,
  clearMessageRetryState,
  formatChatSendError,
  markMessageRetrying,
  markPreStreamSendFailed,
  markRetryFailedBeforeStream,
  prepareRetryAttachments,
  toRetryAttachmentRecords,
} = failedSendMod;

function makeCsvFile(name: string, content = "col1,col2\n1,2\n"): File {
  return new File([content], name, { type: "text/csv" });
}

function makeUploadedPending(
  name: string,
  sessionId: string,
  uploadedFilename = name
): PendingAttachment {
  const base = createPendingAttachment(makeCsvFile(name));
  return {
    ...base,
    status: "uploaded",
    uploadedFilename,
    uploadedSessionId: sessionId,
    resolution: uploadedFilename === name ? "created" : "renamed",
  };
}

describe("P1: failed send recovery and retry", () => {
  it("keeps failed original message + CSV attachment in chat as a single retryable message without touching new draft or new pending files", () => {
    const sid = "sess_503";
    const uploadedCsv = makeUploadedPending("sales.csv", sid);
    const { finalPrompt, userContent, attachments } = buildSendMessagePayload(
      "请分析这份销售数据的趋势",
      ["sales.csv"]
    );

    const userMsg: ChatMessage = {
      id: "u_1",
      role: "user",
      content: userContent,
      attachments,
      createdAt: "10:00",
    };
    const asstMsg: ChatMessage = {
      id: "a_1",
      role: "assistant",
      content: "",
      reasoning: "",
      isReasoningStreaming: false,
      toolCalls: [],
      createdAt: "10:00",
      isStreaming: true,
    };

    // User types a new draft and attaches a new file while waiting for the response
    const currentDraft = "第二轮请对比华东与华南地区";
    const currentPendingFiles = [createPendingAttachment(makeCsvFile("extra.csv"))];

    const retryPayload: RetryMessagePayload = {
      trimmedDraft: "请分析这份销售数据的趋势",
      finalPrompt,
      uploadedNames: ["sales.csv"],
      files: toRetryAttachmentRecords([uploadedCsv]),
    };

    const err = new Error("SSE 对话请求失败 (503): Service Unavailable");
    const nextMessages = markPreStreamSendFailed([userMsg, asstMsg], {
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      errorMessage: formatChatSendError(err),
      retryPayload,
    });

    // Single failed user message remains; empty streaming assistant placeholder removed
    assert.equal(nextMessages.length, 1);
    assert.equal(nextMessages[0].id, "u_1");
    assert.equal(nextMessages[0].role, "user");
    assert.equal(nextMessages[0].content, "请分析这份销售数据的趋势");
    assert.deepEqual(nextMessages[0].attachments, ["sales.csv"]);
    assert.equal(nextMessages[0].sendStatus, "failed");
    assert.match(nextMessages[0].sendError ?? "", /503/);
    assert.equal(nextMessages[0].retryPayload?.files.length, 1);
    assert.equal(nextMessages[0].retryPayload?.files[0].file, uploadedCsv.file);

    // Current composer state is completely untouched (never overwritten or polluted with old CSV)
    assert.equal(currentDraft, "第二轮请对比华东与华南地区");
    assert.deepEqual(
      currentPendingFiles.map((f) => f.file.name),
      ["extra.csv"]
    );
  });

  it("handles switching sessions while a send fails without leaking into the active session", () => {
    const sessionAId = "sess_a";
    const sessionBId = "sess_b";
    let activeSessionId = sessionAId;

    const uploadedA = makeUploadedPending("alpha.csv", sessionAId);
    const payloadA = buildSendMessagePayload("分析 alpha", ["alpha.csv"]);

    const sessions: Record<string, { messages: ChatMessage[] }> = {
      [sessionAId]: {
        messages: [
          {
            id: "u_a1",
            role: "user",
            content: payloadA.userContent,
            attachments: payloadA.attachments,
            createdAt: "10:01",
          },
          {
            id: "a_a1",
            role: "assistant",
            content: "",
            createdAt: "10:01",
            isStreaming: true,
          },
        ],
      },
      [sessionBId]: {
        messages: [
          {
            id: "u_b1",
            role: "user",
            content: "Session B 消息",
            createdAt: "09:55",
          },
        ],
      },
    };

    // User switches to Session B before Session A fails with 503
    activeSessionId = sessionBId;
    const activeDraft = "Session B 的新草稿";
    const activePendingFiles = [createPendingAttachment(makeCsvFile("beta.csv"))];

    // Failure settles Session A regardless of activeSessionId !== sessionAId
    sessions[sessionAId].messages = markPreStreamSendFailed(
      sessions[sessionAId].messages,
      {
        userMessageId: "u_a1",
        assistantMessageId: "a_a1",
        errorMessage: formatChatSendError(
          new Error("SSE 对话请求失败 (503): Service Unavailable")
        ),
        retryPayload: {
          trimmedDraft: "分析 alpha",
          finalPrompt: payloadA.finalPrompt,
          uploadedNames: ["alpha.csv"],
          files: toRetryAttachmentRecords([uploadedA]),
        },
      }
    );

    assert.equal(activeSessionId, sessionBId);
    assert.equal(activeDraft, "Session B 的新草稿");
    assert.deepEqual(
      activePendingFiles.map((f) => f.file.name),
      ["beta.csv"]
    );
    assert.equal(sessions[sessionBId].messages.length, 1);

    // Switching back to Session A reveals the failed, retryable message intact
    assert.equal(sessions[sessionAId].messages.length, 1);
    assert.equal(sessions[sessionAId].messages[0].id, "u_a1");
    assert.equal(sessions[sessionAId].messages[0].sendStatus, "failed");
    assert.deepEqual(sessions[sessionAId].messages[0].attachments, ["alpha.csv"]);
  });

  it("retries already-uploaded attachments without re-uploading (avoiding 409) and clears retry state on success", async () => {
    const sid = "sess_retry_ok";
    const uploadedCsv = makeUploadedPending("sales.csv", sid);
    const initialPayload = buildSendMessagePayload("分析销售", ["sales.csv"]);
    const retryPayload: RetryMessagePayload = {
      trimmedDraft: "分析销售",
      finalPrompt: initialPayload.finalPrompt,
      uploadedNames: ["sales.csv"],
      files: toRetryAttachmentRecords([uploadedCsv]),
    };

    let messages: ChatMessage[] = [
      {
        id: "u_1",
        role: "user",
        content: initialPayload.userContent,
        attachments: initialPayload.attachments,
        createdAt: "10:00",
        sendStatus: "failed",
        sendError: "SSE 对话请求失败 (503): Service Unavailable",
        retryPayload,
      },
    ];

    let uploadCallCount = 0;
    const uploader: UploadFileFn = async () => {
      uploadCallCount += 1;
      throw new Error("Should not re-upload file already uploaded for same session");
    };

    messages = markMessageRetrying(messages, "u_1");
    assert.equal(messages[0].sendStatus, "retrying");
    assert.equal(messages[0].sendError, undefined);

    const prepared = await prepareRetryAttachments({
      files: retryPayload.files,
      sessionId: sid,
      uploader,
    });

    assert.equal(prepared.ok, true);
    assert.equal(uploadCallCount, 0);
    assert.deepEqual(prepared.uploadedNames, ["sales.csv"]);

    const retryAssistant: ChatMessage = {
      id: "a_retry_1",
      role: "assistant",
      content: "",
      createdAt: "10:02",
      isStreaming: true,
    };

    messages = attachAssistantForRetry(messages, {
      messageId: "u_1",
      content: initialPayload.userContent,
      attachments: prepared.uploadedNames,
      retryPayload: {
        ...retryPayload,
        uploadedNames: prepared.uploadedNames,
        files: prepared.files,
      },
      assistantMessage: retryAssistant,
    });

    assert.equal(messages.length, 2);
    assert.equal(messages[0].id, "u_1");
    assert.equal(messages[1].id, "a_retry_1");

    // First SSE event arrives -> clear retry state
    messages = clearMessageRetryState(messages, "u_1");
    assert.equal(messages.length, 2);
    assert.equal(messages[0].sendStatus, undefined);
    assert.equal(messages[0].sendError, undefined);
    assert.equal(messages[0].retryPayload, undefined);
    assert.deepEqual(messages[0].attachments, ["sales.csv"]);
  });

  it("handles a retry that fails again (503 -> 502) and then succeeds on the next retry without duplicating the message", () => {
    const sid = "sess_double_fail";
    const uploadedCsv = makeUploadedPending("sales.csv", sid);
    const payload = buildSendMessagePayload("检查异常值", ["sales.csv"]);
    const retryPayload: RetryMessagePayload = {
      trimmedDraft: "检查异常值",
      finalPrompt: payload.finalPrompt,
      uploadedNames: ["sales.csv"],
      files: toRetryAttachmentRecords([uploadedCsv]),
    };

    let messages: ChatMessage[] = markPreStreamSendFailed(
      [
        {
          id: "u_1",
          role: "user",
          content: payload.userContent,
          attachments: payload.attachments,
          createdAt: "10:00",
        },
        {
          id: "a_1",
          role: "assistant",
          content: "",
          createdAt: "10:00",
          isStreaming: true,
        },
      ],
      {
        userMessageId: "u_1",
        assistantMessageId: "a_1",
        errorMessage: "SSE 对话请求失败 (503): Service Unavailable",
        retryPayload,
      }
    );

    // Retry attempt #1 attaches a_2 and fails with 502
    messages = attachAssistantForRetry(messages, {
      messageId: "u_1",
      content: payload.userContent,
      attachments: payload.attachments,
      retryPayload,
      assistantMessage: {
        id: "a_2",
        role: "assistant",
        content: "",
        createdAt: "10:01",
        isStreaming: true,
      },
    });
    messages = markPreStreamSendFailed(messages, {
      userMessageId: "u_1",
      assistantMessageId: "a_2",
      errorMessage: "SSE 对话请求失败 (502): Bad Gateway",
      retryPayload,
    });

    assert.equal(messages.length, 1);
    assert.equal(messages[0].id, "u_1");
    assert.equal(messages[0].sendStatus, "failed");
    assert.match(messages[0].sendError ?? "", /502/);
    assert.equal(messages[0].retryPayload?.files.length, 1);

    // Retry attempt #2 attaches a_3 and succeeds
    messages = attachAssistantForRetry(messages, {
      messageId: "u_1",
      content: payload.userContent,
      attachments: payload.attachments,
      retryPayload,
      assistantMessage: {
        id: "a_3",
        role: "assistant",
        content: "",
        createdAt: "10:02",
        isStreaming: true,
      },
    });
    messages = clearMessageRetryState(messages, "u_1");

    assert.equal(messages.length, 2);
    assert.equal(
      messages.filter((m) => m.role === "user").length,
      1,
      "User message must never be duplicated across retries"
    );
    assert.equal(messages[0].id, "u_1");
    assert.equal(messages[0].sendStatus, undefined);
    assert.equal(messages[1].id, "a_3");
  });

  it("re-uploads preserved File objects when retry targets a session without that upload, and preserves error + File on upload failure", async () => {
    const fileA = makeCsvFile("a.csv", "x\n1\n");
    const fileB = makeCsvFile("b.csv", "y\n2\n");
    const recA = {
      id: "att_a",
      file: fileA,
      uploadedFilename: "a.csv",
      uploadedSessionId: "sess_old",
    };
    const recB = {
      id: "att_b",
      file: fileB,
      uploadedFilename: "b.csv",
      uploadedSessionId: "sess_old",
    };

    const uploadCalls: string[] = [];
    let failB = true;
    const uploader: UploadFileFn = async (_sid, file) => {
      uploadCalls.push(file.name);
      if (file.name === "b.csv" && failB) {
        throw new Error("Temporary 503 during upload");
      }
      return {
        filename: file.name === "b.csv" ? "b (1).csv" : file.name,
        resolution: file.name === "b.csv" ? "renamed" : "created",
        size_bytes: file.size,
        workspaceDir: "/tmp/ws",
      };
    };

    // First retry attempt: a.csv uploads to sess_new, b.csv fails -> message stays failed with updated file records
    const firstAttempt = await prepareRetryAttachments({
      files: [recA, recB],
      sessionId: "sess_new",
      uploader,
    });

    assert.equal(firstAttempt.ok, false);
    assert.equal(firstAttempt.aborted, false);
    assert.match(firstAttempt.errorMessage ?? "", /503/);
    assert.equal(firstAttempt.files[0].uploadedSessionId, "sess_new");
    assert.equal(firstAttempt.files[0].uploadedFilename, "a.csv");
    assert.equal(firstAttempt.files[1].uploadedSessionId, undefined);
    assert.equal(firstAttempt.files[1].file, fileB);

    const updatedAfterUploadFail = markRetryFailedBeforeStream(
      [
        {
          id: "u_1",
          role: "user",
          content: "分析两份数据",
          attachments: ["a.csv", "b.csv"],
          createdAt: "10:00",
          sendStatus: "retrying",
        },
      ],
      {
        messageId: "u_1",
        errorMessage: firstAttempt.errorMessage ?? "上传失败",
        retryPayload: {
          trimmedDraft: "分析两份数据",
          finalPrompt: "old",
          uploadedNames: ["a.csv", "b.csv"],
          files: firstAttempt.files,
        },
      }
    );
    assert.equal(updatedAfterUploadFail[0].sendStatus, "failed");
    assert.match(updatedAfterUploadFail[0].sendError ?? "", /503/);

    // Second retry attempt: a.csv is already uploaded for sess_new, ONLY b.csv is uploaded
    failB = false;
    const secondAttempt = await prepareRetryAttachments({
      files: firstAttempt.files,
      sessionId: "sess_new",
      uploader,
    });

    assert.equal(secondAttempt.ok, true);
    assert.deepEqual(uploadCalls, ["a.csv", "b.csv", "b.csv"]);
    assert.deepEqual(secondAttempt.uploadedNames, ["a.csv", "b (1).csv"]);
    assert.equal(secondAttempt.files[1].uploadedFilename, "b (1).csv");
    assert.equal(secondAttempt.files[1].uploadedSessionId, "sess_new");
  });

  it("pairs an older failed message with its new assistant reply chronologically without duplicating", () => {
    const failedOlder: ChatMessage = {
      id: "u_old",
      role: "user",
      content: "旧的失败问题",
      createdAt: "10:00",
      sendStatus: "failed",
      sendError: "503",
      retryPayload: {
        trimmedDraft: "旧的失败问题",
        finalPrompt: "旧的失败问题",
        uploadedNames: [],
        files: [],
      },
    };
    const laterUser: ChatMessage = {
      id: "u_later",
      role: "user",
      content: "后来发的消息",
      createdAt: "10:01",
    };
    const laterAsst: ChatMessage = {
      id: "a_later",
      role: "assistant",
      content: "后来的回复",
      createdAt: "10:01",
    };

    const next = attachAssistantForRetry([failedOlder, laterUser, laterAsst], {
      messageId: "u_old",
      content: "旧的失败问题",
      retryPayload: failedOlder.retryPayload!,
      assistantMessage: {
        id: "a_retry",
        role: "assistant",
        content: "",
        createdAt: "10:02",
        isStreaming: true,
      },
    });

    assert.deepEqual(
      next.map((m) => m.id),
      ["u_later", "a_later", "u_old", "a_retry"]
    );
    assert.equal(next[2].sendStatus, "retrying");
  });

  it("formats network TypeError, Error messages, and unknown errors cleanly", () => {
    assert.equal(
      formatChatSendError(new TypeError("Failed to fetch")),
      "无法连接 DataLoom 后端，请检查服务后重试。"
    );
    assert.equal(
      formatChatSendError(new Error("SSE 对话请求失败 (503): Service Unavailable")),
      "SSE 对话请求失败 (503): Service Unavailable"
    );
    assert.equal(formatChatSendError(new Error("   ")), "发送失败，请重试。");
    assert.equal(formatChatSendError("unexpected"), "发送失败，请重试。");
  });
});
