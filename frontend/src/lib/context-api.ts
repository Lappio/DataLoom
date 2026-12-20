import { authorizedBackendFetch, BACKEND_URL } from "./api";

export type ContextCategoryKey =
  | "system"
  | "tools"
  | "user"
  | "injected"
  | "assistant"
  | "tool_results";

export interface ContextCategoryMeta {
  key: ContextCategoryKey;
  label: string;
  shortLabel: string;
  description: string;
  /** CSS color string for SVG fills/strokes (light & dark legible) */
  color: string;
  softBgClass: string;
  textClass: string;
  dotClass: string;
}

export const CONTEXT_CATEGORY_ORDER: readonly ContextCategoryKey[] = [
  "system",
  "tools",
  "injected",
  "user",
  "assistant",
  "tool_results",
] as const;

export const CONTEXT_CATEGORY_META: Record<
  ContextCategoryKey,
  ContextCategoryMeta
> = {
  system: {
    key: "system",
    label: "系统提示词",
    shortLabel: "系统",
    description: "基础 System Prompt 与行为约束",
    color: "#6366f1",
    softBgClass: "bg-indigo-500/12 border-indigo-500/25",
    textClass: "text-indigo-600 dark:text-indigo-400",
    dotClass: "bg-indigo-500",
  },
  tools: {
    key: "tools",
    label: "工具定义",
    shortLabel: "工具",
    description: "激活工具的 Schema 与参数描述",
    color: "#f59e0b",
    softBgClass: "bg-amber-500/12 border-amber-500/25",
    textClass: "text-amber-600 dark:text-amber-400",
    dotClass: "bg-amber-500",
  },
  injected: {
    key: "injected",
    label: "技能与注入",
    shortLabel: "注入",
    description: "Skill 指令块与 Swarm 角色上下文",
    color: "#8b5cf6",
    softBgClass: "bg-violet-500/12 border-violet-500/25",
    textClass: "text-violet-600 dark:text-violet-400",
    dotClass: "bg-violet-500",
  },
  user: {
    key: "user",
    label: "用户消息",
    shortLabel: "用户",
    description: "用户输入提示与附加文本",
    color: "#0ea5e9",
    softBgClass: "bg-sky-500/12 border-sky-500/25",
    textClass: "text-sky-600 dark:text-sky-400",
    dotClass: "bg-sky-500",
  },
  assistant: {
    key: "assistant",
    label: "模型回复",
    shortLabel: "模型",
    description: "助手思考链（Reasoning）与文本输出",
    color: "#d96b4b",
    softBgClass: "bg-brand/12 border-brand/25",
    textClass: "text-brand",
    dotClass: "bg-brand",
  },
  tool_results: {
    key: "tool_results",
    label: "工具输出",
    shortLabel: "结果",
    description: "代码执行、文件读取与外部工具返回值",
    color: "#10b981",
    softBgClass: "bg-emerald-500/12 border-emerald-500/25",
    textClass: "text-emerald-600 dark:text-emerald-400",
    dotClass: "bg-emerald-500",
  },
};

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

export interface ContextCategoryBreakdown {
  category: ContextCategoryKey;
  label: string;
  tokens: number;
  bytes: number;
  /** Fraction of total context tokens (0..1) */
  ratio: number;
  /** Fraction of contextWindow (0..1) */
  windowRatio: number;
  itemCount: number;
}

export type ContextCompositionSlice = ContextCategoryBreakdown;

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
  key: SemanticStripKey | (string & {});
  label: string;
  value: number;
  ratio: number;
  count?: number;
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
  state: "working" | "waiting" | "stopped" | "killed" | (string & {});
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
  date: string; // YYYY-MM-DD
  sessions: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  estimatedCostUsd: number;
  toolCalls: number;
}

export interface ContextHeatmapCell {
  date: string; // YYYY-MM-DD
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
  date: string; // YYYY-MM-DD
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

// ---------------------------------------------------------------------------
// API Client
// ---------------------------------------------------------------------------

async function parseApiError(resp: Response, fallback: string): Promise<string> {
  const text = await resp.text().catch(() => "");
  if (!text) return `${fallback} (${resp.status})`;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    // plain text error
  }
  return text;
}

export async function fetchContextInsights(options?: {
  days?: number;
  date?: string | null;
  workspaceDir?: string;
  signal?: AbortSignal;
}): Promise<ContextInsightsDashboard> {
  const qs = new URLSearchParams();
  if (options?.days) qs.set("days", String(options.days));
  if (options?.date) qs.set("date", options.date);
  if (options?.workspaceDir) qs.set("workspaceDir", options.workspaceDir);
  const query = qs.toString();
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/context/insights${query ? `?${query}` : ""}`,
    {
      cache: "no-store",
      signal: options?.signal,
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "获取全局上下文洞察失败"));
  }
  return (await resp.json()) as ContextInsightsDashboard;
}

export async function fetchSessionContext(
  sessionId: string,
  options?: { workspaceDir?: string; signal?: AbortSignal }
): Promise<SessionContextSnapshot> {
  const qs = new URLSearchParams();
  if (options?.workspaceDir) qs.set("workspaceDir", options.workspaceDir);
  const query = qs.toString();
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/context${query ? `?${query}` : ""}`,
    {
      cache: "no-store",
      signal: options?.signal,
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "获取会话上下文快照失败"));
  }
  return (await resp.json()) as SessionContextSnapshot;
}

