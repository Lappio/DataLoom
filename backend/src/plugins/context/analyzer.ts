import fs from "node:fs";
import path from "node:path";
import {
  parseSkillBlock,
  SessionManager,
  type CompactionEntry,
  type ContextEditEntry,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, SystemMessage, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import type { DataScienceAgentHandle } from "../../agent.js";
import { stateDirectory } from "../../core/session-context.js";
import type { WebSessions } from "../../core/web-sessions.js";
import type { RunMetricsSnapshot } from "../../metrics.js";
import { swarmDirectory, type PersistedSwarmMetadata } from "../../swarm/store.js";
import type { SwarmBoardMessage, SwarmSnapshot } from "../../swarm/types.js";
import { readContextLedger, sha256Hex } from "./telemetry-extension.js";
import {
  byteLength,
  contextOccupancyPercent,
  createEmptyCategoryMap,
  estimateContentTokens,
  estimateTextTokens,
  historicalContextWindow,
  normalizeCompositionToAnchor,
  round2,
  round4,
  safeJsonStringify,
  type ContextModelCatalog,
} from "./token-estimator.js";
import type {
  CompactContextResult,
  ContextBrowserItem,
  ContextCategoryKey,
  ContextDailyBucket,
  ContextFleetMember,
  ContextFleetMessage,
  ContextFleetSnapshot,
  ContextLedgerRecord,
  ContextLifecycleEvent,
  ContextModelInfo,
  ContextStripSummary,
  ContextTotals,
  ContextTurnPoint,
  PromptDiffLine,
  PruneContextResult,
  QuickContextSnapshot,
  SessionContextSnapshot,
  SystemPromptSnapshot,
  SystemPromptVersion,
  ToolSchemaItem,
  TopToolUsageItem,
} from "./types.js";

export interface AnalyzeSessionOptions {
  pilabHomeDir: string;
  sessionId: string;
  workspaceDir?: string;
  metricsDir?: string;
  history?: WebSessions;
  liveHandle?: DataScienceAgentHandle | null;
  swarmSnapshot?: SwarmSnapshot | null;
  modelCatalog?: ContextModelCatalog;
}

export interface PruneSessionEntryOptions extends AnalyzeSessionOptions {
  entryId: string;
  replacementText?: string | null;
}

export interface CompactSessionOptions extends AnalyzeSessionOptions {
  liveHandle: DataScienceAgentHandle;
  customInstructions?: string;
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function readJsonlIfExists<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const rows: T[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        rows.push(JSON.parse(trimmed) as T);
      } catch {
        // Ignore truncated line
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * Locate the Pi JSONL session file for a sessionId / nativeId.
 */
export function findPiSessionFile(
  pilabHomeDir: string,
  sessionId: string,
  nativeId: string,
  workspaceDir?: string,
): { file: string; sessionsDir: string } | null {
  const sessionsDir = path.join(pilabHomeDir, "agent", "sessions");
  if (!fs.existsSync(sessionsDir)) return null;

  const cwd = workspaceDir || process.cwd();
  const candidates: Array<string | undefined> = [
    SessionManager.findById(cwd, nativeId, sessionsDir),
    SessionManager.findById(cwd, nativeId, path.join(sessionsDir, sessionId)),
  ];
  if (nativeId !== sessionId) {
    candidates.push(SessionManager.findById(cwd, sessionId, sessionsDir));
  }
  for (const found of candidates) {
    if (found && fs.existsSync(found)) {
      return { file: found, sessionsDir };
    }
  }

  // Fallback scan across sessionsDir and immediate subdirectories (handles moved/re-encoded cwds)
  const targetSuffixes = [`_${nativeId}.jsonl`, `${nativeId}.jsonl`];
  if (nativeId !== sessionId) {
    targetSuffixes.push(`_${sessionId}.jsonl`, `${sessionId}.jsonl`);
  }

  const dirsToScan: string[] = [sessionsDir];
  try {
    for (const ent of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        dirsToScan.push(path.join(sessionsDir, ent.name));
      }
    }
  } catch {
    // Ignore scan error
  }

  for (const dir of dirsToScan) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".jsonl")) continue;
        if (targetSuffixes.some((suffix) => name === suffix || name.endsWith(suffix))) {
          return { file: path.join(dir, name), sessionsDir };
        }
      }
    } catch {
      // Ignore unreadable dir
    }
  }

  return null;
}

/**
 * Compute a concise line-by-line diff between two prompt versions.
 */
export function computeLineDiff(
  beforeText: string,
  afterText: string,
): { addedLines: number; removedLines: number; diff: PromptDiffLine[] } {
  const a = beforeText ? beforeText.split(/\r?\n/) : [];
  const b = afterText ? afterText.split(/\r?\n/) : [];

  if (a.length === 0 && b.length === 0) {
    return { addedLines: 0, removedLines: 0, diff: [] };
  }

  // Trim identical prefix & suffix to keep DP matrix tiny
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const rawOps: PromptDiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    rawOps.push({
      kind: "context",
      lineNumberBefore: i + 1,
      lineNumberAfter: i + 1,
      text: a[i],
    });
  }

  let addedLines = 0;
  let removedLines = 0;

  if (midA.length * midB.length <= 200_000) {
    // Exact LCS diff
    const m = midA.length;
    const n = midB.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        rawOps.push({
          kind: "context",
          lineNumberBefore: prefix + i + 1,
          lineNumberAfter: prefix + j + 1,
          text: midA[i],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rawOps.push({
          kind: "removed",
          lineNumberBefore: prefix + i + 1,
          text: midA[i],
        });
        removedLines++;
        i++;
      } else {
        rawOps.push({
          kind: "added",
          lineNumberAfter: prefix + j + 1,
          text: midB[j],
        });
        addedLines++;
        j++;
      }
    }
    while (i < m) {
      rawOps.push({
        kind: "removed",
        lineNumberBefore: prefix + i + 1,
        text: midA[i],
      });
      removedLines++;
      i++;
    }
    while (j < n) {
      rawOps.push({
        kind: "added",
        lineNumberAfter: prefix + j + 1,
        text: midB[j],
      });
      addedLines++;
      j++;
    }
  } else {
    // Fast fallback for massive prompts
    for (let i = 0; i < midA.length; i++) {
      rawOps.push({
        kind: "removed",
        lineNumberBefore: prefix + i + 1,
        text: midA[i],
      });
      removedLines++;
    }
    for (let j = 0; j < midB.length; j++) {
      rawOps.push({
        kind: "added",
        lineNumberAfter: prefix + j + 1,
        text: midB[j],
      });
      addedLines++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const idxA = a.length - suffix + k;
    const idxB = b.length - suffix + k;
    rawOps.push({
      kind: "context",
      lineNumberBefore: idxA + 1,
      lineNumberAfter: idxB + 1,
      text: a[idxA],
    });
  }

  // Keep changed lines plus 2 lines of surrounding context so diffs stay readable and compact
  const keep = new Uint8Array(rawOps.length);
  for (let i = 0; i < rawOps.length; i++) {
    if (rawOps[i].kind !== "context") {
      const start = Math.max(0, i - 2);
      const end = Math.min(rawOps.length - 1, i + 2);
      for (let k = start; k <= end; k++) keep[k] = 1;
    }
  }
  const diff = rawOps.filter((_, idx) => keep[idx] === 1);
  return { addedLines, removedLines, diff };
}

function splitSystemAndInjected(systemPrompt: string): {
  coreText: string;
  injectedText: string;
} {
  if (!systemPrompt) return { coreText: "", injectedText: "" };
  const injectedParts: string[] = [];
  let remaining = systemPrompt;

  const patterns = [
    /<available_skills>[\s\S]*?<\/available_skills>/gi,
    /<skill\b[^>]*>[\s\S]*?<\/skill>/gi,
    /\[Swarm Mode Active[\s\S]*$/i,
  ];
  for (const re of patterns) {
    remaining = remaining.replace(re, (match) => {
      injectedParts.push(match);
      return "";
    });
  }

  return {
    coreText: remaining.trim(),
    injectedText: injectedParts.join("\n\n").trim(),
  };
}

function truncatePreview(text: string, maxChars = 180): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) return singleLine;
  return singleLine.slice(0, maxChars - 1) + "…";
}

