import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { PendingAttachment } from "../src/lib/pending-uploads";
import type { SessionRecord } from "../src/lib/types";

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
const draftMod = await import("../src/lib/draft-sessions");

const { createPendingAttachment } = uploadsMod;
const {
  applyDraftSessionTransition,
  deriveLocalDraftTitle,
  hasMeaningfulDraft,
  planDraftSwitch,
} = draftMod;

function makeCsv(name: string): PendingAttachment {
  return createPendingAttachment(new File(["a,b\n1,2\n"], name, { type: "text/csv" }));
}

function makeSession(overrides: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    title: "新数据科学对话",
    workspaceDir: "/tmp/ws",
    workspaceName: "临时会话",
    mode: "full",
    updatedAt: "10:00",
    messages: [],
    plan: null,
    artifacts: [],
    experiments: [],
    metrics: null,
    reportMarkdown: null,
    agentFiles: [],
    ...overrides,
  };
}

function createLocalDraft(id: string, title: string, updatedAt: string): SessionRecord {
  return makeSession({
    id,
    title,
    updatedAt,
    localDraft: true,
    temporary: true,
  });
}

describe("localDraft sidebar lifecycle & whitespace-only draft handling", () => {
  it("does not treat whitespace-only text without files as meaningful draft content", () => {
    assert.equal(hasMeaningfulDraft("", []), false);
    assert.equal(hasMeaningfulDraft("   ", []), false);
    assert.equal(hasMeaningfulDraft(" \n\t\r\n  ", []), false);
    assert.equal(hasMeaningfulDraft("  hello  ", []), true);
    assert.equal(hasMeaningfulDraft("   ", [makeCsv("sales.csv")]), true);
  });

  it("does not create a ghost 临时草稿 sidebar entry when switching away from a blank chat with only spaces/newlines", () => {
    const existing = makeSession({ id: "sess_real", title: "已有分析会话" });
    const drafts = new Map<string, { text: string; files: PendingAttachment[] }>();
    let sessions: SessionRecord[] = [existing];

    // Switch to an existing session from a blank chat containing only spaces & newlines
    const planToExisting = planDraftSwitch({
      currentSessionId: null,
      targetSessionId: existing.id,
      discard: false,
      draftText: "   \n\t  \n  ",
      pendingFiles: [],
      drafts,
      nowTime: "10:05",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_ghost_1",
    });
    sessions = applyDraftSessionTransition(sessions, planToExisting.sessionAction);

    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, "sess_real");
    assert.equal(drafts.size, 0);
    assert.equal(planToExisting.restoredText, "");
    assert.deepEqual(planToExisting.restoredFiles, []);

    // Also verify clicking "新建临时对话" (targetSessionId = null) with only whitespace creates no ghost
    const planToNew = planDraftSwitch({
      currentSessionId: null,
      targetSessionId: null,
      discard: false,
      draftText: "   \r\n  ",
      pendingFiles: [],
      drafts,
      nowTime: "10:06",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_ghost_2",
    });
    sessions = applyDraftSessionTransition(sessions, planToNew.sessionAction);

    assert.equal(sessions.length, 1);
    assert.equal(drafts.size, 0);
    assert.equal(planToNew.restoredText, "");
  });

  it("creates a localDraft from a blank chat and updates its sidebar title when edited and switched away", () => {
    const existing = makeSession({ id: "sess_real", title: "已有分析会话" });
    const drafts = new Map<string, { text: string; files: PendingAttachment[] }>();
    let sessions: SessionRecord[] = [existing];

    // 1) Type initial draft in blank chat and switch to existing session
    const createPlan = planDraftSwitch({
      currentSessionId: null,
      targetSessionId: existing.id,
      discard: false,
      draftText: "\n  初版分析主题  \n第二行内容",
      pendingFiles: [],
      drafts,
      nowTime: "10:10",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_draft_1",
    });
    sessions = applyDraftSessionTransition(sessions, createPlan.sessionAction);

    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].id, "web_draft_1");
    assert.equal(sessions[0].localDraft, true);
    assert.equal(sessions[0].title, "初版分析主题");

    // 2) Switch back to the localDraft
    const restorePlan = planDraftSwitch({
      currentSessionId: existing.id,
      targetSessionId: "web_draft_1",
      discard: false,
      draftText: "",
      pendingFiles: [],
      drafts,
      nowTime: "10:11",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, restorePlan.sessionAction);
    assert.equal(restorePlan.restoredText, "\n  初版分析主题  \n第二行内容");

    // 3) Edit first line and switch away -> sidebar title MUST update
    const editPlan = planDraftSwitch({
      currentSessionId: "web_draft_1",
      targetSessionId: existing.id,
      discard: false,
      draftText: "更新后的第一行标题\n更多细节",
      pendingFiles: [],
      drafts,
      nowTime: "10:12",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, editPlan.sessionAction);

    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].id, "web_draft_1");
    assert.equal(sessions[0].title, "更新后的第一行标题");
    assert.equal(sessions[0].updatedAt, "10:12");
    assert.equal(drafts.get("web_draft_1")?.text, "更新后的第一行标题\n更多细节");

    // 4) Switch back, replace text with whitespace-only + attach CSV, switch away -> title updates to filename
    const restoreAgain = planDraftSwitch({
      currentSessionId: existing.id,
      targetSessionId: "web_draft_1",
      discard: false,
      draftText: "",
      pendingFiles: [],
      drafts,
      nowTime: "10:13",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, restoreAgain.sessionAction);

    const fileOnlyEdit = planDraftSwitch({
      currentSessionId: "web_draft_1",
      targetSessionId: existing.id,
      discard: false,
      draftText: "   \n  ",
      pendingFiles: [makeCsv("cohort_2026.csv")],
      drafts,
      nowTime: "10:14",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, fileOnlyEdit.sessionAction);

    assert.equal(sessions[0].title, "cohort_2026.csv");
    assert.equal(sessions[0].updatedAt, "10:14");
  });

  it("removes an existing localDraft cleanly when cleared to empty or whitespace-only with no files", () => {
    const existing = makeSession({ id: "sess_real", title: "已有分析会话" });
    const draftSession = createLocalDraft("web_draft_2", "待清理草稿", "10:00");
    const drafts = new Map<string, { text: string; files: PendingAttachment[] }>();
    let sessions: SessionRecord[] = [draftSession, existing];

    // Clear text to whitespace-only with no files, then switch away
    const clearPlan = planDraftSwitch({
      currentSessionId: "web_draft_2",
      targetSessionId: existing.id,
      discard: false,
      draftText: "   \n\t  ",
      pendingFiles: [],
      drafts,
      nowTime: "10:20",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, clearPlan.sessionAction);

    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, "sess_real");
    assert.equal(drafts.has("web_draft_2"), false);
  });

  it("never overwrites or deletes a real (non-localDraft) session when saving or clearing its unsent draft", () => {
    const realSession = makeSession({ id: "sess_real", title: "真实会话标题" });
    const drafts = new Map<string, { text: string; files: PendingAttachment[] }>();
    let sessions: SessionRecord[] = [realSession];

    // Save unsent draft on real session -> real session title must stay unchanged
    const savePlan = planDraftSwitch({
      currentSessionId: realSession.id,
      targetSessionId: null,
      discard: false,
      draftText: "未发送的追问草稿",
      pendingFiles: [],
      drafts,
      nowTime: "10:30",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, savePlan.sessionAction);

    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].title, "真实会话标题");
    assert.equal(drafts.get(realSession.id)?.text, "未发送的追问草稿");

    // Clear draft to whitespace-only on real session -> deletes draft entry, keeps real session
    const clearRealPlan = planDraftSwitch({
      currentSessionId: realSession.id,
      targetSessionId: null,
      discard: false,
      draftText: "   \n  ",
      pendingFiles: [],
      drafts,
      nowTime: "10:31",
      createLocalDraftSession: createLocalDraft,
      generateDraftId: () => "web_unused",
    });
    sessions = applyDraftSessionTransition(sessions, clearRealPlan.sessionAction);

    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, realSession.id);
    assert.equal(sessions[0].title, "真实会话标题");
    assert.equal(drafts.has(realSession.id), false);
  });

  it("derives draft titles from first non-empty line, falling back to uploaded/file name", () => {
    const renamedFile: PendingAttachment = {
      ...makeCsv("raw.csv"),
      status: "uploaded",
      uploadedFilename: "raw (1).csv",
    };
    assert.equal(deriveLocalDraftTitle("  \n第一行\n第二行", []), "第一行");
    assert.equal(deriveLocalDraftTitle("   ", [renamedFile]), "raw (1).csv");
    assert.equal(deriveLocalDraftTitle("", []), "临时草稿");
  });
});
