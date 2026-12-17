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

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size_bytes?: number;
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

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  isReasoningStreaming?: boolean;
  reasoningDurationSec?: number;
  toolCalls?: ToolCallItem[];
  attachments?: string[];
  generatedFiles?: GeneratedFileRecord[];
  createdAt: string;
  isStreaming?: boolean;
}

export interface SessionRecord {
  id: string;
  deletion?: "pending" | "failed";
  title: string;
  workspaceDir: string;
  workspaceName: string;
  mode: Profile;
  updatedAt: string;
  isDemo?: boolean;
  messages: ChatMessage[];
  plan: PlanDocument | null;
  artifacts: ArtifactRecord[];
  experiments: ExperimentEntry[];
  metrics: RunMetricsSnapshot | null;
  reportMarkdown: string | null;
  files: WorkspaceFileEntry[];
  agentFiles: GeneratedFileRecord[];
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
