import fs from "node:fs";
import path from "node:path";
import type { AgentSessionEvent, SessionStats } from "@earendil-works/pi-coding-agent";
import type { KernelExecutionResult } from "./runtime-client.js";

export interface RunMetricsSnapshot {
  sessionId: string;
  mode: "full" | "bare" | "custom";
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
    firstTrySuccessRate: number;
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
  private readonly startedAtMs = Date.now();
  private readonly startedAtIso = new Date(this.startedAtMs).toISOString();
  private totalToolCalls = 0;
  private readonly toolCallsByName: Record<string, number> = {};
  private codeTotal = 0;
  private codeSucceeded = 0;
  private codeFailed = 0;
  private selfCorrectionCount = 0;
  private lastCodeFailed = false;
  private readonly trajectoryPath: string;
  private readonly metricsPath: string;

  constructor(
    private readonly meta: {
      sessionId: string;
      sessionWorkspace: string;
      enableCustomTools: boolean;
      enableSkills: boolean;
      activeTools: string[];
      activeSkills: string[];
    },
  ) {
    fs.mkdirSync(meta.sessionWorkspace, { recursive: true });
    this.trajectoryPath = path.join(meta.sessionWorkspace, "trajectory.jsonl");
    this.metricsPath = path.join(meta.sessionWorkspace, "run_metrics.json");
  }

  private appendTrajectory(entry: TrajectoryEntry): void {
    fs.appendFileSync(this.trajectoryPath, JSON.stringify(entry) + "\n", "utf-8");
  }

  handleEvent(event: AgentSessionEvent): void {
    const now = new Date().toISOString();

    if (event.type === "tool_execution_start") {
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
        this.codeTotal += 1;
        if (codeErrored) {
          this.codeFailed += 1;
          this.lastCodeFailed = true;
        } else {
          this.codeSucceeded += 1;
          if (this.lastCodeFailed) {
            this.selfCorrectionCount += 1;
            this.lastCodeFailed = false;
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
      this.appendTrajectory({
        ts: now,
        event: "agent_end",
        summary: `willRetry=${event.willRetry}`,
      });
    }
  }

  snapshot(stats?: SessionStats, finished = false): RunMetricsSnapshot {
    const mode: RunMetricsSnapshot["mode"] =
      this.meta.enableCustomTools && this.meta.enableSkills
        ? "full"
        : !this.meta.enableCustomTools && !this.meta.enableSkills
          ? "bare"
          : "custom";

    const firstTrySuccessRate =
      this.codeTotal > 0 ? Number((this.codeSucceeded / this.codeTotal).toFixed(4)) : 1;

    return {
      sessionId: this.meta.sessionId,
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
        firstTrySuccessRate,
        selfCorrectionCount: this.selfCorrectionCount,
      },
      tokens: stats?.tokens ?? {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
      estimatedCostUsd: stats?.cost ?? 0,
    };
  }

  save(stats?: SessionStats, finished = true): RunMetricsSnapshot {
    const snap = this.snapshot(stats, finished);
    fs.writeFileSync(this.metricsPath, JSON.stringify(snap, null, 2), "utf-8");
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
