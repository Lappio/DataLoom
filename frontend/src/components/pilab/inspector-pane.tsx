"use client";

import { useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  ArrowLeft,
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
  X,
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
import { fetchSessionTextFile, getSessionFileUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import type {
  ArtifactRecord,
  GeneratedFileRecord,
  PlanStepStatus,
  SessionRecord,
} from "@/lib/types";

export type InspectorTab = "report" | "plan" | "artifacts" | "experiments" | "files";

interface InspectorPaneProps {
  session: SessionRecord;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onRefresh: () => void;
  onUseFileInPrompt: (filename: string) => void;
  selectedFile: GeneratedFileRecord | null;
  onSelectFile: (file: GeneratedFileRecord) => void;
  onClearSelectedFile: () => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;
const BINARY_EXT_RE =
  /\.(xlsx|xls|parquet|feather|pkl|pickle|joblib|pt|pth|onnx|h5|hdf5|bin|zip|tar|gz|pdf|docx|pptx|exe|so|dylib)$/i;
const TEXT_EXT_RE =
  /\.(py|json|jsonl|csv|tsv|txt|html|htm|css|js|ts|tsx|jsx|log|yaml|yml|toml|ini|sh|sql|xml|r|ipynb|cfg|conf|env)$/i;

type FilePreviewMode = "markdown" | "image" | "text" | "binary";

function getPreviewMode(file: GeneratedFileRecord): FilePreviewMode {
  if (file.kind === "figure" || IMAGE_EXT_RE.test(file.path)) {
    return "image";
  }
  if (file.kind === "report" || MARKDOWN_EXT_RE.test(file.path)) {
    return "markdown";
  }
  if (BINARY_EXT_RE.test(file.path)) {
    return "binary";
  }
  if (
    TEXT_EXT_RE.test(file.path) ||
    file.kind === "code" ||
    file.kind === "data"
  ) {
    return "text";
  }
  return "binary";
}

function getFileIcon(file: GeneratedFileRecord) {
  const mode = getPreviewMode(file);
  if (mode === "image") return ImageIcon;
  if (file.kind === "data" || /\.(csv|tsv|xlsx|xls|parquet)$/i.test(file.path)) {
    return FileSpreadsheet;
  }
  if (file.kind === "code" || /\.(py|js|ts|tsx|jsx|json|jsonl|yaml|yml|sh|sql)$/i.test(file.path)) {
    return FileCode2;
  }
  return FileText;
}

function getKindLabel(kind: GeneratedFileRecord["kind"]): string {
  switch (kind) {
    case "report":
      return "报告";
    case "figure":
      return "图表";
    case "data":
      return "数据";
    case "code":
      return "代码";
    default:
      return "文件";
  }
}

function artifactToGeneratedFile(art: ArtifactRecord): GeneratedFileRecord {
  const name = art.path.split(/[\\/]/).pop() || art.path;
  const kind: GeneratedFileRecord["kind"] =
    art.kind === "figure"
      ? "figure"
      : art.kind === "report"
        ? "report"
        : art.kind === "data"
          ? "data"
          : "file";
  return {
    path: art.path,
    name,
    kind,
    title: art.title,
    description: art.description,
    sizeBytes: art.size_bytes,
    createdAt: art.created_at,
    previewUrl: art.previewUrl,
  };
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
  selectedFile,
  onSelectFile,
  onClearSelectedFile,
}: InspectorPaneProps) {
  const [previewArtifact, setPreviewArtifact] = useState<ArtifactRecord | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [fetchedPreview, setFetchedPreview] = useState<{
    key: string;
    content: string | null;
    error: string | null;
  } | null>(null);

  const agentFiles = useMemo(() => session.agentFiles ?? [], [session.agentFiles]);

  const effectiveWorkspaceDir =
    session.workspaceDir &&
    !session.workspaceDir.startsWith("workspace/") &&
    !session.workspaceDir.startsWith("未绑定目录")
      ? session.workspaceDir
      : undefined;

  const figures = useMemo(
    () => session.artifacts.filter((a) => a.kind === "figure"),
    [session.artifacts]
  );
  const nonFigureArtifacts = useMemo(
    () => session.artifacts.filter((a) => a.kind !== "figure"),
    [session.artifacts]
  );

  const previewMode = selectedFile ? getPreviewMode(selectedFile) : null;
  const isSelectedDefaultReport = Boolean(
    selectedFile &&
      (selectedFile.kind === "report" ||
        selectedFile.path === "reports/analysis_report.md" ||
        selectedFile.path.endsWith("/analysis_report.md"))
  );
  const needsRemoteTextFetch = Boolean(
    selectedFile &&
      (previewMode === "markdown" || previewMode === "text") &&
      !session.isDemo &&
      session.id
  );
  const previewRequestKey =
    needsRemoteTextFetch && selectedFile
      ? `${session.id}::${effectiveWorkspaceDir ?? ""}::${selectedFile.path}::${refreshTick}`
      : null;

  useEffect(() => {
    if (!previewRequestKey || !selectedFile) return;

    let cancelled = false;
    const isMarkdown = getPreviewMode(selectedFile) === "markdown";

    fetchSessionTextFile(session.id, selectedFile.path, effectiveWorkspaceDir)
      .then((text) => {
        if (cancelled) return;
        if (text !== null) {
          setFetchedPreview({ key: previewRequestKey, content: text, error: null });
        } else if (isMarkdown && isSelectedDefaultReport && session.reportMarkdown) {
          setFetchedPreview({
            key: previewRequestKey,
            content: session.reportMarkdown,
            error: null,
          });
        } else {
          setFetchedPreview({
            key: previewRequestKey,
            content: null,
            error: "无法读取文件内容，可能文件尚未生成或已被移动。",
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (isMarkdown && isSelectedDefaultReport && session.reportMarkdown) {
          setFetchedPreview({
            key: previewRequestKey,
            content: session.reportMarkdown,
            error: null,
          });
        } else {
          setFetchedPreview({
            key: previewRequestKey,
            content: null,
            error: "加载文件内容失败。",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    effectiveWorkspaceDir,
    isSelectedDefaultReport,
    previewRequestKey,
    selectedFile,
    session.id,
    session.reportMarkdown,
  ]);

  const fileLoading = Boolean(
    previewRequestKey && fetchedPreview?.key !== previewRequestKey
  );
  const fileContent = previewRequestKey
    ? fetchedPreview?.key === previewRequestKey
      ? fetchedPreview.content
      : null
    : selectedFile &&
        previewMode === "markdown" &&
        isSelectedDefaultReport &&
        session.reportMarkdown
      ? session.reportMarkdown
      : null;
  const fileError = previewRequestKey
    ? fetchedPreview?.key === previewRequestKey
      ? fetchedPreview.error
      : null
    : selectedFile &&
        (previewMode === "markdown" || previewMode === "text") &&
        fileContent === null
      ? "当前会话暂无可在线预览的文本内容。"
      : null;

  const resolveImageSrc = (rawSrc: string | undefined): string => {
    if (!rawSrc) return "";
    if (rawSrc.startsWith("http") || rawSrc.startsWith("data:")) return rawSrc;
    const normalized = rawSrc.replace(/^\.\.\//, "").replace(/^\.\//, "");
    const matched = session.artifacts.find(
      (a) => a.path === normalized || a.path.endsWith(`/${normalized}`)
    );
    if (matched?.previewUrl) return matched.previewUrl;
    if (session.isDemo || !session.id) return "";
    return getSessionFileUrl(session.id, normalized, effectiveWorkspaceDir);
  };

  const getArtifactImageUrl = (art: ArtifactRecord): string => {
    if (art.previewUrl) return art.previewUrl;
    return getSessionFileUrl(session.id, art.path, effectiveWorkspaceDir);
  };

  const getSelectedFileUrl = (file: GeneratedFileRecord): string => {
    if (file.previewUrl) return file.previewUrl;
    if (session.isDemo || !session.id) return "";
    return getSessionFileUrl(session.id, file.path, effectiveWorkspaceDir);
  };

  const handleDownloadSelectedFile = (file: GeneratedFileRecord) => {
    if (fileContent !== null) {
      const mimeType =
        getPreviewMode(file) === "markdown"
          ? "text/markdown;charset=utf-8"
          : "text/plain;charset=utf-8";
      const blob = new Blob([fileContent], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name || "artifact";
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const url = getSelectedFileUrl(file);
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name || "artifact";
    a.target = "_blank";
    a.rel = "noreferrer";
    a.click();
  };

  const markdownComponents: Components = {
    table: ({ children }) => (
      <div className="my-3 w-full overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-xs">{children}</table>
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
              onClick={() => {
                if (selectedFile) onClearSelectedFile();
              }}
              className="h-7 shrink-0 rounded-md px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:shadow-none gap-1.5"
            >
              <Folder className="size-3.5" />
              <span>文件</span>
              {agentFiles.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {agentFiles.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-1">
            {!selectedFile && activeTab === "report" && session.reportMarkdown && (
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
              onClick={() => {
                setRefreshTick((t) => t + 1);
                onRefresh();
              }}
              title="刷新产物与工作区状态"
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Inline File Preview when a generated file is clicked from Chat or Files tab */}
        {selectedFile ? (
          <div className="flex flex-1 min-h-0 flex-col" data-testid="inspector-file-preview">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-3.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClearSelectedFile}
                  className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="size-3.5" />
                  <span>文件列表</span>
                </Button>
                <span className="text-muted-foreground/40 text-xs">/</span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {selectedFile.title || selectedFile.name}
                  </p>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">
                    {selectedFile.path}
                    {selectedFile.sizeBytes !== undefined
                      ? ` · ${formatBytes(selectedFile.sizeBytes)}`
                      : ""}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {previewMode === "image" && getSelectedFileUrl(selectedFile) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-foreground"
                    title="大图预览"
                    onClick={() =>
                      setPreviewArtifact({
                        id: selectedFile.path,
                        path: selectedFile.path,
                        kind: "figure",
                        title: selectedFile.title || selectedFile.name,
                        description: selectedFile.description ?? selectedFile.path,
                        size_bytes: selectedFile.sizeBytes ?? 0,
                        created_at: selectedFile.createdAt ?? "",
                        previewUrl: getSelectedFileUrl(selectedFile),
                      })
                    }
                  >
                    <ZoomIn className="size-3.5" />
                  </Button>
                )}
                {(fileContent !== null || Boolean(getSelectedFileUrl(selectedFile))) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-foreground"
                    title="下载文件"
                    onClick={() => handleDownloadSelectedFile(selectedFile)}
                  >
                    <Download className="size-3.5" />
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  title="关闭预览"
                  onClick={onClearSelectedFile}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            <ScrollArea className="flex-1 min-h-0">
              <div className="p-5">
                {previewMode === "image" ? (
                  <div className="space-y-3">
                    {getSelectedFileUrl(selectedFile) ? (
                      <div
                        className="group relative cursor-zoom-in overflow-hidden rounded-xl border border-border bg-white p-3"
                        onClick={() =>
                          setPreviewArtifact({
                            id: selectedFile.path,
                            path: selectedFile.path,
                            kind: "figure",
                            title: selectedFile.title || selectedFile.name,
                            description:
                              selectedFile.description ?? selectedFile.path,
                            size_bytes: selectedFile.sizeBytes ?? 0,
                            created_at: selectedFile.createdAt ?? "",
                            previewUrl: getSelectedFileUrl(selectedFile),
                          })
                        }
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={getSelectedFileUrl(selectedFile)}
                          alt={selectedFile.title || selectedFile.name}
                          className="mx-auto max-h-[65vh] w-auto object-contain"
                        />
                        <div className="absolute right-3 top-3 rounded-md bg-black/55 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100">
                          <ZoomIn className="size-4" />
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
                        暂无可预览的图片地址
                      </div>
                    )}
                    {selectedFile.description && (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {selectedFile.description}
                      </p>
                    )}
                  </div>
                ) : previewMode === "markdown" ? (
                  fileLoading ? (
                    <div className="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
                      <Loader2 className="size-4 animate-spin text-brand" />
                      <span>正在加载 Markdown 文件...</span>
                    </div>
                  ) : fileContent !== null ? (
                    <article className="pilab-markdown max-w-none">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={markdownComponents}
                      >
                        {fileContent}
                      </ReactMarkdown>
                    </article>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                      <FileText className="size-9 text-muted-foreground/40" />
                      <p className="text-xs text-muted-foreground">
                        {fileError ?? "无法加载 Markdown 文件内容。"}
                      </p>
                      {Boolean(getSelectedFileUrl(selectedFile)) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleDownloadSelectedFile(selectedFile)}
                          className="gap-1.5 text-xs"
                        >
                          <Download className="size-3.5" />
                          <span>下载原文件</span>
                        </Button>
                      )}
                    </div>
                  )
                ) : previewMode === "text" ? (
                  fileLoading ? (
                    <div className="flex items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
                      <Loader2 className="size-4 animate-spin text-brand" />
                      <span>正在加载文件内容...</span>
                    </div>
                  ) : fileContent !== null ? (
                    <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed text-foreground/90">
                      {fileContent}
                    </pre>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                      <FileCode2 className="size-9 text-muted-foreground/40" />
                      <p className="text-xs text-muted-foreground">
                        {fileError ?? "无法加载文本内容。"}
                      </p>
                      {Boolean(getSelectedFileUrl(selectedFile)) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleDownloadSelectedFile(selectedFile)}
                          className="gap-1.5 text-xs"
                        >
                          <Download className="size-3.5" />
                          <span>下载原文件</span>
                        </Button>
                      )}
                    </div>
                  )
                ) : (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card/60 px-6 py-14 text-center">
                    {(() => {
                      const FileIcon = getFileIcon(selectedFile);
                      return (
                        <div className="flex size-11 items-center justify-center rounded-xl bg-secondary text-brand">
                          <FileIcon className="size-5" />
                        </div>
                      );
                    })()}
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-foreground">
                        {selectedFile.title || selectedFile.name}
                      </p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {selectedFile.path}
                        {selectedFile.sizeBytes !== undefined
                          ? ` · ${formatBytes(selectedFile.sizeBytes)}`
                          : ""}
                      </p>
                      {selectedFile.description && (
                        <p className="max-w-sm pt-1 text-xs text-muted-foreground">
                          {selectedFile.description}
                        </p>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      该文件类型为二进制或暂不支持内联预览，可直接下载查看。
                    </p>
                    {Boolean(getSelectedFileUrl(selectedFile)) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDownloadSelectedFile(selectedFile)}
                        className="mt-1 gap-1.5 text-xs"
                      >
                        <Download className="size-3.5" />
                        <span>下载文件</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </ScrollArea>
          </div>
        ) : (
          <>
        {/* 1. Markdown Analysis Report */}
        <TabsContent value="report" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-6">
              {session.reportMarkdown ? (
                <article className="pilab-markdown max-w-none">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={markdownComponents}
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
                      <button
                        key={art.id}
                        type="button"
                        onClick={() => onSelectFile(artifactToGeneratedFile(art))}
                        className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-card/70 p-3 text-left transition-colors hover:border-brand/50 hover:bg-accent/40 cursor-pointer"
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
                      </button>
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

        {/* 5. Agent-Produced Files Only */}
        <TabsContent value="files" className="mt-0 flex-1 min-h-0">
          <ScrollArea className="h-full">
            <div className="p-5 space-y-3">
              {agentFiles.length > 0 ? (
                <>
                  <div className="flex items-center justify-between px-0.5">
                    <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      Agent 产出文件 ({agentFiles.length})
                    </h3>
                  </div>
                  <div
                    className="divide-y divide-border/70 rounded-xl border border-border bg-card/60"
                    data-testid="agent-files-list"
                  >
                    {agentFiles.map((file) => {
                      const FileIcon = getFileIcon(file);
                      return (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() => onSelectFile(file)}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-accent/50 cursor-pointer"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileIcon className="size-4 shrink-0 text-brand" />
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">
                                {file.title || file.name}
                              </p>
                              <p className="truncate font-mono text-[11px] text-muted-foreground">
                                {file.path}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {file.sizeBytes !== undefined && (
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {formatBytes(file.sizeBytes)}
                              </span>
                            )}
                            <Badge
                              variant="secondary"
                              className="h-5 px-1.5 text-[10px]"
                            >
                              {getKindLabel(file.kind)}
                            </Badge>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <Folder className="size-10 text-muted-foreground/40 mb-3" />
                  <p className="text-sm font-medium text-foreground/80">
                    暂无 Agent 产出的文件
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                    Agent 在分析过程中生成的报告、图表、脚本与数据产物将显示在这里。
                  </p>
                </div>
              )}
            </div>
          </ScrollArea>
        </TabsContent>
          </>
        )}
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
