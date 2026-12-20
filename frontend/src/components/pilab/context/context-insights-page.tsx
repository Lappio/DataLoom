"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Calendar,
  Coins,
  Cpu,
  FolderOpen,
  Layers,
  MessageSquare,
  Network,
  RefreshCw,
  Scissors,
  Search,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import {
  fetchContextInsights,
  filterInsightSessions,
  formatContextWindow,
  formatCostUsd,
  formatOccupancyPercent,
  formatRatePercent,
  formatShortTimestamp,
  formatTokens,
  occupancyTone,
  occupancyToneClasses,
  type ContextCategoryKey,
  type ContextInsightOpenResult,
  type ContextInsightSessionCard,
  type ContextInsightsDashboard,
  type SessionSortKey,
} from "@/lib/context-api";
import {
  ActivityHeatmap,
  CompositionDonutRing,
  DailyTrendSparkbar,
} from "./context-charts";

export interface ContextInsightsPageProps {
  onOpenSessionContext: (
    sessionId: string,
    card?: ContextInsightSessionCard
  ) => void | Promise<ContextInsightOpenResult | void>;
  onBackToChat?: () => void;
  refreshNonce?: number;
}

const RANGE_OPTIONS = [
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
] as const;

const SORT_OPTIONS: Array<{ key: SessionSortKey; label: string }> = [
  { key: "recent", label: "最近更新" },
  { key: "tokens", label: "Token 最多" },
  { key: "occupancy", label: "窗口压力最高" },
  { key: "cost", label: "费用最高" },
];

