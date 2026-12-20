import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { DataScienceAgentHandle } from "../src/agent.js";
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
  handleContextRoutes,
  InsightsAggregator,
  normalizeCompositionToAnchor,
  pruneSessionContextEntry,
  readContextLedger,
  sha256Hex,
  type ContextLedgerRecord,
  type ContextRoutesDeps,
} from "../src/plugins/context/index.js";
import { SwarmStore } from "../src/swarm/store.js";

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
    model: opts.model ?? "claude-sonnet-4-20250514",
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
      model: { provider: "anthropic", id: "claude-sonnet-4-20250514", contextWindow: 200_000 },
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
    assert.equal(tools.length, 1);
    assert.equal(compactions.length, 1);
    assert.equal(tools[0].type === "tool_timing" && tools[0].durationMs, 185);
    assert.ok(emitted.some((e) => e.type === "context_usage" && e.tokens === 3200));
    assert.ok(emitted.some((e) => e.type === "compaction_end" && e.tokensBefore === 18_000));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("historical JSONL analysis: 6-category provider-anchored normalization, prompt diff, Fleet, and prune persistence", () => {
  const tmpHome = makeTempDir();
  const workspaceDir = makeTempDir("pilab-ws-");
  try {
    const sessionId = "sess_hist_1";
    const sessionsDir = path.join(tmpHome, "agent", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const sm = SessionManager.create(workspaceDir, sessionsDir, { id: sessionId });
    sm.appendModelChange("anthropic", "claude-sonnet-4-20250514");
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
          model: { provider: "anthropic", model: "claude-sonnet-4-20250514" },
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
          model: { provider: "anthropic", model: "claude-sonnet-4-20250514" },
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
    const snap = analyzeSessionContext({
      pilabHomeDir: tmpHome,
      sessionId,
      workspaceDir,
      history,
    });

    assert.equal(snap.sessionId, sessionId);
    assert.equal(snap.model.provider, "anthropic");
    assert.equal(snap.model.modelId, "claude-sonnet-4-20250514");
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

  const mockLiveHandle = {
    sessionId,
    sessionWorkspace: workspaceDir,
    metricsDir: stateDirectory(tmpHome, sessionId),
    session: {
      sessionManager: sm,
      model: { provider: "anthropic", id: "claude-sonnet-4-20250514", contextWindow: 200_000 },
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
    getActiveSessionHandle: (id) => (id === sessionId ? mockLiveHandle : null),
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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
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
