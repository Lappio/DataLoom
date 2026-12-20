"use client";

import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  LayoutDashboard,
  Loader2,
  MessageSquareText,
  Network,
  OctagonX,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SwarmConnectionState } from "@/lib/api";
import type { WorkerLiveState } from "@/lib/swarm-reducer";
import type {
  ChatMessage,
  GeneratedFileRecord,
  ProvidersStateResponse,
  SwarmSnapshot,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { SwarmBoard } from "./swarm-board";
import { SwarmOverview } from "./swarm-overview";
import {
  formatCompactTokens,
  formatCostUsd,
  formatMemberDisplayName,
} from "./swarm-utils";
import { SwarmWorkerDetail } from "./swarm-worker-detail";

export type SwarmSubView = "overview" | "board" | "worker";

interface SwarmPaneProps {
  sessionId: string;
  workspaceDir?: string;
  snapshot: SwarmSnapshot | null;
  workers: Record<string, WorkerLiveState>;
  coordinatorChatMessages?: ChatMessage[];
  unreadBoardCount: number;
  connectionState: SwarmConnectionState;
  isLoading?: boolean;
  providersState?: ProvidersStateResponse | null;
  subView: SwarmSubView;
  onSubViewChange: (view: SwarmSubView) => void;
  selectedWorkerName: string | null;
  onSelectWorker: (name: string) => void;
  onRefresh: () => Promise<void>;
  onSendBoardMessage: (content: string, targetMember?: string) => Promise<void>;
  onSwitchWorkerModel: (
    workerName: string,
    provider: string,
    model: string
  ) => Promise<void>;
  onAbortWorker: (workerName: string) => Promise<void>;
  onKillWorker: (workerName: string) => Promise<void>;
  onStopAll: () => Promise<void>;
  onOpenFile: (file: GeneratedFileRecord) => void;
}

export function SwarmPane({
  sessionId,
  workspaceDir,
  snapshot,
  workers,
  coordinatorChatMessages = [],
  unreadBoardCount,
  connectionState,
  isLoading = false,
  providersState,
  subView,
  onSubViewChange,
  selectedWorkerName,
  onSelectWorker,
  onRefresh,
  onSendBoardMessage,
  onSwitchWorkerModel,
  onAbortWorker,
  onKillWorker,
  onStopAll,
  onOpenFile,
}: SwarmPaneProps) {
  const [stoppingAll, setStoppingAll] = useState(false);

  const stats = useMemo(() => {
    if (!snapshot) {
      return { working: 0, waiting: 0, tokens: 0, costUsd: 0 };
    }
    let working = 0;
    let waiting = 0;
    let tokens = 0;
    let costUsd = 0;
    for (const m of snapshot.members) {
      if (m.state === "working") working += 1;
      else if (m.state === "waiting") waiting += 1;
      tokens += m.stats?.tokens ?? 0;
      costUsd += m.stats?.costUsd ?? 0;
    }
    return { working, waiting, tokens, costUsd };
  }, [snapshot]);

  const handleJumpToWorker = useCallback(
    (name: string) => {
      onSelectWorker(name);
      onSubViewChange("worker");
    },
    [onSelectWorker, onSubViewChange]
  );

  const handleStopAll = useCallback(async () => {
    if (stoppingAll) return;
    setStoppingAll(true);
    try {
      await onStopAll();
    } finally {
      setStoppingAll(false);
    }
  }, [onStopAll, stoppingAll]);

  if (!snapshot) {
    return (
      <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="flex size-11 items-center justify-center rounded-2xl border border-brand/30 bg-brand/10 text-brand">
          <Network className="size-5" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            {connectionState === "connecting" || isLoading
              ? "正在初始化 Swarm 编排视图…"
              : "等待 Swarm 激活"}
          </p>
          <p className="max-w-xs text-xs text-muted-foreground">
            在对话中输入 <code className="rounded bg-muted px-1 font-mono">/swarm</code>{" "}
            描述并行研究任务，Coordinator 将自动派生命名 Worker 并实时同步进展。
          </p>
        </div>
        {(connectionState === "connecting" || isLoading) && (
          <Loader2 className="size-4 animate-spin text-brand" />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-background">
      {/* Swarm summary header */}
      <div className="shrink-0 border-b border-border bg-card/45 px-3.5 py-2.5 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-xs font-semibold text-foreground">
                {snapshot.title || "Swarm 多智能体协作"}
              </h2>
              <span
                title={
                  connectionState === "connected"
                    ? "实时 SSE 已连接"
                    : connectionState === "reconnecting"
                      ? "连接中断，正在自动重连…"
                      : "正在连接…"
                }
                className={cn(
                  "inline-flex size-1.5 shrink-0 rounded-full",
                  connectionState === "connected"
                    ? "bg-emerald-500"
                    : connectionState === "reconnecting"
                      ? "bg-amber-500 animate-pulse"
                      : "bg-muted-foreground/50"
                )}
              />
            </div>
            {snapshot.goal && (
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                {snapshot.goal}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={isLoading}
              onClick={() => void onRefresh()}
              title="刷新 Swarm 状态"
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw
                className={cn("size-3.5", isLoading && "animate-spin")}
              />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={stoppingAll || stats.working === 0}
              onClick={() => void handleStopAll()}
              className="h-7 gap-1 rounded-md border-destructive/40 bg-destructive/10 px-2 text-[11px] text-destructive hover:bg-destructive/20 disabled:opacity-45"
              title="立即中止所有运行中的 Worker 与 Coordinator"
            >
              {stoppingAll ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <OctagonX className="size-3" />
              )}
              <span>全部停止</span>
            </Button>
          </div>
        </div>

        {/* Live counts & cost row */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn(
                "h-5 gap-1.5 px-2 font-mono text-[10px]",
                stats.working > 0
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border text-muted-foreground"
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  stats.working > 0
                    ? "bg-emerald-500 animate-pulse"
                    : "bg-muted-foreground/50"
                )}
              />
              {stats.working} working
            </Badge>
            <Badge
              variant="outline"
              className="h-5 gap-1.5 border-amber-500/35 bg-amber-500/10 px-2 font-mono text-[10px] text-amber-700 dark:text-amber-300"
            >
              <span className="size-1.5 rounded-full bg-amber-500" />
              {stats.waiting} waiting
            </Badge>
          </div>

          <div className="font-mono text-[10px] text-muted-foreground">
            {formatCompactTokens(stats.tokens)} tokens ·{" "}
            {formatCostUsd(stats.costUsd)}
          </div>
        </div>

        {/* Paused autonomous loop warning banner */}
        {snapshot.pausedReason && (
          <div
            role="alert"
            className="flex items-start justify-between gap-2 rounded-lg border border-amber-500/45 bg-amber-500/12 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-200"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <p className="font-medium text-[11px]">自主协作已触发保护暂停</p>
                <p className="mt-0.5 text-[11px] opacity-90 break-words">
                  {snapshot.pausedReason}
                </p>
              </div>
            </div>
            {subView !== "board" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onSubViewChange("board")}
                className="h-6 shrink-0 border-amber-500/45 bg-background/80 px-2 text-[10px]"
              >
                去消息板继续
              </Button>
            )}
          </div>
        )}
      </div>

      {/* 3 Sub-view Segmented Tabs */}
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5 bg-background">
        <button
          type="button"
          onClick={() => onSubViewChange("overview")}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
            subView === "overview"
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <LayoutDashboard className="size-3.5" />
          <span>Overview</span>
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange("board")}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
            subView === "board"
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <MessageSquareText className="size-3.5" />
          <span>Board</span>
          {unreadBoardCount > 0 ? (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 font-mono text-[10px] font-semibold text-brand-foreground">
              {unreadBoardCount > 99 ? "99+" : unreadBoardCount}
            </span>
          ) : snapshot.board.length > 0 ? (
            <span className="font-mono text-[10px] text-muted-foreground">
              {snapshot.board.length}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => onSubViewChange("worker")}
          className={cn(
            "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
            subView === "worker"
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          )}
        >
          <Bot className="size-3.5 shrink-0" />
          <span>Worker</span>
          {selectedWorkerName && (
            <span className="max-w-[90px] truncate rounded bg-brand/15 px-1 py-0 font-mono text-[10px] text-brand">
              {formatMemberDisplayName(selectedWorkerName)}
            </span>
          )}
        </button>
      </div>

      {/* Sub-view Body */}
      {subView === "overview" && (
        <SwarmOverview
          sessionId={sessionId}
          workspaceDir={workspaceDir}
          snapshot={snapshot}
          workers={workers}
          providersState={providersState}
          onSelectWorker={handleJumpToWorker}
          onSwitchWorkerModel={onSwitchWorkerModel}
          onOpenFile={onOpenFile}
        />
      )}

      {subView === "board" && (
        <SwarmBoard
          messages={snapshot.board}
          members={snapshot.members}
          onSendBoardMessage={onSendBoardMessage}
          onSelectWorker={handleJumpToWorker}
        />
      )}

      {subView === "worker" && (
        <SwarmWorkerDetail
          members={snapshot.members}
          workers={workers}
          coordinatorChatMessages={coordinatorChatMessages}
          selectedWorkerName={selectedWorkerName}
          onSelectWorker={onSelectWorker}
          providersState={providersState}
          onSwitchWorkerModel={onSwitchWorkerModel}
          onAbortWorker={onAbortWorker}
          onKillWorker={onKillWorker}
          onSendBoardMessage={onSendBoardMessage}
        />
      )}
    </div>
  );
}
