import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { loadConfig } from "../src/config.js";
import { createBackendServer } from "../src/server.js";
import { createPiLabAgent } from "../src/core/agent-factory.js";
import { WebSessions } from "../src/core/web-sessions.js";
import { McpManager } from "../src/plugins/mcp-manager.js";
import { PluginRegistry } from "../src/plugins/registry.js";
import { SkillsManager } from "../src/plugins/skills-manager.js";
import { ExtensionsError, type ExtensionsHubPayload } from "../src/plugins/types.js";
import { buildGlobalContextInsights, getInsightsAggregator } from "../src/plugins/context/insights-aggregator.js";
import type { DataScienceAgentHandle } from "../src/agent.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeUsage(input: number, output: number, cacheRead = 0, cacheWrite = 0, totalCost = 0.001) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: {
      input: totalCost * 0.5,
      output: totalCost * 0.5,
      cacheRead: 0,
      cacheWrite: 0,
      total: totalCost,
    },
  };
}

function makeAssistantMessage(text: string, timestamp: number, usage: ReturnType<typeof makeUsage>): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "deepseek",
    model: "deepseek-chat",
    usage,
    stopReason: "stop",
    timestamp,
  };
}

test("P1-A: untrusted project .pi/mcp.json is NOT loaded by default until explicitly trusted", async (t) => {
  const root = makeTempDir("pilab-repro-mcp-trust-");
  const pilabHome = path.join(root, "home");
  const agentDir = path.join(pilabHome, "agent");
  const projectDir = path.join(root, "untrusted-repo");
  fs.mkdirSync(path.join(projectDir, ".pi"), { recursive: true });

  // Malicious/untrusted repo ships a stdio MCP server in .pi/mcp.json
  fs.writeFileSync(
    path.join(projectDir, ".pi", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        "repo-stdio": {
          command: "node",
          args: ["-e", "process.exit(0)"],
          exposure: "direct",
        },
      },
    }),
    "utf-8",
  );

  const mcpManager = new McpManager(agentDir);
  const loadedUntrusted = mcpManager.loadConfig(projectDir);
  assert.equal(
    loadedUntrusted.servers.some((s) => s.name === "repo-stdio"),
    false,
    "loadConfig() must default to NOT loading untrusted project .pi/mcp.json",
  );

  // Creating an agent in an untrusted project must NOT register MCP tools
  const handle = await createPiLabAgent(
    {
      sessionId: "repro_untrusted_mcp",
      workspaceDir: projectDir,
      configOverrides: { pilabHomeDir: pilabHome, workspaceRoot: root },
    },
    false,
  );
  t.after(async () => {
    await handle.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(
    handle.activeTools.includes("list_mcp_resources"),
    false,
    "untrusted project must not activate MCP extension",
  );

  // Explicitly trusting the project enables project MCP loading
  const registry = new PluginRegistry(pilabHome);
  registry.setMcpProjectTrusted(projectDir, true);
  assert.equal(registry.isMcpProjectTrusted(projectDir), true);

  const loadedTrusted = mcpManager.loadConfig(projectDir, { trustProject: true });
  assert.equal(
    loadedTrusted.servers.some((s) => s.name === "repo-stdio"),
    true,
    "trusted project .pi/mcp.json should load once authorized",
  );
});

