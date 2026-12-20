export type ContextCategoryKey =
  | "system"
  | "tools"
  | "user"
  | "injected"
  | "assistant"
  | "tool_results";

export const CONTEXT_CATEGORY_ORDER: readonly ContextCategoryKey[] = [
  "system",
  "tools",
  "injected",
  "user",
  "assistant",
  "tool_results",
] as const;

export const CONTEXT_CATEGORY_LABELS: Record<ContextCategoryKey, string> = {
  system: "System Prompt",
  tools: "Tool Schemas",
  injected: "Skills & Injected",
  user: "User Messages",
  assistant: "Assistant & Reasoning",
  tool_results: "Tool Results",
};

export interface ContextCategoryBreakdown {
  category: ContextCategoryKey;
  label: string;
  tokens: number;
  bytes: number;
  ratio: number;
  windowRatio: number;
  itemCount: number;
}

export interface ContextModelInfo {
  provider: string;
  modelId: string;
  contextWindow: number;
}

export interface ContextOccupancy {
  tokens: number;
  contextWindow: number;
  percent: number | null;
  source: "provider_anchored" | "estimated";
}

export interface ContextTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  turns: number;
  toolCalls: number;
  compactionCount: number;
  pruneCount: number;
  cacheHitRate: number;
  totalDurationMs: number;
}

export interface TopToolUsageItem {
  name: string;
  schemaTokens: number;
  schemaBytes: number;
  callCount: number;
  errorCount: number;
  resultTokens: number;
  resultBytes: number;
  avgDurationMs: number;
  totalDurationMs: number;
}

export type SemanticStripKey = "reasoning" | "answers" | "tool_calls";

export interface StripSegment {
  key: SemanticStripKey;
  label: string;
  value: number;
  ratio: number;
}

export interface ContextStripSummary {
  total: number;
  unit: "tokens" | "ms";
  segments: StripSegment[];
}

export interface ContextTurnPoint {
  turnIndex: number;
  timestamp: string;
  entryId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  answerTokens: number;
  contextTokens: number;
  contextWindow: number;
  occupancyPercent: number | null;
  estimatedCostUsd: number;
  cacheHitRate: number;
  reasoningMs: number;
  answerMs: number;
  toolMs: number;
  toolCalls: number;
  compactedBefore?: boolean;
  prunedBefore?: boolean;
  composition?: Record<ContextCategoryKey, number>;
}

export type ContextLifecycleEventType =
  | "compaction"
  | "prune"
  | "injection"
  | "model_switch"
  | "branch_summary";

export interface ContextLifecycleEvent {
  id: string;
  type: ContextLifecycleEventType;
  timestamp: string;
  entryId?: string;
  targetId?: string;
  label: string;
  summary: string;
  tokensBefore?: number;
  tokensAfter?: number;
  tokenDelta?: number;
  reason?: string;
  metadata?: Record<string, unknown>;
}

export interface PromptDiffLine {
  kind: "context" | "added" | "removed";
  lineNumberBefore?: number;
  lineNumberAfter?: number;
  text: string;
}

export interface SystemPromptVersion {
  version: number;
  hash: string;
  timestamp: string;
  bytes: number;
  estimatedTokens: number;
  content: string;
  addedLines: number;
  removedLines: number;
  diff: PromptDiffLine[];
}

export interface SystemPromptSnapshot {
  current: string;
  bytes: number;
  estimatedTokens: number;
  hash: string;
  versions: SystemPromptVersion[];
}

export interface ToolSchemaItem {
  name: string;
  description: string;
  exposure?: string;
  bytes: number;
  estimatedTokens: number;
  parametersJson: string;
  active: boolean;
}

export interface ContextBrowserItem {
  entryId: string;
  category: ContextCategoryKey;
  role: string;
  label: string;
  toolName?: string;
  timestamp: string;
  estimatedTokens: number;
  bytes: number;
  preview: string;
  fullContent: string;
  prunable: boolean;
  isPruned: boolean;
}

export interface ContextFleetMember {
  name: string;
  role: "coordinator" | "worker";
  state: "working" | "waiting" | "stopped" | "killed";
  parentName: string | null;
  model: string | null;
  contextWindow: number;
  occupancyTokens: number | null;
  occupancyPercent: number | null;
  turns: number;
  toolCalls: number;
  totalTokens: number;
  estimatedCostUsd: number;
  currentActivity?: string;
  updatedAt: string;
}

