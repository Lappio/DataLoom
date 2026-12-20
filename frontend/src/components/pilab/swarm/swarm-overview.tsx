"use client";

import { useMemo } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Box,
  CheckCircle2,
  Circle,
  Cpu,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Sparkles,
  Target,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { getSessionFileUrl } from "@/lib/api";
import type { WorkerLiveState } from "@/lib/swarm-reducer";
import type {
  GeneratedFileRecord,
  ProvidersStateResponse,
  SwarmSnapshot,
  SwarmTimelineItem,
  SwarmWorkGroupStatus,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { SwarmModelSwitcher } from "./swarm-model-switcher";
import {
  formatCompactTokens,
  formatCostUsd,
  formatMemberDisplayName,
  formatShortKernelId,
  formatSwarmTime,
  getMemberBadgeClass,
  getMemberStateMeta,
  sortSwarmMembers,
} from "./swarm-utils";

interface SwarmOverviewProps {
  sessionId: string;
  workspaceDir?: string;
  snapshot: SwarmSnapshot;
  workers: Record<string, WorkerLiveState>;
  providersState?: ProvidersStateResponse | null;
  onSelectWorker: (workerName: string) => void;
  onSwitchWorkerModel: (
    workerName: string,
    provider: string,
    model: string
  ) => Promise<void>;
  onOpenFile: (file: GeneratedFileRecord) => void;
}

function WorkGroupStatusIcon({ status }: { status: SwarmWorkGroupStatus }) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />;
    case "in_progress":
      return <Loader2 className="size-4 shrink-0 animate-spin text-brand" />;
    case "blocked":
      return <AlertCircle className="size-4 shrink-0 text-destructive" />;
    default:
      return <Circle className="size-4 shrink-0 text-muted-foreground/50" />;
  }
}

function workGroupStatusLabel(status: SwarmWorkGroupStatus): string {
  switch (status) {
    case "completed":
      return "已完成";
    case "in_progress":
      return "进行中";
    case "blocked":
      return "受阻";
    default:
      return "待开始";
  }
}

function timelineItemToGeneratedFile(
  item: SwarmTimelineItem,
  previewUrl?: string
): GeneratedFileRecord {
  const name = item.path.split(/[\\/]/).pop() || item.path;
  const kind: GeneratedFileRecord["kind"] =
    item.kind === "figure"
      ? "figure"
      : item.kind === "report"
        ? "report"
        : item.kind === "data"
          ? "data"
          : "file";
  return {
    path: item.path,
    name,
    kind,
    title: item.title || name,
    description: item.description,
    createdAt: item.createdAt,
    previewUrl,
  };
}

function getTimelineIcon(kind: SwarmTimelineItem["kind"]) {
  switch (kind) {
    case "figure":
      return ImageIcon;
    case "report":
      return FileText;
    case "data":
      return FileSpreadsheet;
    default:
      return Box;
  }
}