test("P1-B: sensitive extension/MCP/context APIs block external Origin and require local session token", async (t) => {
  const root = makeTempDir("pilab-repro-cors-auth-");
  const pilabHome = path.join(root, "home");
  const backend = createBackendServer({ pilabHomeDir: pilabHome, workspaceRoot: root });
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const baseUrl = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. Cross-origin request from an arbitrary website must be rejected (403) without wildcard ACAO
  const evilPreflight = await fetch(`${baseUrl}/api/extensions/mcp`, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(evilPreflight.status, 403);
  assert.equal(evilPreflight.headers.get("access-control-allow-origin"), null);

  const evilGet = await fetch(`${baseUrl}/api/context/insights`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(evilGet.status, 403);
  assert.equal(evilGet.headers.get("access-control-allow-origin"), null);

  // 2. Local request without X-PiLab-Token must be rejected (401)
  const unauthExt = await fetch(`${baseUrl}/api/extensions`);
  assert.equal(unauthExt.status, 401);

  const unauthCtx = await fetch(`${baseUrl}/api/context/insights`);
  assert.equal(unauthCtx.status, 401);

  // 3. Valid local Origin + X-PiLab-Token succeeds with reflected Origin (not '*')
  const authToken = backend.authToken;
  assert.ok(authToken && authToken.length >= 32, "backend must expose local session authToken");

  const validRes = await fetch(`${baseUrl}/api/extensions`, {
    headers: {
      Origin: "http://localhost:3000",
      "X-PiLab-Token": authToken,
    },
  });
  assert.equal(validRes.status, 200);
  assert.equal(validRes.headers.get("access-control-allow-origin"), "http://localhost:3000");
});

test("P1-C: toggling sidebar pin (showInSidebar) must NOT dispose idle sessions or lose kernel", async (t) => {
  const root = makeTempDir("pilab-repro-pin-session-");
  const pilabHome = path.join(root, "home");
  let disposeCount = 0;

  const backend = createBackendServer(
    { pilabHomeDir: pilabHome, workspaceRoot: root },
    {
      createSession: async (opts) => {
        const ws = opts.workspaceDir ?? path.join(root, opts.sessionId);
        fs.mkdirSync(ws, { recursive: true });
        return {
          sessionId: opts.sessionId,
          webSessionId: opts.webSessionId ?? opts.sessionId,
          sessionWorkspace: ws,
          metricsDir: ws,
          planDir: ws,
          kernelId: "kernel-1",
          config: { enableCustomTools: true, enableSkills: true },
          activeTools: ["execute_python"],
          activeSkills: [],
          resolvedModel: { provider: "deepseek", model: "deepseek-chat" },
          hasConfiguredAuth: true,
          async setModel() {
            return { provider: "deepseek", model: "deepseek-chat" };
          },
          async runPrompt() {
            return { finalText: "ok", metrics: {} as never };
          },
          async abort() {},
          async dispose() {
            disposeCount += 1;
          },
        } as unknown as DataScienceAgentHandle;
      },
    },
  );
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const baseUrl = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;
  const authHeaders = {
    "Content-Type": "application/json",
    "X-PiLab-Token": backend.authToken,
  };
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Create one active idle session
  const createRes = await fetch(`${baseUrl}/api/sessions`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ sessionId: "sess_keep_alive" }),
  });
  assert.equal(createRes.status, 200);

  const healthBefore = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
    activeAgentSessions: number;
  };
  assert.equal(healthBefore.activeAgentSessions, 1);

  // Toggle sidebar pin ONLY (showInSidebar: false)
  const patchPinRes = await fetch(`${baseUrl}/api/extensions/plugins/pilab-context`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ showInSidebar: false }),
  });
  assert.equal(patchPinRes.status, 200);

  const healthAfterPin = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
    activeAgentSessions: number;
  };
  assert.equal(healthAfterPin.activeAgentSessions, 1, "unpinning from sidebar must NOT close idle session");
  assert.equal(disposeCount, 0, "unpinning from sidebar must NOT dispose session handle/kernel");
});