export function ContextInsightsPage({
  onOpenSessionContext,
  onBackToChat,
  refreshNonce = 0,
}: ContextInsightsPageProps) {
  const [rangeDays, setRangeDays] = useState<number>(90);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SessionSortKey>("recent");
  const [activeCategory, setActiveCategory] =
    useState<ContextCategoryKey | null>(null);

  const [data, setData] = useState<ContextInsightsDashboard | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);

  const requestKey = `${rangeDays}|${selectedDate ?? ""}`;
  const loading = loadedKey === null && data === null && error === null;

  const loadInsights = useCallback(
    async (opts?: { signal?: AbortSignal }) => {
      setRefreshing(true);
      setError(null);
      try {
        const result = await fetchContextInsights({
          days: rangeDays,
          date: selectedDate,
          signal: opts?.signal,
        });
        if (!opts?.signal?.aborted) {
          setData(result);
          setLoadedKey(requestKey);
        }
      } catch (err) {
        if (opts?.signal?.aborted) return;
        setError(
          err instanceof Error ? err.message : "加载全局上下文洞察失败"
        );
      } finally {
        if (!opts?.signal?.aborted) {
          setRefreshing(false);
        }
      }
    },
    [rangeDays, selectedDate, requestKey]
  );

  const handleOpenCard = useCallback(
    async (session: ContextInsightSessionCard) => {
      if (openingSessionId) return;
      setOpeningSessionId(session.sessionId);
      setNotice(null);
      try {
        const result = await onOpenSessionContext(session.sessionId, session);
        if (result && result.opened === false) {
          if (result.reason === "deleted") {
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    sessions: prev.sessions.filter(
                      (s) => s.sessionId !== session.sessionId
                    ),
                  }
                : prev
            );
            setNotice(
              result.message ||
                "该会话已被删除或不存在，已同步刷新上下文洞察列表。"
            );
            void loadInsights();
          } else if (result.reason === "cli") {
            setNotice(
              result.message ||
                "该记录来自 CLI 命令行运行，暂不支持在 Web 对话区打开。"
            );
          } else {
            setNotice(
              result.message || "无法打开该会话，请刷新上下文洞察后重试。"
            );
          }
        }
      } finally {
        setOpeningSessionId((prev) =>
          prev === session.sessionId ? null : prev
        );
      }
    },
    [openingSessionId, onOpenSessionContext, loadInsights]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchContextInsights({
      days: rangeDays,
      date: selectedDate,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setError(null);
        setLoadedKey(requestKey);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "加载全局上下文洞察失败"
        );
      });
    return () => controller.abort();
  }, [rangeDays, selectedDate, requestKey, refreshNonce]);

  const filteredSessions = useMemo(
    () =>
      filterInsightSessions(data?.sessions ?? [], {
        selectedDate,
        query: searchQuery,
        sortBy,
      }),
    [data?.sessions, selectedDate, searchQuery, sortBy]
  );

  const kpis = data?.kpis;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          {onBackToChat && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onBackToChat}
              className="gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" />
              返回对话
            </Button>
          )}
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl bg-brand/12 text-brand ring-1 ring-brand/25">
              <Layers className="size-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                上下文洞察
              </h1>
              <p className="text-xs text-muted-foreground">
                跨会话 Token 消耗、缓存效率、活跃热力图与窗口压力回溯
              </p>
            </div>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {selectedDate && (
            <button
              type="button"
              onClick={() => setSelectedDate(null)}
              className="inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/10 px-2.5 py-1 text-xs font-medium text-brand transition-colors hover:bg-brand/15"
            >
              <Calendar className="size-3" />
              <span className="font-mono">{selectedDate}</span>
              <X className="size-3" />
            </button>
          )}

          {/* Range segmented switcher */}
          <div className="inline-flex rounded-lg border border-border bg-muted/60 p-0.5">
            {RANGE_OPTIONS.map((opt) => {
              const active = rangeDays === opt.days;
              return (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() => setRangeDays(opt.days)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-all",
                    active
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing || loading}
            onClick={() => void loadInsights()}
            className="gap-1.5"
          >
            <RefreshCw
              className={cn("size-3.5", refreshing && "animate-spin")}
            />
            刷新
          </Button>
        </div>
      </header>

      {/* Main scrollable body */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-6xl space-y-5 p-5">
          {error && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/8 px-4 py-3 text-xs text-destructive">
              <span>{error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void loadInsights()}
              >
                重试
              </Button>
            </div>
          )}

          {notice && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="关闭提示"
                className="shrink-0 rounded p-0.5 text-amber-700/80 hover:bg-amber-500/15 hover:text-amber-900 dark:text-amber-300"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {loading && !data ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-28 animate-pulse rounded-xl border border-border/70 bg-muted/40"
                  />
                ))}
              </div>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <div className="h-56 animate-pulse rounded-xl border border-border/70 bg-muted/40 xl:col-span-7" />
                <div className="h-56 animate-pulse rounded-xl border border-border/70 bg-muted/40 xl:col-span-5" />
              </div>
            </div>
          ) : (
            <>
              {/* KPI Band */}
              <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {/* Total tokens + cache hit rate */}
                <div className="rounded-xl border border-border/80 bg-card/70 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Cpu className="size-3.5 text-brand" />
                      累计 Token
                    </span>
                    <Badge
                      variant="secondary"
                      className="h-4.5 px-1.5 font-mono text-[10px] text-emerald-700 bg-emerald-500/12 dark:text-emerald-300"
                    >
                      缓存 {formatRatePercent(kpis?.cacheHitRate ?? 0, 0)}
                    </Badge>
                  </div>
                  <div className="font-mono text-2xl font-semibold tracking-tight text-foreground">
                    {formatTokens(kpis?.totalTokens ?? 0)}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>入 {formatTokens(kpis?.inputTokens ?? 0)}</span>
                    <span>·</span>
                    <span>出 {formatTokens(kpis?.outputTokens ?? 0)}</span>
                    {(kpis?.cacheReadTokens ?? 0) > 0 && (
                      <>
                        <span>·</span>
                        <span>
                          读缓 {formatTokens(kpis?.cacheReadTokens ?? 0)}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Estimated cost */}
                <div className="rounded-xl border border-border/80 bg-card/70 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Coins className="size-3.5 text-amber-500" />
                      估算费用
                    </span>
                    <span className="text-[11px]">
                      {selectedDate ? selectedDate : `近 ${rangeDays} 天`}
                    </span>
                  </div>
                  <div className="font-mono text-2xl font-semibold tracking-tight text-foreground">
                    {formatCostUsd(kpis?.estimatedCostUsd ?? 0)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    平均每会话{" "}
                    <span className="font-mono text-foreground/90">
                      {formatCostUsd(
                        (kpis?.activeSessionsInRange ?? 0) > 0
                          ? (kpis?.estimatedCostUsd ?? 0) /
                              (kpis?.activeSessionsInRange ?? 1)
                          : 0
                      )}
                    </span>
                  </div>
                </div>

                {/* Active sessions & avg occupancy */}
                <div className="rounded-xl border border-border/80 bg-card/70 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 font-medium">
                      <MessageSquare className="size-3.5 text-sky-500" />
                      活跃会话
                    </span>
                    <span className="font-mono text-[11px]">
                      总计 {kpis?.totalSessions ?? 0}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-2xl font-semibold tracking-tight text-foreground">
                      {kpis?.activeSessionsInRange ?? 0}
                    </span>
                    <span className="text-xs text-muted-foreground">个</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span>平均窗口占用</span>
                    <span
                      className={cn(
                        "font-mono font-medium",
                        occupancyToneClasses(
                          occupancyTone(kpis?.avgOccupancyPercent ?? null)
                        ).text
                      )}
                    >
                      {formatOccupancyPercent(kpis?.avgOccupancyPercent)}
                    </span>
                  </div>
                </div>

                {/* Tool calls + 7-day trend sparkbar */}
                <div className="rounded-xl border border-border/80 bg-card/70 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Wrench className="size-3.5 text-emerald-500" />
                      工具调用
                    </span>
                    <span className="font-mono text-sm font-semibold text-foreground">
                      {(kpis?.totalToolCalls ?? 0).toLocaleString("en-US")} 次
                    </span>
                  </div>
                  <DailyTrendSparkbar points={data?.dailyTrend ?? []} />
                </div>
              </section>

              {/* Middle 2-column grid: Activity Heatmap + Aggregate Composition Ring */}
              <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <div className="rounded-xl border border-border/80 bg-card/70 p-4 xl:col-span-7 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Activity className="size-4 text-emerald-500" />
                      <h2 className="text-sm font-semibold text-foreground">
                        每日活跃热力图
                      </h2>
                    </div>
                    {selectedDate && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setSelectedDate(null)}
                        className="text-muted-foreground"
                      >
                        清除日期过滤
                      </Button>
                    )}
                  </div>
                  <ActivityHeatmap
                    cells={data?.heatmap ?? []}
                    selectedDate={selectedDate}
                    onSelectDate={setSelectedDate}
                  />
                </div>

                <div className="rounded-xl border border-border/80 bg-card/70 p-4 xl:col-span-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      聚合六大类构成
                    </h2>
                    <span className="text-[11px] text-muted-foreground">
                      跨会话上下文占比
                    </span>
                  </div>
                  <CompositionDonutRing
                    slices={data?.aggregateComposition ?? []}
                    activeCategory={activeCategory}
                    onActiveCategoryChange={setActiveCategory}
                  />
                </div>
              </section>

              {/* Bottom Session Insights Cards */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      会话上下文明细
                    </h2>
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      {filteredSessions.length}
                    </Badge>
                    {selectedDate && (
                      <span className="text-xs text-muted-foreground">
                        仅显示 {selectedDate}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-60">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="搜索会话、工作区或模型..."
                        className="h-8 pl-8 text-xs"
                      />
                    </div>
                    <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5">
                      {SORT_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setSortBy(opt.key)}
                          className={cn(
                            "cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                            sortBy === opt.key
                              ? "bg-background text-foreground shadow-2xs"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {filteredSessions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center space-y-2">
                    <p className="text-sm font-medium text-foreground">
                      没有匹配的会话记录
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {selectedDate || searchQuery
                        ? "尝试清除日期筛选或搜索关键字。"
                        : "发起一次对话后，这里将自动汇总所有历史与当前会话的上下文指标。"}
                    </p>
                    {(selectedDate || searchQuery) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSelectedDate(null);
                          setSearchQuery("");
                        }}
                      >
                        重置筛选条件
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {filteredSessions.map((session) => {
                      const tone = occupancyTone(session.occupancyPercent);
                      const toneCls = occupancyToneClasses(tone);
                      const barPct = Math.max(
                        0,
                        Math.min(100, session.occupancyPercent ?? 0)
                      );
                      return (
                        <button
                          key={session.sessionId}
                          type="button"
                          disabled={openingSessionId === session.sessionId}
                          onClick={() => void handleOpenCard(session)}
                          className="group flex w-full cursor-pointer flex-col gap-2.5 rounded-xl border border-border/80 bg-card/70 p-3.5 text-left transition-all hover:border-brand/45 hover:bg-card hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-semibold text-foreground group-hover:text-brand transition-colors">
                                  {session.title || "未命名会话"}
                                </span>
                                {session.source === "cli" && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4.5 px-1.5 font-mono text-[10px] text-muted-foreground"
                                  >
                                    CLI
                                  </Badge>
                                )}
                                {session.hasSwarm && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4.5 gap-1 bg-violet-500/12 px-1.5 text-[10px] text-violet-700 dark:text-violet-300"
                                  >
                                    <Network className="size-2.5" />
                                    Swarm
                                  </Badge>
                                )}
                                {session.compactionCount > 0 && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4.5 gap-0.5 bg-amber-500/12 px-1.5 font-mono text-[10px] text-amber-700 dark:text-amber-300"
                                  >
                                    <Scissors className="size-2.5" />
                                    {session.compactionCount}
                                  </Badge>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
                                <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                                  <FolderOpen className="size-3 shrink-0" />
                                  <span className="truncate">
                                    {session.workspaceName || "默认工作区"}
                                  </span>
                                </span>
                                <span className="font-mono truncate max-w-[180px]">
                                  {session.model || "未知模型"}
                                </span>
                                <span>
                                  {formatShortTimestamp(session.updatedAt)}
                                </span>
                              </div>
                            </div>

                            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-brand" />
                          </div>

                          {/* Mini occupancy bar + metrics */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <div className="flex items-center gap-2.5 font-mono text-muted-foreground">
                                <span className="text-foreground font-medium">
                                  {formatTokens(session.totalTokens)} tok
                                </span>
                                <span>
                                  {formatCostUsd(session.estimatedCostUsd)}
                                </span>
                                <span>{session.toolCalls} 工具</span>
                              </div>
                              <span
                                className={cn(
                                  "font-mono font-medium",
                                  toneCls.text
                                )}
                              >
                                窗口 {formatTokens(session.occupancyTokens)} / {formatContextWindow(session.contextWindow)}
                                {session.occupancyPercent !== null && ` · ${formatOccupancyPercent(session.occupancyPercent)}`}
                              </span>
                            </div>

                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all",
                                  toneCls.bar
                                )}
                                style={{ width: `${barPct}%` }}
                              />
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
