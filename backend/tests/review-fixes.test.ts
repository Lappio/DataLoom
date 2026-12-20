import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { createBackendServer } from "../src/server.js";
import { createPiLabAgent } from "../src/core/agent-factory.js";
import { WebSessions } from "../src/core/web-sessions.js";
import { McpManager } from "../src/plugins/mcp-manager.js";
import { PluginRegistry } from "../src/plugins/registry.js";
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
    headers: { "Content-Type": "application/json" },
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
    headers: { "Content-Type": "application/json" },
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