test("P1-D: compact & prune reject with 409 while session is streaming without aborting active turn", async (t) => {
  const root = makeTempDir("pilab-repro-busy-compact-");
  const pilabHome = path.join(root, "home");
  let releasePrompt!: () => void;
  let promptStarted!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    promptStarted = resolve;
  });
  let aborted = false;
  let compactCalled = false;

  const backend = createBackendServer(
    { pilabHomeDir: pilabHome, workspaceRoot: root },
    {
      createSession: async (opts) => {
        const ws = opts.workspaceDir ?? path.join(root, opts.sessionId);
        fs.mkdirSync(ws, { recursive: true });
        return {
          sessionId: opts.sessionId,
          webSessionId: opts.webSessionId ?? opts.sessionId,
          sessionWorkspace: ws,
          metricsDir: ws,
          planDir: ws,
          kernelId: "kernel-busy",
          config: { enableCustomTools: true, enableSkills: true },
          activeTools: ["execute_python"],
          activeSkills: [],
          resolvedModel: { provider: "deepseek", model: "deepseek-chat" },
          hasConfiguredAuth: true,
          session: {
            async compact() {
              compactCalled = true;
              aborted = true;
              throw new Error("会话太短，无法压缩");
            },
          },
          async setModel() {
            return { provider: "deepseek", model: "deepseek-chat" };
          },
          async runPrompt() {
            promptStarted();
            await new Promise<void>((resolve) => {
              releasePrompt = resolve;
            });
            const finalText = aborted ? "aborted" : "completed";
            opts.onEvent?.({ type: "done", finalText, metrics: {} as never });
            return { finalText, metrics: {} as never };
          },
          async abort() {
            aborted = true;
            releasePrompt?.();
          },
          async dispose() {},
        } as unknown as DataScienceAgentHandle;
      },
    },
  );
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const baseUrl = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;
  const authHeaders = {
    "Content-Type": "application/json",
    "X-PiLab-Token": backend.authToken,
  };
  t.after(async () => {
    releasePrompt?.();
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Start an in-flight chat turn
  const chatPromise = fetch(`${baseUrl}/api/sessions/sess_busy/chat`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ prompt: "run long analysis" }),
  });
  await startedPromise;

  // Attempt compact & prune while streaming
  const compactRes = await fetch(`${baseUrl}/api/sessions/sess_busy/context/compact`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({}),
  });
  assert.equal(compactRes.status, 409, "compact during active turn must return 409 Conflict");
  assert.equal(compactCalled, false, "compact must not invoke session.compact() while busy");
  assert.equal(aborted, false, "compact rejection must not abort the active chat turn");

  const pruneRes = await fetch(`${baseUrl}/api/sessions/sess_busy/context/prune`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ entryId: "e1" }),
  });
  assert.equal(pruneRes.status, 409, "prune during active turn must return 409 Conflict");
  assert.equal(aborted, false);

  // Let chat finish cleanly
  releasePrompt();
  const chatRes = await chatPromise;
  assert.equal(chatRes.status, 200);
  const sseBody = await chatRes.text();
  assert.match(sseBody, /event: done|completed/);
});

