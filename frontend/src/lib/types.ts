export type Profile = "full" | "tools-only" | "skills-only" | "bare";

export type PlanStepStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface PlanStep {
  id: string;
  title: string;
  status: PlanStepStatus;
  note?: string;
}

export interface PlanDocument {
  goal: string;
  updated_at: string;
  progress_pct: number;
  completed_count: number;
  total_count: number;
  steps: PlanStep[];
}

export type ArtifactKind = "figure" | "model" | "report" | "data" | "other";

export interface ArtifactRecord {
  id: string;
  path: string;
  kind: ArtifactKind;
  title: string;
  description: string;
  size_bytes: number;
  created_at: string;
  metrics?: Record<string, number | string>;
  /** Optional inline preview URL for local/demo showcase */
  previewUrl?: string;
}

export interface ExperimentEntry {
  exp_id: string;
  web_session_id?: string;
  session_id?: string;
  run_id?: string;
  worker_name?: string;
  timestamp?: string;
  model: string;
  preprocessing?: string;
  features?: string;
  params?: Record<string, unknown>;
  cv_metrics?: Record<string, number>;
  test_metrics?: Record<string, number>;
  notes?: string;
  issues?: string;
}

export interface RunMetricsSnapshot {
  sessionId: string;
  mode: Profile | "custom";
  runId?: string;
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
    successRate?: number | null;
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

export interface ToolCallItem {
  id: string;
  name: string;
  args: Record<string, unknown>;
  state: "input-available" | "output-available" | "output-error";
  outputText?: string;
  errorText?: string;
  details?: unknown;
}

export interface PickDirectoryResponse {
  path: string | null;
  cancelled: boolean;
  supported: boolean;
  error?: string;
}

export type GeneratedFileKind = "report" | "figure" | "data" | "code" | "file";

export interface GeneratedFileRecord {
  path: string;
  name: string;
  kind: GeneratedFileKind;
  title?: string;
  description?: string;
  sizeBytes?: number;
  createdAt?: string;
  previewUrl?: string;
}

export interface RetryAttachmentRecord {
  id: string;
  file: File;
  uploadedFilename?: string;
  uploadedSessionId?: string;
  conflictPolicy?: "reject" | "rename" | "overwrite";
  resolution?: "created" | "renamed" | "overwritten";
}

export interface RetryMessagePayload {
  /** Original trimmed user prompt text before attachment header expansion. */
  trimmedDraft: string;
  /** Exact prompt sent to the backend chat endpoint. */
  finalPrompt: string;
  /** Uploaded filenames attached to this message. */
  uploadedNames: string[];
  /** Preserved File references & upload metadata in case retry needs re-upload. */
  files: RetryAttachmentRecord[];
  /** Whether this turn requested Swarm mode. */
  isSwarmCommand?: boolean;
}

export type ChatMessageSendStatus = "failed" | "retrying";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  isReasoningStreaming?: boolean;
  reasoningDurationSec?: number;
  toolSummary?: { total: number; failed: number };
  toolCalls?: ToolCallItem[];
  attachments?: string[];
  generatedFiles?: GeneratedFileRecord[];
  createdAt: string;
  isStreaming?: boolean;
  sendStatus?: ChatMessageSendStatus;
  sendError?: string;
  retryPayload?: RetryMessagePayload;
}

export interface ProjectMetadata {
  key: string;
  workspaceDir: string;
  name: string;
  displayName: string;
  instructions: string;
  notes: string;
  defaultMode: Profile;
  archived: boolean;
  archivedAt?: string;
  sessionCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface SessionRecord {
  id: string;
  nativeId?: string;
  localDraft?: boolean;
  temporary?: boolean;
  deletion?: "pending" | "failed";
  title: string;
  workspaceDir: string;
  workspaceName: string;
  mode: Profile;
  updatedAt: string;
  messages: ChatMessage[];
  plan: PlanDocument | null;
  artifacts: ArtifactRecord[];
  experiments: ExperimentEntry[];
  metrics: RunMetricsSnapshot | null;
  reportMarkdown: string | null;
  agentFiles: GeneratedFileRecord[];
  hasSwarm?: boolean;
  swarmSummary?: SwarmSummary | null;
}

export type SwarmMemberRole = "coordinator" | "worker";

export type SwarmMemberState = "working" | "waiting" | "stopped" | "killed";

export type SwarmWorkspaceMode = "inherit" | "share" | "branch";

export interface SwarmMemberModel {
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
  parentName?: string | null;
  workspaceMode: SwarmWorkspaceMode;
  workspaceDir: string;
  outputSubdir?: string;
  kernelId: string;
  model: SwarmMemberModel | null;
  currentActivity?: string;
  lastError?: string;
  lastReadSeq?: number;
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

export type SwarmWorkGroupStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "blocked";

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
  isReasoningStreaming?: boolean;
  reasoningDurationSec?: number;
  toolCalls?: Array<ToolCallItem | SwarmWorkerToolCall>;
  createdAt: string;
  isStreaming?: boolean;
}

export interface SwarmNormalizedWorkerMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  isReasoningStreaming?: boolean;
  reasoningDurationSec?: number;
  toolCalls?: ToolCallItem[];
  createdAt: string;
  isStreaming?: boolean;
}

export interface SwarmSummary {
  title: string;
  workingCount: number;
  waitingCount: number;
  totalMembers: number;
}

export interface SwarmSnapshot {
  swarmId: string;
  sessionId: string;
  active: boolean;
  title: string;
  goal: string;
  pausedReason?: string | null;
  workGroups: SwarmWorkGroup[];
  members: SwarmMemberRecord[];
  board: SwarmBoardMessage[];
  timeline: SwarmTimelineItem[];
  workerMessages?: Record<string, SwarmWorkerMessage[]>;
  updatedAt: string;
}

export interface BackendHealth {
  status: string;
  provider: string | null;
  model: string | null;
  hasConfiguredAuth: boolean;
  resolutionSource?: "explicit" | "settings" | "available" | "none";
  pilabHomeDir?: string;
  enableCustomTools: boolean;
  enableSkills: boolean;
  activeAgentSessions: number;
  runtime: {
    status: string;
    active_sessions?: number;
  };
}

export interface ProviderModelItem {
  id: string;
  name: string;
  contextWindow?: number;
}

export interface ProviderConfigItem {
  id: string;
  name: string;
  description: string;
  placeholder: string;
  configured: boolean;
  authSource: string | null;
  accountLabel?: string | null;
  supportsApiKey?: boolean;
  supportsOAuth?: boolean;
  isCustom?: boolean;
  baseUrl?: string | null;
  apiProtocol?: string | null;
  models: ProviderModelItem[];
}

export interface ProvidersStateResponse {
  agentDir: string;
  defaultProvider: string | null;
  defaultModel: string | null;
  activeProvider: string | null;
  activeModel: string | null;
  hasConfiguredAuth: boolean;
  resolutionSource: string;
  providers: ProviderConfigItem[];
}