export async function fetchQuickContext(
  sessionId: string,
  options?: { workspaceDir?: string; signal?: AbortSignal }
): Promise<QuickContextSnapshot | null> {
  const qs = new URLSearchParams();
  if (options?.workspaceDir) qs.set("workspaceDir", options.workspaceDir);
  const query = qs.toString();
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/context/quick${query ? `?${query}` : ""}`,
    {
      cache: "no-store",
      signal: options?.signal,
    }
  );
  if (resp.status === 404) {
    return null;
  }
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "获取上下文速览失败"));
  }
  return (await resp.json()) as QuickContextSnapshot;
}

export async function compactSessionContext(
  sessionId: string,
  options?: { customInstructions?: string; workspaceDir?: string }
): Promise<CompactContextResult> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/context/compact`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(options?.customInstructions?.trim()
          ? { customInstructions: options.customInstructions.trim() }
          : {}),
        ...(options?.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
      }),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "手动压缩上下文失败"));
  }
  return (await resp.json()) as CompactContextResult;
}

export async function pruneSessionContextEntry(
  sessionId: string,
  params: {
    entryId: string;
    replacementText?: string | null;
    workspaceDir?: string;
  }
): Promise<PruneContextResult> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/context/prune`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entryId: params.entryId,
        replacementText: params.replacementText ?? null,
        ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
      }),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "剪枝上下文条目失败"));
  }
  return (await resp.json()) as PruneContextResult;
}

// ---------------------------------------------------------------------------
// Pure Formatting & Calculation Helpers
// ---------------------------------------------------------------------------

export function formatTokens(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens)) {
    return "—";
  }
  const abs = Math.abs(tokens);
  const sign = tokens < 0 ? "-" : "";
  if (abs < 1000) {
    return `${sign}${Math.round(abs)}`;
  }
  if (abs < 10_000) {
    return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (abs < 1_000_000) {
    return `${sign}${Math.round(abs / 1000)}k`;
  }
  return `${sign}${(abs / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export function formatContextWindow(contextWindow?: number | null): string {
  return contextWindow && contextWindow > 0 ? formatTokens(contextWindow) : "未知";
}

export function formatTokensExact(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens)) {
    return "—";
  }
  return Math.round(tokens).toLocaleString("en-US");
}

export function formatBytes(bytes: number | null | undefined): string {
  if (
    bytes === null ||
    bytes === undefined ||
    !Number.isFinite(bytes) ||
    bytes < 0
  ) {
    return "—";
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCostUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd) || usd < 0) {
    return "$0.00";
  }
  if (usd === 0) return "$0.00";
  if (usd < 0.001) return "<$0.001";
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  if (usd < 100) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(1)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

/**
 * Formats a ratio (0..1) or percentage (0..100) into a clean percentage label.
 */
export function formatRatePercent(
  value: number | null | undefined,
  decimals = 0
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const pct = value > 1 ? value : value * 100;
  const clamped = Math.max(0, Math.min(100, pct));
  return `${clamped.toFixed(decimals)}%`;
}

export function formatOccupancyPercent(
  percent: number | null | undefined
): string {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return "—";
  }
  const clamped = Math.max(0, Math.min(999, percent));
  return clamped < 10 && clamped > 0
    ? `${clamped.toFixed(1)}%`
    : `${Math.round(clamped)}%`;
}

export type OccupancyTone = "normal" | "warning" | "critical" | "unknown";

export function occupancyTone(
  percent: number | null | undefined
): OccupancyTone {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return "unknown";
  }
  if (percent >= 85) return "critical";
  if (percent >= 70) return "warning";
  return "normal";
}

export function occupancyToneClasses(tone: OccupancyTone): {
  pill: string;
  dot: string;
  bar: string;
  text: string;
} {
  switch (tone) {
    case "critical":
      return {
        pill: "border-rose-500/35 bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300",
        dot: "bg-rose-500",
        bar: "bg-rose-500",
        text: "text-rose-600 dark:text-rose-400",
      };
    case "warning":
      return {
        pill: "border-amber-500/35 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300",
        dot: "bg-amber-500",
        bar: "bg-amber-500",
        text: "text-amber-600 dark:text-amber-400",
      };
    case "normal":
      return {
        pill: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300",
        dot: "bg-emerald-500",
        bar: "bg-emerald-500",
        text: "text-emerald-600 dark:text-emerald-400",
      };
    default:
      return {
        pill: "border-border bg-secondary/70 text-muted-foreground hover:bg-secondary",
        dot: "bg-muted-foreground/60",
        bar: "bg-muted-foreground/40",
        text: "text-muted-foreground",
      };
  }
}