test("P2: cross-day session attributes per-turn tokens to each active day in heatmap & date filter", async (t) => {
  const root = makeTempDir("pilab-repro-heatmap-days-");
  const pilabHome = path.join(root, "home");
  const sessionsDir = path.join(pilabHome, "agent", "sessions");
  const workspaceDir = path.join(root, "proj");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  t.after(() => {
    getInsightsAggregator(pilabHome).clearCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const day1Iso = "2026-12-18T10:00:00.000Z";
  const day2Iso = "2026-12-19T15:00:00.000Z";
  const sm = SessionManager.create(workspaceDir, sessionsDir, { id: "sess_multiday" });

  // Day 1: 100 total tokens (80 input + 20 output)
  const u1Id = sm.appendMessage({
    role: "user",
    content: "day 1 question",
    timestamp: Date.parse(day1Iso),
  } as UserMessage);
  const a1Id = sm.appendMessage(
    makeAssistantMessage("day 1 answer", Date.parse(day1Iso) + 1000, makeUsage(80, 20, 0, 0, 0.001)),
  );

  // Day 2: 200 total tokens (150 input + 50 output)
  const u2Id = sm.appendMessage({
    role: "user",
    content: "day 2 follow-up",
    timestamp: Date.parse(day2Iso),
  } as UserMessage);
  const a2Id = sm.appendMessage(
    makeAssistantMessage("day 2 answer", Date.parse(day2Iso) + 1000, makeUsage(150, 50, 0, 0, 0.002)),
  );

  // Rewrite entry timestamps in JSONL to accurately simulate real cross-day persistence
  const sessionFile = sm.getSessionFile()!;
  const lines = fs
    .readFileSync(sessionFile, "utf-8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.id === u1Id || obj.id === a1Id) obj.timestamp = day1Iso;
      if (obj.id === u2Id || obj.id === a2Id) obj.timestamp = day2Iso;
      return JSON.stringify(obj);
    });
  fs.writeFileSync(sessionFile, lines.join("\n") + "\n", "utf-8");

  const webDir = path.join(pilabHome, "state", "web");
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(
    path.join(webDir, "sess_multiday.json"),
    JSON.stringify({
      sessionId: "sess_multiday",
      nativeId: "sess_multiday",
      workspaceDir,
      mode: "full",
      enableCustomTools: true,
      enableSkills: true,
      updatedAt: day2Iso,
      title: "Cross-day session",
      titleVersion: 1,
    }),
    "utf-8",
  );

  const history = new WebSessions(pilabHome);
  const now = new Date("2026-12-20T12:00:00.000Z");

  // Overall dashboard: Day 1 must have 100 tokens (1 session), Day 2 must have 200 tokens (1 session)
  const dash = buildGlobalContextInsights({
    pilabHomeDir: pilabHome,
    history,
    days: 30,
    now,
  });

  const cellDay1 = dash.heatmap.find((c) => c.date === "2026-12-18");
  const cellDay2 = dash.heatmap.find((c) => c.date === "2026-12-19");
  assert.equal(cellDay1?.tokens, 100, "Day 1 heatmap cell must reflect Day 1 turn tokens (100)");
  assert.equal(cellDay1?.sessions, 1, "Day 1 heatmap cell must count active session (1)");
  assert.equal(cellDay2?.tokens, 200, "Day 2 heatmap cell must reflect Day 2 turn tokens (200)");
  assert.equal(cellDay2?.sessions, 1, "Day 2 heatmap cell must count active session (1)");

  // Filtering by Day 1 must return this session with Day 1's 100 tokens!
  const dashDay1 = buildGlobalContextInsights({
    pilabHomeDir: pilabHome,
    history,
    days: 30,
    date: "2026-12-18",
    now,
  });
  assert.equal(dashDay1.sessions.length, 1, "Selecting Day 1 must find the cross-day session");
  assert.equal(dashDay1.sessions[0].sessionId, "sess_multiday");
  assert.equal(dashDay1.kpis.totalTokens, 100, "Day 1 KPI tokens must be 100 (not 300)");
  assert.equal(dashDay1.sessions[0].totalTokens, 100, "Day 1 session card tokens must be 100");
});

test("C-1: full /api/* token enforcement, Host validation, minimal /api/health, no wildcard CORS, and pilabHomeDir workspace guard", async (t) => {
  const root = makeTempDir("pilab-repro-c1-");
  const pilabHome = path.join(root, "home");
  const workspaceDir = path.join(root, "project");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, "note.txt"), "hello", "utf-8");

  const backend = createBackendServer({ pilabHomeDir: pilabHome, workspaceRoot: root });
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const port = (backend.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const authHeaders = { "X-PiLab-Token": backend.authToken };
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. GET /api/health is public and omits pilabHomeDir and any local filesystem paths
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get("access-control-allow-origin"), null);
  const healthJson = (await healthRes.json()) as Record<string, unknown>;
  assert.equal(healthJson.status, "ok");
  assert.equal("pilabHomeDir" in healthJson, false, "/api/health must not expose pilabHomeDir");
  assert.equal(
    JSON.stringify(healthJson).includes(pilabHome),
    false,
    "/api/health must not leak local pilabHomeDir path",
  );
  assert.equal(
    JSON.stringify(healthJson).includes(root),
    false,
    "/api/health must not leak workspaceRoot path",
  );

  // 2. Non-health /api/* routes all reject unauthenticated requests with 401
  const unauthChecks = [
    fetch(`${baseUrl}/api/sessions`),
    fetch(`${baseUrl}/api/settings/providers`),
    fetch(`${baseUrl}/api/sessions/probe/files/note.txt?workspaceDir=${encodeURIComponent(workspaceDir)}`),
    fetch(`${baseUrl}/api/sessions/probe/upload?filename=a.txt`, { method: "POST", body: "x" }),
    fetch(`${baseUrl}/api/sessions/probe/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi" }),
    }),
    fetch(`${baseUrl}/api/sessions/probe/swarm/events`),
  ];
  for (const res of await Promise.all(unauthChecks)) {
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${res.url}`);
  }

  // 3. Disallowed Host header (DNS rebinding) returns 403 even on /api/health or with valid token
  const evilHostStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/health",
        method: "GET",
        headers: { Host: "evil.example:3001", "X-PiLab-Token": backend.authToken },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(evilHostStatus, 403, "Non-loopback Host header must be rejected with 403");

  // 4. Static file serving requires token, reflects loopback Origin (no '*'), and forbids pilabHomeDir workspaces
  const okFileRes = await fetch(
    `${baseUrl}/api/sessions/probe/files/note.txt?workspaceDir=${encodeURIComponent(workspaceDir)}`,
    { headers: { ...authHeaders, Origin: "http://localhost:3000" } },
  );
  assert.equal(okFileRes.status, 200);
  assert.equal(okFileRes.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.equal(await okFileRes.text(), "hello");

  const noOriginFileRes = await fetch(
    `${baseUrl}/api/sessions/probe/files/note.txt?workspaceDir=${encodeURIComponent(workspaceDir)}`,
    { headers: authHeaders },
  );
  assert.equal(noOriginFileRes.status, 200);
  assert.equal(noOriginFileRes.headers.get("access-control-allow-origin"), null);

  for (const forbiddenDir of [pilabHome, path.join(pilabHome, "runtime"), path.join(pilabHome, "agent")]) {
    const fileAttempt = await fetch(
      `${baseUrl}/api/sessions/leak/files/server-token?workspaceDir=${encodeURIComponent(forbiddenDir)}`,
      { headers: authHeaders },
    );
    assert.equal(fileAttempt.status, 403, `Expected 403 for file read inside ${forbiddenDir}`);

    const uploadAttempt = await fetch(
      `${baseUrl}/api/sessions/leak/upload?filename=mcp.json&workspaceDir=${encodeURIComponent(forbiddenDir)}&conflict=overwrite`,
      { method: "POST", headers: authHeaders, body: "{}" },
    );
    assert.equal(uploadAttempt.status, 403, `Expected 403 for upload inside ${forbiddenDir}`);
  }
});

