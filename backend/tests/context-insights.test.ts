import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { DataScienceAgentHandle } from "../src/agent.js";
import { createNativeModelRuntime } from "../src/core/model-service.js";
import type { SessionContext } from "../src/core/session-context.js";
import { stateDirectory } from "../src/core/session-context.js";
import { WebSessions } from "../src/core/web-sessions.js";
import { forwardEvent, type PiLabStreamEvent } from "../src/events.js";
import {
  analyzeQuickContext,
  analyzeSessionContext,
  computeLineDiff,
  createContextTelemetryExtension,
  createEmptyCategoryMap,
  estimateTextTokens,
  getInsightsAggregator,
  handleContextRoutes,
  InsightsAggregator,
  isOrphanedWebSession,
  normalizeCompositionToAnchor,
  pruneSessionContextEntry,
  purgeSessionInsightsData,
  readContextLedger,
  sha256Hex,
  type ContextLedgerRecord,
  type ContextRoutesDeps,
} from "../src/plugins/context/index.js";
import { SwarmStore } from "../src/swarm/store.js";
import { upsertCustomModelInModelsJson } from "../src/tui-auth-extension.js";

function makeTempDir(prefix = "pilab-ctx-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeWebRecord(
  pilabHomeDir: string,
  record: {
    sessionId: string;
    nativeId?: string;
    workspaceDir: string;
    title: string;
    updatedAt: string;
    mode?: string;
  },
) {
  const dir = path.join(pilabHomeDir, "state", "web");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${record.sessionId}.json`),
    JSON.stringify({
      sessionId: record.sessionId,
      nativeId: record.nativeId ?? record.sessionId,
      workspaceDir: record.workspaceDir,
      mode: record.mode ?? "full",
      enableSkills: true,
      enableCustomTools: true,
      updatedAt: record.updatedAt,
      title: record.title,
      titleVersion: 1,
    }),
    "utf-8",
  );
}

function makeAssistantMessage(opts: {
  text: string;
  thinking?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  provider?: string;
  model?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  costTotal?: number;
  timestamp?: number;
  durationMs?: number;
}): AssistantMessage {
  const content: AssistantMessage["content"] = [];
  if (opts.thinking) {
    content.push({ type: "thinking", thinking: opts.thinking });
  }
  if (opts.text) {
    content.push({ type: "text", text: opts.text });
  }
  if (opts.toolCall) {
    content.push({
      type: "toolCall",
      id: opts.toolCall.id,
      name: opts.toolCall.name,
      arguments: opts.toolCall.arguments as Record<string, never>,
    });
  }
  const totalTokens = opts.input + opts.output + opts.cacheRead + opts.cacheWrite;
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: opts.provider ?? "anthropic",
    model: opts.model ?? "claude-haiku-4-5",
    usage: {
      input: opts.input,
      output: opts.output,
      cacheRead: opts.cacheRead,
      cacheWrite: opts.cacheWrite,
      ...(opts.reasoning !== undefined ? { reasoning: opts.reasoning } : {}),
      totalTokens,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: opts.costTotal ?? 0.01,
      },
    },
    stopReason: opts.toolCall ? "toolUse" : "stop",
    timestamp: opts.timestamp ?? Date.now(),
    ...(opts.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
  };
}

function makeToolResultMessage(opts: {
  toolCallId: string;
  toolName: string;
  text: string;
  isError?: boolean;
  timestamp?: number;
}): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: opts.toolCallId,
    toolName: opts.toolName,
    content: [{ type: "text", text: opts.text }],
    isError: Boolean(opts.isError),
    timestamp: opts.timestamp ?? Date.now(),
  };
}

test("token estimator handles CJK + Latin/code and normalizes exactly to provider anchor", () => {
  assert.equal(estimateTextTokens(""), 0);
  const cjk = estimateTextTokens("你好世界，请分析这份数据集的分布情况。");
  const eng = estimateTextTokens("Hello world, please analyze this dataset distribution.");
  const json = estimateTextTokens(JSON.stringify({ type: "object", properties: { code: { type: "string" } } }));
  assert.ok(cjk > 5);
  assert.ok(eng > 5);
  assert.ok(json > 10);

  const raw = createEmptyCategoryMap();
  raw.system = { tokens: 500, bytes: 1800, itemCount: 1 };
  raw.tools = { tokens: 350, bytes: 1400, itemCount: 4 };
  raw.injected = { tokens: 150, bytes: 600, itemCount: 1 };
  raw.user = { tokens: 200, bytes: 700, itemCount: 2 };
  raw.assistant = { tokens: 400, bytes: 1500, itemCount: 2 };
  raw.tool_results = { tokens: 900, bytes: 3600, itemCount: 3 };

  const anchored = normalizeCompositionToAnchor(raw, 12345, 200_000);
  assert.equal(anchored.source, "provider_anchored");
  assert.equal(anchored.totalTokens, 12345);
  const sum = anchored.composition.reduce((acc, c) => acc + c.tokens, 0);
  assert.equal(sum, 12345);
  assert.equal(anchored.composition.length, 6);

  const estimated = normalizeCompositionToAnchor(raw, null, 200_000);
  assert.equal(estimated.source, "estimated");
  assert.equal(estimated.totalTokens, 2500);
});

test("computeLineDiff reports added and removed prompt lines accurately", () => {
  const before = [
    "You are PiLab.",
    "Active tools: read, bash",
    "Rule A: keep plots clean.",
    "Rule B: old rule.",
  ].join("\n");
  const after = [
    "You are PiLab.",
    "Active tools: read, bash, execute_python",
    "Rule A: keep plots clean.",
    "Rule C: use random_state=42.",
  ].join("\n");

  const res = computeLineDiff(before, after);
  assert.equal(res.addedLines, 2);
  assert.equal(res.removedLines, 2);
  assert.ok(res.diff.some((l) => l.kind === "removed" && l.text.includes("Rule B")));
  assert.ok(res.diff.some((l) => l.kind === "added" && l.text.includes("Rule C")));
});

test("createContextTelemetryExtension writes deduped prompt snapshots, timings, and emits stream events", () => {
  const tmpHome = makeTempDir();
  try {
    const stateDir = stateDirectory(tmpHome, "sess_tel");
    fs.mkdirSync(stateDir, { recursive: true });

    const fakeCtx = {
      stateDir,
      tracker: {
        snapshot: () => ({ activeSkills: ["eda-skill"] }),
      },
    } as unknown as SessionContext;

    const emitted: PiLabStreamEvent[] = [];
    const handlers = new Map<string, Array<(event: unknown, extCtx: unknown) => unknown>>();
    const mockPi = {
      on(eventName: string, fn: (event: unknown, extCtx: unknown) => unknown) {
        const list = handlers.get(eventName) ?? [];
        list.push(fn);
        handlers.set(eventName, list);
        return () => {};
      },
      getActiveTools: () => ["execute_python", "read"],
      getAllTools: () => [
        {
          name: "execute_python",
          description: "Run Python code in stateful Jupyter kernel",
          parameters: { type: "object", properties: { code: { type: "string" } } },
          exposure: "direct",
        },
        {
          name: "read",
          description: "Read a file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
          exposure: "direct",
        },
      ],
    } as unknown as ExtensionAPI;

    const factory = createContextTelemetryExtension(fakeCtx, (ev) => emitted.push(ev));
    factory(mockPi);

    const mockExtCtx = {
      model: { provider: "anthropic", id: "claude-haiku-4-5", contextWindow: 200_000 },
      getSystemPrompt: () => "System v1",
      getContextUsage: () => ({ tokens: 3200, contextWindow: 200_000, percent: 1.6 }),
    } as unknown as ExtensionContext;

    const fire = (name: string, event: unknown) => {
      for (const fn of handlers.get(name) ?? []) {
        fn(event, mockExtCtx);
      }
    };

    // Prompt v1 twice (should dedupe!) then Prompt v2
    fire("before_agent_start", { type: "before_agent_start", systemPrompt: "System v1\nLine 2" });
    fire("before_agent_start", { type: "before_agent_start", systemPrompt: "System v1\nLine 2" });
    fire("before_agent_start", { type: "before_agent_start", systemPrompt: "System v2\nLine 2\nLine 3" });

    // Message lifecycle with thinking + answer + usage
    const assistantMsg = makeAssistantMessage({
      thinking: "Let me plan the EDA.",
      text: "Here is the dataset summary.",
      input: 1500,
      output: 250,
      cacheRead: 1500,
      cacheWrite: 200,
      reasoning: 80,
      costTotal: 0.012,
      durationMs: 420,
    });
    fire("message_start", { type: "message_start", message: assistantMsg });
    fire("message_update", {
      type: "message_update",
      message: assistantMsg,
      assistantMessageEvent: { type: "thinking_delta", delta: "Let me" },
    });
    fire("message_update", {
      type: "message_update",
      message: assistantMsg,
      assistantMessageEvent: { type: "text_delta", delta: "Here is" },
    });
    fire("message_end", { type: "message_end", message: assistantMsg });

    // Tool execution timing
    fire("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "tc_1",
      toolName: "execute_python",
      args: { code: "print(1)" },
    });
    fire("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "tc_1",
      toolName: "execute_python",
      durationMs: 185,
      isError: false,
      result: { content: [{ type: "text", text: "1\n" }] },
    });

    // Compaction
    fire("session_compact", {
      type: "session_compact",
      reason: "manual",
      fromExtension: false,
      willRetry: false,
      compactionEntry: {
        id: "cmp_1",
        parentId: null,
        type: "compaction",
        timestamp: new Date().toISOString(),
        summary: "Compacted earlier EDA turns.",
        firstKeptEntryId: "e_1",
        tokensBefore: 18_000,
      },
    });

    const ledger = readContextLedger(stateDir);
    const prompts = ledger.filter((r) => r.type === "prompt_snapshot");
    const turns = ledger.filter((r) => r.type === "turn_metrics");
    const tools = ledger.filter((r) => r.type === "tool_timing");
    const compactions = ledger.filter((r) => r.type === "compaction");

    assert.equal(prompts.length, 2);
    assert.equal(turns.length, 1);
    assert.equal(
      turns[0].type === "turn_metrics" && turns[0].messageTimestamp,
      assistantMsg.timestamp,
    );
    assert.equal(tools.length, 1);
    assert.equal(compactions.length, 1);
    assert.equal(tools[0].type === "tool_timing" && tools[0].durationMs, 185);
    assert.ok(emitted.some((e) => e.type === "context_usage" && e.tokens === 3200));
    assert.equal(
      emitted.some((e) => e.type === "compaction_end"),
      false,
      "telemetry extension must not emit duplicate compaction_end (forwardEvent is authoritative)",
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("historical JSONL analysis: 6-category provider-anchored normalization, prompt diff, Fleet, and prune persistence", async () => {
  const tmpHome = makeTempDir();
  const workspaceDir = makeTempDir("pilab-ws-");
  try {
    const sessionId = "sess_hist_1";
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
    sm.appendModelChange("anthropic", "claude-haiku-4-5");
    const userId = sm.appendMessage({
      role: "user",
      content: "请加载 train.csv 并做探索性数据分析。",
      timestamp: Date.parse("2026-12-20T08:00:00Z"),
    });
    sm.appendMessage(
      makeAssistantMessage({
        thinking: "First inspect the schema and missing values.",
        text: "Running Python to inspect train.csv.",
        toolCall: { id: "call_py_1", name: "execute_python", arguments: { code: "df.info()" } },
        input: 1200,
        output: 250,
        cacheRead: 800,
        cacheWrite: 200,
        reasoning: 90,
        costTotal: 0.015,
        timestamp: Date.parse("2026-12-20T08:00:02Z"),
        durationMs: 600,
      }),
    );
    const largeToolOutput = "col_a,col_b,col_c\n" + "1.2345,6.7890,abcdef\n".repeat(120);
    const toolResultId = sm.appendMessage(
      makeToolResultMessage({
        toolCallId: "call_py_1",
        toolName: "execute_python",
        text: largeToolOutput,
        timestamp: Date.parse("2026-12-20T08:00:03Z"),
      }),
    );
    sm.appendCustomMessageEntry("skill.injected", "Always split train/val before scaling.", true);
    sm.appendMessage(
      makeAssistantMessage({
        thinking: "Dataset has 3 numeric columns and no missing values.",
        text: "The dataset contains 120 rows and 3 columns.",
        input: 2000,
        output: 320,
        cacheRead: 1500,
        cacheWrite: 500,
        reasoning: 120,
        costTotal: 0.025,
        timestamp: Date.parse("2026-12-20T08:00:05Z"),
        durationMs: 800,
      }),
    );

    // Persist two system prompt versions + tool timing in context_ledger.jsonl
    const sDir = stateDirectory(tmpHome, sessionId);
    fs.mkdirSync(sDir, { recursive: true });
    const promptV1 = "You are PiLab.\nActive tools: execute_python\n<available_skills>eda</available_skills>";
    const promptV2 =
      "You are PiLab.\nActive tools: execute_python, register_artifact\nAlways fix random_state=42.\n<available_skills>eda</available_skills>";
    const ledgerRecords: ContextLedgerRecord[] = [
      {
        type: "prompt_snapshot",
        ts: "2026-12-20T08:00:00Z",
        hash: sha256Hex(promptV1),
        systemPrompt: promptV1,
        bytes: Buffer.byteLength(promptV1, "utf8"),
        estimatedTokens: estimateTextTokens(promptV1),
        activeTools: ["execute_python"],
        activeSkills: ["eda"],
        toolSchemas: [
          {
            name: "execute_python",
            description: "Execute python code",
            bytes: 120,
            estimatedTokens: 45,
            parametersJson: '{"type":"object"}',
          },
        ],
      },
      {
        type: "prompt_snapshot",
        ts: "2026-12-20T08:00:04Z",
        hash: sha256Hex(promptV2),
        systemPrompt: promptV2,
        bytes: Buffer.byteLength(promptV2, "utf8"),
        estimatedTokens: estimateTextTokens(promptV2),
        activeTools: ["execute_python", "register_artifact"],
        activeSkills: ["eda"],
        toolSchemas: [
          {
            name: "execute_python",
            description: "Execute python code",
            bytes: 120,
            estimatedTokens: 45,
            parametersJson: '{"type":"object"}',
          },
          {
            name: "register_artifact",
            description: "Register output artifact",
            bytes: 96,
            estimatedTokens: 36,
            parametersJson: '{"type":"object"}',
          },
        ],
      },
      {
        type: "tool_timing",
        ts: "2026-12-20T08:00:03Z",
        toolCallId: "call_py_1",
        toolName: "execute_python",
        durationMs: 310,
        resultBytes: Buffer.byteLength(largeToolOutput, "utf8"),
        resultTokens: estimateTextTokens(largeToolOutput),
        isError: false,
      },
    ];
    fs.writeFileSync(
      path.join(sDir, "context_ledger.jsonl"),
      ledgerRecords.map((r) => JSON.stringify(r)).join("\n") + "\n",
      "utf-8",
    );

    // Persist a Swarm snapshot for Fleet view
    const swarmStore = new SwarmStore(tmpHome, sessionId);
    swarmStore.saveMetadata({
      swarmId: "swarm_1",
      sessionId,
      active: true,
      title: "Kaggle Tabular Analysis",
      goal: "Build EDA + baseline",
      workGroups: [],
      members: [
        {
          name: "coordinator",
          role: "coordinator",
          state: "waiting",
          parentName: null,
          workspaceMode: "inherit",
          workspaceDir,
          outputSubdir: "",
          kernelId: sessionId,
          model: { provider: "anthropic", model: "claude-haiku-4-5" },
          lastReadSeq: 1,
          createdAt: "2026-12-20T08:00:00Z",
          updatedAt: "2026-12-20T08:00:05Z",
          stats: { turns: 2, toolCalls: 1, tokens: 6000, costUsd: 0.04 },
        },
        {
          name: "eda",
          role: "worker",
          state: "waiting",
          parentName: "coordinator",
          workspaceMode: "inherit",
          workspaceDir,
          outputSubdir: "workers/eda",
          kernelId: `${sessionId}__eda`,
          model: { provider: "anthropic", model: "claude-haiku-4-5" },
          lastReadSeq: 1,
          createdAt: "2026-12-20T08:00:01Z",
          updatedAt: "2026-12-20T08:00:04Z",
          stats: { turns: 1, toolCalls: 2, tokens: 1800, costUsd: 0.01 },
        },
      ],
      nextSeq: 2,
      updatedAt: "2026-12-20T08:00:05Z",
    });
    swarmStore.appendBoardMessage({
      seq: 1,
      id: "msg_1",
      from: "coordinator",
      mentions: ["eda"],
      content: "@eda Profile train.csv and report missing values.",
      kind: "brief",
      createdAt: "2026-12-20T08:00:01Z",
    });

    writeWebRecord(tmpHome, {
      sessionId,
      workspaceDir,
      title: "分析 train.csv",
      updatedAt: "2026-12-20T08:00:05Z",
    });
    const history = new WebSessions(tmpHome);

    // Analyze historical session
    const modelCatalog = await createNativeModelRuntime(path.join(tmpHome, "agent"));
    const snap = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
      modelCatalog,
    });

    assert.equal(snap.sessionId, sessionId);
    assert.equal(snap.model.provider, "anthropic");
    assert.equal(snap.model.modelId, "claude-haiku-4-5");
    assert.equal(snap.model.contextWindow, 200_000);

    // Provider-anchored normalization: last assistant usage prompt anchor = 2000 + 1500 + 500 = 4000
    assert.equal(snap.occupancy.source, "provider_anchored");
    assert.equal(snap.occupancy.tokens, 4000);
    assert.equal(snap.occupancy.percent, 2);
    assert.equal(
      snap.composition.reduce((sum, item) => sum + item.tokens, 0),
      4000,
    );
    // All 6 categories present and non-zero!
    for (const cat of ["system", "tools", "injected", "user", "assistant", "tool_results"]) {
      const found = snap.composition.find((c) => c.category === cat);
      assert.ok(found && found.tokens > 0, `Expected category ${cat} to have positive tokens`);
    }

    // Prompt version diff
    assert.equal(snap.systemPrompt.versions.length, 2);
    assert.ok(snap.systemPrompt.versions[1].addedLines >= 2);
    assert.ok(snap.systemPrompt.versions[1].removedLines >= 1);
    assert.ok(snap.systemPrompt.versions[1].diff.some((d) => d.kind === "added"));

    // Strips & Top Tools
    assert.deepEqual(
      snap.tokenStrip.segments.map((s) => s.key),
      ["reasoning", "answers", "tool_calls"],
    );
    assert.deepEqual(
      snap.timingStrip.segments.map((s) => s.key),
      ["reasoning", "answers", "tool_calls"],
    );
    assert.ok(snap.tokenStrip.total > 0);
    assert.ok(snap.timingStrip.total > 0);

    const pyTool = snap.topTools.find((t) => t.name === "execute_python");
    assert.ok(pyTool);
    assert.equal(pyTool.callCount, 1);
    assert.equal(pyTool.avgDurationMs, 310);
    assert.ok(pyTool.resultTokens > 100);

    // Turns & Events
    assert.equal(snap.turns.length, 2);
    assert.ok(snap.events.some((e) => e.type === "model_switch"));
    assert.ok(snap.events.some((e) => e.type === "injection"));

    // Fleet
    assert.equal(snap.fleet.active, true);
    assert.equal(snap.fleet.members.length, 2);
    assert.equal(snap.fleet.communications.length, 1);

    // Quick snapshot
    const quick = analyzeQuickContext({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
    });
    assert.equal(quick.occupancy.tokens, 4000);
    assert.equal(quick.recentTurns.length, 2);

    // Prune the large toolResult entry and verify persistence across reload
    const beforeBrowserTool = snap.browserItems.find((b) => b.entryId === toolResultId);
    assert.ok(beforeBrowserTool && beforeBrowserTool.prunable && !beforeBrowserTool.isPruned);
    const tokensBeforePrune = beforeBrowserTool.estimatedTokens;
    assert.ok(tokensBeforePrune > 100);

    const pruneRes = pruneSessionContextEntry({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
      entryId: toolResultId,
      replacementText: null,
    });
    assert.equal(pruneRes.pruned, true);
    assert.equal(pruneRes.entryId, toolResultId);
    assert.ok(pruneRes.editEntryId);

    // Re-analyze fresh from disk to confirm ContextEditEntry persisted in JSONL!
    const afterReload = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
    });
    const prunedItem = afterReload.browserItems.find((b) => b.entryId === toolResultId);
    assert.ok(prunedItem);
    assert.equal(prunedItem.isPruned, true);
    assert.equal(prunedItem.prunable, false);
    assert.equal(prunedItem.estimatedTokens, 0);
    assert.equal(afterReload.totals.pruneCount, 1);
    assert.ok(afterReload.events.some((e) => e.type === "prune" && e.targetId === toolResultId));
    assert.ok(afterReload.occupancy.tokens < snap.occupancy.tokens);

    // Also verify content replacement prune on user message
    const editRes = pruneSessionContextEntry({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
      entryId: userId,
      replacementText: "Shortened prompt",
    });
    assert.equal(editRes.pruned, true);
    const editedItem = editRes.snapshot.browserItems.find((b) => b.entryId === userId);
    assert.ok(editedItem);
    assert.equal(editedItem.fullContent, "Shortened prompt");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("InsightsAggregator builds 90-day heatmap, daily trend, KPIs, and filters by selectedDate", () => {
  const tmpHome = makeTempDir();
  const wsA = makeTempDir("pilab-ws-a-");
  const wsB = makeTempDir("pilab-ws-b-");
  try {
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    // Session 1 on 2026-12-18
    const sm1 = SessionManager.create(wsA, sessionsDir, { id: "sess_day1" });
    sm1.appendMessage({
      role: "user",
      content: "Day 1 prompt",
      timestamp: Date.parse("2026-12-18T10:00:00Z"),
    });
    sm1.appendMessage(
      makeAssistantMessage({
        text: "Day 1 answer",
        input: 1000,
        output: 200,
        cacheRead: 500,
        cacheWrite: 100,
        costTotal: 0.02,
        timestamp: Date.parse("2026-12-18T10:01:00Z"),
      }),
    );
    // Patch entry timestamps in JSONL so SessionManager reflects exact historical dates
    const file1 = sm1.getSessionFile()!;
    fs.writeFileSync(
      file1,
      fs
        .readFileSync(file1, "utf-8")
        .replace(/"timestamp":"\d{4}-\d{2}-\d{2}T[^"]+"/g, '"timestamp":"2026-12-18T10:01:00.000Z"'),
      "utf-8",
    );
    writeWebRecord(tmpHome, {
      sessionId: "sess_day1",
      workspaceDir: wsA,
      title: "Day 1 Session",
      updatedAt: "2026-12-18T10:01:00.000Z",
    });

    // Session 2 on 2026-12-20 with higher tokens & compaction
    const sm2 = SessionManager.create(wsB, sessionsDir, { id: "sess_day2" });
    const u2 = sm2.appendMessage({
      role: "user",
      content: "Day 2 deep modeling",
      timestamp: Date.parse("2026-12-20T09:00:00Z"),
    });
    sm2.appendCompaction("Earlier EDA compacted", u2, 12_000);
    sm2.appendMessage(
      makeAssistantMessage({
        text: "Day 2 answer",
        input: 4000,
        output: 800,
        cacheRead: 3000,
        cacheWrite: 200,
        costTotal: 0.08,
        timestamp: Date.parse("2026-12-20T09:05:00Z"),
      }),
    );
    const file2 = sm2.getSessionFile()!;
    fs.writeFileSync(
      file2,
      fs
        .readFileSync(file2, "utf-8")
        .replace(/"timestamp":"\d{4}-\d{2}-\d{2}T[^"]+"/g, '"timestamp":"2026-12-20T09:05:00.000Z"'),
      "utf-8",
    );
    writeWebRecord(tmpHome, {
      sessionId: "sess_day2",
      workspaceDir: wsB,
      title: "Day 2 Session",
      updatedAt: "2026-12-20T09:05:00.000Z",
    });

    const history = new WebSessions(tmpHome);
    const aggregator = new InsightsAggregator();
    const now = new Date("2026-12-20T12:00:00Z");

    const all = aggregator.buildDashboard({
      pilabHomeDir: tmpHome,
      history,
      days: 30,
      now,
    });

    assert.equal(all.rangeDays, 30);
    assert.equal(all.selectedDate, null);
    assert.equal(all.heatmap.length, 90);
    assert.equal(all.dailyTrend.length, 30);
    assert.equal(all.kpis.totalSessions, 2);
    assert.equal(all.kpis.activeSessionsInRange, 2);
    assert.equal(all.kpis.totalTokens, 1800 + 8000);
    assert.equal(all.sessions.length, 2);
    assert.equal(all.sessions[0].sessionId, "sess_day2");
    assert.equal(all.sessions[0].compactionCount, 1);

    const cell18 = all.heatmap.find((c) => c.date === "2026-12-18");
    const cell20 = all.heatmap.find((c) => c.date === "2026-12-20");
    const cell19 = all.heatmap.find((c) => c.date === "2026-12-19");
    assert.ok(cell18 && cell18.level >= 1 && cell18.sessions === 1);
    assert.ok(cell20 && cell20.level === 4 && cell20.sessions === 1);
    assert.ok(cell19 && cell19.level === 0 && cell19.sessions === 0);

    // Filter by selectedDate
    const day1Only = aggregator.buildDashboard({
      pilabHomeDir: tmpHome,
      history,
      days: 90,
      date: "2026-12-18",
      now,
    });
    assert.equal(day1Only.selectedDate, "2026-12-18");
    assert.equal(day1Only.kpis.totalSessions, 2);
    assert.equal(day1Only.kpis.activeSessionsInRange, 1);
    assert.equal(day1Only.kpis.totalTokens, 1800);
    assert.equal(day1Only.sessions.length, 1);
    assert.equal(day1Only.sessions[0].sessionId, "sess_day1");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  }
});

test("handleContextRoutes serves insights, session context, quick, prune, and compact endpoints", async () => {
  const tmpHome = makeTempDir();
  const workspaceDir = makeTempDir("pilab-route-ws-");
  const sessionId = "sess_http_1";
  const sessionsDir = path.join(tmpHome, "agent", "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });

  const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
  const userEntryId = sm.appendMessage({
    role: "user",
    content: "Analyze sales trends.",
    timestamp: Date.now(),
  });
  sm.appendMessage(
    makeAssistantMessage({
      text: "Sales grew 15% QoQ.",
      input: 900,
      output: 120,
      cacheRead: 300,
      cacheWrite: 50,
    }),
  );

  writeWebRecord(tmpHome, {
    sessionId,
    workspaceDir,
    title: "Sales Trends",
    updatedAt: new Date().toISOString(),
  });
  const history = new WebSessions(tmpHome);

  let live = true;
  const mockLiveHandle = {
    sessionId,
    sessionWorkspace: workspaceDir,
    metricsDir: stateDirectory(tmpHome, sessionId),
    session: {
      sessionManager: sm,
      model: { provider: "anthropic", id: "claude-haiku-4-5", contextWindow: 200_000 },
      systemPrompt: "You are PiLab.",
      getActiveToolNames: () => [],
      getAllTools: () => [],
      getContextUsage: () => ({ tokens: 1250, contextWindow: 200_000, percent: 0.63 }),
      refreshContext: () => {},
      compact: async (customInstructions?: string) => {
        const summary = customInstructions
          ? `Compacted with focus: ${customInstructions}`
          : "Compacted conversation.";
        sm.appendCompaction(summary, userEntryId, 1250);
        return {
          summary,
          firstKeptEntryId: userEntryId,
          tokensBefore: 1250,
          estimatedTokensAfter: 180,
        };
      },
    },
  } as unknown as DataScienceAgentHandle;

  const deps: ContextRoutesDeps = {
    pilabHomeDir: tmpHome,
    history,
    getActiveSessionHandle: (id) => (live && id === sessionId ? mockLiveHandle : null),
    getOrCreateSessionHandle: async () => mockLiveHandle,
    resolveSessionDirs: () => ({
      sessionWorkspace: workspaceDir,
      metricsDir: stateDirectory(tmpHome, sessionId),
    }),
    sendJson(res, statusCode, data) {
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    },
    async readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      return (raw ? JSON.parse(raw) : {}) as T;
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleContextRoutes(req, res, url, deps);
    if (!handled) {
      res.writeHead(404);
      res.end("not found");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  try {
    const insightsRes = await fetch(`${baseUrl}/api/context/insights?days=30`);
    assert.equal(insightsRes.status, 200);
    const insights = (await insightsRes.json()) as { kpis: { totalSessions: number } };
    assert.equal(insights.kpis.totalSessions, 1);

    const fullRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/context`);
    assert.equal(fullRes.status, 200);
    const full = (await fullRes.json()) as { occupancy: { tokens: number }; sessionId: string };
    assert.equal(full.sessionId, sessionId);
    assert.equal(full.occupancy.tokens, 1250);

    const quickRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/quick`);
    assert.equal(quickRes.status, 200);
    const quick = (await quickRes.json()) as { recentTurns: unknown[] };
    assert.equal(quick.recentTurns.length, 1);

    // Prune validation error (400)
    const badPrune = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(badPrune.status, 400);

    // Valid prune (200)
    const okPrune = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId: userEntryId, replacementText: null }),
    });
    assert.equal(okPrune.status, 200);
    const pruneJson = (await okPrune.json()) as { pruned: boolean; entryId: string };
    assert.equal(pruneJson.pruned, true);
    assert.equal(pruneJson.entryId, userEntryId);

    // Compact (200)
    const compactRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customInstructions: "Keep KPI figures" }),
    });
    assert.equal(compactRes.status, 200);
    const compactJson = (await compactRes.json()) as {
      compacted: boolean;
      tokensBefore: number;
      tokensAfter: number;
      summary: string;
    };
    assert.equal(compactJson.compacted, true);
    assert.equal(compactJson.tokensBefore, 1250);
    assert.equal(compactJson.tokensAfter, 180);
    assert.ok(compactJson.summary.includes("Keep KPI figures"));

    // The last recorded request used Anthropic, but the restored session selects a custom model.
    live = false;
    fs.mkdirSync(stateDirectory(tmpHome, sessionId), { recursive: true });
    fs.appendFileSync(path.join(stateDirectory(tmpHome, sessionId), "context_ledger.jsonl"), JSON.stringify({
      type: "turn_metrics",
      ts: new Date().toISOString(),
      provider: "anthropic",
      model: "claude-haiku-4-5",
      contextWindow: 200_000,
    }) + "\n");
    const modelsPath = path.join(tmpHome, "agent", "models.json");
    const customModel = { providerId: "local-gateway", modelId: "local-chat", baseUrl: "http://localhost:9000/v1" };
    upsertCustomModelInModelsJson(modelsPath, { ...customModel, contextWindow: 32_768 });
    upsertCustomModelInModelsJson(modelsPath, customModel);
    sm.appendModelChange(customModel.providerId, customModel.modelId);
    const restored = await (await fetch(`${baseUrl}/api/sessions/${sessionId}/context/quick`)).json();
    assert.equal(restored.model.modelId, customModel.modelId);
    assert.equal(restored.occupancy.contextWindow, 32_768);
    assert.equal(restored.recentTurns[0].contextWindow, 200_000);

    const dashboard = await (await fetch(`${baseUrl}/api/context/insights`)).json();
    assert.equal(dashboard.sessions[0].contextWindow, 32_768);
    assert.equal(dashboard.sessions[0].occupancyPercent, restored.occupancy.percent);

    sm.appendModelChange("openai", "gpt-5.4");
    const builtIn = await (await fetch(`${baseUrl}/api/sessions/${sessionId}/context/quick`)).json();
    assert.equal(builtIn.occupancy.contextWindow, 272_000);

    sm.appendModelChange("unconfigured", "gpt-5-unknown");
    const unknown = await (await fetch(`${baseUrl}/api/sessions/${sessionId}/context/quick`)).json();
    assert.equal(unknown.occupancy.contextWindow, 0);
    assert.equal(unknown.occupancy.percent, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("archived run totals never stand in for active context usage", (t) => {
  const pilabHomeDir = makeTempDir();
  t.after(() => fs.rmSync(pilabHomeDir, { recursive: true, force: true }));
  const now = new Date();
  for (const [sessionId, contextUsage] of [
    ["without-snapshot", undefined],
    ["with-snapshot", { tokens: 8_192, contextWindow: 32_768, percent: 25 }],
  ] as const) {
    const runDir = path.join(pilabHomeDir, "metrics", sessionId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, "run_metrics.json"), JSON.stringify({
      sessionId,
      model: "local/local-chat",
      startedAt: now.toISOString(),
      tokens: { input: 300_000, output: 1_000, cacheRead: 50_000, cacheWrite: 0 },
      contextUsage,
    }));
  }
  const dashboard = new InsightsAggregator().buildDashboard({
    pilabHomeDir,
    history: new WebSessions(pilabHomeDir),
    now,
  });
  const prior = dashboard.sessions.find((card) => card.sessionId === "without-snapshot");
  const current = dashboard.sessions.find((card) => card.sessionId === "with-snapshot");
  assert.equal(prior?.totalTokens, 351_000);
  assert.equal(prior?.occupancyTokens, null);
  assert.equal(prior?.occupancyPercent, null);
  assert.equal(current?.contextWindow, 32_768);
  assert.equal(current?.occupancyPercent, 25);
  assert.equal(dashboard.kpis.avgOccupancyPercent, 25);
});

test("legacy OpenCode Go DeepSeek windows are corrected for sessions, turns and archived runs", async (t) => {
  const pilabHomeDir = makeTempDir();
  t.after(() => fs.rmSync(pilabHomeDir, { recursive: true, force: true }));
  const workspaceDir = path.join(pilabHomeDir, "workspace");
  const agentDir = path.join(pilabHomeDir, "agent");
  const sessionsDir = path.join(agentDir, "sessions");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });
  const modelCatalog = await createNativeModelRuntime(agentDir);
  const now = new Date();
  const sessionId = "legacy-web";
  const provider = "opencode-go";
  const model = "deepseek-v4.1-flash";
  const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
  sm.appendMessage({ role: "user", content: "Analyze the data", timestamp: now.getTime() });
  const entryId = sm.appendMessage(makeAssistantMessage({
    provider, model, text: "Analysis complete", input: 306_000, output: 100, cacheRead: 0, cacheWrite: 0,
  }));
  const stateDir = stateDirectory(pilabHomeDir, sessionId);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "context_ledger.jsonl"), JSON.stringify({
    type: "turn_metrics",
    ts: now.toISOString(),
    entryId,
    provider,
    model,
    contextWindow: 128_000,
  }) + "\n");
  writeWebRecord(pilabHomeDir, { sessionId, workspaceDir, title: "Legacy web", updatedAt: now.toISOString() });
  const archivedSessionId = "legacy-archive";
  const runDir = path.join(pilabHomeDir, "metrics", archivedSessionId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "run_metrics.json"), JSON.stringify({
    sessionId: archivedSessionId,
    model: `${provider}/${model}`,
    startedAt: now.toISOString(),
    contextUsage: { tokens: 306_000, contextWindow: 128_000, percent: 239.06 },
  }));
  const history = new WebSessions(pilabHomeDir);
  const quick = analyzeQuickContext({ pilabHomeDir, sessionId, workspaceDir, history, modelCatalog });
  assert.equal(quick.occupancy.contextWindow, 1_000_000);
  assert.equal(quick.occupancy.percent, 30.6);
  assert.equal(quick.recentTurns[0]?.contextWindow, 1_000_000);
  assert.equal(quick.recentTurns[0]?.occupancyPercent, 30.6);
  const dashboard = new InsightsAggregator().buildDashboard({ pilabHomeDir, history, modelCatalog, now });
  assert.equal(dashboard.sessions.length, 2);
  for (const card of dashboard.sessions) {
    assert.equal(card.contextWindow, 1_000_000);
    assert.equal(card.occupancyPercent, 30.6);
  }
});

test("forwardEvent forwards compaction_end cleanly", () => {
  const events: PiLabStreamEvent[] = [];
  forwardEvent(
    {
      type: "compaction_end",
      reason: "threshold",
      aborted: false,
      willRetry: false,
      result: {
        summary: "Condensed history",
        firstKeptEntryId: "e_10",
        tokensBefore: 95_000,
        estimatedTokensAfter: 12_000,
      },
    },
    (ev) => events.push(ev),
  );
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    type: "compaction_end",
    reason: "threshold",
    tokensBefore: 95_000,
    tokensAfter: 12_000,
    summary: "Condensed history",
  });
});

test("H-3 & H-4: compact rejects non-existent session (404), maps SessionClosingError (409), and prune uses exclusive lock", async () => {
  const tmpHome = makeTempDir("pilab-h3-h4-");
  const workspaceDir = makeTempDir("pilab-h3-h4-ws-");
  const sessionId = "sess_lock_1";
  const sessionsDir = path.join(tmpHome, "agent", "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });

  const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
  const userEntryId = sm.appendMessage({
    role: "user",
    content: "Prune target prompt.",
    timestamp: Date.now(),
  });
  sm.appendMessage(
    makeAssistantMessage({
      text: "Reply text.",
      input: 400,
      output: 80,
      cacheRead: 100,
      cacheWrite: 0,
    }),
  );
  writeWebRecord(tmpHome, {
    sessionId,
    workspaceDir,
    title: "Lock test",
    updatedAt: new Date().toISOString(),
  });
  const history = new WebSessions(tmpHome);

  let getOrCreateCalls = 0;
  let lockCalls: string[] = [];
  let lockError: Error | null = null;

  const deps: ContextRoutesDeps = {
    pilabHomeDir: tmpHome,
    history,
    getActiveSessionHandle: () => null,
    getOrCreateSessionHandle: async () => {
      getOrCreateCalls++;
      throw new Error("should not be called for non-existent session");
    },
    withSessionExclusiveLock: async (id, fn) => {
      lockCalls.push(id);
      if (lockError) throw lockError;
      return await fn();
    },
    resolveSessionDirs: () => ({
      sessionWorkspace: workspaceDir,
      metricsDir: stateDirectory(tmpHome, sessionId),
    }),
    sendJson(res, statusCode, data) {
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    },
    async readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      return (raw ? JSON.parse(raw) : {}) as T;
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleContextRoutes(req, res, url, deps);
    if (!handled) {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  try {
    // H-3: compact on non-existent session returns 404 without calling getOrCreateSessionHandle
    const missingRes = await fetch(`${baseUrl}/api/sessions/does_not_exist/context/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingRes.status, 404);
    assert.equal(getOrCreateCalls, 0);
    assert.deepEqual(lockCalls, ["does_not_exist"]);

    // H-3: SessionClosingError maps to 409
    class SessionClosingError extends Error {
      constructor(msg: string) {
        super(msg);
        this.name = "SessionClosingError";
      }
    }
    lockError = new SessionClosingError(`Session "${sessionId}" is closing.`);
    const closingCompact = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(closingCompact.status, 409);

    // H-4: prune executes inside withSessionExclusiveLock and maps lock rejection to 409
    const closingPrune = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId: userEntryId, replacementText: null }),
    });
    assert.equal(closingPrune.status, 409);

    const busyErr = new Error("Session busy") as Error & { code?: string };
    busyErr.code = "SESSION_BUSY";
    lockError = busyErr;
    const busyPrune = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId: userEntryId, replacementText: null }),
    });
    assert.equal(busyPrune.status, 409);

    // H-4: when lock succeeds, prune acquires exclusive lock and persists edit
    lockError = null;
    lockCalls = [];
    const okPrune = await fetch(`${baseUrl}/api/sessions/${sessionId}/context/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId: userEntryId, replacementText: null }),
    });
    assert.equal(okPrune.status, 200);
    assert.deepEqual(lockCalls, [sessionId]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("H-5: post-compaction tokensAfter includes kept projection messages, system prompt, and tools without duplicate compaction_end", () => {
  const tmpHome = makeTempDir("pilab-h5-");
  const workspaceDir = makeTempDir("pilab-h5-ws-");
  try {
    const sessionId = "sess_h5_compact";
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const stateDir = stateDirectory(tmpHome, sessionId);
    fs.mkdirSync(stateDir, { recursive: true });

    const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
    sm.appendMessage({
      role: "user",
      content: "Old turn to drop.",
      timestamp: Date.parse("2026-12-20T09:00:00Z"),
    });
    sm.appendMessage(
      makeAssistantMessage({
        text: "Old answer to drop.",
        input: 5000,
        output: 300,
        cacheRead: 0,
        cacheWrite: 0,
        timestamp: Date.parse("2026-12-20T09:00:05Z"),
      }),
    );
    const largeKeptPayload = "Kept recent analysis output line.\n".repeat(250);
    const firstKeptId = sm.appendMessage({
      role: "user",
      content: largeKeptPayload,
      timestamp: Date.parse("2026-12-20T09:01:00Z"),
    });
    sm.appendMessage(
      makeAssistantMessage({
        text: "Kept recent model response.\n".repeat(120),
        input: 18_000,
        output: 600,
        cacheRead: 0,
        cacheWrite: 0,
        timestamp: Date.parse("2026-12-20T09:01:10Z"),
      }),
    );

    const shortSummary = "Short summary.";
    const compactionId = sm.appendCompaction(shortSummary, firstKeptId, 18_000);
    const compEntry = sm.getEntry(compactionId)!;

    // 1. Analyzer fallback (no ledger record yet) must count kept entries + summary, NOT summary alone
    const summaryOnlyTokens = estimateTextTokens(shortSummary);
    const snapWithoutLedger = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
    });
    const compEventNoLedger = snapWithoutLedger.events.find((e) => e.type === "compaction");
    assert.ok(compEventNoLedger);
    assert.ok(
      (compEventNoLedger.tokensAfter ?? 0) > summaryOnlyTokens * 20,
      `Expected fallback tokensAfter (${compEventNoLedger.tokensAfter}) to include kept messages (> ${summaryOnlyTokens * 20})`,
    );

    // 2. Telemetry extension with real Pi behavior (getContextUsage() returns { tokens: null })
    const fakeCtx = {
      stateDir,
      tracker: { snapshot: () => ({ activeSkills: [] }) },
    } as unknown as SessionContext;
    const emitted: PiLabStreamEvent[] = [];
    const handlers = new Map<string, Array<(event: unknown, extCtx: unknown) => unknown>>();
    const mockPi = {
      on(name: string, fn: (event: unknown, extCtx: unknown) => unknown) {
        const list = handlers.get(name) ?? [];
        list.push(fn);
        handlers.set(name, list);
        return () => {};
      },
      getActiveTools: () => ["execute_python"],
      getAllTools: () => [
        {
          name: "execute_python",
          description: "Execute python code in kernel",
          parameters: { type: "object", properties: { code: { type: "string" } } },
        },
      ],
    } as unknown as ExtensionAPI;

    createContextTelemetryExtension(fakeCtx, (ev) => emitted.push(ev))(mockPi);

    const mockExtCtx = {
      sessionManager: sm,
      model: { provider: "anthropic", id: "claude-haiku-4-5", contextWindow: 200_000 },
      getSystemPrompt: () => "System instructions. ".repeat(80),
      // Real Pi post-compaction behavior: tokens is null until next assistant turn
      getContextUsage: () => ({ tokens: null, contextWindow: 200_000, percent: null }),
    } as unknown as ExtensionContext;

    for (const fn of handlers.get("session_compact") ?? []) {
      fn(
        {
          type: "session_compact",
          reason: "manual",
          fromExtension: false,
          willRetry: false,
          compactionEntry: compEntry,
        },
        mockExtCtx,
      );
    }

    assert.equal(
      emitted.filter((e) => e.type === "compaction_end").length,
      0,
      "session_compact must not emit duplicate compaction_end",
    );
    const usageEv = emitted.find((e) => e.type === "context_usage");
    assert.ok(usageEv && usageEv.type === "context_usage");
    assert.ok(
      typeof usageEv.tokens === "number" && usageEv.tokens > summaryOnlyTokens * 20,
      `Expected context_usage.tokens (${usageEv.tokens}) to include kept messages + prompt + tools`,
    );

    const ledger = readContextLedger(stateDir);
    const ledgerComp = ledger.find((r) => r.type === "compaction");
    assert.ok(ledgerComp && ledgerComp.type === "compaction");
    assert.equal(ledgerComp.tokensAfter, usageEv.tokens);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("H-6: turn_metrics matches by entryId/messageTimestamp/timestamp without misaligning legacy-resumed or branched sessions", () => {
  const tmpHome = makeTempDir("pilab-h6-");
  const workspaceDir = makeTempDir("pilab-h6-ws-");
  try {
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    // Case A: Legacy session with 2 pre-0.4.0 turns resumed in 0.4.0 for Turn 3
    const legacyId = "sess_h6_legacy";
    const smLegacy = SessionManager.create(workspaceDir, sessionsDir, { id: legacyId });
    const t1Ts = Date.parse("2026-11-01T10:00:00.000Z");
    const t2Ts = Date.parse("2026-11-01T10:05:00.000Z");
    const t3Ts = Date.parse("2026-12-20T12:00:00.000Z");
    smLegacy.appendMessage({ role: "user", content: "Legacy Q1", timestamp: t1Ts - 1000 });
    const a1Id = smLegacy.appendMessage(
      makeAssistantMessage({ text: "Legacy A1", input: 100, output: 20, cacheRead: 0, cacheWrite: 0, timestamp: t1Ts }),
    );
    smLegacy.appendMessage({ role: "user", content: "Legacy Q2", timestamp: t2Ts - 1000 });
    const a2Id = smLegacy.appendMessage(
      makeAssistantMessage({ text: "Legacy A2", input: 200, output: 30, cacheRead: 0, cacheWrite: 0, timestamp: t2Ts }),
    );
    smLegacy.appendMessage({ role: "user", content: "New Q3", timestamp: t3Ts - 1000 });
    const a3Id = smLegacy.appendMessage(
      makeAssistantMessage({ text: "New A3", input: 300, output: 40, cacheRead: 0, cacheWrite: 0, timestamp: t3Ts }),
    );

    // Patch entry timestamps on disk to reflect true historical dates
    const legacyFile = smLegacy.getSessionFile()!;
    const patchedLines = fs
      .readFileSync(legacyFile, "utf-8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj.id === a1Id) obj.timestamp = new Date(t1Ts).toISOString();
        if (obj.id === a2Id) obj.timestamp = new Date(t2Ts).toISOString();
        if (obj.id === a3Id) obj.timestamp = new Date(t3Ts).toISOString();
        return JSON.stringify(obj);
      });
    fs.writeFileSync(legacyFile, patchedLines.join("\n") + "\n", "utf-8");

    // Ledger only has 1 record (for Turn 3)
    const legacyStateDir = stateDirectory(tmpHome, legacyId);
    fs.mkdirSync(legacyStateDir, { recursive: true });
    const turn3Record: ContextLedgerRecord = {
      type: "turn_metrics",
      ts: new Date(t3Ts + 100).toISOString(),
      messageTimestamp: t3Ts,
      reasoningMs: 777,
      answerMs: 333,
      totalMs: 1110,
      inputTokens: 300,
      outputTokens: 40,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 15,
      totalTokens: 340,
      costUsd: 0.01,
    };
    fs.writeFileSync(
      path.join(legacyStateDir, "context_ledger.jsonl"),
      JSON.stringify(turn3Record) + "\n",
      "utf-8",
    );

    const legacySnap = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId: legacyId,
      workspaceDir,
    });
    assert.equal(legacySnap.turns.length, 3);
    assert.equal(legacySnap.turns[0].reasoningMs, 0, "Turn 1 must NOT steal Turn 3 ledger timing");
    assert.equal(legacySnap.turns[1].reasoningMs, 0, "Turn 2 must NOT steal Turn 3 ledger timing");
    assert.equal(legacySnap.turns[2].reasoningMs, 777, "Turn 3 must match its own ledger timing");
    assert.equal(legacySnap.turns[2].answerMs, 333);

    // Case B: Branched session with abandoned branch records in ledger
    const branchId = "sess_h6_branch";
    const smBranch = SessionManager.create(workspaceDir, sessionsDir, { id: branchId });
    const b1Ts = Date.parse("2026-12-20T13:00:00.000Z");
    const abandonedTs = Date.parse("2026-12-20T13:00:02.000Z");
    const b2Ts = Date.parse("2026-12-20T13:00:04.000Z");

    smBranch.appendMessage({ role: "user", content: "Root Q", timestamp: b1Ts - 500 });
    const rootAssistantId = smBranch.appendMessage(
      makeAssistantMessage({ text: "Root A", input: 100, output: 20, cacheRead: 0, cacheWrite: 0, timestamp: b1Ts }),
    );
    // Abandoned branch turn
    smBranch.appendMessage({ role: "user", content: "Abandoned Q", timestamp: abandonedTs - 500 });
    smBranch.appendMessage(
      makeAssistantMessage({ text: "Abandoned A", input: 150, output: 25, cacheRead: 0, cacheWrite: 0, timestamp: abandonedTs }),
    );
    // Branch back to rootAssistantId and append active Turn 2
    smBranch.branch(rootAssistantId);
    smBranch.appendMessage({ role: "user", content: "Active Branch Q2", timestamp: b2Ts - 500 });
    smBranch.appendMessage(
      makeAssistantMessage({ text: "Active Branch A2", input: 220, output: 45, cacheRead: 0, cacheWrite: 0, timestamp: b2Ts }),
    );

    const branchStateDir = stateDirectory(tmpHome, branchId);
    fs.mkdirSync(branchStateDir, { recursive: true });
    const branchLedger: ContextLedgerRecord[] = [
      {
        type: "turn_metrics",
        ts: new Date(b1Ts + 10).toISOString(),
        messageTimestamp: b1Ts,
        reasoningMs: 111,
        answerMs: 222,
        totalMs: 333,
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 120,
        costUsd: 0.01,
      },
      {
        type: "turn_metrics",
        ts: new Date(abandonedTs + 10).toISOString(),
        messageTimestamp: abandonedTs,
        reasoningMs: 999,
        answerMs: 888,
        totalMs: 1887,
        inputTokens: 150,
        outputTokens: 25,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 175,
        costUsd: 0.01,
      },
      {
        type: "turn_metrics",
        ts: new Date(b2Ts + 10).toISOString(),
        messageTimestamp: b2Ts,
        reasoningMs: 444,
        answerMs: 555,
        totalMs: 999,
        inputTokens: 220,
        outputTokens: 45,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 265,
        costUsd: 0.01,
      },
    ];
    fs.writeFileSync(
      path.join(branchStateDir, "context_ledger.jsonl"),
      branchLedger.map((r) => JSON.stringify(r)).join("\n") + "\n",
      "utf-8",
    );

    const branchSnap = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId: branchId,
      workspaceDir,
    });
    assert.equal(branchSnap.turns.length, 2);
    assert.equal(branchSnap.turns[0].reasoningMs, 111);
    assert.equal(branchSnap.turns[0].answerMs, 222);
    assert.equal(branchSnap.turns[1].reasoningMs, 444, "Active branch turn 2 must skip abandoned branch record");
    assert.equal(branchSnap.turns[1].answerMs, 555);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test("Issue 1: purgeSessionInsightsData removes telemetry, state, multi-run metrics, Swarm workers, and Pi JSONL safely", () => {
  const tmpHome = makeTempDir("pilab-purge-");
  const ws = makeTempDir("pilab-purge-ws-");
  try {
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const nowIso = "2026-12-20T14:00:00.000Z";

    // Target session to delete ("1") + Swarm worker ("1__eda") + unrelated session ("sess_1") to verify suffix safety!
    const targetId = "1";
    const workerId = "1__eda";
    const unrelatedId = "sess_1";

    // Create a user project file that MUST NEVER be deleted
    const userDataset = path.join(ws, "important_dataset.csv");
    fs.writeFileSync(userDataset, "a,b\n1,2\n", "utf-8");

    const smTarget = SessionManager.create(ws, sessionsDir, { id: targetId });
    smTarget.appendMessage({ role: "user", content: "Delete me", timestamp: Date.parse(nowIso) });
    smTarget.appendMessage(makeAssistantMessage({ text: "Deleted reply", input: 500, output: 100, cacheRead: 0, cacheWrite: 0 }));
    const targetJsonl = smTarget.getSessionFile()!;

    const smWorker = SessionManager.create(ws, sessionsDir, { id: workerId });
    smWorker.appendMessage({ role: "user", content: "Worker task", timestamp: Date.parse(nowIso) });
    const workerJsonl = smWorker.getSessionFile()!;

    const smUnrelated = SessionManager.create(ws, sessionsDir, { id: unrelatedId });
    smUnrelated.appendMessage({ role: "user", content: "Keep me", timestamp: Date.parse(nowIso) });
    smUnrelated.appendMessage(makeAssistantMessage({ text: "Kept reply", input: 900, output: 200, cacheRead: 0, cacheWrite: 0 }));
    const unrelatedJsonl = smUnrelated.getSessionFile()!;

    // State directories (context_ledger.jsonl, binding.json, run_metrics.json, swarm)
    const targetStateDir = stateDirectory(tmpHome, targetId);
    fs.mkdirSync(targetStateDir, { recursive: true });
    fs.writeFileSync(path.join(targetStateDir, "context_ledger.jsonl"), JSON.stringify({ type: "turn_metrics", ts: nowIso }) + "\n");
    fs.writeFileSync(path.join(targetStateDir, "binding.json"), JSON.stringify({ sessionId: targetId, webSessionId: targetId, runId: "run_target_2" }));
    fs.writeFileSync(path.join(targetStateDir, "run_metrics.json"), JSON.stringify({ sessionId: targetId, webSessionId: targetId, runId: "run_target_2" }));

    const workerStateDir = stateDirectory(tmpHome, workerId);
    fs.mkdirSync(workerStateDir, { recursive: true });
    fs.writeFileSync(path.join(workerStateDir, "context_ledger.jsonl"), JSON.stringify({ type: "turn_metrics", ts: nowIso }) + "\n");
    fs.writeFileSync(path.join(workerStateDir, "binding.json"), JSON.stringify({ sessionId: workerId, webSessionId: targetId, runId: "run_worker_1" }));

    const unrelatedStateDir = stateDirectory(tmpHome, unrelatedId);
    fs.mkdirSync(unrelatedStateDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedStateDir, "context_ledger.jsonl"), JSON.stringify({ type: "turn_metrics", ts: nowIso }) + "\n");

    // Multiple archived metrics runs for target, aborted trajectory-only run, worker run, and unrelated run
    const runTarget1 = path.join(tmpHome, "metrics", "run_target_1");
    const runTarget2 = path.join(tmpHome, "metrics", "run_target_2");
    const runTargetAborted = path.join(tmpHome, "metrics", "run_target_aborted");
    const runWorker1 = path.join(tmpHome, "metrics", "run_worker_1");
    const runUnrelated = path.join(tmpHome, "metrics", "run_unrelated_1");
    for (const d of [runTarget1, runTarget2, runTargetAborted, runWorker1, runUnrelated]) {
      fs.mkdirSync(d, { recursive: true });
    }
    fs.writeFileSync(path.join(runTarget1, "run_metrics.json"), JSON.stringify({ sessionId: targetId, webSessionId: targetId, runId: "run_target_1", startedAt: nowIso }));
    fs.writeFileSync(path.join(runTarget2, "run_metrics.json"), JSON.stringify({ sessionId: targetId, webSessionId: targetId, runId: "run_target_2", startedAt: nowIso }));
    fs.writeFileSync(path.join(runTargetAborted, "trajectory.jsonl"), JSON.stringify({ ts: nowIso, event: "tool_start", sessionId: targetId, runId: "run_target_aborted" }) + "\n");
    fs.writeFileSync(path.join(runWorker1, "run_metrics.json"), JSON.stringify({ sessionId: workerId, webSessionId: targetId, runId: "run_worker_1", startedAt: nowIso }));
    fs.writeFileSync(path.join(runUnrelated, "run_metrics.json"), JSON.stringify({ sessionId: unrelatedId, webSessionId: unrelatedId, runId: "run_unrelated_1", startedAt: nowIso }));

    writeWebRecord(tmpHome, { sessionId: targetId, workspaceDir: ws, title: "Target", updatedAt: nowIso });
    writeWebRecord(tmpHome, { sessionId: unrelatedId, workspaceDir: ws, title: "Unrelated", updatedAt: nowIso });

    const history = new WebSessions(tmpHome);
    const agg = getInsightsAggregator(tmpHome);
    const before = agg.buildDashboard({ pilabHomeDir: tmpHome, history, now: new Date(nowIso) });
    assert.equal(before.sessions.length, 2);

    // Forget target and purge all associated data
    history.forget(targetId);
    const purged = purgeSessionInsightsData({
      pilabHomeDir: tmpHome,
      sessionId: targetId,
      nativeId: targetId,
      workspaceDir: ws,
      extraSessionIds: [workerId],
      extraRunIds: ["run_worker_1"],
    });

    assert.ok(purged.removedStateDirs.length >= 2);
    assert.ok(purged.removedMetricDirs.length >= 4);
    assert.ok(purged.removedSessionFiles.length >= 2);

    // Target + worker artifacts are completely gone
    assert.equal(fs.existsSync(targetStateDir), false);
    assert.equal(fs.existsSync(workerStateDir), false);
    assert.equal(fs.existsSync(runTarget1), false);
    assert.equal(fs.existsSync(runTarget2), false);
    assert.equal(fs.existsSync(runTargetAborted), false);
    assert.equal(fs.existsSync(runWorker1), false);
    assert.equal(fs.existsSync(targetJsonl), false);
    assert.equal(fs.existsSync(workerJsonl), false);

    // Unrelated session ("sess_1") AND user workspace files are 100% preserved
    assert.equal(fs.existsSync(userDataset), true);
    assert.equal(fs.existsSync(unrelatedStateDir), true);
    assert.equal(fs.existsSync(runUnrelated), true);
    assert.equal(fs.existsSync(unrelatedJsonl), true);

    // Insights dashboard immediately reflects deletion (cache invalidated, no ghost cards)
    const after = agg.buildDashboard({ pilabHomeDir: tmpHome, history, now: new Date(nowIso) });
    assert.equal(after.kpis.totalSessions, 1);
    assert.equal(after.sessions.length, 1);
    assert.equal(after.sessions[0].sessionId, unrelatedId);
    assert.equal(after.sessions[0].source, "web");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("Issue 1: pre-existing orphaned Web sessions are excluded from InsightsAggregator and rejected with 404 on context routes", async () => {
  const tmpHome = makeTempDir("pilab-orphans-");
  const ws = makeTempDir("pilab-orphans-ws-");
  const nowIso = "2026-12-20T15:00:00.000Z";
  const sessionsDir = path.join(tmpHome, "agent", "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });

  // 1. Active Web session (MUST appear)
  const aliveId = "web_alive_1";
  const smAlive = SessionManager.create(ws, sessionsDir, { id: aliveId });
  smAlive.appendMessage({ role: "user", content: "Alive prompt", timestamp: Date.parse(nowIso) });
  smAlive.appendMessage(makeAssistantMessage({ text: "Alive answer", input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, timestamp: Date.parse(nowIso) }));
  writeWebRecord(tmpHome, { sessionId: aliveId, workspaceDir: ws, title: "Alive Web Session", updatedAt: nowIso });

  // 2. Legitimate CLI archived session (MUST appear with source="cli")
  const cliId = "cli_legit_1";
  const cliRunDir = path.join(tmpHome, "metrics", "run_cli_1");
  fs.mkdirSync(cliRunDir, { recursive: true });
  fs.writeFileSync(path.join(cliRunDir, "run_metrics.json"), JSON.stringify({
    sessionId: cliId,
    workspaceId: ws,
    model: "anthropic/claude-haiku-4-5",
    startedAt: nowIso,
    finishedAt: nowIso,
    tokens: { input: 600, output: 100, cacheRead: 0, cacheWrite: 0, total: 700 },
    estimatedCostUsd: 0.01,
    totalToolCalls: 1,
  }));

  // 3. Orphan A: deleted Web session with webSessionId in run_metrics.json + leftover JSONL & ledger
  const orphanA = "custom_deleted_web";
  const smOrphanA = SessionManager.create(ws, sessionsDir, { id: orphanA });
  smOrphanA.appendMessage({ role: "user", content: "Orphan A", timestamp: Date.parse(nowIso) });
  smOrphanA.appendMessage(makeAssistantMessage({ text: "Orphan A answer", input: 3000, output: 300, cacheRead: 0, cacheWrite: 0, timestamp: Date.parse(nowIso) }));
  const orphanAState = stateDirectory(tmpHome, orphanA);
  fs.mkdirSync(orphanAState, { recursive: true });
  fs.writeFileSync(path.join(orphanAState, "binding.json"), JSON.stringify({ sessionId: orphanA, webSessionId: orphanA }));
  fs.writeFileSync(path.join(orphanAState, "context_ledger.jsonl"), JSON.stringify({ type: "turn_metrics", ts: nowIso }) + "\n");
  const orphanARunDir = path.join(tmpHome, "metrics", "run_orphan_a");
  fs.mkdirSync(orphanARunDir, { recursive: true });
  fs.writeFileSync(path.join(orphanARunDir, "run_metrics.json"), JSON.stringify({
    sessionId: orphanA,
    webSessionId: orphanA,
    workspaceId: ws,
    startedAt: nowIso,
    finishedAt: nowIso,
    tokens: { input: 3000, output: 300, cacheRead: 0, cacheWrite: 0, total: 3300 },
  }));

  // 4. Orphan B: legacy pre-webSessionId deleted Web session (`web_*` prefix, no webSessionId field) + Swarm worker
  const orphanB = "web_legacy_orphan_99";
  const orphanBWorker = `${orphanB}__eda`;
  const smOrphanB = SessionManager.create(ws, sessionsDir, { id: orphanB });
  smOrphanB.appendMessage({ role: "user", content: "Legacy orphan", timestamp: Date.parse(nowIso) });
  const orphanBRunDir = path.join(tmpHome, "metrics", "run_orphan_b");
  const orphanBWorkerRunDir = path.join(tmpHome, "metrics", "run_orphan_b_worker");
  fs.mkdirSync(orphanBRunDir, { recursive: true });
  fs.mkdirSync(orphanBWorkerRunDir, { recursive: true });
  fs.writeFileSync(path.join(orphanBRunDir, "run_metrics.json"), JSON.stringify({
    sessionId: orphanB,
    workspaceId: ws,
    startedAt: nowIso,
    finishedAt: nowIso,
    tokens: { input: 4000, output: 400, cacheRead: 0, cacheWrite: 0, total: 4400 },
  }));
  fs.writeFileSync(path.join(orphanBWorkerRunDir, "run_metrics.json"), JSON.stringify({
    sessionId: orphanBWorker,
    workspaceId: ws,
    startedAt: nowIso,
    finishedAt: nowIso,
    tokens: { input: 1200, output: 200, cacheRead: 0, cacheWrite: 0, total: 1400 },
  }));

  // 5. Orphan C: custom session ID without webSessionId in metrics, but binding.json has webSessionId
  const orphanC = "custom_bound_orphan";
  const orphanCState = stateDirectory(tmpHome, orphanC);
  fs.mkdirSync(orphanCState, { recursive: true });
  fs.writeFileSync(path.join(orphanCState, "binding.json"), JSON.stringify({ sessionId: orphanC, webSessionId: orphanC }));
  const orphanCRunDir = path.join(tmpHome, "metrics", "run_orphan_c");
  fs.mkdirSync(orphanCRunDir, { recursive: true });
  fs.writeFileSync(path.join(orphanCRunDir, "run_metrics.json"), JSON.stringify({
    sessionId: orphanC,
    workspaceId: ws,
    startedAt: nowIso,
    finishedAt: nowIso,
    tokens: { input: 2500, output: 250, cacheRead: 0, cacheWrite: 0, total: 2750 },
  }));

  const history = new WebSessions(tmpHome);
  const agg = new InsightsAggregator();
  const dashboard = agg.buildDashboard({ pilabHomeDir: tmpHome, history, now: new Date(nowIso) });

  assert.equal(dashboard.kpis.totalSessions, 2, "Only active Web session + legitimate CLI run should be counted");
  assert.deepEqual(
    dashboard.sessions.map((s) => s.sessionId).sort(),
    [cliId, aliveId].sort(),
    "Orphaned deleted Web sessions and their workers must never appear in dashboard",
  );
  assert.equal(dashboard.sessions.find((s) => s.sessionId === aliveId)?.source, "web");
  assert.equal(dashboard.sessions.find((s) => s.sessionId === cliId)?.source, "cli");
  assert.equal(isOrphanedWebSession(tmpHome, orphanA, new Set([aliveId])), true);
  assert.equal(isOrphanedWebSession(tmpHome, orphanB, new Set([aliveId])), true);
  assert.equal(isOrphanedWebSession(tmpHome, orphanBWorker, new Set([aliveId])), true);
  assert.equal(isOrphanedWebSession(tmpHome, orphanC, new Set([aliveId])), true);
  assert.equal(isOrphanedWebSession(tmpHome, cliId, new Set([aliveId])), false);

  // Verify HTTP routes reject orphaned & non-existent sessions with 404 SESSION_NOT_FOUND
  const deps: ContextRoutesDeps = {
    pilabHomeDir: tmpHome,
    history,
    getActiveSessionHandle: () => null,
    getOrCreateSessionHandle: async () => {
      throw new Error("should not create session for orphan");
    },
    resolveSessionDirs: (id) => ({
      sessionWorkspace: ws,
      metricsDir: stateDirectory(tmpHome, id),
    }),
    sendJson(res, statusCode, data) {
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    },
    async readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      return (raw ? JSON.parse(raw) : {}) as T;
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleContextRoutes(req, res, url, deps);
    if (!handled) {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  try {
    for (const id of [orphanA, orphanB, orphanC, "never_existed"]) {
      const fullRes = await fetch(`${baseUrl}/api/sessions/${id}/context`);
      assert.equal(fullRes.status, 404, `GET /context for ${id} must return 404`);
      const quickRes = await fetch(`${baseUrl}/api/sessions/${id}/context/quick`);
      assert.equal(quickRes.status, 404, `GET /context/quick for ${id} must return 404`);
      const compactRes = await fetch(`${baseUrl}/api/sessions/${id}/context/compact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(compactRes.status, 404, `POST /context/compact for ${id} must return 404`);
      const pruneRes = await fetch(`${baseUrl}/api/sessions/${id}/context/prune`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: "e1", replacementText: null }),
      });
      assert.equal(pruneRes.status, 404, `POST /context/prune for ${id} must return 404`);
    }

    // Active Web session still returns 200
    const aliveRes = await fetch(`${baseUrl}/api/sessions/${aliveId}/context`);
    assert.equal(aliveRes.status, 200);
    const aliveQuick = await fetch(`${baseUrl}/api/sessions/${aliveId}/context/quick`);
    assert.equal(aliveQuick.status, 200);

    // If state/web/web_alive_1.json is removed externally, aggregator cache drops it too
    history.forget(aliveId);
    const afterExternalDelete = agg.buildDashboard({ pilabHomeDir: tmpHome, history, now: new Date(nowIso) });
    assert.deepEqual(
      afterExternalDelete.sessions.map((s) => s.sessionId),
      [cliId],
      "Externally deleted Web session must be evicted from InsightsAggregator cache",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
