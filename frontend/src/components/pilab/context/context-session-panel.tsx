"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Cpu,
  Eye,
  FileDiff,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  MessageSquare,
  Network,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  CONTEXT_CATEGORY_META,
  CONTEXT_CATEGORY_ORDER,
  compactSessionContext,
  fetchSessionContext,
  filterBrowserItems,
  filterLifecycleEvents,
  formatBytes,
  formatContextWindow,
  formatCostUsd,
  formatDurationMs,
  formatOccupancyPercent,
  formatRatePercent,
  formatShortTimestamp,
  formatTokens,
  formatTokensExact,
  occupancyTone,
  occupancyToneClasses,
  pruneSessionContextEntry,
  type ContextCategoryKey,
  type ContextLifecycleEventType,
  type LifecycleEventFilter,
  type SessionContextSnapshot,
} from "@/lib/context-api";
import {
  CompositionStackedBar,
  EvolutionTimelineChart,
  TokenTimingDualStrips,
} from "./context-charts";

export interface ContextSessionPanelProps {
  sessionId: string;
  workspaceDir?: string;
  refreshNonce?: number;
  isStreaming?: boolean;
  onOpenGlobalInsights?: () => void;
}

type SessionPanelTab = "overview" | "timeline" | "browser" | "fleet";
type BrowserSubView = "messages" | "prompt" | "tools";

const EVENT_FILTERS: Array<{ key: LifecycleEventFilter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "compaction", label: "压缩" },
  { key: "prune", label: "剪枝" },
  { key: "injection", label: "注入" },
  { key: "model_switch", label: "模型切换" },
];

function eventBadgeStyle(type: ContextLifecycleEventType): {
  label: string;
  cls: string;
} {
  switch (type) {
    case "compaction":
      return {
        label: "✂ 压缩",
        cls: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
      };
    case "prune":
      return {
        label: "剪枝",
        cls: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
      };
    case "injection":
      return {
        label: "注入",
        cls: "border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300",
      };
    case "model_switch":
      return {
        label: "模型切换",
        cls: "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
      };
    case "branch_summary":
      return {
        label: "分支摘要",
        cls: "border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
      };
  }
}

function fleetStateBadge(state: string): { label: string; cls: string } {
  switch (state) {
    case "working":
      return {
        label: "运行中",
        cls: "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
      };
    case "waiting":
      return {
        label: "待命",
        cls: "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
      };
    case "killed":
      return {
        label: "已终止",
        cls: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
      };
    default:
      return {
        label: "已停止",
        cls: "border-border bg-muted text-muted-foreground",
      };
  }
}

