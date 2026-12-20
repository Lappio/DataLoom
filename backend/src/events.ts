import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { RunMetricsSnapshot } from "./metrics.js";
import type { SwarmSnapshot, SwarmStreamEvent } from "./swarm/types.js";
import type { ArtifactRecord } from "./tools/register_artifact.js";
import type { PlanDocument } from "./tools/update_plan.js";

export type { SwarmStreamEvent };

export type PiLabStreamEvent =
  | { type: "session_title"; title: string }
  | { type: "session_ready"; sessionId: string; activeTools: string[]; activeSkills: string[]; mode: string }
  | { type: "swarm_activated"; snapshot: SwarmSnapshot }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_end"; toolCallId: string; toolName: string; isError: boolean; text: string; details?: unknown }
  | { type: "plan_update"; plan: PlanDocument }
  | { type: "artifact_registered"; artifact: ArtifactRecord; artifacts: ArtifactRecord[] }
  | { type: "context_usage"; tokens: number | null; contextWindow: number; percent: number | null }
  | {
      type: "compaction_end";
      reason: string;
      tokensBefore: number;
      tokensAfter?: number;
      summary?: string;
      aborted?: boolean;
    }
  | { type: "metrics"; metrics: RunMetricsSnapshot }
  | { type: "done"; finalText: string; metrics: RunMetricsSnapshot }
  | { type: "error"; message: string };

export function forwardEvent(event: AgentSessionEvent, emit: (ev: PiLabStreamEvent) => void) {
  if (event.type === "message_update") {
    const sub = event.assistantMessageEvent;
    if (sub.type === "text_delta") {
      emit({ type: "text_delta", delta: sub.delta });
    } else if (sub.type === "thinking_delta") {
      emit({ type: "thinking_delta", delta: sub.delta });
    }
  } else if (event.type === "tool_execution_start") {
    emit({
      type: "tool_start",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      args: event.args,
    });
  } else if (event.type === "tool_execution_end") {
    const contentArr = (event.result?.content ?? []) as Array<{ type?: string; text?: string }>;
    const text = contentArr
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
    emit({
      type: "tool_end",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      isError: Boolean(event.isError),
      text,
      details: event.result?.details,
    });
  } else if (event.type === "compaction_end") {
    emit({
      type: "compaction_end",
      reason: event.reason,
      tokensBefore: event.result?.tokensBefore ?? 0,
      ...(event.result?.estimatedTokensAfter !== undefined
        ? { tokensAfter: event.result.estimatedTokensAfter }
        : {}),
      ...(event.result?.summary ? { summary: event.result.summary } : {}),
      ...(event.aborted ? { aborted: true } : {}),
    });
  }
}