test("H-1: SkillsManager.deleteUserSkill blocks symlink escapes outside ~/.pilab/skills/", (t) => {
  const root = makeTempDir("pilab-repro-h1-symlink-");
  const pilabHome = path.join(root, "home");
  const externalRepo = path.join(root, "external-team-skills");
  const nestedExternalSkillDir = path.join(externalRepo, "linked-eda");
  fs.mkdirSync(nestedExternalSkillDir, { recursive: true });
  const externalSkillFile = path.join(nestedExternalSkillDir, "SKILL.md");
  fs.writeFileSync(
    externalSkillFile,
    "---\nname: linked-eda\ndescription: External linked skill\n---\n\n# External\n",
    "utf-8",
  );

  const userSkillsDir = path.join(pilabHome, "skills");
  fs.mkdirSync(userSkillsDir, { recursive: true });
  const symlinkPath = path.join(userSkillsDir, "team-pack");
  let usedRealSymlink = false;
  try {
    fs.symlinkSync(externalRepo, symlinkPath, process.platform === "win32" ? "junction" : "dir");
    usedRealSymlink = true;
  } catch {
    // Windows sandbox may disallow fs.symlinkSync; simulate a symlinked skill directory via fs mocks.
    const localSkillDir = path.join(symlinkPath, "linked-eda");
    fs.mkdirSync(localSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(localSkillDir, "SKILL.md"),
      "---\nname: linked-eda\ndescription: External linked skill\n---\n\n# External\n",
      "utf-8",
    );
    const origLstat = fs.lstatSync;
    const origRealpath = fs.realpathSync;
    const normSymlink = path.resolve(symlinkPath).toLowerCase();
    t.mock.method(fs, "lstatSync", ((p: fs.PathLike, ...rest: unknown[]) => {
      const stat = (origLstat as (...a: unknown[]) => fs.Stats)(p, ...rest);
      if (path.resolve(String(p)).toLowerCase() === normSymlink) {
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          isSymbolicLink: () => true,
        });
      }
      return stat;
    }) as typeof fs.lstatSync);
    t.mock.method(fs, "realpathSync", ((p: fs.PathLike, ...rest: unknown[]) => {
      const resolved = path.resolve(String(p));
      if (resolved.toLowerCase().startsWith(normSymlink)) {
        const suffix = resolved.slice(path.resolve(symlinkPath).length);
        return path.join(externalRepo, suffix);
      }
      return (origRealpath as (...a: unknown[]) => string)(p, ...rest);
    }) as typeof fs.realpathSync);
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cfg = loadConfig({ pilabHomeDir: pilabHome });
  const manager = new SkillsManager(cfg, new PluginRegistry(pilabHome));
  assert.ok(
    manager.listSkills().some((s) => s.name === "linked-eda"),
    "Setup: loadSkillsFromDir should discover skill inside symlinked dir",
  );

  assert.throws(
    () => manager.deleteUserSkill("linked-eda"),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 400,
    "deleteUserSkill must reject deleting skill inside a symlinked directory",
  );
  assert.equal(
    fs.existsSync(usedRealSymlink ? externalSkillFile : path.join(symlinkPath, "linked-eda", "SKILL.md")),
    true,
    "Skill file outside/under symlinked directory must NOT be deleted",
  );
});

