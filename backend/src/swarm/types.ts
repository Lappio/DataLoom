import type { PiLabStreamEvent } from "../events.js";

export type SwarmMemberRole = "coordinator" | "worker";
export type SwarmMemberState = "working" | "waiting" | "stopped" | "killed";
export type SwarmWorkspaceMode = "inherit" | "share" | "branch";

export interface SwarmModelRef {
  provider: string;
  model: string;
}

export interface SwarmMemberStats {
  turns: number;
  toolCalls: number;
  tokens: number;
  costUsd: number;
}

export interface SwarmMemberRecord {
  name: string;
  role: SwarmMemberRole;
  state: SwarmMemberState;
  parentName: string | null;
  workspaceMode: SwarmWorkspaceMode;
  workspaceDir: string;
  outputSubdir: string;
  kernelId: string;
  model: SwarmModelRef | null;
  currentActivity?: string;
  lastError?: string;
  lastReadSeq: number;
  createdAt: string;
  updatedAt: string;
  stats: SwarmMemberStats;
}

export type SwarmBoardMessageKind = "brief" | "message" | "status" | "system";

export interface SwarmBoardMessage {
  seq: number;
  id: string;
  from: string;
  mentions: string[];
  content: string;
  kind: SwarmBoardMessageKind;
  createdAt: string;
}

export type SwarmWorkGroupStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface SwarmWorkGroup {
  id: string;
  title: string;
  status: SwarmWorkGroupStatus;
  owners: string[];
  summary?: string;
  updatedAt: string;
}

export type SwarmTimelineItemKind = "figure" | "report" | "model" | "data";

export interface SwarmTimelineItem {
  id: string;
  workerName: string;
  kind: SwarmTimelineItemKind;
  path: string;
  title: string;
  description?: string;
  createdAt: string;
}

export interface SwarmWorkerToolCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
  isError?: boolean;
  text?: string;
  details?: unknown;
  status: "running" | "done" | "error";
}

export interface SwarmWorkerMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  toolCalls?: SwarmWorkerToolCall[];
  createdAt: string;
  isStreaming?: boolean;
}

export interface SwarmSnapshot {
  swarmId: string;
  sessionId: string;
  active: boolean;
  title: string;
  goal: string;
  pausedReason?: string;
  workGroups: SwarmWorkGroup[];
  members: SwarmMemberRecord[];
  board: SwarmBoardMessage[];
  timeline: SwarmTimelineItem[];
  workerMessages: Record<string, SwarmWorkerMessage[]>;
  updatedAt: string;
}

export interface SwarmSummary {
  title: string;
  workingCount: number;
  waitingCount: number;
  totalMembers: number;
}

export type SwarmStreamEvent =
  | { type: "swarm_snapshot"; snapshot: SwarmSnapshot }
  | {
      type: "swarm_updated";
      title: string;
      goal: string;
      workGroups: SwarmWorkGroup[];
      active: boolean;
      pausedReason?: string;
      updatedAt: string;
    }
  | { type: "swarm_member_status"; member: SwarmMemberRecord }
  | { type: "swarm_board_message"; message: SwarmBoardMessage }
  | { type: "swarm_timeline_item"; item: SwarmTimelineItem }
  | {
      type: "swarm_worker_event";
      workerName: string;
      turnId: string;
      event: PiLabStreamEvent;
    }
  | {
      type: "swarm_coordinator_turn";
      phase: "start" | "event" | "end";
      messageId: string;
      event?: PiLabStreamEvent;
      finalText?: string;
      error?: string;
    };
