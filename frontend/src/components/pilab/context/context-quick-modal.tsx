"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  RefreshCw,
  Scissors,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  compactSessionContext,
  fetchQuickContext,
  formatContextWindow,
  formatCostUsd,
  formatOccupancyPercent,
  formatOccupancyPillLabel,
  formatRatePercent,
  formatTokens,
  formatTokensExact,
  occupancyTone,
  occupancyToneClasses,
  type QuickContextSnapshot,
} from "@/lib/context-api";
import { CompositionStackedBar } from "./context-charts";

// ---------------------------------------------------------------------------
// ContextOccupancyPill (Compact clickable badge for chat header)
// ---------------------------------------------------------------------------

export interface ContextOccupancyPillProps {
  sessionId: string | null;
  workspaceDir?: string;
  refreshNonce?: number;
  active?: boolean;
  onClick: () => void;
}

export function ContextOccupancyPill({
  sessionId,
  workspaceDir,
  refreshNonce = 0,
  active = false,
  onClick,
}: ContextOccupancyPillProps) {
  const [quick, setQuick] = useState<QuickContextSnapshot | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    fetchQuickContext(sessionId, {
      workspaceDir,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setQuick(res);
        }
      })
      .catch(() => {
        // Silently ignore transient fetch errors in header pill
      });
    return () => controller.abort();
  }, [sessionId, workspaceDir, refreshNonce]);

  const effectiveQuick =
    sessionId && quick?.sessionId === sessionId ? quick : null;
  const tone = occupancyTone(effectiveQuick?.occupancy?.percent);
  const toneCls = occupancyToneClasses(tone);
  const label = formatOccupancyPillLabel(effectiveQuick?.occupancy);

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!sessionId}
      title={
        effectiveQuick?.occupancy?.tokens !== null &&
        effectiveQuick?.occupancy?.tokens !== undefined
          ? `上下文占用 ${formatTokensExact(effectiveQuick.occupancy.tokens)} / ${effectiveQuick.occupancy.contextWindow > 0 ? formatTokensExact(effectiveQuick.occupancy.contextWindow) : "未知"} tokens（点击查看上下文面板）`
          : "查看当前会话上下文洞察"
      }
      className={cn(
        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium font-mono transition-all disabled:cursor-not-allowed disabled:opacity-50",
        toneCls.pill,
        active && "ring-2 ring-brand/60 ring-offset-1 ring-offset-background"
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", toneCls.dot)} />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// ContextQuickModal (/context slash command dialog)
// ---------------------------------------------------------------------------

export interface ContextQuickModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string | null;
  workspaceDir?: string;
  isStreaming?: boolean;
  refreshNonce?: number;
  onOpenFullPanel: () => void;
}

export function ContextQuickModal({
  open,
  onOpenChange,
  sessionId,
  workspaceDir,
  isStreaming = false,
  refreshNonce = 0,
  onOpenFullPanel,
}: ContextQuickModalProps) {
  const [quick, setQuick] = useState<QuickContextSnapshot | null>(null);
  const [settledSessionId, setSettledSessionId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showInstructions, setShowInstructions] = useState(false);
  const [customInstructions, setCustomInstructions] = useState("");
  const [compactingSessionId, setCompactingSessionId] = useState<string | null>(
    null
  );
  const [compactFeedback, setCompactFeedback] = useState<string | null>(null);

  const compacting = Boolean(sessionId && compactingSessionId === sessionId);

  const scopeKey = open ? (sessionId ?? "__no_session__") : "__closed__";
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey);
  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    setSettledSessionId(null);
    setRefreshing(false);
    setError(null);
    setShowInstructions(false);
    setCustomInstructions("");
    setCompactFeedback(null);
  }

  const manualAbortRef = useRef<AbortController | null>(null);
  const activeScopeRef = useRef<string>(scopeKey);
  useEffect(() => {
    activeScopeRef.current = scopeKey;
  }, [scopeKey]);

  const effectiveQuick =
    sessionId && quick?.sessionId === sessionId ? quick : null;

  const loading =
    Boolean(open && sessionId) &&
    (refreshing || settledSessionId !== sessionId);

  const loadQuick = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionId) return;
      manualAbortRef.current?.abort();
      const controller = signal ? null : new AbortController();
      if (controller) {
        manualAbortRef.current = controller;
      }
      const activeSignal = signal ?? controller?.signal;
      setRefreshing(true);
      setError(null);
      try {
        const res = await fetchQuickContext(sessionId, {
          workspaceDir,
          signal: activeSignal,
        });
        if (!activeSignal?.aborted) {
          setQuick(res);
          setSettledSessionId(sessionId);
        }
      } catch (err) {
        if (!activeSignal?.aborted) {
          setError(err instanceof Error ? err.message : "加载上下文快照失败");
          setSettledSessionId(sessionId);
        }
      } finally {
        if (!activeSignal?.aborted) setRefreshing(false);
      }
    },
    [sessionId, workspaceDir]
  );

  useEffect(() => {
    if (!open || !sessionId) {
      manualAbortRef.current?.abort();
      return;
    }
    const controller = new AbortController();
    fetchQuickContext(sessionId, { workspaceDir, signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setQuick(res);
        setSettledSessionId(sessionId);
        setError(null);
        setCompactFeedback(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载上下文快照失败");
        setSettledSessionId(sessionId);
      });
    return () => {
      controller.abort();
      manualAbortRef.current?.abort();
    };
  }, [open, sessionId, workspaceDir, refreshNonce]);

  const handleCompact = async () => {
    if (!sessionId || compacting || isStreaming) return;
    const targetSessionId = sessionId;
    setCompactingSessionId(targetSessionId);
    setError(null);
    setCompactFeedback(null);
    try {
      const res = await compactSessionContext(targetSessionId, {
        customInstructions: customInstructions.trim() || undefined,
        workspaceDir,
      });
      if (activeScopeRef.current !== targetSessionId) {
        return;
      }
      setCustomInstructions("");
      setShowInstructions(false);
      const before = formatTokens(res.tokensBefore);
      const after = formatTokens(res.tokensAfter);
      setCompactFeedback(`压缩完成：${before} → ${after} tokens`);
      if (res.snapshot) {
        setQuick({
          sessionId: res.snapshot.sessionId,
          model: res.snapshot.model,
          occupancy: res.snapshot.occupancy,
          composition: res.snapshot.composition,
          recentTurns: res.snapshot.turns.slice(-5),
          totals: res.snapshot.totals,
          updatedAt: res.snapshot.updatedAt,
        });
        setSettledSessionId(targetSessionId);
      } else {
        await loadQuick();
      }
    } catch (err) {
      if (activeScopeRef.current === targetSessionId) {
        setError(err instanceof Error ? err.message : "上下文压缩失败");
      }
    } finally {
      setCompactingSessionId((prev) =>
        prev === targetSessionId ? null : prev
      );
    }
  };

  const occupancy = effectiveQuick?.occupancy;
  const tone = occupancyTone(occupancy?.percent);
  const toneCls = occupancyToneClasses(tone);
  const pct = Math.max(0, Math.min(100, occupancy?.percent ?? 0));
  const recentTurns = (effectiveQuick?.recentTurns ?? []).slice(-5);
  const maxTurnTokens = Math.max(
    1,
    ...recentTurns.map((t) => Math.max(t.contextTokens, t.inputTokens))
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 text-base">
              <span className="flex size-7 items-center justify-center rounded-lg bg-brand/12 text-brand">
                <Layers className="size-4" />
              </span>
              上下文速览
              <Badge variant="secondary" className="font-mono text-[10px]">
                /context
              </Badge>
            </DialogTitle>
            {sessionId && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={loading}
                onClick={() => void loadQuick()}
                title="刷新"
              >
                <RefreshCw
                  className={cn("size-3.5", loading && "animate-spin")}
                />
              </Button>
            )}
          </div>
          <DialogDescription>
            {effectiveQuick?.model?.modelId
              ? `${effectiveQuick.model.provider ? `${effectiveQuick.model.provider} / ` : ""}${effectiveQuick.model.modelId} · 窗口 ${formatContextWindow(effectiveQuick.model.contextWindow)}`
              : "零 LLM 调用实时检查当前会话上下文构成与占用压力"}
          </DialogDescription>
        </DialogHeader>

        {!sessionId ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
            当前暂无活跃会话。发送第一条消息后即可查看实时上下文构成。
          </div>
        ) : loading && !effectiveQuick ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-brand" />
            正在分析当前会话上下文...
          </div>
        ) : error && !effectiveQuick ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/8 p-4 text-xs text-destructive">
            {error}
          </div>
        ) : effectiveQuick ? (
          <div className="space-y-4">
            {/* Occupancy Gauge */}
            <div className="rounded-xl border border-border/80 bg-card/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "font-mono text-xl font-semibold",
                      toneCls.text
                    )}
                  >
                    {formatOccupancyPercent(occupancy?.percent)}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {formatTokens(occupancy?.tokens)} /{" "}
                    {formatContextWindow(occupancy?.contextWindow)} tokens
                  </span>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {occupancy?.source === "provider_anchored"
                    ? "Provider 锚定"
                    : "本地估算"}
                </Badge>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-300",
                    toneCls.bar
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  缓存命中{" "}
                  <strong className="font-mono text-foreground">
                    {formatRatePercent(effectiveQuick.totals?.cacheHitRate ?? 0, 0)}
                  </strong>
                </span>
                <span>
                  累计费用{" "}
                  <strong className="font-mono text-foreground">
                    {formatCostUsd(effectiveQuick.totals?.estimatedCostUsd ?? 0)}
                  </strong>
                </span>
                <span>
                  {effectiveQuick.totals?.turns ?? 0} 轮 ·{" "}
                  {effectiveQuick.totals?.toolCalls ?? 0} 次工具
                </span>
              </div>
            </div>

            {/* 6-category composition stacked bar */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-foreground">
                六大类上下文构成
              </div>
              <CompositionStackedBar
                slices={effectiveQuick.composition}
                contextWindow={occupancy?.contextWindow}
                totalTokens={occupancy?.tokens}
                compact
              />
            </div>

            {/* Recent turn deltas */}
            {recentTurns.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">
                    最近 {recentTurns.length} 轮上下文走势
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    按轮次累计占用
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1.5 rounded-xl border border-border/70 bg-muted/30 p-2.5">
                  {recentTurns.map((turn) => {
                    const hPct = Math.max(
                      12,
                      Math.round((turn.contextTokens / maxTurnTokens) * 100)
                    );
                    return (
                      <div
                        key={turn.turnIndex}
                        className="flex flex-col items-center gap-1"
                        title={`Turn #${turn.turnIndex}: ${formatTokensExact(turn.contextTokens)} / ${formatContextWindow(turn.contextWindow)} tok · 输出 ${formatTokens(turn.outputTokens)}`}
                      >
                        <div className="flex h-12 w-full items-end justify-center">
                          <div
                            className={cn(
                              "w-full max-w-8 rounded-t-sm transition-all",
                              turn.compactedBefore ? "bg-amber-500" : "bg-brand/75"
                            )}
                            style={{ height: `${hPct}%` }}
                          />
                        </div>
                        <span className="font-mono text-[10px] text-foreground">
                          {formatTokens(turn.contextTokens)}
                        </span>
                        <span className="font-mono text-[9.5px] text-muted-foreground">
                          #{turn.turnIndex}
                          {turn.compactedBefore ? " ✂" : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Optional custom compaction instructions */}
            {showInstructions && (
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
                <label className="text-xs font-medium text-foreground">
                  自定义压缩保留指令（可选）
                </label>
                <Input
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  placeholder="例如：保留所有特征工程代码路径与最新交叉验证指标..."
                  className="h-8 text-xs"
                  disabled={compacting}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={compacting}
                    onClick={() => setShowInstructions(false)}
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
                    确认压缩
                  </Button>
                </div>
              </div>
            )}

            {compactFeedback && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="size-3.5 shrink-0" />
                <span>{compactFeedback}</span>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
            暂无该会话的上下文数据。
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex items-center gap-2">
            {sessionId && effectiveQuick && !showInstructions && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={compacting || isStreaming}
                title={
                  isStreaming
                    ? "当前正在生成回复，请等待完成后再压缩"
                    : "立即压缩上下文"
                }
                onClick={() => setShowInstructions(true)}
                className="gap-1.5"
              >
                <Scissors className="size-3.5" />
                {isStreaming ? "生成中暂不可压缩" : "立即压缩"}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!sessionId}
              onClick={() => {
                onOpenChange(false);
                onOpenFullPanel();
              }}
              className="gap-1.5"
            >
              <Sparkles className="size-3.5" />
              打开完整上下文面板
              <ExternalLink className="size-3" />
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