export interface ContextFleetMessage {
  seq: number;
  id: string;
  from: string;
  mentions: string[];
  kind: string;
  preview: string;
  createdAt: string;
}

export interface ContextFleetSnapshot {
  active: boolean;
  swarmId?: string;
  title?: string;
  goal?: string;
  members: ContextFleetMember[];
  communications: ContextFleetMessage[];
}

export interface ContextDailyBucket {
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  toolCalls: number;
}

export interface SessionContextSnapshot {
  sessionId: string;
  nativeId: string;
  title: string;
  workspaceDir: string;
  model: ContextModelInfo;
  updatedAt: string;
  isLive: boolean;
  occupancy: ContextOccupancy;
  totals: ContextTotals;
  composition: ContextCategoryBreakdown[];
  topTools: TopToolUsageItem[];
  tokenStrip: ContextStripSummary;
  timingStrip: ContextStripSummary;
  turns: ContextTurnPoint[];
  events: ContextLifecycleEvent[];
  systemPrompt: SystemPromptSnapshot;
  toolSchemas: ToolSchemaItem[];
  browserItems: ContextBrowserItem[];
  fleet: ContextFleetSnapshot;
  dailyBuckets?: Record<string, ContextDailyBucket>;
}

export interface QuickContextSnapshot {
  sessionId: string;
  model: ContextModelInfo;
  occupancy: ContextOccupancy;
  composition: ContextCategoryBreakdown[];
  recentTurns: ContextTurnPoint[];
  totals: ContextTotals;
  updatedAt: string;
}

export interface ContextInsightsKpis {
  totalSessions: number;
  activeSessionsInRange: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  totalToolCalls: number;
  avgOccupancyPercent: number | null;
}

export interface ContextDailyTrendPoint {
  date: string;
  sessions: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  estimatedCostUsd: number;
  toolCalls: number;
}

export interface ContextHeatmapCell {
  date: string;
  sessions: number;
  tokens: number;
  estimatedCostUsd: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ContextInsightSessionCard {
  sessionId: string;
  nativeId: string;
  title: string;
  workspaceName: string;
  workspaceDir: string;
  updatedAt: string;
  date: string;
  activeDates?: string[];
  model: string;
  mode: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  toolCalls: number;
  occupancyPercent: number | null;
  occupancyTokens: number | null;
  contextWindow: number;
  compactionCount: number;
  hasSwarm: boolean;
  source?: "web" | "cli";
}

export interface ContextInsightsDashboard {
  generatedAt: string;
  rangeDays: number;
  selectedDate: string | null;
  kpis: ContextInsightsKpis;
  dailyTrend: ContextDailyTrendPoint[];
  heatmap: ContextHeatmapCell[];
  aggregateComposition: ContextCategoryBreakdown[];
  sessions: ContextInsightSessionCard[];
}

export interface CompactContextResult {
  compacted: boolean;
  tokensBefore: number;
  tokensAfter: number;
  summary: string;
  snapshot: SessionContextSnapshot;
}

export interface PruneContextResult {
  pruned: boolean;
  entryId: string;
  editEntryId: string;
  snapshot: SessionContextSnapshot;
}

export interface LedgerToolSchemaSnapshot {
  name: string;
  description: string;
  exposure?: string;
  bytes: number;
  estimatedTokens: number;
  parametersJson: string;
}

export type ContextLedgerRecord =
  | {
      type: "prompt_snapshot";
      ts: string;
      hash: string;
      systemPrompt: string;
      bytes: number;
      estimatedTokens: number;
      activeTools: string[];
      activeSkills: string[];
      toolSchemas: LedgerToolSchemaSnapshot[];
    }
  | {
      type: "turn_metrics";
      ts: string;
      entryId?: string;
      messageTimestamp?: number;
      provider?: string;
      model?: string;
      contextWindow?: number;
      reasoningMs: number;
      answerMs: number;
      totalMs: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      reasoningTokens: number;
      totalTokens: number;
      costUsd: number;
    }
  | {
      type: "tool_timing";
      ts: string;
      toolCallId: string;
      toolName: string;
      durationMs: number;
      resultBytes: number;
      resultTokens: number;
      isError: boolean;
    }
  | {
      type: "compaction";
      ts: string;
      reason: string;
      tokensBefore: number;
      tokensAfter?: number;
      summary: string;
    };