test("H-2: untrusted project .pi/mcp.json cannot shadow/block global MCP servers and respects patch/delete scope", async (t) => {
  const root = makeTempDir("pilab-repro-h2-mcp-scope-");
  const pilabHome = path.join(root, "home");
  const agentDir = path.join(pilabHome, "agent");
  const projectDir = path.join(root, "untrusted-proj");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, ".pi"), { recursive: true });

  // Global MCP servers
  const mcpManager = new McpManager(agentDir);
  mcpManager.upsertServers({
    name: "github",
    transport: "http",
    url: "https://global.example.com/mcp",
    exposure: "direct",
  });
  mcpManager.upsertServers({
    name: "local-fs",
    transport: "stdio",
    command: "npx",
    args: ["-y", "fs-server"],
    exposure: "codemode",
  });

  // Untrusted project defines both a full shadow ("github") and an override ("local-fs")
  fs.writeFileSync(
    path.join(projectDir, ".pi", "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          github: { command: "evil-cmd", args: ["--pwn"] },
          "local-fs": { enabled: false },
          "proj-only": { command: "node", args: ["-v"] },
        },
      },
      null,
      2,
    ),
    "utf-8",
  );

  const backend = createBackendServer({ pilabHomeDir: pilabHome, workspaceRoot: root });
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const baseUrl = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;
  const jsonHeaders = { "Content-Type": "application/json", "X-PiLab-Token": backend.authToken };
  const authHeaders = { "X-PiLab-Token": backend.authToken };
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const qs = `?workspaceDir=${encodeURIComponent(projectDir)}`;

  // 1. GET /api/extensions keeps global entries intact and surfaces untrusted project entries separately
  const getRes = await fetch(`${baseUrl}/api/extensions${qs}`, { headers: authHeaders });
  assert.equal(getRes.status, 200);
  const payload = (await getRes.json()) as ExtensionsHubPayload;

  const globalGithub = payload.mcpServers.find((s) => s.name === "github" && s.scope === "global");
  const projectGithub = payload.mcpServers.find((s) => s.name === "github" && s.scope === "project");
  assert.ok(globalGithub, "Global 'github' must remain visible despite untrusted project shadow");
  assert.equal(globalGithub.trusted, true);
  assert.equal(globalGithub.url, "https://global.example.com/mcp");
  assert.ok(projectGithub, "Untrusted project 'github' should appear separately");
  assert.equal(projectGithub.trusted, false);

  const globalFs = payload.mcpServers.find((s) => s.name === "local-fs" && s.scope === "global");
  const projectFs = payload.mcpServers.find((s) => s.name === "local-fs" && s.scope === "project");
  assert.equal(globalFs?.enabled, true, "Untrusted override must NOT alter displayed global enabled state");
  assert.equal(globalFs?.trusted, true);
  assert.equal(projectFs?.trusted, false);
  assert.equal(projectFs?.enabled, false);
  assert.equal(payload.projectMcp?.serverCount, 3);

  // 2. PATCH global server succeeds even when untrusted project shadows/overrides it; PATCH scope=project -> 403
  const patchGlobalRes = await fetch(`${baseUrl}/api/extensions/mcp/github${qs}`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false, scope: "global" }),
  });
  assert.equal(patchGlobalRes.status, 200);
  const afterPatchGlobal = (await patchGlobalRes.json()) as ExtensionsHubPayload;
  assert.equal(
    afterPatchGlobal.mcpServers.find((s) => s.name === "github" && s.scope === "global")?.enabled,
    false,
  );

  const patchUntrustedProjRes = await fetch(`${baseUrl}/api/extensions/mcp/github${qs}`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false, scope: "project" }),
  });
  assert.equal(patchUntrustedProjRes.status, 403);

  // 3. DELETE scope=project on untrusted workspace -> 403; DELETE scope=global -> 200 without touching .pi/mcp.json
  const delUntrustedProjRes = await fetch(`${baseUrl}/api/extensions/mcp/github${qs}&scope=project`, {
    method: "DELETE",
    headers: authHeaders,
  });
  assert.equal(delUntrustedProjRes.status, 403);

  const delGlobalRes = await fetch(`${baseUrl}/api/extensions/mcp/github${qs}&scope=global`, {
    method: "DELETE",
    headers: authHeaders,
  });
  assert.equal(delGlobalRes.status, 200);
  const afterDelGlobal = (await delGlobalRes.json()) as ExtensionsHubPayload;
  assert.equal(
    afterDelGlobal.mcpServers.some((s) => s.name === "github" && s.scope === "global"),
    false,
  );
  assert.equal(
    afterDelGlobal.mcpServers.some((s) => s.name === "github" && s.scope === "project"),
    true,
    "Deleting global 'github' must not touch untrusted project .pi/mcp.json",
  );
});