export function SwarmOverview({
  sessionId,
  workspaceDir,
  snapshot,
  workers,
  providersState,
  onSelectWorker,
  onSwitchWorkerModel,
  onOpenFile,
}: SwarmOverviewProps) {
  const effectiveWorkspaceDir =
    workspaceDir &&
    !workspaceDir.startsWith("workspace/") &&
    !workspaceDir.startsWith("未绑定目录")
      ? workspaceDir
      : undefined;

  const sortedMembers = useMemo(
    () => sortSwarmMembers(snapshot.members),
    [snapshot.members]
  );

  const completedGroups = useMemo(
    () => snapshot.workGroups.filter((g) => g.status === "completed").length,
    [snapshot.workGroups]
  );

  const groupProgressPct =
    snapshot.workGroups.length > 0
      ? Math.round((completedGroups / snapshot.workGroups.length) * 100)
      : 0;

  return (
    <ScrollArea className="flex-1 min-h-0">
      <div className="space-y-5 p-4">
        {/* 1. Goal Card */}
        <section className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              <Target className="size-3.5 text-brand" />
              <span>Swarm Goal</span>
            </div>
            {snapshot.workGroups.length > 0 && (
              <Badge
                variant="outline"
                className="h-5 border-brand/35 bg-brand/10 px-2 font-mono text-[10px] text-brand"
              >
                {completedGroups}/{snapshot.workGroups.length} · {groupProgressPct}%
              </Badge>
            )}
          </div>
          <p className="text-xs leading-relaxed text-foreground/95">
            {snapshot.goal || "Coordinator 正在拆解任务并调度多智能体协作…"}
          </p>
          {snapshot.workGroups.length > 0 && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-brand transition-all duration-500"
                style={{ width: `${groupProgressPct}%` }}
              />
            </div>
          )}
        </section>

        {/* 2. Work Groups / Lanes */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Layers className="size-3.5 text-brand" />
              <span>任务分组（Work Groups）</span>
            </h3>
            <span className="font-mono text-[10px] text-muted-foreground">
              {snapshot.workGroups.length} 组
            </span>
          </div>

          {snapshot.workGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-5 text-center text-xs text-muted-foreground">
              等待 Coordinator 发布任务分组与泳道规划…
            </div>
          ) : (
            <div className="space-y-2">
              {snapshot.workGroups.map((group) => (
                <div
                  key={group.id}
                  className={cn(
                    "rounded-xl border p-3 transition-colors",
                    group.status === "in_progress"
                      ? "border-brand/45 bg-brand/5"
                      : group.status === "blocked"
                        ? "border-destructive/40 bg-destructive/5"
                        : "border-border bg-card/70"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <WorkGroupStatusIcon status={group.status} />
                      <span className="truncate text-xs font-semibold text-foreground">
                        {group.title}
                      </span>
                    </div>
                    <Badge
                      variant="outline"
                      className="h-4 shrink-0 px-1.5 text-[10px] text-muted-foreground"
                    >
                      {workGroupStatusLabel(group.status)}
                    </Badge>
                  </div>

                  {group.owners.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {group.owners.map((owner) => (
                        <button
                          key={owner}
                          type="button"
                          onClick={() => onSelectWorker(owner)}
                          className={cn(
                            "inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium transition-opacity hover:opacity-80 cursor-pointer",
                            getMemberBadgeClass(owner)
                          )}
                        >
                          {formatMemberDisplayName(owner)}
                        </button>
                      ))}
                    </div>
                  )}

                  {group.summary && (
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                      {group.summary}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Roster Member Matrix */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Users className="size-3.5 text-brand" />
              <span>成员矩阵（Roster）</span>
            </h3>
            <span className="font-mono text-[10px] text-muted-foreground">
              点击卡片透视详情
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5">
            {sortedMembers.map((member) => {
              const stateMeta = getMemberStateMeta(member.state);
              const liveState = workers[member.name];
              const lastLiveMsg =
                liveState?.messages[liveState.messages.length - 1];
              const runningTool = lastLiveMsg?.toolCalls?.find(
                (tc) => tc.state === "input-available"
              );

              const liveActivity = member.lastError
                ? member.lastError
                : runningTool
                  ? `Running ${runningTool.name}…`
                  : member.currentActivity ||
                    (liveState?.isStreaming
                      ? lastLiveMsg?.isReasoningStreaming
                        ? "正在推理思考…"
                        : "正在生成输出…"
                      : member.state === "working"
                        ? "执行任务中…"
                        : member.state === "waiting"
                          ? "等待 @mention 指令"
                          : member.state === "stopped"
                            ? "已休眠（@mention 自动恢复）"
                            : "已永久终止");

              const isKilled = member.state === "killed";

              return (
                <div
                  key={member.name}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectWorker(member.name)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectWorker(member.name);
                    }
                  }}
                  className={cn(
                    "group relative flex flex-col gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer",
                    member.state === "working"
                      ? "border-emerald-500/45 bg-card hover:border-emerald-500/70"
                      : isKilled
                        ? "border-border/60 bg-muted/25 opacity-65 hover:opacity-85"
                        : "border-border bg-card/75 hover:border-brand/45 hover:bg-card"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="relative flex size-2.5 shrink-0">
                        {stateMeta.pulse && (
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                        )}
                        <span
                          className={cn(
                            "relative inline-flex size-2.5 rounded-full",
                            stateMeta.dotClass
                          )}
                        />
                      </span>
                      <span
                        className={cn(
                          "truncate font-mono text-xs font-semibold",
                          isKilled && "line-through text-muted-foreground"
                        )}
                      >
                        {formatMemberDisplayName(member.name)}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-4 px-1.5 font-mono text-[9px] uppercase",
                          member.role === "coordinator"
                            ? "border-brand/40 bg-brand/10 text-brand"
                            : "border-border text-muted-foreground"
                        )}
                      >
                        {member.role}
                      </Badge>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-4 px-1.5 font-mono text-[9px]",
                          stateMeta.badgeClass
                        )}
                      >
                        {stateMeta.label}
                      </Badge>
                      <ArrowUpRight className="size-3.5 text-muted-foreground/50 transition-colors group-hover:text-brand" />
                    </div>
                  </div>

                  {/* Model Switcher + Kernel Badge */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SwarmModelSwitcher
                      memberName={member.name}
                      memberState={member.state}
                      currentModel={member.model}
                      providersState={providersState}
                      onSwitchModel={(provider, model) =>
                        onSwitchWorkerModel(member.name, provider, model)
                      }
                      compact
                    />
                    <span
                      title={`Jupyter Kernel: ${member.kernelId}`}
                      className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                    >
                      <Cpu className="size-2.5 shrink-0 text-brand/80" />
                      <span className="truncate max-w-[110px]">
                        {formatShortKernelId(member.kernelId)}
                      </span>
                    </span>
                  </div>

                  {/* Live Activity */}
                  <p
                    className={cn(
                      "truncate text-[11px] leading-snug",
                      member.lastError
                        ? "text-destructive"
                        : member.state === "working"
                          ? "text-foreground/90"
                          : "text-muted-foreground"
                    )}
                    title={liveActivity}
                  >
                    {liveActivity}
                  </p>

                  {/* Stats Footer */}
                  <div className="flex items-center justify-between border-t border-border/50 pt-1.5 font-mono text-[10px] text-muted-foreground">
                    <span>
                      {member.stats.turns} turns · {member.stats.toolCalls} tools
                    </span>
                    <span>
                      {formatCompactTokens(member.stats.tokens)} tok ·{" "}
                      {formatCostUsd(member.stats.costUsd)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 4. Artifact & Chart Timeline */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Sparkles className="size-3.5 text-brand" />
              <span>产物与图表时间线（Timeline）</span>
            </h3>
            <span className="font-mono text-[10px] text-muted-foreground">
              {snapshot.timeline.length} 项
            </span>
          </div>

          {snapshot.timeline.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
              各 Worker 注册图表、模型或分析报告后，将按时间顺序在此呈现。
            </div>
          ) : (
            <div className="space-y-2.5">
              {snapshot.timeline.map((item) => {
                const isFigure =
                  item.kind === "figure" ||
                  /\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(item.path);
                const imgUrl = isFigure
                  ? getSessionFileUrl(sessionId, item.path, effectiveWorkspaceDir)
                  : undefined;
                const Icon = getTimelineIcon(item.kind);
                const genFile = timelineItemToGeneratedFile(item, imgUrl);

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenFile(genFile)}
                    className="group flex w-full flex-col gap-2 overflow-hidden rounded-xl border border-border bg-card/80 p-2.5 text-left transition-colors hover:border-brand/50 hover:bg-card cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon className="size-3.5 shrink-0 text-brand" />
                        <span className="truncate text-xs font-medium text-foreground">
                          {item.title || genFile.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 font-mono text-[10px]",
                            getMemberBadgeClass(item.workerName)
                          )}
                        >
                          {formatMemberDisplayName(item.workerName)}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {formatSwarmTime(item.createdAt)}
                        </span>
                      </div>
                    </div>

                    {isFigure && imgUrl && (
                      <div className="overflow-hidden rounded-lg border border-border/70 bg-white p-1.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={imgUrl}
                          alt={item.title || genFile.name}
                          loading="lazy"
                          className="max-h-40 w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-muted-foreground">
                        {item.path}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-brand opacity-80 group-hover:opacity-100">
                        预览
                        <ArrowUpRight className="size-3" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </ScrollArea>
  );
}