export function ContextSessionPanel({
  sessionId,
  workspaceDir,
  refreshNonce = 0,
  isStreaming = false,
  onOpenGlobalInsights,
}: ContextSessionPanelProps) {
  const [activeTab, setActiveTab] = useState<SessionPanelTab>("overview");
  const [rawSnapshot, setRawSnapshot] = useState<SessionContextSnapshot | null>(null);
  const [loadedSessionId, setLoadedSessionId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const snapshot =
    sessionId && rawSnapshot?.sessionId === sessionId ? rawSnapshot : null;

  const loading =
    Boolean(sessionId) && loadedSessionId !== sessionId && error === null;

  // Manual compaction UI
  const [showCompactBox, setShowCompactBox] = useState(false);
  const [compactInstructions, setCompactInstructions] = useState("");
  const [compacting, setCompacting] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  // Overview interactive highlight
  const [activeCategory, setActiveCategory] =
    useState<ContextCategoryKey | null>(null);

  // Timeline state
  const [eventFilter, setEventFilter] = useState<LifecycleEventFilter>("all");
  const [pinnedTurn, setPinnedTurn] = useState<number | null>(null);

  // Browser state
  const [browserView, setBrowserView] = useState<BrowserSubView>("messages");
  const [browserCategory, setBrowserCategory] = useState<
    ContextCategoryKey | "all"
  >("all");
  const [browserQuery, setBrowserQuery] = useState("");
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>(
    {}
  );
  const [confirmPruneId, setConfirmPruneId] = useState<string | null>(null);
  const [pruningId, setPruningId] = useState<string | null>(null);

  // System prompt diff & tool schema state
  const [selectedPromptVersion, setSelectedPromptVersion] = useState<
    number | null
  >(null);
  const [showFullPrompt, setShowFullPrompt] = useState(false);
  const [toolSearch, setToolSearch] = useState("");
  const [expandedSchemas, setExpandedSchemas] = useState<
    Record<string, boolean>
  >({});

  const applyLoadedSnapshot = useCallback((res: SessionContextSnapshot) => {
    setRawSnapshot(res);
    setLoadedSessionId(res.sessionId);
    setError(null);
    if (res.systemPrompt?.versions?.length) {
      setSelectedPromptVersion((prev) => {
        if (
          prev !== null &&
          res.systemPrompt.versions.some((v) => v.version === prev)
        ) {
          return prev;
        }
        return res.systemPrompt.versions[
          res.systemPrompt.versions.length - 1
        ].version;
      });
    } else {
      setSelectedPromptVersion(null);
    }
  }, []);

  const loadSnapshot = useCallback(
    async (opts?: { signal?: AbortSignal }) => {
      if (!sessionId) return;
      setRefreshing(true);
      setError(null);
      try {
        const res = await fetchSessionContext(sessionId, {
          workspaceDir,
          signal: opts?.signal,
        });
        if (!opts?.signal?.aborted) {
          applyLoadedSnapshot(res);
        }
      } catch (err) {
        if (!opts?.signal?.aborted) {
          setRawSnapshot((prev) => (prev?.sessionId === sessionId ? null : prev));
          setError(
            err instanceof Error ? err.message : "加载会话上下文数据失败"
          );
        }
      } finally {
        if (!opts?.signal?.aborted) {
          setRefreshing(false);
        }
      }
    },
    [sessionId, workspaceDir, applyLoadedSnapshot]
  );

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    fetchSessionContext(sessionId, {
      workspaceDir,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        applyLoadedSnapshot(res);
        setConfirmPruneId(null);
        setPinnedTurn(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setRawSnapshot((prev) => (prev?.sessionId === sessionId ? null : prev));
        setError(
          err instanceof Error ? err.message : "加载会话上下文数据失败"
        );
      });
    return () => controller.abort();
  }, [sessionId, workspaceDir, refreshNonce, applyLoadedSnapshot]);

  const handleCompact = async () => {
    if (!sessionId || compacting || isStreaming) return;
    setCompacting(true);
    setError(null);
    setActionBanner(null);
    try {
      const res = await compactSessionContext(sessionId, {
        customInstructions: compactInstructions.trim() || undefined,
        workspaceDir,
      });
      setRawSnapshot(res.snapshot);
      setCompactInstructions("");
      setShowCompactBox(false);
      setActionBanner(
        `已完成压缩：${formatTokens(res.tokensBefore)} → ${formatTokens(res.tokensAfter)} tokens`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "手动压缩上下文失败");
    } finally {
      setCompacting(false);
    }
  };

  const handlePrune = async (entryId: string) => {
    if (!sessionId || pruningId || isStreaming) return;
    setPruningId(entryId);
    setError(null);
    setActionBanner(null);
    try {
      const res = await pruneSessionContextEntry(sessionId, {
        entryId,
        replacementText: null,
        workspaceDir,
      });
      setRawSnapshot(res.snapshot);
      setConfirmPruneId(null);
      setActionBanner(`已剪枝条目 ${entryId.slice(0, 8)}，上下文投影已更新`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "剪枝上下文条目失败");
    } finally {
      setPruningId(null);
    }
  };

  const filteredEvents = useMemo(
    () => filterLifecycleEvents(snapshot?.events ?? [], eventFilter),
    [snapshot?.events, eventFilter]
  );

  const filteredBrowserItems = useMemo(
    () =>
      filterBrowserItems(snapshot?.browserItems ?? [], {
        category: browserCategory,
        query: browserQuery,
      }),
    [snapshot?.browserItems, browserCategory, browserQuery]
  );

  const filteredToolSchemas = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    const list = snapshot?.toolSchemas ?? [];
    if (!q) return list;
    return list.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
    );
  }, [snapshot?.toolSchemas, toolSearch]);

  const activePromptVersionObj = useMemo(() => {
    const versions = snapshot?.systemPrompt?.versions ?? [];
    if (versions.length === 0) return null;
    if (selectedPromptVersion !== null) {
      return (
        versions.find((v) => v.version === selectedPromptVersion) ??
        versions[versions.length - 1]
      );
    }
    return versions[versions.length - 1];
  }, [snapshot?.systemPrompt?.versions, selectedPromptVersion]);

  const occupancy = snapshot?.occupancy;
  const tone = occupancyTone(occupancy?.percent);
  const toneCls = occupancyToneClasses(tone);
  const barPct = Math.max(0, Math.min(100, occupancy?.percent ?? 0));

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Header Summary Bar */}
      <div className="shrink-0 space-y-2.5 border-b border-border bg-card/40 px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-brand/12 text-brand">
              <Layers className="size-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {snapshot?.model?.modelId || "上下文分析"}
                </span>
                {snapshot?.model?.provider && (
                  <Badge
                    variant="secondary"
                    className="h-4 px-1.5 font-mono text-[9.5px]"
                  >
                    {snapshot.model.provider}
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                <span>
                  {occupancy?.source === "provider_anchored"
                    ? "Provider 锚定"
                    : "本地估算"}
                </span>
                {snapshot && (
                  <>
                    <span>·</span>
                    <span>{snapshot.isLive ? "活跃会话" : "历史回溯"}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {onOpenGlobalInsights && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={onOpenGlobalInsights}
                className="gap-1 text-muted-foreground hover:text-foreground"
                title="打开跨会话全局上下文洞察"
              >
                <Globe className="size-3" />
                全局
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={refreshing || loading}
              onClick={() => void loadSnapshot()}
              title="刷新上下文数据"
            >
              <RefreshCw
                className={cn("size-3.5", refreshing && "animate-spin")}
              />
            </Button>
          </div>
        </div>

        {/* Occupancy Progress Bar + Manual Compaction Trigger */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-mono">
              <span className={cn("font-semibold", toneCls.text)}>
                {formatOccupancyPercent(occupancy?.percent)}
              </span>
              <span className="text-muted-foreground">
                {formatTokens(occupancy?.tokens)} /{" "}
                {formatContextWindow(occupancy?.contextWindow)}
              </span>
            </div>

            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading || compacting || isStreaming || !snapshot}
              onClick={() => setShowCompactBox((v) => !v)}
              title={
                isStreaming
                  ? "回复生成中，请等待回复完成后再压缩"
                  : "手动压缩当前会话上下文"
              }
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <Scissors className="size-3" />
              {isStreaming ? "生成中" : "手动压缩"}
            </Button>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300",
                toneCls.bar
              )}
              style={{ width: `${barPct}%` }}
            />
          </div>
        </div>

        {/* Inline manual compaction box */}
        {showCompactBox && (
          <div className="space-y-2 rounded-lg border border-border bg-background/90 p-2.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-foreground">
                自定义压缩保留指令（可选）
              </span>
              <span className="text-muted-foreground">调用 Pi SDK compact</span>
            </div>
            <Input
              value={compactInstructions}
              onChange={(e) => setCompactInstructions(e.target.value)}
              placeholder="例如：保留当前模型超参数、文件路径和尚未解决的误差项..."
              className="h-7 text-xs"
              disabled={compacting}
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={compacting}
                onClick={() => setShowCompactBox(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={compacting || isStreaming}
                onClick={() => void handleCompact()}
                className="gap-1"
              >
                {compacting ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Scissors className="size-3" />
                )}
                执行压缩
              </Button>
            </div>
          </div>
        )}

        {actionBanner && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5 shrink-0" />
              {actionBanner}
            </span>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="text-[10px] opacity-70 hover:opacity-100"
            >
              关闭
            </button>
          </div>
        )}

        {error && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
            <span className="truncate">{error}</span>
            <button
              type="button"
              onClick={() => void loadSnapshot()}
              className="shrink-0 underline"
            >
              重试
            </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      {loading && !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
          <Loader2 className="size-5 animate-spin text-brand" />
          <span>正在解析会话上下文投影...</span>
        </div>
      ) : !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
          <Layers className="size-7 opacity-40" />
          <p className="font-medium text-foreground">暂无上下文快照</p>
          <p>发起首轮对话后，这里将实时呈现六大类构成、时间线与上下文浏览器。</p>
        </div>
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(String(v) as SessionPanelTab)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="shrink-0 border-b border-border px-3 py-2">
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="overview" className="text-xs">
                <BarChart3 className="size-3.5" />
                总览
              </TabsTrigger>
              <TabsTrigger value="timeline" className="text-xs">
                <Clock className="size-3.5" />
                时间线
              </TabsTrigger>
              <TabsTrigger value="browser" className="text-xs">
                <Eye className="size-3.5" />
                浏览器
              </TabsTrigger>
              <TabsTrigger value="fleet" className="text-xs">
                <Network className="size-3.5" />
                Fleet
                {snapshot.fleet.active && (
                  <span className="size-1.5 rounded-full bg-emerald-500" />
                )}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* TAB 1: Overview */}
          <TabsContent
            value="overview"
            className="min-h-0 flex-1 overflow-hidden"
          >
            <ScrollArea className="h-full">
              <div className="space-y-4 p-3.5">
                {/* 6-category stacked bar */}
                <section className="rounded-xl border border-border/80 bg-card/50 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">
                      六大类上下文构成
                    </h3>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatTokensExact(snapshot.occupancy.tokens)} tok
                    </span>
                  </div>
                  <CompositionStackedBar
                    slices={snapshot.composition}
                    contextWindow={snapshot.occupancy.contextWindow}
                    totalTokens={snapshot.occupancy.tokens}
                    activeCategory={activeCategory}
                    onActiveCategoryChange={setActiveCategory}
                    compact
                  />
                </section>

                {/* Compact counters strip */}
                <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-xl border border-border/70 bg-card/50 px-2.5 py-2">
                    <div className="text-[10.5px] text-muted-foreground">
                      缓存命中
                    </div>
                    <div className="font-mono text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                      {formatRatePercent(snapshot.totals.cacheHitRate, 0)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-card/50 px-2.5 py-2">
                    <div className="text-[10.5px] text-muted-foreground">
                      估算费用
                    </div>
                    <div className="font-mono text-sm font-semibold text-foreground">
                      {formatCostUsd(snapshot.totals.estimatedCostUsd)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-card/50 px-2.5 py-2">
                    <div className="text-[10.5px] text-muted-foreground">
                      轮次 / 工具
                    </div>
                    <div className="font-mono text-sm font-semibold text-foreground">
                      {snapshot.totals.turns} / {snapshot.totals.toolCalls}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-card/50 px-2.5 py-2">
                    <div className="text-[10.5px] text-muted-foreground">
                      压缩 / 剪枝
                    </div>
                    <div className="font-mono text-sm font-semibold text-foreground">
                      {snapshot.totals.compactionCount} /{" "}
                      {snapshot.totals.pruneCount}
                    </div>
                  </div>
                </section>

                {/* Dual cross-highlighted strips */}
                <section>
                  <TokenTimingDualStrips
                    tokenStrip={snapshot.tokenStrip}
                    timingStrip={snapshot.timingStrip}
                  />
                </section>

                {/* Top Tools Table */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Wrench className="size-3.5 text-amber-500" />
                      Top 工具消耗排行
                    </h3>
                    <span className="text-[11px] text-muted-foreground">
                      共 {snapshot.topTools.length} 个工具
                    </span>
                  </div>

                  {snapshot.topTools.length === 0 ? (
                    <div className="rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground">
                      当前会话暂无工具调用统计
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-border/80 bg-card/50">
                      <table className="w-full text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-border/70 bg-muted/40 text-muted-foreground">
                            <th className="px-2.5 py-2 font-medium">工具</th>
                            <th className="px-2 py-2 text-right font-medium">
                              Schema
                            </th>
                            <th className="px-2 py-2 text-right font-medium">
                              调用
                            </th>
                            <th className="px-2 py-2 text-right font-medium">
                              结果 Tok
                            </th>
                            <th className="px-2.5 py-2 text-right font-medium">
                              均耗时
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50 font-mono">
                          {snapshot.topTools.map((tool) => (
                            <tr
                              key={tool.name}
                              className="hover:bg-accent/40 transition-colors"
                            >
                              <td className="px-2.5 py-1.5 font-sans font-medium text-foreground">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate max-w-[130px]">
                                    {tool.name}
                                  </span>
                                  {tool.errorCount > 0 && (
                                    <Badge
                                      variant="destructive"
                                      className="h-4 px-1 text-[9.5px]"
                                    >
                                      {tool.errorCount} 错
                                    </Badge>
                                  )}
                                </div>
                              </td>
                              <td className="px-2 py-1.5 text-right text-muted-foreground">
                                {formatTokens(tool.schemaTokens)}
                              </td>
                              <td className="px-2 py-1.5 text-right text-foreground">
                                {tool.callCount}
                              </td>
                              <td className="px-2 py-1.5 text-right text-foreground">
                                {formatTokens(tool.resultTokens)}
                              </td>
                              <td className="px-2.5 py-1.5 text-right text-muted-foreground">
                                {tool.avgDurationMs > 0
                                  ? formatDurationMs(tool.avgDurationMs)
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            </ScrollArea>
          </TabsContent>

          {/* TAB 2: Timeline */}
          <TabsContent
            value="timeline"
            className="min-h-0 flex-1 overflow-hidden"
          >
            <ScrollArea className="h-full">
              <div className="space-y-4 p-3.5">
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Activity className="size-3.5 text-brand" />
                      逐轮上下文演化
                    </h3>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {snapshot.turns.length} 轮
                    </span>
                  </div>
                  <EvolutionTimelineChart
                    turns={snapshot.turns}
                    selectedTurnIndex={pinnedTurn}
                    onSelectTurn={setPinnedTurn}
                  />
                </section>

                {/* Lifecycle Events */}
                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <GitBranch className="size-3.5 text-amber-500" />
                      生命周期事件
                    </h3>
                    <div className="flex flex-wrap items-center gap-1">
                      {EVENT_FILTERS.map((f) => (
                        <button
                          key={f.key}
                          type="button"
                          onClick={() => setEventFilter(f.key)}
                          className={cn(
                            "cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                            eventFilter === f.key
                              ? "border-brand/40 bg-brand/12 text-brand"
                              : "border-border bg-card/50 text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredEvents.length === 0 ? (
                    <div className="rounded-xl border border-dashed p-5 text-center text-xs text-muted-foreground">
                      {snapshot.events.length === 0
                        ? "当前会话尚未发生压缩、剪枝、技能注入或模型切换事件"
                        : "当前筛选分类下暂无事件"}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredEvents.map((ev) => {
                        const badge = eventBadgeStyle(ev.type);
                        const delta = ev.tokenDelta;
                        return (
                          <div
                            key={ev.id}
                            className="rounded-xl border border-border/80 bg-card/60 p-2.5 space-y-1.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className={cn(
                                    "inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                                    badge.cls
                                  )}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate font-medium text-foreground">
                                  {ev.label}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px]">
                                {delta !== undefined && delta !== 0 && (
                                  <span
                                    className={cn(
                                      "rounded px-1.5 py-0.5 font-medium",
                                      delta < 0
                                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                        : "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                                    )}
                                  >
                                    {delta > 0 ? "+" : ""}
                                    {formatTokens(delta)}
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  {formatShortTimestamp(ev.timestamp)}
                                </span>
                              </div>
                            </div>

                            {ev.summary && (
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                {ev.summary}
                              </p>
                            )}

                            {ev.tokensBefore !== undefined &&
                              ev.tokensAfter !== undefined && (
                                <div className="font-mono text-[10.5px] text-muted-foreground">
                                  {formatTokens(ev.tokensBefore)} →{" "}
                                  <span className="text-foreground">
                                    {formatTokens(ev.tokensAfter)}
                                  </span>{" "}
                                  tokens
                                </div>
                              )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </ScrollArea>
          </TabsContent>

          {/* TAB 3: Context Browser */}
          <TabsContent
            value="browser"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {/* Segmented sub-view bar */}
            <div className="shrink-0 space-y-2 border-b border-border/70 px-3.5 py-2.5">
              <div className="grid grid-cols-3 rounded-lg bg-muted/70 p-0.5 text-xs">
                {(
                  [
                    {
                      key: "messages",
                      label: `消息投影 (${snapshot.browserItems.length})`,
                    },
                    {
                      key: "prompt",
                      label: `系统提示词 (${snapshot.systemPrompt.versions.length})`,
                    },
                    {
                      key: "tools",
                      label: `工具定义 (${snapshot.toolSchemas.length})`,
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setBrowserView(item.key)}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition-all",
                      browserView === item.key
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {browserView === "messages" && (
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={browserQuery}
                      onChange={(e) => setBrowserQuery(e.target.value)}
                      placeholder="搜索消息内容、角色或工具名..."
                      className="h-7.5 pl-8 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => setBrowserCategory("all")}
                      className={cn(
                        "cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                        browserCategory === "all"
                          ? "border-brand/40 bg-brand/12 text-brand"
                          : "border-border bg-card/50 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      全部
                    </button>
                    {CONTEXT_CATEGORY_ORDER.map((cat) => {
                      const meta = CONTEXT_CATEGORY_META[cat];
                      const active = browserCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setBrowserCategory(cat)}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                            active
                              ? meta.softBgClass + " " + meta.textClass
                              : "border-border bg-card/50 text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <span
                            className="size-1.5 rounded-full"
                            style={{ backgroundColor: meta.color }}
                          />
                          {meta.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {browserView === "tools" && (
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={toolSearch}
                    onChange={(e) => setToolSearch(e.target.value)}
                    placeholder="过滤工具名称或描述..."
                    className="h-7.5 pl-8 text-xs"
                  />
                </div>
              )}
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-2.5 p-3.5">
                {/* Sub-view A: Projected Messages */}
                {browserView === "messages" && (
                  <>
                    {filteredBrowserItems.length === 0 ? (
                      <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
                        没有匹配的上下文投影条目
                      </div>
                    ) : (
                      filteredBrowserItems.map((item) => {
                        const meta = CONTEXT_CATEGORY_META[item.category];
                        const isExpanded = Boolean(expandedItems[item.entryId]);
                        const isConfirming = confirmPruneId === item.entryId;
                        const isPruning = pruningId === item.entryId;
                        return (
                          <div
                            key={item.entryId}
                            className={cn(
                              "rounded-xl border border-border/80 bg-card/60 p-2.5 space-y-2 transition-colors",
                              item.isPruned && "opacity-65 border-dashed"
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedItems((prev) => ({
                                    ...prev,
                                    [item.entryId]: !prev[item.entryId],
                                  }))
                                }
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span
                                  className="size-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: meta.color }}
                                />
                                <span className="truncate text-xs font-medium text-foreground">
                                  {item.label}
                                </span>
                                {item.toolName && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4 px-1.5 font-mono text-[9.5px]"
                                  >
                                    {item.toolName}
                                  </Badge>
                                )}
                                {item.isPruned && (
                                  <Badge
                                    variant="outline"
                                    className="h-4 border-amber-500/40 bg-amber-500/10 px-1.5 text-[9.5px] text-amber-700 dark:text-amber-300"
                                  >
                                    已剪枝
                                  </Badge>
                                )}
                              </button>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <span className="font-mono text-[10.5px] text-muted-foreground">
                                  {formatTokens(item.estimatedTokens)} tok
                                </span>
                                {item.prunable && !item.isPruned && (
                                  <>
                                    {isConfirming ? (
                                      <div className="flex items-center gap-1">
                                        <Button
                                          type="button"
                                          variant="destructive"
                                          size="xs"
                                          disabled={isPruning || isStreaming}
                                          onClick={() =>
                                            void handlePrune(item.entryId)
                                          }
                                          className="h-5.5 px-1.5 text-[10px]"
                                        >
                                          {isPruning ? (
                                            <Loader2 className="size-3 animate-spin" />
                                          ) : (
                                            "确认剪枝"
                                          )}
                                        </Button>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="xs"
                                          disabled={isPruning}
                                          onClick={() =>
                                            setConfirmPruneId(null)
                                          }
                                          className="h-5.5 px-1.5 text-[10px]"
                                        >
                                          取消
                                        </Button>
                                      </div>
                                    ) : (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        disabled={isStreaming}
                                        onClick={() =>
                                          setConfirmPruneId(item.entryId)
                                        }
                                        className="h-5.5 gap-1 px-1.5 text-[10.5px] text-muted-foreground hover:text-destructive"
                                        title={
                                          isStreaming
                                            ? "回复生成中，暂不可剪枝"
                                            : "只追加剪枝此条消息以释放上下文"
                                        }
                                      >
                                        <Trash2 className="size-3" />
                                        剪枝
                                      </Button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>

                            {!isExpanded ? (
                              <p className="line-clamp-2 pl-5 text-[11px] leading-relaxed text-muted-foreground">
                                {item.preview || "（空内容）"}
                              </p>
                            ) : (
                              <div className="space-y-1.5 pl-5">
                                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
                                  <span>id: {item.entryId}</span>
                                  <span>·</span>
                                  <span>role: {item.role}</span>
                                  <span>·</span>
                                  <span>{formatBytes(item.bytes)}</span>
                                  {item.timestamp && (
                                    <>
                                      <span>·</span>
                                      <span>
                                        {formatShortTimestamp(item.timestamp)}
                                      </span>
                                    </>
                                  )}
                                </div>
                                <pre className="max-h-72 overflow-auto rounded-lg border border-border/70 bg-muted/60 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
                                  {item.fullContent || item.preview}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </>
                )}

                {/* Sub-view B: System Prompt & Diff Viewer */}
                {browserView === "prompt" && (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-border/80 bg-card/60 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <Sparkles className="size-3.5 text-indigo-500" />
                          当前系统提示词
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                          <span>
                            {formatTokens(
                              snapshot.systemPrompt.estimatedTokens
                            )}{" "}
                            tok
                          </span>
                          <span>·</span>
                          <span>{formatBytes(snapshot.systemPrompt.bytes)}</span>
                          {snapshot.systemPrompt.hash && (
                            <Badge
                              variant="secondary"
                              className="h-4 px-1.5 font-mono text-[9.5px]"
                            >
                              #{snapshot.systemPrompt.hash.slice(0, 7)}
                            </Badge>
                          )}
                        </div>
                      </div>

                      {snapshot.systemPrompt.current ? (
                        <>
                          <pre
                            className={cn(
                              "overflow-auto rounded-lg border border-border/70 bg-muted/50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground",
                              showFullPrompt ? "max-h-96" : "max-h-36"
                            )}
                          >
                            {snapshot.systemPrompt.current}
                          </pre>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setShowFullPrompt((v) => !v)}
                            className="text-muted-foreground"
                          >
                            {showFullPrompt ? "收起提示词" : "展开完整提示词"}
                          </Button>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          暂未捕获到系统提示词快照（需完成至少一轮带遥测的对话）。
                        </p>
                      )}
                    </div>

                    {/* Version history & line diff */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <FileDiff className="size-3.5 text-indigo-500" />
                          版本演化与 Diff
                        </h4>
                        <span className="text-[11px] text-muted-foreground">
                          共 {snapshot.systemPrompt.versions.length} 个版本
                        </span>
                      </div>

                      {snapshot.systemPrompt.versions.length === 0 ? (
                        <div className="rounded-xl border border-dashed p-5 text-center text-xs text-muted-foreground">
                          系统提示词发生变化时，将自动按 SHA-256 去重记录版本与逐行差异
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap gap-1.5">
                            {snapshot.systemPrompt.versions.map((ver) => {
                              const active =
                                activePromptVersionObj?.version === ver.version;
                              return (
                                <button
                                  key={ver.version}
                                  type="button"
                                  onClick={() =>
                                    setSelectedPromptVersion(ver.version)
                                  }
                                  className={cn(
                                    "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-mono transition-colors",
                                    active
                                      ? "border-indigo-500/45 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                                      : "border-border bg-card/50 text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <span>v{ver.version}</span>
                                  {(ver.addedLines > 0 ||
                                    ver.removedLines > 0) && (
                                    <span className="text-[10px]">
                                      <span className="text-emerald-600 dark:text-emerald-400">
                                        +{ver.addedLines}
                                      </span>{" "}
                                      <span className="text-rose-600 dark:text-rose-400">
                                        -{ver.removedLines}
                                      </span>
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>

                          {activePromptVersionObj && (
                            <div className="rounded-xl border border-border/80 bg-card/50 overflow-hidden">
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground">
                                <span>
                                  v{activePromptVersionObj.version} · #
                                  {activePromptVersionObj.hash.slice(0, 8)}
                                </span>
                                <span>
                                  {formatShortTimestamp(
                                    activePromptVersionObj.timestamp
                                  )}{" "}
                                  ·{" "}
                                  {formatTokens(
                                    activePromptVersionObj.estimatedTokens
                                  )}{" "}
                                  tok
                                </span>
                              </div>
                              {activePromptVersionObj.diff.length === 0 ? (
                                <div className="p-3 text-xs text-muted-foreground">
                                  初始基线版本（无前序差异）。
                                </div>
                              ) : (
                                <div className="max-h-72 overflow-auto font-mono text-[11px] leading-5">
                                  {activePromptVersionObj.diff.map(
                                    (line, idx) => (
                                      <div
                                        key={idx}
                                        className={cn(
                                          "flex gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-all",
                                          line.kind === "added" &&
                                            "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300",
                                          line.kind === "removed" &&
                                            "bg-rose-500/12 text-rose-800 dark:text-rose-300",
                                          line.kind === "context" &&
                                            "text-muted-foreground"
                                        )}
                                      >
                                        <span className="w-7 shrink-0 select-none text-right opacity-55">
                                          {line.lineNumberBefore ?? ""}
                                        </span>
                                        <span className="w-7 shrink-0 select-none text-right opacity-55">
                                          {line.lineNumberAfter ?? ""}
                                        </span>
                                        <span className="w-3 shrink-0 select-none font-bold">
                                          {line.kind === "added"
                                            ? "+"
                                            : line.kind === "removed"
                                              ? "-"
                                              : " "}
                                        </span>
                                        <span className="flex-1">
                                          {line.text}
                                        </span>
                                      </div>
                                    )
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* Sub-view C: Tool Schemas */}
                {browserView === "tools" && (
                  <>
                    {filteredToolSchemas.length === 0 ? (
                      <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
                        没有匹配的工具 Schema 定义
                      </div>
                    ) : (
                      filteredToolSchemas.map((schema) => {
                        const open = Boolean(expandedSchemas[schema.name]);
                        return (
                          <div
                            key={schema.name}
                            className="rounded-xl border border-border/80 bg-card/60 p-2.5 space-y-1.5"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSchemas((prev) => ({
                                  ...prev,
                                  [schema.name]: !prev[schema.name],
                                }))
                              }
                              className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                {open ? (
                                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <Code2 className="size-3.5 shrink-0 text-amber-500" />
                                <span className="truncate font-mono text-xs font-medium text-foreground">
                                  {schema.name}
                                </span>
                                {schema.exposure && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4 px-1.5 text-[9.5px]"
                                  >
                                    {schema.exposure}
                                  </Badge>
                                )}
                              </div>
                              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                                {formatTokens(schema.estimatedTokens)} tok ·{" "}
                                {formatBytes(schema.bytes)}
                              </span>
                            </button>

                            {schema.description && (
                              <p className="pl-5 text-[11px] leading-relaxed text-muted-foreground">
                                {schema.description}
                              </p>
                            )}

                            {open && schema.parametersJson && (
                              <pre className="ml-5 max-h-60 overflow-auto rounded-lg border border-border/70 bg-muted/60 p-2 font-mono text-[10.5px] leading-relaxed text-foreground">
                                {schema.parametersJson}
                              </pre>
                            )}
                          </div>
                        );
                      })
                    )}
                  </>
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          {/* TAB 4: Fleet Multi-Agent View */}
          <TabsContent value="fleet" className="min-h-0 flex-1 overflow-hidden">
            <ScrollArea className="h-full">
              <div className="space-y-4 p-3.5">
                {!snapshot.fleet.active &&
                snapshot.fleet.members.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-card/40 px-5 py-10 text-center space-y-2.5">
                    <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-violet-500/12 text-violet-500">
                      <Network className="size-5" />
                    </div>
                    <p className="text-sm font-medium text-foreground">
                      当前会话未开启 Swarm 多智能体协作
                    </p>
                    <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
                      在聊天输入框使用{" "}
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                        /swarm
                      </code>{" "}
                      启动多智能体协作后，Fleet 视图将实时追踪 Coordinator 与所有
                      Worker 的上下文占用压力及消息板协作流。
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Fleet header summary */}
                    <div className="rounded-xl border border-violet-500/25 bg-violet-500/8 p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {snapshot.fleet.title || "Swarm 多智能体网络"}
                        </span>
                        <Badge
                          variant="secondary"
                          className="bg-violet-500/15 text-[10px] text-violet-700 dark:text-violet-300"
                        >
                          {snapshot.fleet.members.length} 个成员
                        </Badge>
                      </div>
                      {snapshot.fleet.goal && (
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          {snapshot.fleet.goal}
                        </p>
                      )}
                    </div>

                    {/* Member cards */}
                    <div className="space-y-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Bot className="size-3.5 text-violet-500" />
                        成员上下文负载
                      </h3>

                      {snapshot.fleet.members.map((member) => {
                        const st = fleetStateBadge(member.state);
                        const mTone = occupancyTone(member.occupancyPercent);
                        const mToneCls = occupancyToneClasses(mTone);
                        const mPct = Math.max(
                          0,
                          Math.min(100, member.occupancyPercent ?? 0)
                        );
                        return (
                          <div
                            key={member.name}
                            className="rounded-xl border border-border/80 bg-card/60 p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-foreground">
                                  {member.name}
                                </span>
                                <Badge
                                  variant="outline"
                                  className="h-4 px-1.5 text-[9.5px]"
                                >
                                  {member.role === "coordinator"
                                    ? "Coordinator"
                                    : "Worker"}
                                </Badge>
                              </div>
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                                  st.cls
                                )}
                              >
                                {st.label}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="inline-flex items-center gap-1 font-mono truncate max-w-[180px]">
                                <Cpu className="size-3 shrink-0" />
                                {member.model || "默认模型"}
                              </span>
                              <span
                                className={cn(
                                  "font-mono font-medium",
                                  mToneCls.text
                                )}
                              >
                                {formatOccupancyPercent(
                                  member.occupancyPercent
                                )}{" "}
                                ({formatTokens(member.occupancyTokens)}/
                                {formatContextWindow(member.contextWindow)})
                              </span>
                            </div>

                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all",
                                  mToneCls.bar
                                )}
                                style={{ width: `${mPct}%` }}
                              />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                              <span>
                                {member.turns} 轮 · {member.toolCalls} 工具
                              </span>
                              <span>
                                累计 {formatTokens(member.totalTokens)} tok ·{" "}
                                {formatCostUsd(member.estimatedCostUsd)}
                              </span>
                            </div>

                            {member.currentActivity && (
                              <p className="truncate rounded-md bg-muted/50 px-2 py-1 text-[10.5px] text-muted-foreground">
                                {member.currentActivity}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Board Communication Timeline */}
                    <div className="space-y-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <MessageSquare className="size-3.5 text-sky-500" />
                        协作消息板时间线
                      </h3>
                      {snapshot.fleet.communications.length === 0 ? (
                        <div className="rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground">
                          暂无跨智能体通信记录
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {snapshot.fleet.communications.map((msg) => (
                            <div
                              key={msg.id}
                              className="rounded-xl border border-border/70 bg-card/50 p-2.5 text-xs space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    #{msg.seq}
                                  </span>
                                  <span className="font-medium text-foreground">
                                    {msg.from}
                                  </span>
                                  {msg.mentions.length > 0 && (
                                    <span className="text-[10.5px] text-brand">
                                      →{" "}
                                      {msg.mentions
                                        .map((m) => `@${m}`)
                                        .join(" ")}
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  {formatShortTimestamp(msg.createdAt)}
                                </span>
                              </div>
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                {msg.preview}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
