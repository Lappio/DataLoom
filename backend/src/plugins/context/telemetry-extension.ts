import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ExtensionFactory, ToolInfo } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionContext } from "../../core/session-context.js";
import type { PiLabStreamEvent } from "../../events.js";
import {
  byteLength,
  estimateContentTokens,
  estimateTextTokens,
  inferContextWindow,
  round2,
  safeJsonStringify,
} from "./token-estimator.js";
import type { ContextLedgerRecord, LedgerToolSchemaSnapshot } from "./types.js";

export const CONTEXT_LEDGER_FILENAME = "context_ledger.jsonl";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function ledgerPathForStateDir(stateDir: string): string {
  return path.join(stateDir, CONTEXT_LEDGER_FILENAME);
}

export function readContextLedger(stateDir: string): ContextLedgerRecord[] {
  const filePath = ledgerPathForStateDir(stateDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const records: ContextLedgerRecord[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as ContextLedgerRecord;
        if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
          records.push(parsed);
        }
      } catch {
        // Ignore truncated trailing JSONL line
      }
    }
    return records;
  } catch {
    return [];
  }
}

function appendLedgerRecord(filePath: string, record: ContextLedgerRecord): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(record) + "\n", "utf-8");
  } catch {
    // Telemetry must never crash an agent turn
  }
}

function loadLastPromptSignature(filePath: string): { hash: string | null; toolsSig: string | null } {
  if (!fs.existsSync(filePath)) return { hash: null, toolsSig: null };
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const lines = raw.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const trimmed = lines[i].trim();
      if (!trimmed || !trimmed.includes('"prompt_snapshot"')) continue;
      try {
        const rec = JSON.parse(trimmed) as ContextLedgerRecord;
        if (rec.type === "prompt_snapshot") {
          return {
            hash: rec.hash,
            toolsSig: (rec.activeTools ?? []).join(","),
          };
        }
      } catch {
        // Ignore malformed line
      }
    }
  } catch {
    // Ignore read error
  }
  return { hash: null, toolsSig: null };
}

function buildToolSchemaSnapshot(tool: ToolInfo): LedgerToolSchemaSnapshot {
  const parametersJson = safeJsonStringify(tool.parameters ?? {});
  const description = tool.description ?? "";
  const combined = `${tool.name}\n${description}\n${parametersJson}`;
  return {
    name: tool.name,
    description,
    ...(tool.exposure ? { exposure: tool.exposure } : {}),
    bytes: byteLength(combined),
    estimatedTokens: estimateTextTokens(combined) + 12,
    parametersJson,
  };
}

function estimateProjectedMessageTokens(msg: unknown): number {
  if (!msg || typeof msg !== "object") return 0;
  const record = msg as Record<string, unknown>;
  const role = record.role;
  if (role === "system") return 0;
  if (role === "compactionSummary" || role === "branchSummary") {
    return typeof record.summary === "string" ? estimateTextTokens(record.summary) : 0;
  }
  if (role === "bashExecution") {
    if (record.excludeFromContext === true) return 0;
    return estimateContentTokens(record).tokens;
  }
  return estimateContentTokens(record.content).tokens;
}

function estimatePostCompactionTokens(
  extCtx: {
    sessionManager?: { buildSessionProjection?: () => { messages: unknown[] } };
    getSystemPrompt?: () => string;
  },
  pi: { getActiveTools: () => string[]; getAllTools: () => ToolInfo[] },
  summary: string,
): number {
  let total = 0;
  const systemPrompt = extCtx.getSystemPrompt?.() || "";
  if (systemPrompt) {
    total += estimateTextTokens(systemPrompt);
  }

  const activeSet = new Set(pi.getActiveTools());
  for (const tool of pi.getAllTools()) {
    if (activeSet.has(tool.name)) {
      total += buildToolSchemaSnapshot(tool).estimatedTokens;
    }
  }

  const projection = extCtx.sessionManager?.buildSessionProjection?.();
  if (projection && Array.isArray(projection.messages) && projection.messages.length > 0) {
    let sawSummary = false;
    for (const msg of projection.messages) {
      if (msg && typeof msg === "object") {
        const role = (msg as { role?: unknown }).role;
        if (role === "compactionSummary") sawSummary = true;
        if (role === "system" && !systemPrompt) {
          total += estimateContentTokens((msg as { content?: unknown }).content).tokens;
          continue;
        }
      }
      total += estimateProjectedMessageTokens(msg);
    }
    if (!sawSummary && summary) {
      total += estimateTextTokens(summary);
    }
    return total;
  }

  return total + estimateTextTokens(summary);
}

