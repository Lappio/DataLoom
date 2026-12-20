import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  normalizeProjectKey,
  ProjectsStore,
  ProjectValidationError,
} from "../src/core/projects.js";
import { createBackendServer } from "../src/server.js";

async function listen(server: http.Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

test("ProjectsStore normalizes keys, persists metadata atomically, and validates fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-projects-unit-"));
  try {
    assert.equal(normalizeProjectKey("D:\\Data\\Demo\\"), "d:/data/demo");
    assert.equal(normalizeProjectKey("d:/data/demo///"), "d:/data/demo");
    assert.equal(normalizeProjectKey("/Users/Test/Proj/"), "/Users/Test/Proj");
    assert.notEqual(normalizeProjectKey("/Users/Test/Proj"), normalizeProjectKey("/Users/Test/proj"));

    const store = new ProjectsStore(root);
    const projectDir = path.join(root, "projects", "sales");

    const first = store.upsert(projectDir, {
      displayName: "  销售分析  ",
      instructions: "优先使用中文并做 5 折交叉验证",
      notes: "Q4 零售数据集",
      defaultMode: "tools-only",
    });
    assert.equal(first.runtimeChanged, true);
    assert.equal(first.record.displayName, "销售分析");
    assert.equal(first.record.defaultMode, "tools-only");
    assert.equal(first.record.archived, false);

    // Pure UI metadata update must not flag runtimeChanged
    const second = store.upsert(projectDir, {
      displayName: "销售预测 2026",
      notes: "已补充历史订单",
      archived: true,
    });
    assert.equal(second.runtimeChanged, false);
    assert.equal(second.record.archived, true);
    assert.ok(second.record.archivedAt);

    // Survives reopening a fresh store instance
    const reloaded = new ProjectsStore(root).get(projectDir);
    assert.ok(reloaded);
    assert.equal(reloaded.displayName, "销售预测 2026");
    assert.equal(reloaded.instructions, "优先使用中文并做 5 折交叉验证");
    assert.equal(reloaded.notes, "已补充历史订单");
    assert.equal(reloaded.defaultMode, "tools-only");
    assert.equal(reloaded.archived, true);

    // Clearing optional fields & unarchiving
    const third = store.upsert(projectDir, {
      displayName: "   ",
      instructions: "",
      archived: false,
    });
    assert.equal(third.runtimeChanged, true);
    assert.equal(third.record.displayName, undefined);
    assert.equal(third.record.instructions, undefined);
    assert.equal(third.record.archived, false);
    assert.equal(third.record.archivedAt, undefined);

    // Validation checks
    assert.throws(
      () => store.upsert("   ", {}),
      (err: unknown) => err instanceof ProjectValidationError && err.statusCode === 400,
    );
    assert.throws(
      () => store.upsert(projectDir, { displayName: "x".repeat(121) }),
      (err: unknown) => err instanceof ProjectValidationError && err.code === "DISPLAY_NAME_TOO_LONG",
    );
    assert.throws(
      () => store.upsert(projectDir, { defaultMode: "invalid" as never }),
      (err: unknown) => err instanceof ProjectValidationError && err.code === "INVALID_DEFAULT_MODE",
    );
    assert.throws(
      () => store.upsert(projectDir, { archived: "yes" as never }),
      (err: unknown) => err instanceof ProjectValidationError && err.code === "INVALID_ARCHIVED",
    );

    assert.equal(store.remove(projectDir), true);
    assert.equal(store.remove(projectDir), false);
    assert.equal(store.get(projectDir), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  "Projects HTTP API persists settings/archive across restarts, injects instructions, and safely removes project metadata without deleting disk files",
  { timeout: 30000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-projects-api-"));
    const homeDir = path.join(root, "home");
    const workspaceRoot = path.join(root, "temp-workspaces");
    const projA = path.join(root, "work", "alpha-project");
    const projB = path.join(root, "work", "beta-project");
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    const userDiskFile = path.join(projA, "important_dataset.csv");
    fs.writeFileSync(userDiskFile, "id,value\n1,42\n", "utf8");

    const capturedSystemPrompts: string[] = [];
    const mockModel = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body) as {
        messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
      };
      const sysMsg = (parsed.messages ?? []).find((m) => m.role === "system");
      const sysText =
        typeof sysMsg?.content === "string"
          ? sysMsg.content
          : Array.isArray(sysMsg?.content)
            ? sysMsg.content.map((c) => c.text ?? "").join("\n")
            : "";
      capturedSystemPrompts.push(sysText);

      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const choice of [
        { delta: { role: "assistant", content: "ok" }, finish_reason: null },
        { delta: {}, finish_reason: "stop" },
      ]) {
        res.write(
          "data: " +
            JSON.stringify({
              id: "mock",
              object: "chat.completion.chunk",
              created: 1,
              model: "mock",
              choices: [{ index: 0, ...choice }],
            }) +
            "\n\n",
        );
      }
      res.end("data: [DONE]\n\n");
    });

    const config = {
      pilabHomeDir: homeDir,
      workspaceRoot,
      provider: "local",
      model: "mock",
      baseUrl: (await listen(mockModel)) + "/v1",
    };

    let backend = createBackendServer(config, { authToken: "test-project-token" });
    let base = await listen(backend.server);

    const shutdown = async () => {
      backend.server.close();
      await backend.shutdownAll();
    };

    t.after(async () => {
      await shutdown();
      mockModel.close();
      fs.rmSync(root, { recursive: true, force: true });
    });

    const api = (pathname: string, init: RequestInit = {}) =>
      fetch(base + pathname, {
        ...init,
        headers: {
          "content-type": "application/json",
          "X-PiLab-Token": backend.authToken,
          ...(init.headers ?? {}),
        },
      });

    // Unauthorized request is rejected
    const unauth = await fetch(base + "/api/projects");
    assert.equal(unauth.status, 401);

    // Forbidden workspace (pilabHomeDir) is rejected
    const forbiddenPatch = await api("/api/projects", {
      method: "PATCH",
      body: JSON.stringify({ workspaceDir: path.join(homeDir, "agent"), displayName: "bad" }),
    });
    assert.equal(forbiddenPatch.status, 403);
    const forbiddenDelete = await api("/api/projects", {
      method: "DELETE",
      body: JSON.stringify({ workspaceDir: homeDir }),
    });
    assert.equal(forbiddenDelete.status, 403);

    // Create 2 sessions in projA, 1 in projB, and 1 temporary session
    assert.equal(
      (await api("/api/sessions", { method: "POST", body: JSON.stringify({ sessionId: "sess_a1", workspaceDir: projA }) })).status,
      200,
    );
    assert.equal(
      (await api("/api/sessions", { method: "POST", body: JSON.stringify({ sessionId: "sess_a2", workspaceDir: projA }) })).status,
      200,
    );
    assert.equal(
      (await api("/api/sessions", { method: "POST", body: JSON.stringify({ sessionId: "sess_b1", workspaceDir: projB }) })).status,
      200,
    );
    assert.equal(
      (await api("/api/sessions", { method: "POST", body: JSON.stringify({ sessionId: "sess_temp" }) })).status,
      200,
    );

    // GET /api/projects excludes temporary session and counts project sessions accurately
    const initialListResp = await api("/api/projects");
    assert.equal(initialListResp.status, 200);
    const initialList = (await initialListResp.json()) as {
      projects: Array<{
        key: string;
        workspaceDir: string;
        name: string;
        sessionCount: number;
        archived: boolean;
      }>;
    };
    assert.equal(initialList.projects.length, 2);
    const listedA = initialList.projects.find((p) => p.workspaceDir === projA);
    const listedB = initialList.projects.find((p) => p.workspaceDir === projB);
    assert.equal(listedA?.name, "alpha-project");
    assert.equal(listedA?.sessionCount, 2);
    assert.equal(listedB?.sessionCount, 1);

    // PATCH /api/projects saves custom settings & invalidates idle sessions for projA
    const patchResp = await api("/api/projects", {
      method: "PATCH",
      body: JSON.stringify({
        workspaceDir: projA,
        displayName: "Alpha 金融风控",
        instructions: "PROJECT_MARKER_V1: Always report AUC-ROC.",
        notes: "Primary scoring dataset",
        defaultMode: "tools-only",
      }),
    });
    assert.equal(patchResp.status, 200);
    const patchData = (await patchResp.json()) as {
      project: { name: string; displayName: string; instructions: string; notes: string; defaultMode: string };
    };
    assert.equal(patchData.project.name, "Alpha 金融风控");
    assert.equal(patchData.project.displayName, "Alpha 金融风控");
    assert.equal(patchData.project.defaultMode, "tools-only");

    // New session in projA inherits defaultMode: "tools-only" (custom tools enabled, skills disabled)
    const createInheritedResp = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ sessionId: "sess_a3", workspaceDir: projA }),
    });
    assert.equal(createInheritedResp.status, 200);
    const createdInherited = (await createInheritedResp.json()) as { activeSkills: string[] };
    assert.deepEqual(createdInherited.activeSkills, []);

    // Chat turn in projA receives project instructions in system prompt
    const chat1 = await api("/api/sessions/sess_a3/chat", {
      method: "POST",
      body: JSON.stringify({ prompt: "Hello project" }),
    });
    assert.equal(chat1.status, 200);
    await chat1.text();
    assert.ok(
      capturedSystemPrompts.at(-1)?.includes("PROJECT_MARKER_V1: Always report AUC-ROC."),
      "Expected project instructions in system prompt",
    );

    // Updating project instructions invalidates idle session so next turn picks up V2
    const patchV2 = await api("/api/projects", {
      method: "PATCH",
      body: JSON.stringify({
        workspaceDir: projA,
        instructions: "PROJECT_MARKER_V2: Use stratified 5-fold CV.",
      }),
    });
    assert.equal(patchV2.status, 200);

    const chat2 = await api("/api/sessions/sess_a3/chat", {
      method: "POST",
      body: JSON.stringify({ prompt: "Follow-up turn" }),
    });
    assert.equal(chat2.status, 200);
    await chat2.text();
    assert.ok(
      capturedSystemPrompts.at(-1)?.includes("PROJECT_MARKER_V2: Use stratified 5-fold CV."),
      "Expected updated project instructions after idle session invalidation",
    );

    // Archive projA and verify persistence across backend restart
    const archiveResp = await api("/api/projects", {
      method: "PATCH",
      body: JSON.stringify({ workspaceDir: projA, archived: true }),
    });
    assert.equal(archiveResp.status, 200);
    const archivedData = (await archiveResp.json()) as {
      project: { archived: boolean; archivedAt?: string };
    };
    assert.equal(archivedData.project.archived, true);
    assert.ok(archivedData.project.archivedAt);

    // Restart backend
    await shutdown();
    backend = createBackendServer(config, { authToken: "test-project-token-2" });
    base = await listen(backend.server);

    const afterRestartResp = await api("/api/projects");
    assert.equal(afterRestartResp.status, 200);
    const afterRestart = (await afterRestartResp.json()) as {
      projects: Array<{
        workspaceDir: string;
        name: string;
        instructions: string;
        notes: string;
        defaultMode: string;
        archived: boolean;
      }>;
    };
    const restartedA = afterRestart.projects.find((p) => p.workspaceDir === projA);
    assert.ok(restartedA);
    assert.equal(restartedA.name, "Alpha 金融风控");
    assert.equal(restartedA.instructions, "PROJECT_MARKER_V2: Use stratified 5-fold CV.");
    assert.equal(restartedA.notes, "Primary scoring dataset");
    assert.equal(restartedA.defaultMode, "tools-only");
    assert.equal(restartedA.archived, true);

    // Unarchive projA
    const unarchiveResp = await api("/api/projects", {
      method: "PATCH",
      body: JSON.stringify({ workspaceDir: projA, archived: false }),
    });
    assert.equal(unarchiveResp.status, 200);
    const unarchived = (await unarchiveResp.json()) as { project: { archived: boolean } };
    assert.equal(unarchived.project.archived, false);

    // Remove projA: deletes all projA sessions & metadata, preserves projB & temp session AND preserves local disk files!
    const deleteResp = await api(
      `/api/projects?workspaceDir=${encodeURIComponent(projA)}`,
      { method: "DELETE" },
    );
    assert.equal(deleteResp.status, 200);
    const deleted = (await deleteResp.json()) as {
      removed: boolean;
      deletedSessionIds: string[];
      projects: Array<{ workspaceDir: string }>;
    };
    assert.equal(deleted.removed, true);
    assert.deepEqual(
      [...deleted.deletedSessionIds].sort(),
      ["sess_a1", "sess_a2", "sess_a3"],
    );
    assert.equal(deleted.projects.some((p) => p.workspaceDir === projA), false);
    assert.equal(deleted.projects.some((p) => p.workspaceDir === projB), true);

    // Verify history no longer contains projA sessions, while projB and temp session remain
    const historyResp = await api("/api/sessions?history=1");
    assert.equal(historyResp.status, 200);
    const historyData = (await historyResp.json()) as {
      sessions: Array<{ sessionId: string }>;
    };
    const remainingIds = historyData.sessions.map((s) => s.sessionId).sort();
    assert.deepEqual(remainingIds, ["sess_b1", "sess_temp"]);

    // Verify Context Insights telemetry is purged for removed project sessions and /context returns 404
    const insightsResp = await api("/api/context/insights");
    assert.equal(insightsResp.status, 200);
    const insightsData = (await insightsResp.json()) as {
      recentSessions: Array<{ sessionId: string }>;
      sessions?: Array<{ sessionId: string }>;
    };
    const insightIds = new Set([
      ...(insightsData.recentSessions ?? []).map((s) => s.sessionId),
      ...(insightsData.sessions ?? []).map((s) => s.sessionId),
    ]);
    for (const removedId of ["sess_a1", "sess_a2", "sess_a3"]) {
      assert.equal(insightIds.has(removedId), false, `Removed session ${removedId} must not appear in Context Insights`);
    }
    const deletedCtxResp = await api("/api/sessions/sess_a3/context");
    assert.equal(deletedCtxResp.status, 404);

    // Local disk files in projA MUST remain untouched
    assert.equal(fs.existsSync(projA), true);
    assert.equal(fs.readFileSync(userDiskFile, "utf8"), "id,value\n1,42\n");
  },
);