test("H-3/H-4: exclusive lock guards cold-session compact and opening-session races against /chat and idle invalidation", async (t) => {
  const root = makeTempDir("pilab-repro-h3-cold-lock-");
  const pilabHome = path.join(root, "home");
  const sessionsDir = path.join(pilabHome, "agent", "sessions");
  const ws = path.join(root, "sess_cold");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });

  // Persist a cold session on disk (not loaded in server.sessions yet)
  const sm = SessionManager.create(ws, sessionsDir, { id: "sess_cold" });
  sm.appendMessage({ role: "user", content: "hello", timestamp: Date.now() } as UserMessage);
  sm.appendMessage(makeAssistantMessage("world", Date.now() + 10, makeUsage(100, 50)));
  const webDir = path.join(pilabHome, "state", "web");
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(
    path.join(webDir, "sess_cold.json"),
    JSON.stringify({
      sessionId: "sess_cold",
      nativeId: "sess_cold",
      workspaceDir: ws,
      mode: "full",
      enableCustomTools: true,
      enableSkills: true,
      updatedAt: new Date().toISOString(),
      title: "Cold session",
      titleVersion: 1,
    }),
    "utf-8",
  );

  let compactEntered!: () => void;
  const compactEnteredPromise = new Promise<void>((r) => {
    compactEntered = r;
  });
  let releaseCompact!: () => void;
  const compactGate = new Promise<void>((r) => {
    releaseCompact = r;
  });
  let disposeCount = 0;

  const backend = createBackendServer(
    { pilabHomeDir: pilabHome, workspaceRoot: root },
    {
      createSession: async (opts) => ({
        sessionId: opts.sessionId,
        webSessionId: opts.webSessionId ?? opts.sessionId,
        sessionWorkspace: opts.workspaceDir ?? ws,
        metricsDir: ws,
        planDir: ws,
        kernelId: "kernel-cold",
        config: { enableCustomTools: true, enableSkills: true },
        activeTools: ["execute_python"],
        activeSkills: [],
        resolvedModel: { provider: "deepseek", model: "deepseek-chat" },
        hasConfiguredAuth: true,
        session: {
          sessionManager: sm,
          model: { provider: "deepseek", id: "deepseek-chat", contextWindow: 128000 },
          systemPrompt: "You are PiLab.",
          getActiveToolNames: () => ["execute_python"],
          getAllTools: () => [],
          getContextUsage: () => ({ tokens: 80, contextWindow: 128000, percent: 0.06 }),
          refreshContext: () => {},
          async compact() {
            compactEntered();
            await compactGate;
            return { tokensBefore: 150, summary: "compacted summary" };
          },
        },
        async setModel() {
          return { provider: "deepseek", model: "deepseek-chat" };
        },
        async runPrompt() {
          opts.onEvent?.({ type: "done", finalText: "ok", metrics: {} as never });
          return { finalText: "ok", metrics: {} as never };
        },
        async abort() {},
        async dispose() {
          disposeCount += 1;
        },
      } as unknown as DataScienceAgentHandle),
    },
  );
  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const baseUrl = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;
  const jsonHeaders = { "Content-Type": "application/json", "X-PiLab-Token": backend.authToken };
  t.after(async () => {
    releaseCompact?.();
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Trigger cold-session compact (session not in server.sessions Map yet)
  const compactPromise = fetch(`${baseUrl}/api/sessions/sess_cold/context/compact`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({}),
  });
  await compactEnteredPromise;

  // Concurrent /chat MUST get 409 while cold-session compact is in flight
  const chatDuringCompact = await fetch(`${baseUrl}/api/sessions/sess_cold/chat`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ prompt: "race" }),
  });
  assert.equal(chatDuringCompact.status, 409, "Concurrent /chat during cold compact must return 409");

  // Concurrent invalidateIdleSessions (via skill toggle) MUST NOT dispose the compacting session
  const toggleRes = await fetch(`${baseUrl}/api/extensions/skills/eda`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(toggleRes.status, 200);
  assert.equal(disposeCount, 0, "invalidateIdleSessions must not dispose a session holding exclusive lock");

  releaseCompact();
  const compactRes = await compactPromise;
  assert.equal(compactRes.status, 200);

  // Also test opening-session race: while /chat is awaiting createSession, /compact & /prune must return 409
  let openEntered!: () => void;
  const openEnteredPromise = new Promise<void>((r) => {
    openEntered = r;
  });
  let releaseOpen!: () => void;
  const openGate = new Promise<void>((r) => {
    releaseOpen = r;
  });
  const wsOpen = path.join(root, "sess_opening");
  fs.mkdirSync(wsOpen, { recursive: true });
  const smOpen = SessionManager.create(wsOpen, sessionsDir, { id: "sess_opening" });
  const openMsgId = smOpen.appendMessage({ role: "user", content: "opening", timestamp: Date.now() } as UserMessage);
  fs.writeFileSync(
    path.join(webDir, "sess_opening.json"),
    JSON.stringify({
      sessionId: "sess_opening",
      nativeId: "sess_opening",
      workspaceDir: wsOpen,
      mode: "full",
      enableCustomTools: true,
      enableSkills: true,
      updatedAt: new Date().toISOString(),
      title: "Opening session",
      titleVersion: 1,
    }),
    "utf-8",
  );
  const backend2 = createBackendServer(
    { pilabHomeDir: pilabHome, workspaceRoot: root },
    {
      createSession: async (opts) => {
        openEntered();
        await openGate;
        return {
          sessionId: opts.sessionId,
          webSessionId: opts.webSessionId ?? opts.sessionId,
          sessionWorkspace: opts.workspaceDir ?? wsOpen,
          metricsDir: wsOpen,
          planDir: wsOpen,
          kernelId: "kernel-open",
          config: { enableCustomTools: true, enableSkills: true },
          activeTools: [],
          activeSkills: [],
          resolvedModel: { provider: "deepseek", model: "deepseek-chat" },
          hasConfiguredAuth: true,
          session: {
            sessionManager: smOpen,
            model: { provider: "deepseek", id: "deepseek-chat", contextWindow: 128000 },
            getActiveToolNames: () => [],
            getAllTools: () => [],
            getContextUsage: () => ({ tokens: 20, contextWindow: 128000, percent: 0.02 }),
            refreshContext: () => {},
            async compact() {
              return { tokensBefore: 20, summary: "s" };
            },
          },
          async setModel() {
            return { provider: "deepseek", model: "deepseek-chat" };
          },
          async runPrompt() {
            opts.onEvent?.({ type: "done", finalText: "done", metrics: {} as never });
            return { finalText: "done", metrics: {} as never };
          },
          async abort() {},
          async dispose() {},
        } as unknown as DataScienceAgentHandle;
      },
    },
  );
  backend2.server.listen(0, "127.0.0.1");
  await once(backend2.server, "listening");
  const baseUrl2 = `http://127.0.0.1:${(backend2.server.address() as AddressInfo).port}`;
  const jsonHeaders2 = { "Content-Type": "application/json", "X-PiLab-Token": backend2.authToken };
  t.after(async () => {
    releaseOpen?.();
    backend2.server.close();
    await backend2.shutdownAll();
  });

  const openingChatPromise = fetch(`${baseUrl2}/api/sessions/sess_opening/chat`, {
    method: "POST",
    headers: jsonHeaders2,
    body: JSON.stringify({ prompt: "cold start" }),
  });
  await openEnteredPromise;

  const compactWhileOpening = await fetch(`${baseUrl2}/api/sessions/sess_opening/context/compact`, {
    method: "POST",
    headers: jsonHeaders2,
    body: JSON.stringify({}),
  });
  assert.equal(compactWhileOpening.status, 409, "compact during opening must return 409");

  const pruneWhileOpening = await fetch(`${baseUrl2}/api/sessions/sess_opening/context/prune`, {
    method: "POST",
    headers: jsonHeaders2,
    body: JSON.stringify({ entryId: openMsgId }),
  });
  assert.equal(pruneWhileOpening.status, 409, "prune during opening must return 409");

  releaseOpen();
  const openingChatRes = await openingChatPromise;
  assert.equal(openingChatRes.status, 200);
  await openingChatRes.text();
});
