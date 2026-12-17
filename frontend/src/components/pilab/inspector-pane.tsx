"use client";

import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  BarChart3,
  Box,
  CheckCircle2,
  Circle,
  Clock,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  RefreshCw,
  ZoomIn,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getSessionFileUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ArtifactRecord, PlanStepStatus, SessionRecord } from "@/lib/types";

export type InspectorTab = "report" | "plan" | "artifacts" | "experiments" | "files";

interface InspectorPaneProps {
  session: SessionRecord;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onRefresh: () => void;
  onUseFileInPrompt: (filename: string) => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function StepIcon({ status }: { status: PlanStepStatus }) {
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

export function InspectorPane({
  session,
  activeTab,
  onTabChange,
  onRefresh,
  onUseFileInPrompt,
}: InspectorPaneProps) {
  const [previewArtifact, setPreviewArtifact] = useState<ArtifactRecord | null>(null);

  const figures = useMemo(
    () => session.artifacts.filter((a) => a.kind === "figure"),
    [session.artifacts]
  );
  const nonFigureArtifacts = useMemo(
    () => session.artifacts.filter((a) => a.kind !== "figure"),
    [session.artifacts]
  );

  const resolveImageSrc = (rawSrc: string | undefined): string => {
    if (!rawSrc) return "";
    if (rawSrc.startsWith("http") || rawSrc.startsWith("data:")) return rawSrc;
    const normalized = rawSrc.replace(/^\.\.\//, "").replace(/^\.\//, "");
    const matched = session.artifacts.find(
      (a) => a.path === normalized || a.path.endsWith(`/${normalized}`)
    );
    if (matched?.previewUrl) return matched.previewUrl;
    if (session.isDemo) return "";
    return getSessionFileUrl(session.id, normalized, session.workspaceDir);
  };

  const getArtifactImageUrl = (art: ArtifactRecord): string => {
    if (art.previewUrl) return art.previewUrl;
    return getSessionFileUrl(session.id, art.path, session.workspaceDir);
  };

  const handleDownloadReport = () => {
    if (!session.reportMarkdown) return;
    const blob = new Blob([session.reportMarkdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${session.id}_analysis_report.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside className="flex h-full min-w-0 flex-col bg-background">
      <Tabs
        value={activeTab}
        onValueChange={(val) => onTabChange(val as InspectorTab)}
        className="flex h-full flex-col gap-0"
      >
        {/* Top tab bar mirroring Antigravity right-pane document tabs */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <TabsList className="h-8 min-w-0 justify-start overflow-x-auto bg-transparent p-0 gap-0">
            <TabsTrigger
              value="report"
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <FileText className="size-3.5" />
              <span>分析报告</span>
            </TabsTrigger>
            <TabsTrigger
              value="plan"
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <ListChecks className="size-3.5" />
              <span>进度</span>
              {session.plan && (
                <span className="font-mono text-[10px] text-brand">
                  {session.plan.progress_pct}%
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="artifacts"
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <ImageIcon className="size-3.5" />
              <span>图表产物</span>
              {session.artifacts.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {session.artifacts.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="experiments"
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <BarChart3 className="size-3.5" />
              <span>实验指标</span>
            </TabsTrigger>
            <TabsTrigger
              value="files"
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <Folder className="size-3.5" />
              <span>文件</span>
            </TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-1">
            {activeTab === "report" && session.reportMarkdown && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                onClick={handleDownloadReport}
                title="导出 Markdown 报告"
              >
                <Download className="size-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              onClick={onRefresh}
              title="刷新产物与工作区状态"
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* 1. Markdown Analysis Report */}
        <TabsContent value="report" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-6">
              {session.reportMarkdown ? (
                <article className="pilab-markdown max-w-none">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      table: ({ children }) => (
                        <div className="my-3 w-full overflow-x-auto rounded-lg border border-border">
                          <table className="w-full border-collapse text-xs">
                            {children}
                          </table>
                        </div>
                      ),
                      img: ({ src, alt }) => {
                        const resolved = resolveImageSrc(
                          typeof src === "string" ? src : undefined
                        );
                        if (!resolved) return null;
                        return (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={resolved}
                            alt={alt ?? "Chart"}
                            className="w-full max-w-xl cursor-zoom-in rounded-xl border border-border bg-white p-1"
                            onClick={() =>
                              setPreviewArtifact({
                                id: "inline",
                                path: typeof src === "string" ? src : "",
                                kind: "figure",
                                title: alt ?? "分析图表",
                                description: "点击关闭大图预览",
                                size_bytes: 0,
                                created_at: "",
                                previewUrl: resolved,
                              })
                            }
                          />
                        );
                      },
                    }}
                  >
                    {session.reportMarkdown}
                  </ReactMarkdown>
                </article>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <FileText className="size-10 text-muted-foreground/40 mb-3" />
                  <p className="text-sm font-medium text-foreground/80">
                    尚未生成分析报告
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                    当 Agent 完成评估并生成{" "}
                    <code className="font-mono">reports/analysis_report.md</code>{" "}
                    后，将在此实时渲染带图完整报告。
                  </p>
                </div>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 2. Live Task Plan Progress */}
        <TabsContent value="plan" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-5 space-y-4">
              {session.plan ? (
                <>
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                          Execution Goal
                        </p>
                        <h3 className="mt-0.5 text-sm font-semibold">
                          {session.plan.goal}
                        </h3>
                      </div>
                      <Badge className="bg-brand/15 text-brand border border-brand/30 font-mono text-xs">
                        {session.plan.completed_count}/{session.plan.total_count} ·{" "}
                        {session.plan.progress_pct}%
                      </Badge>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-brand transition-all duration-500"
                        style={{ width: `${session.plan.progress_pct}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    {session.plan.steps.map((step, idx) => (
                      <div
                        key={step.id}
                        className={cn(
                          "flex items-start gap-3 rounded-xl border p-3.5 transition-colors",
                          step.status === "in_progress"
                            ? "border-brand/50 bg-brand/5"
                            : "border-border bg-card/60"
                        )}
                      >
                        <div className="mt-0.5">
                          <StepIcon status={step.status} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium">
                              {idx + 1}. {step.title}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {step.id}
                            </span>
                          </div>
                          {step.note && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {step.note}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <ListChecks className="size-10 text-muted-foreground/40 mb-3" />
                  <p className="text-sm font-medium text-foreground/80">
                    暂无执行计划
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                    {session.mode === "full" || session.mode === "tools-only"
                      ? "Agent 更新分析计划后，这里会显示各阶段的进度。"
                      : "当前模式未启用计划工具。新建会话时选择 Full 或 Tools Only 即可使用。"}
                  </p>
                </div>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 3. Figures Gallery & Registered Artifacts */}
        <TabsContent value="artifacts" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-5 space-y-5">
              {figures.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    可视化图表 ({figures.length})
                  </h3>
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
                    {figures.map((fig) => (
                      <div
                        key={fig.id}
                        className="group overflow-hidden rounded-xl border border-border bg-card transition-colors hover:border-brand/50"
                      >
                        <div
                          className="relative aspect-[16/10] cursor-zoom-in overflow-hidden bg-white p-2"
                          onClick={() => setPreviewArtifact(fig)}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={getArtifactImageUrl(fig)}
                            alt={fig.title}
                            className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
                          />
                          <div className="absolute right-2 top-2 rounded-md bg-black/55 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100">
                            <ZoomIn className="size-3.5" />
                          </div>
                        </div>
                        <div className="p-3 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold">
                              {fig.title}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {formatBytes(fig.size_bytes)}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-[11px] text-muted-foreground">
                            {fig.description}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {nonFigureArtifacts.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    模型与文档产物 ({nonFigureArtifacts.length})
                  </h3>
                  <div className="space-y-2">
                    {nonFigureArtifacts.map((art) => (
                      <div
                        key={art.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/70 p-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-brand">
                            {art.kind === "model" ? (
                              <Box className="size-4" />
                            ) : (
                              <FileText className="size-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold">
                              {art.title}
                            </p>
                            <p className="truncate font-mono text-[11px] text-muted-foreground">
                              {art.path} · {formatBytes(art.size_bytes)}
                            </p>
                          </div>
                        </div>
                        <Badge variant="secondary" className="text-[10px] uppercase">
                          {art.kind}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {session.artifacts.length === 0 && (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <ImageIcon className="size-10 text-muted-foreground/40 mb-3" />
                  <p className="text-sm font-medium text-foreground/80">
                    暂无登记产物
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                    图表、模型权重和报告在调用{" "}
                    <code className="font-mono">register_artifact</code>{" "}
                    后会自动汇集在这里。
                  </p>
                </div>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 4. Experiment Log & Engineering Metrics (Phase 3 ready!) */}
        <TabsContent value="experiments" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-5 space-y-5">
              {/* Telemetry KPI cards */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Clock className="size-3.5" />
                    <span>总耗时 / 工具调用</span>
                  </div>
                  <p className="mt-1.5 font-mono text-lg font-semibold">
                    {session.metrics
                      ? `${(session.metrics.durationMs / 1000).toFixed(1)}s`
                      : "--"}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      ({session.metrics?.totalToolCalls ?? 0} calls)
                    </span>
                  </p>
                </div>

                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <BarChart3 className="size-3.5" />
                    <span>Token 消耗 / 估算成本</span>
                  </div>
                  <p className="mt-1.5 font-mono text-lg font-semibold">
                    {session.metrics
                      ? `${(session.metrics.tokens.total / 1000).toFixed(1)}k`
                      : "--"}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      ${session.metrics?.estimatedCostUsd.toFixed(4) ?? "0.0000"}
                    </span>
                  </p>
                </div>

                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <CheckCircle2 className="size-3.5 text-emerald-500" />
                    <span>代码执行成功率</span>
                  </div>
                  <p className="mt-1.5 font-mono text-lg font-semibold">
                    {session.metrics?.codeExecutions.total
                      ? `${Math.round(session.metrics.codeExecutions.succeeded / session.metrics.codeExecutions.total * 100)}%`
                      : "--"}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      ({session.metrics?.codeExecutions.succeeded ?? 0}/
                      {session.metrics?.codeExecutions.total ?? 0})
                    </span>
                  </p>
                </div>

                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <RefreshCw className="size-3.5 text-brand" />
                    <span>同工具失败后成功</span>
                  </div>
                  <p className="mt-1.5 font-mono text-lg font-semibold">
                    {session.metrics?.codeExecutions.selfCorrectionCount ?? 0}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      mode: {session.metrics?.mode ?? session.mode}
                    </span>
                  </p>
                </div>
              </div>

              {/* Experiment comparison table */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  模型实验记录 (experiment_log.jsonl)
                </h3>
                {session.experiments.length > 0 ? (
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/70 text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">ID</th>
                          <th className="px-3 py-2 font-medium">模型</th>
                          <th className="px-3 py-2 font-medium">CV 指标</th>
                          <th className="px-3 py-2 font-medium">说明 / 问题</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card/50">
                        {session.experiments.map((exp) => (
                          <tr key={exp.exp_id} className="hover:bg-accent/40">
                            <td className="px-3 py-2.5 font-mono text-[11px] text-brand">
                              {exp.exp_id}
                            </td>
                            <td className="px-3 py-2.5 font-medium">
                              <div>{exp.model}</div>
                              {exp.features && (
                                <div className="text-[10px] text-muted-foreground">
                                  {exp.features}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px]">
                              {exp.cv_metrics
                                ? Object.entries(exp.cv_metrics)
                                    .map(([k, v]) => `${k}=${v}`)
                                    .join(", ")
                                : "-"}
                            </td>
                            <td className="px-3 py-2.5 text-[11px] text-muted-foreground">
                              {exp.notes ?? exp.issues ?? "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                    建模阶段每次实验会自动追加记录到{" "}
                    <code className="font-mono">experiment_log.jsonl</code>。
                  </div>
                )}
              </div>
            </div>
          </ScrollArea>
        </TabsContent>

        {/* 5. Workspace Files Explorer */}
        <TabsContent value="files" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-5 space-y-3">
              <div className="rounded-lg border border-border bg-card px-3 py-2 font-mono text-[11px] text-muted-foreground truncate">
                {session.workspaceDir}
              </div>

              {session.files.length > 0 ? (
                <div className="divide-y divide-border/70 rounded-xl border border-border bg-card/60">
                  {session.files.map((entry) => {
                    const isData = /\.(csv|tsv|xlsx|xls|parquet)$/i.test(entry.name);
                    return (
                      <div
                        key={entry.path}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-accent/50"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {entry.type === "directory" ? (
                            <Folder className="size-3.5 shrink-0 text-brand" />
                          ) : isData ? (
                            <FileSpreadsheet className="size-3.5 shrink-0 text-emerald-500" />
                          ) : (
                            <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate font-mono text-[11px]">
                            {entry.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {entry.size_bytes !== undefined && (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {formatBytes(entry.size_bytes)}
                            </span>
                          )}
                          {isData && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-[11px] text-brand hover:text-brand"
                              onClick={() => onUseFileInPrompt(entry.path)}
                            >
                              分析此数据
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-16 text-center text-xs text-muted-foreground">
                  当前工作区为空，可直接拖入 CSV / Excel 文件到左侧对话窗口。
                </div>
              )}
            </div>
          </ScrollArea>
        </TabsContent>
      </Tabs>

      {/* Lightbox dialog for zooming into figures */}
      <Dialog
        open={Boolean(previewArtifact)}
        onOpenChange={(open) => {
          if (!open) setPreviewArtifact(null);
        }}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{previewArtifact?.title}</DialogTitle>
            <DialogDescription>{previewArtifact?.description}</DialogDescription>
          </DialogHeader>
          {previewArtifact && (
            <div className="overflow-hidden rounded-xl border border-border bg-white p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={getArtifactImageUrl(previewArtifact)}
                alt={previewArtifact.title}
                className="mx-auto max-h-[70vh] w-auto object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </aside>
  );
}