function extractTextFromSystemMessage(msg: SystemMessage): string {
  const parts: string[] = [];
  if (typeof msg.content === "string") {
    if (msg.content.trim()) parts.push(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        parts.push(block.text);
      }
    }
  }
  if (msg.sections) {
    for (const val of Object.values(msg.sections)) {
      if (typeof val === "string" && val.trim()) {
        parts.push(val);
      }
    }
  }
  return parts.join("\n\n");
}

function extractToolSchemasFromSystemMessages(entries: SessionEntry[]): ToolSchemaItem[] {
  const map = new Map<string, ToolSchemaItem>();
  for (const entry of entries) {
    const sysMsg =
      entry.type === "message" && entry.message.role === "system"
        ? (entry.message as SystemMessage)
        : entry.type === "compaction" && entry.systemMessage
          ? entry.systemMessage
          : null;
    if (!sysMsg) continue;
    if (Array.isArray(sysMsg.toolsAdded)) {
      for (const tool of sysMsg.toolsAdded) {
        const parametersJson = safeJsonStringify(tool.parameters ?? {});
        const description = tool.description ?? "";
        const combined = `${tool.name}\n${description}\n${parametersJson}`;
        map.set(tool.name, {
          name: tool.name,
          description,
          bytes: byteLength(combined),
          estimatedTokens: estimateTextTokens(combined) + 12,
          parametersJson,
          active: true,
        });
      }
    }
    if (Array.isArray(sysMsg.toolsRemoved)) {
      for (const ref of sysMsg.toolsRemoved) {
        const existing = map.get(ref.name);
        if (existing) existing.active = false;
      }
    }
  }
  return Array.from(map.values()).filter((t) => t.active);
}

function usagePromptTokens(usage?: Usage): number {
  if (!usage) return 0;
  return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}

function estimateCompactionTokensAfter(
  branchEntries: SessionEntry[],
  compactionIdx: number,
  entry: CompactionEntry,
  fallbackSystemTokens: number,
  fallbackToolsTokens: number,
): number {
  let total = estimateTextTokens(entry.summary || "");
  if (entry.systemMessage) {
    total += estimateTextTokens(extractTextFromSystemMessage(entry.systemMessage));
    if (Array.isArray(entry.systemMessage.toolsAdded)) {
      for (const tool of entry.systemMessage.toolsAdded) {
        const parametersJson = safeJsonStringify(tool.parameters ?? {});
        const combined = `${tool.name}\n${tool.description ?? ""}\n${parametersJson}`;
        total += estimateTextTokens(combined) + 12;
      }
    } else {
      total += fallbackToolsTokens;
    }
  } else {
    total += fallbackSystemTokens + fallbackToolsTokens;
  }

  if (!entry.firstKeptEntryId || entry.firstKeptEntryId === entry.id) {
    return total;
  }

  const keptStartIdx = branchEntries.findIndex(
    (e, idx) => idx < compactionIdx && e.id === entry.firstKeptEntryId,
  );
  if (keptStartIdx < 0) return total;

  const editsBeforeCompaction = new Map<string, ContextEditEntry>();
  for (let i = keptStartIdx; i < compactionIdx; i++) {
    const e = branchEntries[i];
    if (e.type === "context_edit") {
      editsBeforeCompaction.set(e.targetId, e);
    }
  }

  for (let i = keptStartIdx; i < compactionIdx; i++) {
    const kept = branchEntries[i];
    const edit = editsBeforeCompaction.get(kept.id);
    if (edit) {
      if (edit.replacement === null) continue;
      total += estimateContentTokens(edit.replacement.content).tokens;
      continue;
    }
    if (kept.type === "message") {
      const role = kept.message.role;
      if (role === "system") continue;
      if (role === "bashExecution") {
        if ((kept.message as { excludeFromContext?: boolean }).excludeFromContext) continue;
        total += estimateContentTokens(kept.message).tokens;
      } else {
        total += estimateContentTokens((kept.message as { content?: unknown }).content).tokens;
      }
    } else if (kept.type === "custom_message") {
      total += estimateContentTokens(kept.content).tokens;
    } else if (kept.type === "branch_summary") {
      total += estimateTextTokens(kept.summary || "");
    }
  }
  return total;
}