export function formatOccupancyPillLabel(
  occupancy: ContextOccupancy | null | undefined
): string {
  if (
    !occupancy ||
    occupancy.tokens === null ||
    occupancy.tokens === undefined ||
    !Number.isFinite(occupancy.tokens)
  ) {
    return "上下文";
  }
  const used = formatTokens(occupancy.tokens);
  const cap = formatContextWindow(occupancy.contextWindow);
  const percent = occupancy.percent ?? (occupancy.contextWindow > 0
    ? (occupancy.tokens / occupancy.contextWindow) * 100
    : null);
  return percent === null ? `${used}/${cap}` : `${formatOccupancyPercent(percent)} · ${used}/${cap}`;
}

export function normalizeCompositionSlices(
  slices: ContextCategoryBreakdown[] | null | undefined
): ContextCategoryBreakdown[] {
  const byKey = new Map<ContextCategoryKey, ContextCategoryBreakdown>();
  for (const slice of slices ?? []) {
    if (slice && slice.category in CONTEXT_CATEGORY_META) {
      byKey.set(slice.category, slice);
    }
  }
  const totalTokens = CONTEXT_CATEGORY_ORDER.reduce(
    (sum, key) => sum + Math.max(0, byKey.get(key)?.tokens ?? 0),
    0
  );
  return CONTEXT_CATEGORY_ORDER.map((key) => {
    const existing = byKey.get(key);
    const meta = CONTEXT_CATEGORY_META[key];
    const tokens = Math.max(0, existing?.tokens ?? 0);
    const bytes = Math.max(0, existing?.bytes ?? 0);
    const ratio =
      existing && Number.isFinite(existing.ratio) && existing.ratio >= 0
        ? existing.ratio
        : totalTokens > 0
          ? tokens / totalTokens
          : 0;
    return {
      category: key,
      label: meta.label,
      tokens,
      bytes,
      ratio,
      windowRatio: existing?.windowRatio ?? 0,
      itemCount: existing?.itemCount ?? 0,
    };
  });
}

export function heatmapIntensityLevel(
  tokens: number,
  maxTokens: number
): 0 | 1 | 2 | 3 | 4 {
  if (
    !Number.isFinite(tokens) ||
    tokens <= 0 ||
    !Number.isFinite(maxTokens) ||
    maxTokens <= 0
  ) {
    return 0;
  }
  const ratio = tokens / maxTokens;
  if (ratio <= 0.15) return 1;
  if (ratio <= 0.4) return 2;
  if (ratio <= 0.72) return 3;
  return 4;
}

export interface HeatmapWeekColumn {
  weekIndex: number;
  monthLabel: string | null;
  days: Array<ContextHeatmapCell | null>; // length 7, index 0 = Sun .. 6 = Sat
}

const SHORT_MONTHS = [
  "1月",
  "2月",
  "3月",
  "4月",
  "5月",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
];

function parseIsoDateUtc(dateStr: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month, day));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function buildHeatmapWeeks(
  cells: ContextHeatmapCell[]
): HeatmapWeekColumn[] {
  if (!cells || cells.length === 0) return [];
  const sorted = [...cells].sort((a, b) => a.date.localeCompare(b.date));
  const firstDate = parseIsoDateUtc(sorted[0].date);
  if (!firstDate) return [];

  const leadingPadding = firstDate.getUTCDay();
  const padded: Array<ContextHeatmapCell | null> = [
    ...Array.from({ length: leadingPadding }, () => null),
    ...sorted,
  ];
  while (padded.length % 7 !== 0) {
    padded.push(null);
  }

  const weeks: HeatmapWeekColumn[] = [];
  let prevMonth = -1;
  for (let i = 0; i < padded.length; i += 7) {
    const slice = padded.slice(i, i + 7);
    const firstNonNull = slice.find((c): c is ContextHeatmapCell => c !== null);
    let monthLabel: string | null = null;
    if (firstNonNull) {
      const dt = parseIsoDateUtc(firstNonNull.date);
      if (dt) {
        const m = dt.getUTCMonth();
        if (m !== prevMonth) {
          monthLabel = SHORT_MONTHS[m] ?? null;
          prevMonth = m;
        }
      }
    }
    weeks.push({
      weekIndex: weeks.length,
      monthLabel,
      days: slice,
    });
  }
  return weeks;
}