interface AssistantTimingState {
  startMs: number;
  reasoningStartMs: number | null;
  reasoningEndMs: number | null;
  answerStartMs: number | null;
  answerEndMs: number | null;
}

export function createContextTelemetryExtension(
  ctx: SessionContext,
  emit: (ev: PiLabStreamEvent) => void,
): ExtensionFactory {
  return (pi) => {
    const ledgerPath = ledgerPathForStateDir(ctx.stateDir);
    const persisted = loadLastPromptSignature(ledgerPath);
    let lastPromptHash: string | null = persisted.hash;
    let lastToolsSignature: string | null = persisted.toolsSig;
    let currentTiming: AssistantTimingState | null = null;
    const toolStartTimes = new Map<string, number>();

    pi.on("before_agent_start", (event, extCtx) => {
      try {
        const systemPrompt = event.systemPrompt || extCtx.getSystemPrompt() || "";
        const hash = sha256Hex(systemPrompt);
        const activeTools = pi.getActiveTools();
        const activeSet = new Set(activeTools);
        const toolsSig = activeTools.join(",");

        if (hash !== lastPromptHash || toolsSig !== lastToolsSignature) {
          lastPromptHash = hash;
          lastToolsSignature = toolsSig;

          const allTools = pi.getAllTools();
          const toolSchemas = allTools
            .filter((t) => activeSet.has(t.name))
            .map(buildToolSchemaSnapshot);

          let activeSkills: string[] = [];
          try {
            activeSkills = ctx.tracker?.snapshot().activeSkills ?? [];
          } catch {
            activeSkills = [];
          }

          appendLedgerRecord(ledgerPath, {
            type: "prompt_snapshot",
            ts: new Date().toISOString(),
            hash,
            systemPrompt,
            bytes: byteLength(systemPrompt),
            estimatedTokens: estimateTextTokens(systemPrompt),
            activeTools,
            activeSkills,
            toolSchemas,
          });
        }
      } catch {
        // Isolate telemetry failures
      }
    });

    pi.on("message_start", (event) => {
      if (event.message?.role === "assistant") {
        currentTiming = {
          startMs: Date.now(),
          reasoningStartMs: null,
          reasoningEndMs: null,
          answerStartMs: null,
          answerEndMs: null,
        };
      }
    });

    pi.on("message_update", (event) => {
      if (!currentTiming) return;
      const subType = event.assistantMessageEvent?.type;
      const now = Date.now();
      if (subType === "thinking_start" || subType === "thinking_delta") {
        currentTiming.reasoningStartMs ??= now;
        currentTiming.reasoningEndMs = now;
      } else if (subType === "thinking_end") {
        currentTiming.reasoningStartMs ??= now;
        currentTiming.reasoningEndMs = now;
      } else if (subType === "text_start" || subType === "text_delta") {
        currentTiming.answerStartMs ??= now;
        currentTiming.answerEndMs = now;
      } else if (subType === "text_end") {
        currentTiming.answerStartMs ??= now;
        currentTiming.answerEndMs = now;
      }
    });

    pi.on("message_end", (event, extCtx) => {
      if (event.message?.role !== "assistant") return;
      try {
        const msg = event.message as AssistantMessage;
        const now = Date.now();
        const timing = currentTiming;
        currentTiming = null;

        const rawTotalMs =
          typeof msg.durationMs === "number" && msg.durationMs >= 0
            ? msg.durationMs
            : timing
              ? Math.max(0, now - timing.startMs)
              : 0;

        let reasoningMs =
          timing && timing.reasoningStartMs !== null && timing.reasoningEndMs !== null
            ? Math.max(0, timing.reasoningEndMs - timing.reasoningStartMs)
            : 0;
        let answerMs =
          timing && timing.answerStartMs !== null && timing.answerEndMs !== null
            ? Math.max(0, timing.answerEndMs - timing.answerStartMs)
            : 0;

        // If stream deltas didn't distinguish phases, attribute total time sensibly
        if (reasoningMs === 0 && answerMs === 0 && rawTotalMs > 0) {
          answerMs = rawTotalMs;
        }

        const usage = msg.usage;
        const inputTokens = usage?.input ?? 0;
        const outputTokens = usage?.output ?? 0;
        const cacheReadTokens = usage?.cacheRead ?? 0;
        const cacheWriteTokens = usage?.cacheWrite ?? 0;
        const totalTokens =
          usage?.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
        const costUsd = usage?.cost?.total ?? 0;

        let reasoningTokens = usage?.reasoning ?? 0;
        if (!reasoningTokens && Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === "thinking" && typeof block.thinking === "string") {
              reasoningTokens += estimateTextTokens(block.thinking);
            }
          }
        }

        const provider = msg.provider || extCtx.model?.provider;
        const model = msg.model || extCtx.model?.id;
        const contextWindow =
          extCtx.model?.contextWindow ?? inferContextWindow(provider, model);

        const leafEntry = extCtx.sessionManager?.getLeafEntry?.();
        const entryId =
          leafEntry && leafEntry.type === "message" && leafEntry.message === event.message
            ? leafEntry.id
            : undefined;
        const messageTimestamp =
          typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)
            ? msg.timestamp
            : undefined;

        appendLedgerRecord(ledgerPath, {
          type: "turn_metrics",
          ts: new Date().toISOString(),
          ...(entryId ? { entryId } : {}),
          ...(messageTimestamp !== undefined ? { messageTimestamp } : {}),
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          contextWindow,
          reasoningMs,
          answerMs,
          totalMs: rawTotalMs,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          totalTokens,
          costUsd,
        });

        const liveUsage = extCtx.getContextUsage?.();
        const promptAnchor = inputTokens + cacheReadTokens + cacheWriteTokens;
        const reportedTokens =
          liveUsage?.tokens !== undefined && liveUsage.tokens !== null
            ? liveUsage.tokens
            : promptAnchor > 0
              ? promptAnchor
              : null;
        const effectiveWindow = liveUsage?.contextWindow ?? contextWindow;
        const reportedPercent =
          liveUsage?.percent !== undefined && liveUsage.percent !== null
            ? round2(liveUsage.percent)
            : reportedTokens !== null && effectiveWindow > 0
              ? round2((reportedTokens / effectiveWindow) * 100)
              : null;

        emit({
          type: "context_usage",
          tokens: reportedTokens,
          contextWindow: effectiveWindow,
          percent: reportedPercent,
        });
      } catch {
        // Isolate telemetry failures
      }
    });

    pi.on("tool_execution_start", (event) => {
      if (event.toolCallId) {
        toolStartTimes.set(event.toolCallId, Date.now());
      }
    });

    pi.on("tool_execution_end", (event) => {
      try {
        const started = event.toolCallId ? toolStartTimes.get(event.toolCallId) : undefined;
        if (event.toolCallId) {
          toolStartTimes.delete(event.toolCallId);
        }
        const durationMs =
          typeof event.durationMs === "number" && event.durationMs >= 0
            ? Math.round(event.durationMs)
            : started !== undefined
              ? Math.max(0, Date.now() - started)
              : 0;
        const { tokens, bytes } = estimateContentTokens(event.result?.content ?? event.result);

        appendLedgerRecord(ledgerPath, {
          type: "tool_timing",
          ts: new Date().toISOString(),
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          durationMs,
          resultBytes: bytes,
          resultTokens: tokens,
          isError: Boolean(event.isError),
        });
      } catch {
        // Isolate telemetry failures
      }
    });

    pi.on("session_compact", (event, extCtx) => {
      try {
        const tokensBefore = event.compactionEntry?.tokensBefore ?? 0;
        const summary = event.compactionEntry?.summary ?? "";
        const usageAfter = extCtx.getContextUsage?.();
        const tokensAfter =
          usageAfter?.tokens !== undefined && usageAfter.tokens !== null
            ? usageAfter.tokens
            : estimatePostCompactionTokens(extCtx, pi, summary);

        appendLedgerRecord(ledgerPath, {
          type: "compaction",
          ts: new Date().toISOString(),
          reason: event.reason,
          tokensBefore,
          tokensAfter,
          summary,
        });

        const contextWindow =
          usageAfter?.contextWindow ??
          extCtx.model?.contextWindow ??
          inferContextWindow(extCtx.model?.provider, extCtx.model?.id);
        const percent =
          usageAfter?.percent !== undefined && usageAfter.percent !== null
            ? round2(usageAfter.percent)
            : contextWindow > 0
              ? round2((tokensAfter / contextWindow) * 100)
              : null;

        // Note: `compaction_end` is emitted once by `forwardEvent()` in events.ts from
        // the session-level `compaction_end` event; emit only `context_usage` here to avoid duplicates.
        emit({
          type: "context_usage",
          tokens: tokensAfter,
          contextWindow,
          percent,
        });
      } catch {
        // Isolate telemetry failures
      }
    });
  };
}
