import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentSessionEvent, SessionStats } from "@earendil-works/pi-coding-agent";
import type { KernelExecutionResult } from "./runtime-client.js";

export function profile(tools: boolean, skills: boolean) {
  return tools ? (skills ? "full" : "tools-only") : skills ? "skills-only" : "bare";
}

export interface RunMetricsSnapshot {
  runId: string;
  webSessionId?: string;
  workspaceId?: string;
  kernelId?: string;
  generation?: string;
  model?: string;
  contextUsage?: SessionStats["contextUsage"];
  thinkingLevel?: string;
  sessionId: string;
  mode: ReturnType<typeof profile>;
  enableCustomTools: boolean;
  enableSkills: boolean;
  activeTools: string[];
  activeSkills: string[];
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  totalToolCalls: number;
  toolCallsByName: Record<string, number>;
  codeExecutions: {
    total: number;
    succeeded: number;
    failed: number;
    successRate: number | null;
    firstTrySuccessRate: number | null;
    selfCorrectionCount: number;
  };
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  estimatedCostUsd: number;
}

interface TrajectoryEntry {
  ts: string;
  event: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  summary?: string;
}

export class SessionMetricsTracker {
  private startedAtMs = Date.now();
  private startedAtIso = new Date(this.startedAtMs).toISOString();
  private totalToolCalls = 0;
  private readonly toolCallsByName: Record<string, number> = {};
  private codeTotal = 0;
  private codeSucceeded = 0;
  private codeFailed = 0;
  private selfCorrectionCount = 0;
  private readonly failedTools = new Set<string>();
  private firstAttempts = 0;
  private firstSuccesses = 0;
  private firstCall?: string;
  readonly runId = randomUUID();
  readonly archiveDir: string;
  private readonly trajectoryPath: string;
  private readonly metricsPath: string;

  constructor(
    private readonly meta: {
      sessionId: string;
      webSessionId?: string;
      sessionWorkspace: string;
      archiveRoot?: string;
      baseline?: SessionStats;
      workspaceId?: string;
      kernelId?: string;
      generation?: string;
      model?: string;
      thinkingLevel?: string;
      enableCustomTools: boolean;
      enableSkills: boolean;
      activeTools: string[];
      activeSkills: string[];
    },
  ) {
    this.archiveDir = meta.archiveRoot ? path.join(meta.archiveRoot, this.runId) : meta.sessionWorkspace;
    fs.mkdirSync(meta.sessionWorkspace, { recursive: true });
    this.trajectoryPath = path.join(meta.sessionWorkspace, "trajectory.jsonl");
    this.metricsPath = path.join(meta.sessionWorkspace, "run_metrics.json");
  }

  startClock() {
    this.startedAtMs = Date.now();
    this.startedAtIso = new Date(this.startedAtMs).toISOString();
  }

  private appendTrajectory(entry: TrajectoryEntry): void {
    fs.mkdirSync(this.archiveDir, { recursive: true });
    const line = JSON.stringify({ ...entry, sessionId: this.meta.sessionId, runId: this.runId }) + "\n";
    fs.appendFileSync(this.trajectoryPath, line);
    if (this.archiveDir !== this.meta.sessionWorkspace)
      fs.appendFileSync(path.join(this.archiveDir, "trajectory.jsonl"), line);
  }