function readPersistedSwarmReadOnly(pilabHomeDir: string, sessionId: string): SwarmSnapshot | null {
  try {
    const dir = swarmDirectory(pilabHomeDir, sessionId);
    const metaPath = path.join(dir, "swarm.json");
    if (!fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as PersistedSwarmMetadata;
    const board = readJsonlIfExists<SwarmBoardMessage>(path.join(dir, "board.jsonl"));
    return {
      swarmId: meta.swarmId,
      sessionId: meta.sessionId,
      active: meta.active,
      title: meta.title,
      goal: meta.goal,
      ...(meta.pausedReason ? { pausedReason: meta.pausedReason } : {}),
      workGroups: meta.workGroups ?? [],
      members: meta.members ?? [],
      board,
      timeline: [],
      workerMessages: {},
      updatedAt: meta.updatedAt,
    };
  } catch {
    return null;
  }
}

function estimateWorkerOccupancy(
  pilabHomeDir: string,
  sessionId: string,
  workerName: string,
  kernelId: string,
  workspaceDir: string,
  modelCatalog: ContextModelCatalog | undefined,
  modelProvider?: string,
  modelId?: string,
): {
  occupancyTokens: number | null;
  contextWindow: number;
  totalTokens: number;
  estimatedCostUsd: number;
  toolCalls: number;
} {
  const workerDir = path.join(swarmDirectory(pilabHomeDir, sessionId), "workers", workerName);
  const recordedWindow = readContextLedger(stateDirectory(pilabHomeDir, kernelId)).reverse().find(
    (record) => record.type === "turn_metrics" && record.provider === modelProvider &&
      record.model === modelId && (record.contextWindow ?? 0) > 0,
  );
  let occupancyTokens: number | null = null;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let toolCalls = 0;

  try {
    const file =
      SessionManager.findById(workspaceDir, kernelId, workerDir) ??
      (fs.existsSync(workerDir)
        ? fs
            .readdirSync(workerDir)
            .filter((f) => f.endsWith(".jsonl") && f !== "transcript.jsonl" && f !== "trajectory.jsonl")
            .map((f) => path.join(workerDir, f))[0]
        : undefined);
    if (file && fs.existsSync(file)) {
      const sm = SessionManager.open(file, workerDir);
      const proj = sm.buildSessionProjection();
      for (const pe of proj.entries) {
        if (pe.sourceEntry.type !== "message") continue;
        const msg = pe.messages[0];
        if (!msg) continue;
        if (msg.role === "assistant") {
          const am = msg as AssistantMessage;
          const pt = usagePromptTokens(am.usage);
          if (pt > 0) occupancyTokens = pt;
          totalTokens += am.usage?.totalTokens ?? pt + (am.usage?.output ?? 0);
          estimatedCostUsd += am.usage?.cost?.total ?? 0;
        }
      }
      if (occupancyTokens === null) {
        occupancyTokens = proj.messages.reduce(
          (sum, msg) => sum + estimateContentTokens((msg as { content?: unknown }).content).tokens,
          0,
        );
      }
    }
  } catch {
    // Fall back to worker run_metrics.json
  }

  const metrics = readJsonIfExists<RunMetricsSnapshot>(path.join(workerDir, "run_metrics.json"));
  if (metrics) {
    if (totalTokens === 0) totalTokens = metrics.tokens?.total ?? 0;
    if (estimatedCostUsd === 0) estimatedCostUsd = metrics.estimatedCostUsd ?? 0;
    toolCalls = metrics.totalToolCalls ?? 0;
  }
  const savedUsage = metrics?.model === `${modelProvider}/${modelId}` ? metrics?.contextUsage : undefined;
  occupancyTokens ??= savedUsage?.tokens ?? null;
  const contextWindow = historicalContextWindow(
    modelCatalog,
    modelProvider,
    modelId,
    (recordedWindow?.type === "turn_metrics" ? recordedWindow.contextWindow : undefined) || savedUsage?.contextWindow,
  );

  return { occupancyTokens, contextWindow, totalTokens, estimatedCostUsd, toolCalls };
}

function buildFleetSnapshot(
  pilabHomeDir: string,
  sessionId: string,
  swarmSnapshot: SwarmSnapshot | null,
  coordinatorModel: ContextModelInfo,
  coordinatorOccupancyTokens: number,
  coordinatorTotals: ContextTotals,
  modelCatalog: ContextModelCatalog | undefined,
): ContextFleetSnapshot {
  const swarm = swarmSnapshot ?? readPersistedSwarmReadOnly(pilabHomeDir, sessionId);
  if (!swarm) {
    return { active: false, members: [], communications: [] };
  }

  const members: ContextFleetMember[] = (swarm.members ?? []).map((m) => {
    const modelStr = m.model ? `${m.model.provider}/${m.model.model}` : null;
    if (m.role === "coordinator") {
      const cw = coordinatorModel.contextWindow;
      const pct = contextOccupancyPercent(coordinatorOccupancyTokens, cw);
      return {
        name: m.name,
        role: "coordinator",
        state: m.state,
        parentName: m.parentName,
        model: coordinatorModel.modelId === "unknown"
          ? modelStr
          : `${coordinatorModel.provider}/${coordinatorModel.modelId}`,
        contextWindow: cw,
        occupancyTokens: coordinatorOccupancyTokens,
        occupancyPercent: pct,
        turns: Math.max(m.stats?.turns ?? 0, coordinatorTotals.turns),
        toolCalls: Math.max(m.stats?.toolCalls ?? 0, coordinatorTotals.toolCalls),
        totalTokens: Math.max(m.stats?.tokens ?? 0, coordinatorTotals.totalTokens),
        estimatedCostUsd: Math.max(m.stats?.costUsd ?? 0, coordinatorTotals.estimatedCostUsd),
        ...(m.currentActivity ? { currentActivity: m.currentActivity } : {}),
        updatedAt: m.updatedAt,
      };
    }

    const workerEst = estimateWorkerOccupancy(
      pilabHomeDir,
      sessionId,
      m.name,
      m.kernelId,
      m.workspaceDir,
      modelCatalog,
      m.model?.provider,
      m.model?.model,
    );
    const occTokens = workerEst.occupancyTokens;
    const cw = workerEst.contextWindow;
    return {
      name: m.name,
      role: "worker",
      state: m.state,
      parentName: m.parentName,
      model: modelStr,
      contextWindow: cw,
      occupancyTokens: occTokens,
      occupancyPercent: contextOccupancyPercent(occTokens, cw),
      turns: m.stats?.turns ?? 0,
      toolCalls: Math.max(m.stats?.toolCalls ?? 0, workerEst.toolCalls),
      totalTokens: Math.max(m.stats?.tokens ?? 0, workerEst.totalTokens),
      estimatedCostUsd: Math.max(m.stats?.costUsd ?? 0, workerEst.estimatedCostUsd),
      ...(m.currentActivity ? { currentActivity: m.currentActivity } : {}),
      updatedAt: m.updatedAt,
    };
  });

  const communications: ContextFleetMessage[] = (swarm.board ?? []).slice(-60).map((msg) => ({
    seq: msg.seq,
    id: msg.id,
    from: msg.from,
    mentions: msg.mentions ?? [],
    kind: msg.kind,
    preview: truncatePreview(msg.content, 200),
    createdAt: msg.createdAt,
  }));

  return {
    active: swarm.active || members.length > 0,
    swarmId: swarm.swarmId,
    title: swarm.title,
    goal: swarm.goal,
    members,
    communications,
  };
}

export function analyzeSessionContext(options: AnalyzeSessionOptions): SessionContextSnapshot {
  const { pilabHomeDir, sessionId, liveHandle, history } = options;
  const saved = history?.get(sessionId);
  const nativeId = liveHandle?.sessionId ?? saved?.nativeId ?? sessionId;
  const workspaceDir = liveHandle?.sessionWorkspace ?? saved?.workspaceDir ?? options.workspaceDir ?? "";
  const title = saved?.title || sessionId;
  const isLive = Boolean(liveHandle);

  // 1. Open SessionManager (live or historical)
  let sessionManager: SessionManager | null = null;
  if (liveHandle?.session?.sessionManager) {
    sessionManager = liveHandle.session.sessionManager;
  } else {
    const located = findPiSessionFile(pilabHomeDir, sessionId, nativeId, workspaceDir);
    if (located) {
      try {
        sessionManager = SessionManager.open(located.file, located.sessionsDir);
      } catch {
        sessionManager = null;
      }
    }
  }

  const branchEntries = sessionManager ? sessionManager.getBranch() : [];
  const projection = sessionManager ? sessionManager.buildSessionProjection() : null;

  // 2. Load context_ledger.jsonl (check nativeId stateDir, then sessionId stateDir, then metricsDir)
  const stateDirs = Array.from(
    new Set(
      [
        stateDirectory(pilabHomeDir, nativeId),
        nativeId !== sessionId ? stateDirectory(pilabHomeDir, sessionId) : null,
        options.metricsDir ?? null,
      ].filter((d): d is string => Boolean(d)),
    ),
  );
  let ledger: ContextLedgerRecord[] = [];
  for (const dir of stateDirs) {
    const records = readContextLedger(dir);
    if (records.length > 0) {
      ledger = records;
      break;
    }
  }

  // Load run_metrics.json fallback
  let runMetrics: RunMetricsSnapshot | null = null;
  for (const dir of stateDirs) {
    const found = readJsonIfExists<RunMetricsSnapshot>(path.join(dir, "run_metrics.json"));
    if (found) {
      runMetrics = found;
      break;
    }
  }

  // Partition ledger records
  const promptSnapshots = ledger.filter(
    (r): r is Extract<ContextLedgerRecord, { type: "prompt_snapshot" }> => r.type === "prompt_snapshot",
  );
  const ledgerTurnMetrics = ledger.filter(
    (r): r is Extract<ContextLedgerRecord, { type: "turn_metrics" }> => r.type === "turn_metrics",
  );
  const ledgerToolTimings = ledger.filter(
    (r): r is Extract<ContextLedgerRecord, { type: "tool_timing" }> => r.type === "tool_timing",
  );
  const ledgerCompactions = ledger.filter(
    (r): r is Extract<ContextLedgerRecord, { type: "compaction" }> => r.type === "compaction",
  );

  // 3. Determine model & contextWindow
  const liveModel = liveHandle?.session?.model;
  const selectedModel = liveModel?.provider === "unknown" ? undefined : liveModel;
  const liveUsage = selectedModel ? liveHandle?.session?.getContextUsage?.() : undefined;
  const modelCatalog = liveHandle?.session?.modelRuntime ?? options.modelCatalog;
  let provider = selectedModel?.provider ?? projection?.model?.provider ?? "";
  let modelId = selectedModel?.id ?? projection?.model?.modelId ?? "";

  if (!provider || !modelId) {
    for (let i = branchEntries.length - 1; i >= 0; i--) {
      const e = branchEntries[i];
      if (e.type === "message" && e.message.role === "assistant") {
        const am = e.message as AssistantMessage;
        if (am.provider && am.model) {
          provider = am.provider;
          modelId = am.model;
          break;
        }
      } else if (e.type === "model_change") {
        provider = e.provider;
        modelId = e.modelId;
        break;
      }
    }
  }
  if (!provider && !modelId && runMetrics?.model) {
    const slash = runMetrics.model.indexOf("/");
    if (slash > 0) {
      provider = runMetrics.model.slice(0, slash);
      modelId = runMetrics.model.slice(slash + 1);
    } else {
      modelId = runMetrics.model;
    }
  }
  if (!modelId) {
    const lastLedgerTurn = ledgerTurnMetrics.at(-1);
    provider = lastLedgerTurn?.provider ?? "";
    modelId = lastLedgerTurn?.model ?? "";
  }
  const recordedWindow = [...ledgerTurnMetrics].reverse().find(
    (turn) => turn.provider === provider && turn.model === modelId && (turn.contextWindow ?? 0) > 0,
  )?.contextWindow;
  const contextWindow = liveUsage?.contextWindow || selectedModel?.contextWindow
    || historicalContextWindow(modelCatalog, provider, modelId, recordedWindow);
  const modelInfo: ContextModelInfo = {
    provider: provider || "unknown",
    modelId: modelId || "unknown",
    contextWindow,
  };

  // 4. Build System Prompt version history & diffs
  const rawPromptVersions: Array<{ hash: string; timestamp: string; content: string }> = [];
  const pushPromptVersion = (content: string, timestamp: string, hash?: string) => {
    const h = hash || sha256Hex(content);
    const prev = rawPromptVersions.at(-1);
    if (prev && prev.hash === h) return;
    rawPromptVersions.push({ hash: h, timestamp, content });
  };

  for (const snap of promptSnapshots) {
    pushPromptVersion(snap.systemPrompt, snap.ts, snap.hash);
  }

  // Historical fallback: extract SystemMessages from session entries if ledger had no prompt snapshots
  if (rawPromptVersions.length === 0) {
    for (const entry of branchEntries) {
      if (entry.type === "message" && entry.message.role === "system") {
        const text = extractTextFromSystemMessage(entry.message as SystemMessage);
        if (text) pushPromptVersion(text, entry.timestamp);
      } else if (entry.type === "compaction" && entry.systemMessage) {
        const text = extractTextFromSystemMessage(entry.systemMessage);
        if (text) pushPromptVersion(text, entry.timestamp);
      }
    }
  }

  // Live session fallback / latest version
  if (liveHandle?.session?.systemPrompt) {
    pushPromptVersion(liveHandle.session.systemPrompt, new Date().toISOString());
  }

  const promptVersions: SystemPromptVersion[] = rawPromptVersions.map((ver, idx) => {
    const prev = idx > 0 ? rawPromptVersions[idx - 1].content : "";
    const diffRes =
      idx > 0
        ? computeLineDiff(prev, ver.content)
        : { addedLines: ver.content ? ver.content.split(/\r?\n/).length : 0, removedLines: 0, diff: [] };
    return {
      version: idx + 1,
      hash: ver.hash,
      timestamp: ver.timestamp,
      bytes: byteLength(ver.content),
      estimatedTokens: estimateTextTokens(ver.content),
      content: ver.content,
      addedLines: diffRes.addedLines,
      removedLines: diffRes.removedLines,
      diff: diffRes.diff,
    };
  });

  const latestPrompt = promptVersions.at(-1);
  const systemPromptSnapshot: SystemPromptSnapshot = {
    current: latestPrompt?.content ?? "",
    bytes: latestPrompt?.bytes ?? 0,
    estimatedTokens: latestPrompt?.estimatedTokens ?? 0,
    hash: latestPrompt?.hash ?? "",
    versions: promptVersions,
  };

  // 5. Tool Schemas (live > ledger > historical system messages)
  let toolSchemas: ToolSchemaItem[] = [];
  if (liveHandle?.session) {
    const activeSet = new Set(liveHandle.session.getActiveToolNames());
    const allTools = liveHandle.session.getAllTools();
    toolSchemas = allTools
      .filter((t) => activeSet.has(t.name))
      .map((t) => {
        const parametersJson = safeJsonStringify(t.parameters ?? {});
        const description = t.description ?? "";
        const combined = `${t.name}\n${description}\n${parametersJson}`;
        return {
          name: t.name,
          description,
          exposure: t.exposure,
          bytes: byteLength(combined),
          estimatedTokens: estimateTextTokens(combined) + 12,
          parametersJson,
          active: true,
        };
      });
  } else if (promptSnapshots.length > 0) {
    const lastSnap = promptSnapshots.at(-1)!;
    toolSchemas = (lastSnap.toolSchemas ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      exposure: t.exposure,
      bytes: t.bytes,
      estimatedTokens: t.estimatedTokens,
      parametersJson: t.parametersJson,
      active: true,
    }));
  } else {
    toolSchemas = extractToolSchemasFromSystemMessages(branchEntries);
  }

  // 6. Track context edits (prunes) across branchEntries
  const latestEditByTarget = new Map<string, ContextEditEntry>();
  const entryIndexById = new Map<string, number>();
  branchEntries.forEach((entry, idx) => {
    entryIndexById.set(entry.id, idx);
    if (entry.type === "context_edit") {
      latestEditByTarget.set(entry.targetId, entry);
    }
  });

  // 7. Build 6-category raw accumulators + browserItems from SessionProjection
  const rawCategories = createEmptyCategoryMap();
  const browserItems: ContextBrowserItem[] = [];

  // 7a. System prompt & injected prompt sections
  if (systemPromptSnapshot.current) {
    const { coreText, injectedText } = splitSystemAndInjected(systemPromptSnapshot.current);
    const coreTokens = estimateTextTokens(coreText);
    const coreBytes = byteLength(coreText);
    rawCategories.system.tokens += coreTokens;
    rawCategories.system.bytes += coreBytes;
    rawCategories.system.itemCount += coreText ? 1 : 0;

    browserItems.push({
      entryId: "__system_prompt__",
      category: "system",
      role: "system",
      label: "System Prompt",
      timestamp: latestPrompt?.timestamp ?? saved?.updatedAt ?? new Date().toISOString(),
      estimatedTokens: coreTokens,
      bytes: coreBytes,
      preview: truncatePreview(coreText || systemPromptSnapshot.current),
      fullContent: coreText || systemPromptSnapshot.current,
      prunable: false,
      isPruned: false,
    });

    if (injectedText) {
      const injTokens = estimateTextTokens(injectedText);
      const injBytes = byteLength(injectedText);
      rawCategories.injected.tokens += injTokens;
      rawCategories.injected.bytes += injBytes;
      rawCategories.injected.itemCount += 1;

      browserItems.push({
        entryId: "__system_injected__",
        category: "injected",
        role: "injected",
        label: "Skills & Role Instructions",
        timestamp: latestPrompt?.timestamp ?? saved?.updatedAt ?? new Date().toISOString(),
        estimatedTokens: injTokens,
        bytes: injBytes,
        preview: truncatePreview(injectedText),
        fullContent: injectedText,
        prunable: false,
        isPruned: false,
      });
    }
  }

  // 7b. Tool schemas
  if (toolSchemas.length > 0) {
    const toolsTokens = toolSchemas.reduce((sum, t) => sum + t.estimatedTokens, 0);
    const toolsBytes = toolSchemas.reduce((sum, t) => sum + t.bytes, 0);
    rawCategories.tools.tokens += toolsTokens;
    rawCategories.tools.bytes += toolsBytes;
    rawCategories.tools.itemCount += toolSchemas.length;

    browserItems.push({
      entryId: "__tool_schemas__",
      category: "tools",
      role: "tools",
      label: `Tool Schemas (${toolSchemas.length})`,
      timestamp: latestPrompt?.timestamp ?? saved?.updatedAt ?? new Date().toISOString(),
      estimatedTokens: toolsTokens,
      bytes: toolsBytes,
      preview: toolSchemas.map((t) => t.name).join(", "),
      fullContent: toolSchemas
        .map((t) => `## ${t.name} (~${t.estimatedTokens} tok)\n${t.description}\n${t.parametersJson}`)
        .join("\n\n"),
      prunable: false,
      isPruned: false,
    });
  }

  // Track last provider usage index inside projection to decide provider anchoring
  let lastUsageAnchorTokens: number | null = null;
  let lastUsageEntryIndex = -1;
  let trailingTokensAfterLastUsage = 0;
  let lastUsageSeenInProjection = false;

  // Per-tool stats aggregator
  const toolStats = new Map<
    string,
    {
      schemaTokens: number;
      schemaBytes: number;
      callCount: number;
      errorCount: number;
      resultTokens: number;
      resultBytes: number;
      totalDurationMs: number;
      timedCount: number;
    }
  >();
  const ensureToolStat = (name: string) => {
    let stat = toolStats.get(name);
    if (!stat) {
      stat = {
        schemaTokens: 0,
        schemaBytes: 0,
        callCount: 0,
        errorCount: 0,
        resultTokens: 0,
        resultBytes: 0,
        totalDurationMs: 0,
        timedCount: 0,
      };
      toolStats.set(name, stat);
    }
    return stat;
  };
  for (const schema of toolSchemas) {
    const stat = ensureToolStat(schema.name);
    stat.schemaTokens = schema.estimatedTokens;
    stat.schemaBytes = schema.bytes;
  }

  // 7c. Walk projected entries
  const projectedEntries = projection?.entries ?? [];
  for (const projected of projectedEntries) {
    const src = projected.sourceEntry;
    const edit = latestEditByTarget.get(src.id);
    const isOmitted = Boolean(edit && edit.replacement === null);
    const hasReplacement = Boolean(edit && edit.replacement !== null);

    if (src.type === "compaction") {
      const text = src.summary || "";
      const tokens = estimateTextTokens(text);
      const bytes = byteLength(text);
      rawCategories.injected.tokens += tokens;
      rawCategories.injected.bytes += bytes;
      rawCategories.injected.itemCount += 1;
      if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += tokens;

      browserItems.push({
        entryId: src.id,
        category: "injected",
        role: "compactionSummary",
        label: "Compaction Summary",
        timestamp: src.timestamp,
        estimatedTokens: tokens,
        bytes,
        preview: truncatePreview(text),
        fullContent: text,
        prunable: false,
        isPruned: false,
      });
      continue;
    }

    if (src.type === "branch_summary") {
      const text = src.summary || "";
      const tokens = estimateTextTokens(text);
      const bytes = byteLength(text);
      rawCategories.injected.tokens += tokens;
      rawCategories.injected.bytes += bytes;
      rawCategories.injected.itemCount += 1;
      if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += tokens;

      browserItems.push({
        entryId: src.id,
        category: "injected",
        role: "branchSummary",
        label: "Branch Summary",
        timestamp: src.timestamp,
        estimatedTokens: tokens,
        bytes,
        preview: truncatePreview(text),
        fullContent: text,
        prunable: false,
        isPruned: false,
      });
      continue;
    }

    if (src.type === "custom_message") {
      const activeMsg = projected.messages[0];
      const content = isOmitted
        ? src.content
        : activeMsg && "content" in activeMsg
          ? activeMsg.content
          : src.content;
      const est = estimateContentTokens(content);
      if (!isOmitted) {
        rawCategories.injected.tokens += est.tokens;
        rawCategories.injected.bytes += est.bytes;
        rawCategories.injected.itemCount += 1;
        if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += est.tokens;
      }
      browserItems.push({
        entryId: src.id,
        category: "injected",
        role: "custom",
        label: src.customType || "Injected Context",
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
      continue;
    }

    if (src.type !== "message") continue;

    const activeMsg = projected.messages[0] ?? src.message;
    const role = activeMsg.role;

    if (role === "system") {
      // Already represented by SystemPromptSnapshot if present; skip double-counting
      continue;
    }

    if (role === "user") {
      const est = estimateContentTokens(activeMsg.content);
      let category: ContextCategoryKey = "user";
      let label = hasReplacement ? "User (Edited)" : "User";

      if (!isOmitted) {
        const parsedSkill = typeof activeMsg.content === "string" ? parseSkillBlock(activeMsg.content) : null;
        if (parsedSkill) {
          const skillTokens = estimateTextTokens(parsedSkill.content);
          const skillBytes = byteLength(parsedSkill.content);
          rawCategories.injected.tokens += skillTokens;
          rawCategories.injected.bytes += skillBytes;
          rawCategories.injected.itemCount += 1;

          if (parsedSkill.userMessage) {
            const uTok = estimateTextTokens(parsedSkill.userMessage);
            const uBytes = byteLength(parsedSkill.userMessage);
            rawCategories.user.tokens += uTok;
            rawCategories.user.bytes += uBytes;
            rawCategories.user.itemCount += 1;
          } else {
            category = "injected";
          }
          label = `Skill: ${parsedSkill.name}`;
        } else {
          rawCategories.user.tokens += est.tokens;
          rawCategories.user.bytes += est.bytes;
          rawCategories.user.itemCount += 1;
        }
        if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += est.tokens;
      }

      browserItems.push({
        entryId: src.id,
        category,
        role: "user",
        label,
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
      continue;
    }

    if (role === "assistant") {
      const am = activeMsg as AssistantMessage;
      const est = estimateContentTokens(am.content);
      if (!isOmitted) {
        rawCategories.assistant.tokens += est.tokens;
        rawCategories.assistant.bytes += est.bytes;
        rawCategories.assistant.itemCount += 1;

        const pt = usagePromptTokens(am.usage);
        if (pt > 0) {
          lastUsageAnchorTokens = pt;
          lastUsageEntryIndex = entryIndexById.get(src.id) ?? -1;
          lastUsageSeenInProjection = true;
          trailingTokensAfterLastUsage = 0;
        } else if (lastUsageSeenInProjection) {
          trailingTokensAfterLastUsage += est.tokens;
        }
      }

      browserItems.push({
        entryId: src.id,
        category: "assistant",
        role: "assistant",
        label: hasReplacement ? "Assistant (Edited)" : "Assistant",
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
      continue;
    }

    if (role === "toolResult") {
      const tr = activeMsg as ToolResultMessage;
      const est = estimateContentTokens(tr.content);
      const toolName = tr.toolName || "tool";
      if (!isOmitted) {
        rawCategories.tool_results.tokens += est.tokens;
        rawCategories.tool_results.bytes += est.bytes;
        rawCategories.tool_results.itemCount += 1;
        if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += est.tokens;

        const stat = ensureToolStat(toolName);
        stat.resultTokens += est.tokens;
        stat.resultBytes += est.bytes;
      }

      browserItems.push({
        entryId: src.id,
        category: "tool_results",
        role: "toolResult",
        label: hasReplacement ? `${toolName} (Edited)` : `${toolName} result`,
        toolName,
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
      continue;
    }

    if (role === "bashExecution") {
      const est = estimateContentTokens(activeMsg);
      if (!isOmitted) {
        rawCategories.tool_results.tokens += est.tokens;
        rawCategories.tool_results.bytes += est.bytes;
        rawCategories.tool_results.itemCount += 1;
        if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += est.tokens;
      }
      browserItems.push({
        entryId: src.id,
        category: "tool_results",
        role: "bashExecution",
        label: "Bash Execution",
        toolName: "bash",
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
      continue;
    }

    if (role === "custom") {
      const est = estimateContentTokens((activeMsg as { content?: unknown }).content);
      if (!isOmitted) {
        rawCategories.injected.tokens += est.tokens;
        rawCategories.injected.bytes += est.bytes;
        rawCategories.injected.itemCount += 1;
        if (lastUsageSeenInProjection) trailingTokensAfterLastUsage += est.tokens;
      }
      browserItems.push({
        entryId: src.id,
        category: "injected",
        role: "custom",
        label: (activeMsg as { customType?: string }).customType || "Injected",
        timestamp: src.timestamp,
        estimatedTokens: isOmitted ? 0 : est.tokens,
        bytes: isOmitted ? 0 : est.bytes,
        preview: isOmitted ? `[Pruned] ${truncatePreview(est.text, 120)}` : truncatePreview(est.text),
        fullContent: est.text,
        prunable: !isOmitted,
        isPruned: isOmitted,
      });
    }
  }

  // 8. Determine whether any context_edit or compaction occurred AFTER the last provider usage
  let hasMutationAfterLastUsage = false;
  if (lastUsageEntryIndex >= 0) {
    for (let i = lastUsageEntryIndex + 1; i < branchEntries.length; i++) {
      const e = branchEntries[i];
      if (e.type === "context_edit" || e.type === "compaction" || e.type === "model_change") {
        hasMutationAfterLastUsage = true;
        break;
      }
    }
  }

  let anchorTokens: number | null = null;
  if (!hasMutationAfterLastUsage) {
    if (
      typeof liveUsage?.tokens === "number" &&
      liveUsage.tokens > 0 &&
      lastUsageAnchorTokens === null
    ) {
      anchorTokens = liveUsage.tokens;
    } else if (lastUsageAnchorTokens !== null && lastUsageAnchorTokens > 0) {
      anchorTokens = lastUsageAnchorTokens + trailingTokensAfterLastUsage;
    }
  }

  const normalized = normalizeCompositionToAnchor(rawCategories, anchorTokens, contextWindow);
  const occupancyTokens = normalized.totalTokens;
  const occupancyPercent = contextOccupancyPercent(occupancyTokens, contextWindow);

  // 9. Walk full branchEntries to compute turns, totals, strips, topTools, and lifecycle events
  const toolTimingByCallId = new Map<string, Extract<ContextLedgerRecord, { type: "tool_timing" }>>();
  for (const tt of ledgerToolTimings) {
    if (tt.toolCallId) toolTimingByCallId.set(tt.toolCallId, tt);
  }

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;
  let totalToolCalls = 0;
  let compactionCount = 0;
  let pruneCount = 0;

  let stripReasoningTokens = 0;
  let stripAnswerTokens = 0;
  let stripToolCallTokens = 0;
  let stripReasoningMs = 0;
  let stripAnswerMs = 0;
  let stripToolMs = 0;

  const turns: ContextTurnPoint[] = [];
  const events: ContextLifecycleEvent[] = [];
  const dailyBucketsMap = new Map<string, ContextDailyBucket>();

  const toDateKey = (isoOrMs: string | number | undefined): string => {
    const d = typeof isoOrMs === "number" ? new Date(isoOrMs) : new Date(isoOrMs ?? Date.now());
    if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    return d.toISOString().slice(0, 10);
  };

  const addToDailyBucket = (
    dateKey: string,
    delta: {
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
      toolCalls: number;
    },
  ) => {
    let bucket = dailyBucketsMap.get(dateKey);
    if (!bucket) {
      bucket = {
        date: dateKey,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCostUsd: 0,
        toolCalls: 0,
      };
      dailyBucketsMap.set(dateKey, bucket);
    }
    bucket.inputTokens += delta.inputTokens;
    bucket.outputTokens += delta.outputTokens;
    bucket.cacheReadTokens += delta.cacheReadTokens;
    bucket.cacheWriteTokens += delta.cacheWriteTokens;
    bucket.tokens +=
      delta.inputTokens + delta.outputTokens + delta.cacheReadTokens + delta.cacheWriteTokens;
    bucket.estimatedCostUsd = round4(bucket.estimatedCostUsd + delta.costUsd);
    bucket.toolCalls += delta.toolCalls;
  };

  let compactedPending = false;
  let prunedPending = false;
  let assistantTurnOrdinal = 0;
  let lastAssistantTimestampMs: number | null = null;
  const fallbackToolsTokens = toolSchemas.reduce((sum, t) => sum + t.estimatedTokens, 0);

  type LedgerTurnMetricRecord = Extract<ContextLedgerRecord, { type: "turn_metrics" }>;
  const LEDGER_TURN_TS_TOLERANCE_MS = 5_000;
  const ledgerTurnByEntryId = new Map<string, number>();
  ledgerTurnMetrics.forEach((rec, idx) => {
    if (rec.entryId && !ledgerTurnByEntryId.has(rec.entryId)) {
      ledgerTurnByEntryId.set(rec.entryId, idx);
    }
  });
  const usedLedgerTurnIndices = new Set<number>();
  let ledgerTurnCursor = 0;

  const matchLedgerTurn = (
    entryId: string,
    entryTimestampIso: string,
    am: AssistantMessage,
  ): LedgerTurnMetricRecord | undefined => {
    if (ledgerTurnMetrics.length === 0) return undefined;

    const byIdIdx = ledgerTurnByEntryId.get(entryId);
    if (byIdIdx !== undefined && !usedLedgerTurnIndices.has(byIdIdx)) {
      usedLedgerTurnIndices.add(byIdIdx);
      ledgerTurnCursor = Math.max(ledgerTurnCursor, byIdIdx + 1);
      return ledgerTurnMetrics[byIdIdx];
    }

    const msgTs =
      typeof am.timestamp === "number" && Number.isFinite(am.timestamp) ? am.timestamp : null;
    if (msgTs !== null) {
      for (let i = ledgerTurnCursor; i < ledgerTurnMetrics.length; i++) {
        if (usedLedgerTurnIndices.has(i)) continue;
        const candidate = ledgerTurnMetrics[i];
        if (candidate.entryId && candidate.entryId !== entryId) continue;
        if (candidate.messageTimestamp === msgTs) {
          usedLedgerTurnIndices.add(i);
          ledgerTurnCursor = Math.max(ledgerTurnCursor, i + 1);
          return candidate;
        }
      }
    }

    const entryTsMs = Date.parse(entryTimestampIso);
    if (!Number.isFinite(entryTsMs)) return undefined;

    let bestIdx = -1;
    let bestDelta = Infinity;
    for (let i = ledgerTurnCursor; i < ledgerTurnMetrics.length; i++) {
      if (usedLedgerTurnIndices.has(i)) continue;
      const candidate = ledgerTurnMetrics[i];
      if (candidate.entryId && candidate.entryId !== entryId) continue;
      if (
        msgTs !== null &&
        typeof candidate.messageTimestamp === "number" &&
        Number.isFinite(candidate.messageTimestamp) &&
        candidate.messageTimestamp !== msgTs
      ) {
        continue;
      }
      const candTsMs = Date.parse(candidate.ts);
      if (!Number.isFinite(candTsMs)) continue;
      const delta = Math.abs(candTsMs - entryTsMs);
      if (delta <= LEDGER_TURN_TS_TOLERANCE_MS && delta < bestDelta) {
        bestDelta = delta;
        bestIdx = i;
      } else if (candTsMs > entryTsMs + LEDGER_TURN_TS_TOLERANCE_MS) {
        break;
      }
    }

    if (bestIdx >= 0) {
      usedLedgerTurnIndices.add(bestIdx);
      ledgerTurnCursor = Math.max(ledgerTurnCursor, bestIdx + 1);
      return ledgerTurnMetrics[bestIdx];
    }
    return undefined;
  };

  for (let branchIdx = 0; branchIdx < branchEntries.length; branchIdx++) {
    const entry = branchEntries[branchIdx];
    if (entry.type === "compaction") {
      compactionCount++;
      compactedPending = true;
      const ledgerMatch = ledgerCompactions.find(
        (c) => c.tokensBefore === entry.tokensBefore && Math.abs(Date.parse(c.ts) - Date.parse(entry.timestamp)) < 30_000,
      );
      const tokensAfter =
        ledgerMatch?.tokensAfter ??
        estimateCompactionTokensAfter(
          branchEntries,
          branchIdx,
          entry,
          systemPromptSnapshot.estimatedTokens,
          fallbackToolsTokens,
        );
      events.push({
        id: entry.id,
        type: "compaction",
        timestamp: entry.timestamp,
        entryId: entry.id,
        label: `Compaction (${ledgerMatch?.reason ?? (entry.fromHook ? "hook" : "auto")})`,
        summary: truncatePreview(entry.summary || "Context compacted", 220),
        tokensBefore: entry.tokensBefore,
        tokensAfter,
        tokenDelta: tokensAfter - entry.tokensBefore,
        reason: ledgerMatch?.reason ?? "manual",
      });
      continue;
    }

    if (entry.type === "context_edit") {
      pruneCount++;
      prunedPending = true;
      const targetEntry = sessionManager?.getEntry(entry.targetId);
      let targetTokens = 0;
      if (targetEntry?.type === "message") {
        targetTokens = estimateContentTokens((targetEntry.message as { content?: unknown }).content).tokens;
      } else if (targetEntry?.type === "custom_message") {
        targetTokens = estimateContentTokens(targetEntry.content).tokens;
      }
      const newTokens = entry.replacement ? estimateContentTokens(entry.replacement.content).tokens : 0;
      events.push({
        id: entry.id,
        type: "prune",
        timestamp: entry.timestamp,
        entryId: entry.id,
        targetId: entry.targetId,
        label: entry.replacement === null ? "Pruned Entry" : "Edited Entry",
        summary:
          entry.replacement === null
            ? `Omitted entry ${entry.targetId} from model context`
            : `Replaced content of entry ${entry.targetId}`,
        tokensBefore: targetTokens,
        tokensAfter: newTokens,
        tokenDelta: newTokens - targetTokens,
      });
      continue;
    }

    if (entry.type === "branch_summary") {
      events.push({
        id: entry.id,
        type: "branch_summary",
        timestamp: entry.timestamp,
        entryId: entry.id,
        label: "Branch Summary",
        summary: truncatePreview(entry.summary || "Branch summarized", 220),
      });
      continue;
    }

    if (entry.type === "model_change") {
      events.push({
        id: entry.id,
        type: "model_switch",
        timestamp: entry.timestamp,
        entryId: entry.id,
        label: `${entry.provider}/${entry.modelId}`,
        summary: `Switched model to ${entry.provider}/${entry.modelId}`,
        metadata: { provider: entry.provider, modelId: entry.modelId },
      });
      continue;
    }

    if (entry.type === "custom_message") {
      const est = estimateContentTokens(entry.content);
      events.push({
        id: entry.id,
        type: "injection",
        timestamp: entry.timestamp,
        entryId: entry.id,
        label: entry.customType || "Custom Injection",
        summary: truncatePreview(est.text, 180),
        tokenDelta: est.tokens,
      });
      continue;
    }

    if (entry.type === "usage") {
      const inTok = entry.usage.input ?? 0;
      const outTok = entry.usage.output ?? 0;
      const crTok = entry.usage.cacheRead ?? 0;
      const cwTok = entry.usage.cacheWrite ?? 0;
      const costUsd = entry.usage.cost?.total ?? 0;
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalCacheReadTokens += crTok;
      totalCacheWriteTokens += cwTok;
      totalCostUsd += costUsd;
      addToDailyBucket(toDateKey(entry.timestamp), {
        inputTokens: inTok,
        outputTokens: outTok,
        cacheReadTokens: crTok,
        cacheWriteTokens: cwTok,
        costUsd,
        toolCalls: 0,
      });
      continue;
    }

    if (entry.type !== "message") continue;

    if (entry.message.role === "user" && typeof entry.message.content === "string") {
      const skill = parseSkillBlock(entry.message.content);
      if (skill) {
        const tok = estimateTextTokens(skill.content);
        events.push({
          id: `inj_${entry.id}`,
          type: "injection",
          timestamp: entry.timestamp,
          entryId: entry.id,
          label: `Skill: ${skill.name}`,
          summary: `Injected skill "${skill.name}" (~${tok} tokens)`,
          tokenDelta: tok,
        });
      }
      continue;
    }

    if (entry.message.role === "toolResult") {
      const tr = entry.message as ToolResultMessage;
      const toolName = tr.toolName || "tool";
      const stat = ensureToolStat(toolName);
      if (tr.isError) stat.errorCount++;

      const ledgerTiming = tr.toolCallId ? toolTimingByCallId.get(tr.toolCallId) : undefined;
      let durMs = ledgerTiming?.durationMs ?? 0;
      if (!durMs && typeof (tr as unknown as { durationMs?: number }).durationMs === "number") {
        durMs = (tr as unknown as { durationMs?: number }).durationMs ?? 0;
      }
      if (!durMs && lastAssistantTimestampMs !== null) {
        const trTs = tr.timestamp || Date.parse(entry.timestamp);
        if (Number.isFinite(trTs) && trTs >= lastAssistantTimestampMs) {
          durMs = Math.min(600_000, trTs - lastAssistantTimestampMs);
        }
      }

      if (durMs > 0) {
        stat.totalDurationMs += durMs;
        stat.timedCount += 1;
        stripToolMs += durMs;
        const lastTurn = turns.at(-1);
        if (lastTurn) {
          lastTurn.toolMs += durMs;
        }
      }
      continue;
    }

    if (entry.message.role === "assistant") {
      const am = entry.message as AssistantMessage;
      const ledgerTurn = matchLedgerTurn(entry.id, entry.timestamp, am);
      assistantTurnOrdinal++;

      const u = am.usage;
      const inTok = u?.input ?? ledgerTurn?.inputTokens ?? 0;
      const outTok = u?.output ?? ledgerTurn?.outputTokens ?? 0;
      const crTok = u?.cacheRead ?? ledgerTurn?.cacheReadTokens ?? 0;
      const cwTok = u?.cacheWrite ?? ledgerTurn?.cacheWriteTokens ?? 0;
      const costUsd = u?.cost?.total ?? ledgerTurn?.costUsd ?? 0;

      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalCacheReadTokens += crTok;
      totalCacheWriteTokens += cwTok;
      totalCostUsd += costUsd;

      let thinkingTok = u?.reasoning ?? ledgerTurn?.reasoningTokens ?? 0;
      let textTok = 0;
      let callTok = 0;
      let turnToolCalls = 0;

      if (Array.isArray(am.content)) {
        for (const block of am.content) {
          if (block.type === "thinking" && typeof block.thinking === "string") {
            if (!u?.reasoning && !ledgerTurn?.reasoningTokens) {
              thinkingTok += estimateTextTokens(block.thinking);
            }
          } else if (block.type === "text" && typeof block.text === "string") {
            textTok += estimateTextTokens(block.text);
          } else if (block.type === "toolCall") {
            turnToolCalls++;
            totalToolCalls++;
            const stat = ensureToolStat(block.name || "tool");
            stat.callCount++;
            const serialized = `${block.name}(${safeJsonStringify(block.arguments ?? {})})`;
            callTok += estimateTextTokens(serialized) + 6;
          }
        }
      }

      const answerTok =
        outTok > 0 ? Math.max(0, outTok - thinkingTok - callTok) : textTok;

      stripReasoningTokens += thinkingTok;
      stripAnswerTokens += answerTok;
      stripToolCallTokens += callTok;

      let reasoningMs = ledgerTurn?.reasoningMs ?? 0;
      let answerMs = ledgerTurn?.answerMs ?? 0;
      if (reasoningMs === 0 && answerMs === 0) {
        const msgDur = am.durationMs ?? ledgerTurn?.totalMs ?? 0;
        if (msgDur > 0) {
          const denom = thinkingTok + answerTok;
          if (denom > 0 && thinkingTok > 0) {
            reasoningMs = Math.round((msgDur * thinkingTok) / denom);
            answerMs = Math.max(0, msgDur - reasoningMs);
          } else {
            answerMs = msgDur;
          }
        }
      }
      stripReasoningMs += reasoningMs;
      stripAnswerMs += answerMs;

      const promptTok = inTok + crTok + cwTok;
      const turnContextTokens =
        promptTok > 0 ? promptTok : estimateContentTokens(am.content).tokens;
      const recordedTurnWindow = ledgerTurn?.provider === am.provider && ledgerTurn?.model === am.model
        ? ledgerTurn.contextWindow
        : undefined;
      const turnContextWindow = historicalContextWindow(modelCatalog, am.provider, am.model, recordedTurnWindow)
        || (am.provider === provider && am.model === modelId ? contextWindow : 0);
      const turnCacheHitRate = promptTok > 0 ? round4(crTok / promptTok) : 0;

      turns.push({
        turnIndex: assistantTurnOrdinal,
        timestamp: entry.timestamp,
        entryId: entry.id,
        inputTokens: inTok,
        outputTokens: outTok,
        cacheReadTokens: crTok,
        cacheWriteTokens: cwTok,
        reasoningTokens: thinkingTok,
        answerTokens: answerTok,
        contextTokens: turnContextTokens,
        contextWindow: turnContextWindow,
        occupancyPercent: contextOccupancyPercent(turnContextTokens, turnContextWindow),
        estimatedCostUsd: round4(costUsd),
        cacheHitRate: turnCacheHitRate,
        reasoningMs,
        answerMs,
        toolMs: 0,
        toolCalls: turnToolCalls,
        ...(compactedPending ? { compactedBefore: true } : {}),
        ...(prunedPending ? { prunedBefore: true } : {}),
      });

      addToDailyBucket(toDateKey(entry.timestamp || am.timestamp), {
        inputTokens: inTok,
        outputTokens: outTok,
        cacheReadTokens: crTok,
        cacheWriteTokens: cwTok,
        costUsd,
        toolCalls: turnToolCalls,
      });

      compactedPending = false;
      prunedPending = false;
      lastAssistantTimestampMs = am.timestamp || Date.parse(entry.timestamp);
    }
  }

  // Fallback totals from run_metrics.json if branchEntries had no billed assistant messages
  if (turns.length === 0 && runMetrics) {
    totalInputTokens = runMetrics.tokens?.input ?? 0;
    totalOutputTokens = runMetrics.tokens?.output ?? 0;
    totalCacheReadTokens = runMetrics.tokens?.cacheRead ?? 0;
    totalCacheWriteTokens = runMetrics.tokens?.cacheWrite ?? 0;
    totalCostUsd = runMetrics.estimatedCostUsd ?? 0;
    totalToolCalls = runMetrics.totalToolCalls ?? 0;
    for (const [name, count] of Object.entries(runMetrics.toolCallsByName ?? {})) {
      const stat = ensureToolStat(name);
      stat.callCount = Math.max(stat.callCount, count);
    }
  }

  const totalTokens =
    totalInputTokens + totalOutputTokens + totalCacheReadTokens + totalCacheWriteTokens;
  const promptTotal = totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens;
  const cacheHitRate = promptTotal > 0 ? round4(totalCacheReadTokens / promptTotal) : 0;
  const totalDurationMs = stripReasoningMs + stripAnswerMs + stripToolMs || runMetrics?.durationMs || 0;

  const totals: ContextTotals = {
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    cacheReadTokens: totalCacheReadTokens,
    cacheWriteTokens: totalCacheWriteTokens,
    totalTokens,
    estimatedCostUsd: round4(totalCostUsd),
    turns: turns.length,
    toolCalls: totalToolCalls,
    compactionCount,
    pruneCount,
    cacheHitRate,
    totalDurationMs,
  };

  // 10. Build Token & Timing dual strips (semantic 1-to-1 keys: reasoning, answers, tool_calls)
  const tokenStripTotal = stripReasoningTokens + stripAnswerTokens + stripToolCallTokens;
  const tokenStrip: ContextStripSummary = {
    total: tokenStripTotal,
    unit: "tokens",
    segments: [
      {
        key: "reasoning",
        label: "Reasoning",
        value: stripReasoningTokens,
        ratio: tokenStripTotal > 0 ? round4(stripReasoningTokens / tokenStripTotal) : 0,
      },
      {
        key: "answers",
        label: "Answers",
        value: stripAnswerTokens,
        ratio: tokenStripTotal > 0 ? round4(stripAnswerTokens / tokenStripTotal) : 0,
      },
      {
        key: "tool_calls",
        label: "Tool Calls",
        value: stripToolCallTokens,
        ratio: tokenStripTotal > 0 ? round4(stripToolCallTokens / tokenStripTotal) : 0,
      },
    ],
  };

  const timingStripTotal = stripReasoningMs + stripAnswerMs + stripToolMs;
  const timingStrip: ContextStripSummary = {
    total: timingStripTotal,
    unit: "ms",
    segments: [
      {
        key: "reasoning",
        label: "Reasoning",
        value: stripReasoningMs,
        ratio: timingStripTotal > 0 ? round4(stripReasoningMs / timingStripTotal) : 0,
      },
      {
        key: "answers",
        label: "Answers",
        value: stripAnswerMs,
        ratio: timingStripTotal > 0 ? round4(stripAnswerMs / timingStripTotal) : 0,
      },
      {
        key: "tool_calls",
        label: "Tool Runs",
        value: stripToolMs,
        ratio: timingStripTotal > 0 ? round4(stripToolMs / timingStripTotal) : 0,
      },
    ],
  };

  // 11. Build Top Tools sorted by total context footprint (resultTokens + schemaTokens)
  const topTools: TopToolUsageItem[] = Array.from(toolStats.entries())
    .map(([name, stat]) => ({
      name,
      schemaTokens: stat.schemaTokens,
      schemaBytes: stat.schemaBytes,
      callCount: stat.callCount,
      errorCount: stat.errorCount,
      resultTokens: stat.resultTokens,
      resultBytes: stat.resultBytes,
      avgDurationMs: stat.timedCount > 0 ? Math.round(stat.totalDurationMs / stat.timedCount) : 0,
      totalDurationMs: Math.round(stat.totalDurationMs),
    }))
    .sort(
      (a, b) =>
        b.resultTokens + b.schemaTokens - (a.resultTokens + a.schemaTokens) ||
        b.callCount - a.callCount ||
        a.name.localeCompare(b.name),
    );

  // 12. Fleet Snapshot
  const fleet = buildFleetSnapshot(
    pilabHomeDir,
    sessionId,
    options.swarmSnapshot ?? null,
    modelInfo,
    occupancyTokens,
    totals,
    modelCatalog,
  );

  // 13. Sort lifecycle events chronologically
  events.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const updatedAt =
    turns.at(-1)?.timestamp ??
    branchEntries.at(-1)?.timestamp ??
    saved?.updatedAt ??
    runMetrics?.finishedAt ??
    runMetrics?.startedAt ??
    new Date().toISOString();

  if (dailyBucketsMap.size === 0 && (totalTokens > 0 || totalToolCalls > 0 || totalCostUsd > 0)) {
    addToDailyBucket(toDateKey(updatedAt), {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cacheReadTokens: totalCacheReadTokens,
      cacheWriteTokens: totalCacheWriteTokens,
      costUsd: totalCostUsd,
      toolCalls: totalToolCalls,
    });
  }
  const dailyBuckets: Record<string, ContextDailyBucket> = Object.fromEntries(
    Array.from(dailyBucketsMap.entries()).sort(([a], [b]) => a.localeCompare(b)),
  );

  return {
    sessionId,
    nativeId,
    title,
    workspaceDir,
    model: modelInfo,
    updatedAt,
    isLive,
    occupancy: {
      tokens: occupancyTokens,
      contextWindow,
      percent: occupancyPercent,
      source: normalized.source,
    },
    totals,
    composition: normalized.composition,
    topTools,
    tokenStrip,
    timingStrip,
    turns,
    events,
    systemPrompt: systemPromptSnapshot,
    toolSchemas,
    browserItems,
    fleet,
    dailyBuckets,
  };
}

export function analyzeQuickContext(options: AnalyzeSessionOptions): QuickContextSnapshot {
  const full = analyzeSessionContext(options);
  return {
    sessionId: full.sessionId,
    model: full.model,
    occupancy: full.occupancy,
    composition: full.composition,
    recentTurns: full.turns.slice(-5),
    totals: full.totals,
    updatedAt: full.updatedAt,
  };
}

export async function compactSessionContext(
  options: CompactSessionOptions,
): Promise<CompactContextResult> {
  const before = analyzeSessionContext(options);
  const customInstructions = options.customInstructions?.trim() || undefined;
  const result = await options.liveHandle.session.compact(customInstructions);
  const after = analyzeSessionContext(options);
  return {
    compacted: true,
    tokensBefore: result.tokensBefore || before.occupancy.tokens,
    tokensAfter: result.estimatedTokensAfter ?? after.occupancy.tokens,
    summary: result.summary,
    snapshot: after,
  };
}

export function pruneSessionContextEntry(options: PruneSessionEntryOptions): PruneContextResult {
  const { pilabHomeDir, sessionId, entryId, replacementText, liveHandle, history } = options;
  if (!entryId || entryId.startsWith("__")) {
    throw new Error(`Entry "${entryId}" is a synthetic context block and cannot be pruned.`);
  }

  const saved = history?.get(sessionId);
  const nativeId = liveHandle?.sessionId ?? saved?.nativeId ?? sessionId;
  const workspaceDir = liveHandle?.sessionWorkspace ?? saved?.workspaceDir ?? options.workspaceDir ?? "";

  let sessionManager: SessionManager | null = null;
  if (liveHandle?.session?.sessionManager) {
    sessionManager = liveHandle.session.sessionManager;
  } else {
    const located = findPiSessionFile(pilabHomeDir, sessionId, nativeId, workspaceDir);
    if (located) {
      sessionManager = SessionManager.open(located.file, located.sessionsDir);
    }
  }

  if (!sessionManager) {
    throw new Error(`Session "${sessionId}" has no persisted Pi session transcript to prune.`);
  }

  const target = sessionManager.getEntry(entryId);
  if (!target) {
    throw new Error(`Entry "${entryId}" was not found in session "${sessionId}".`);
  }
  if (target.type !== "message" && target.type !== "custom_message") {
    throw new Error(`Entry "${entryId}" of type "${target.type}" cannot be pruned.`);
  }

  let replacement: ContextEditEntry["replacement"] = null;
  if (typeof replacementText === "string") {
    if (target.type === "message") {
      const role = target.message.role;
      if (role === "assistant" || role === "toolResult") {
        replacement = { content: [{ type: "text", text: replacementText }] };
      } else {
        replacement = { content: replacementText };
      }
    } else {
      replacement = { content: replacementText };
    }
  }

  const editEntryId = sessionManager.appendContextEdit(entryId, replacement);
  if (liveHandle?.session) {
    liveHandle.session.refreshContext();
  }

  const snapshot = analyzeSessionContext(options);
  return {
    pruned: true,
    entryId,
    editEntryId,
    snapshot,
  };
}