export function computeStripQuartiles(total: number): number[] {
  if (!Number.isFinite(total) || total <= 0) {
    return [0, 0, 0, 0, 0];
  }
  return [0, total * 0.25, total * 0.5, total * 0.75, total];
}

export type SessionSortKey = "recent" | "tokens" | "occupancy" | "cost";

export function filterInsightSessions(
  sessions: ContextInsightSessionCard[],
  options: {
    selectedDate?: string | null;
    query?: string;
    sortBy?: SessionSortKey;
  }
): ContextInsightSessionCard[] {
  const q = (options.query ?? "").trim().toLowerCase();
  const dateFilter = options.selectedDate?.trim() || null;

  const filtered = (sessions ?? []).filter((s) => {
    if (
      dateFilter &&
      s.date !== dateFilter &&
      !s.activeDates?.includes(dateFilter)
    ) {
      return false;
    }
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      s.workspaceName.toLowerCase().includes(q) ||
      s.workspaceDir.toLowerCase().includes(q) ||
      s.model.toLowerCase().includes(q) ||
      s.sessionId.toLowerCase().includes(q)
    );
  });

  const sortBy = options.sortBy ?? "recent";
  return [...filtered].sort((a, b) => {
    if (sortBy === "tokens") return b.totalTokens - a.totalTokens;
    if (sortBy === "cost") return b.estimatedCostUsd - a.estimatedCostUsd;
    if (sortBy === "occupancy") {
      return (b.occupancyPercent ?? -1) - (a.occupancyPercent ?? -1);
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterBrowserItems(
  items: ContextBrowserItem[],
  options: {
    category?: ContextCategoryKey | "all";
    query?: string;
    hidePruned?: boolean;
  }
): ContextBrowserItem[] {
  const cat = options.category ?? "all";
  const q = (options.query ?? "").trim().toLowerCase();
  return (items ?? []).filter((item) => {
    if (cat !== "all" && item.category !== cat) return false;
    if (options.hidePruned && item.isPruned) return false;
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.role.toLowerCase().includes(q) ||
      (item.toolName ?? "").toLowerCase().includes(q) ||
      item.preview.toLowerCase().includes(q) ||
      item.fullContent.toLowerCase().includes(q)
    );
  });
}

export type LifecycleEventFilter = "all" | ContextLifecycleEventType;

export function filterLifecycleEvents(
  events: ContextLifecycleEvent[],
  filter: LifecycleEventFilter
): ContextLifecycleEvent[] {
  if (!events) return [];
  if (filter === "all") return events;
  return events.filter((ev) => ev.type === filter);
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface ContextInsightOpenResult {
  opened: boolean;
  reason?: "deleted" | "cli" | "error";
  message?: string;
}

export interface SavedSessionSummaryLike {
  sessionId: string;
  workspaceDir: string;
  mode: string;
  updatedAt: string;
  title?: string;
  hasSwarm?: boolean;
}

export interface LocalSessionLike {
  id: string;
  localDraft?: boolean;
  deletion?: "pending" | "failed";
}

export type ResolvedContextInsightOpen<
  TLocal extends LocalSessionLike,
  TSaved extends SavedSessionSummaryLike,
> =
  | { kind: "open"; sessionId: string; matched: TSaved | null; existingLocal: TLocal | null }
  | { kind: "deleted"; sessionId: string }
  | { kind: "cli"; sessionId: string }
  | { kind: "error"; sessionId: string; message: string };

/**
 * Resolves a click on a Context Insights session card against authoritative backend
 * saved sessions so deleted/missing or CLI-only records never bounce into an empty chat.
 */
export async function resolveContextInsightSessionOpen<
  TLocal extends LocalSessionLike,
  TSaved extends SavedSessionSummaryLike,
>(params: {
  sessionId: string;
  cardSource?: "web" | "cli";
  localSessions: readonly TLocal[];
  listSavedSessions: () => Promise<readonly TSaved[]>;
}): Promise<ResolvedContextInsightOpen<TLocal, TSaved>> {
  const { sessionId, cardSource, localSessions, listSavedSessions } = params;
  if (cardSource === "cli") {
    return { kind: "cli", sessionId };
  }

  const existingLocal = localSessions.find((s) => s.id === sessionId) ?? null;
  if (existingLocal?.deletion === "pending") {
    return { kind: "deleted", sessionId };
  }

  try {
    const saved = await listSavedSessions();
    const matched = saved.find((item) => item.sessionId === sessionId) ?? null;
    if (!matched) {
      return { kind: "deleted", sessionId };
    }
    return { kind: "open", sessionId, matched, existingLocal };
  } catch {
    if (existingLocal && !existingLocal.localDraft) {
      return { kind: "open", sessionId, matched: null, existingLocal };
    }
    return {
      kind: "error",
      sessionId,
      message: "无法验证该会话状态，请检查后端连接后重试。",
    };
  }
}