  handleEvent(event: AgentSessionEvent): void {
    const now = new Date().toISOString();

    if (event.type === "tool_execution_start") {
      if (event.toolName === "execute_python" || event.toolName === "bash") this.firstCall ??= event.toolCallId;
      this.totalToolCalls += 1;
      this.toolCallsByName[event.toolName] = (this.toolCallsByName[event.toolName] ?? 0) + 1;
      this.appendTrajectory({
        ts: now,
        event: "tool_start",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        summary: this.summarizeArgs(event.args),
      });
    } else if (event.type === "tool_execution_end") {
      const isCodeTool = event.toolName === "execute_python" || event.toolName === "bash";
      let codeErrored = Boolean(event.isError);

      if (event.toolName === "execute_python" && event.result?.details) {
        const details = event.result.details as Partial<KernelExecutionResult>;
        if (details.status === "error" || details.status === "timeout") {
          codeErrored = true;
        }
      }

      if (isCodeTool) {
        if (event.toolCallId === this.firstCall) {
          this.firstAttempts++;
          if (!codeErrored) this.firstSuccesses++;
        }
        this.codeTotal += 1;
        if (codeErrored) {
          this.codeFailed += 1;
          this.failedTools.add(event.toolName);
        } else {
          this.codeSucceeded += 1;
          if (this.failedTools.delete(event.toolName)) {
            this.selfCorrectionCount += 1;
          }
        }
      }

      this.appendTrajectory({
        ts: now,
        event: "tool_end",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        isError: codeErrored,
        summary: this.summarizeToolResult(event.result),
      });
    } else if (event.type === "agent_end") {
      this.firstCall = undefined;
      this.failedTools.clear();
      this.appendTrajectory({
        ts: now,
        event: "agent_end",
        summary: `willRetry=${event.willRetry}`,
      });
    }
  }

  snapshot(stats?: SessionStats, finished = false): RunMetricsSnapshot {
    const mode = profile(this.meta.enableCustomTools, this.meta.enableSkills);
    const base = this.meta.baseline;
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    if (stats)
      for (const key of Object.keys(tokens) as (keyof typeof tokens)[]) {
        tokens[key] = stats.tokens[key] - (base?.tokens[key] ?? 0);
      }
    return {
      sessionId: this.meta.sessionId,
      ...(this.meta.webSessionId ? { webSessionId: this.meta.webSessionId } : {}),
      runId: this.runId,
      workspaceId: this.meta.workspaceId,
      kernelId: this.meta.kernelId,
      generation: this.meta.generation,
      model: this.meta.model,
      ...(stats?.contextUsage ? { contextUsage: stats.contextUsage } : {}),
      thinkingLevel: this.meta.thinkingLevel,
      mode,
      enableCustomTools: this.meta.enableCustomTools,
      enableSkills: this.meta.enableSkills,
      activeTools: this.meta.activeTools,
      activeSkills: this.meta.activeSkills,
      startedAt: this.startedAtIso,
      ...(finished ? { finishedAt: new Date().toISOString() } : {}),
      durationMs: Date.now() - this.startedAtMs,
      totalToolCalls: this.totalToolCalls,
      toolCallsByName: { ...this.toolCallsByName },
      codeExecutions: {
        total: this.codeTotal,
        succeeded: this.codeSucceeded,
        failed: this.codeFailed,
        successRate: this.codeTotal ? this.codeSucceeded / this.codeTotal : null,
        firstTrySuccessRate: this.firstAttempts ? this.firstSuccesses / this.firstAttempts : null,
        selfCorrectionCount: this.selfCorrectionCount,
      },
      tokens,
      estimatedCostUsd: stats ? stats.cost - (base?.cost ?? 0) : 0,
    };
  }

  save(stats?: SessionStats, finished = true): RunMetricsSnapshot {
    fs.mkdirSync(this.archiveDir, { recursive: true });
    const snap = this.snapshot(stats, finished);
    const json = JSON.stringify(snap, null, 2);
    fs.writeFileSync(this.metricsPath, json);
    if (this.archiveDir !== this.meta.sessionWorkspace)
      fs.writeFileSync(path.join(this.archiveDir, "run_metrics.json"), json);
    return snap;
  }

  private summarizeArgs(args: unknown): string {
    try {
      const raw = JSON.stringify(args ?? {});
      return raw.length > 260 ? raw.slice(0, 257) + "..." : raw;
    } catch {
      return "";
    }
  }

  private summarizeToolResult(result: unknown): string {
    if (!result || typeof result !== "object") return "";
    const content = (result as { content?: Array<{ type?: string; text?: string }> }).content;
    const text = content?.find((c) => c.type === "text")?.text ?? "";
    return text.length > 300 ? text.slice(0, 297) + "..." : text;
  }
}
