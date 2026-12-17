"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  FileSpreadsheet,
  FolderOpen,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements/tool";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type {
  BackendHealth,
  ProvidersStateResponse,
  SessionRecord,
  ToolCallItem,
} from "@/lib/types";
import { ModelSelectorPopover } from "./model-selector-popover";

interface ChatPaneProps {
  session: SessionRecord | null;
  health: BackendHealth | null;
  providersState?: ProvidersStateResponse | null;
  modelsLoading?: boolean;
  isStreaming: boolean;
  sidebarCollapsed: boolean;
  inspectorOpen: boolean;
  pendingFiles: File[];
  draft: string;
  onDraftChange: (value: string) => void;
  onAddFiles: (files: File[]) => void;
  onRemovePendingFile: (index: number) => void;
  onSend: () => void;
  onStop: () => void;
  onExpandSidebar: () => void;
  onToggleInspector: () => void;
  onOpenFolderDialog: () => void;
  onOpenSettings: () => void;
  onSelectModel?: (providerId: string, modelId: string) => Promise<void> | void;
  onRefreshModels?: () => Promise<void> | void;
}

const TOOL_LABELS: Record<string, string> = {
  execute_python: "execute_python · 有状态 Python 内核",
  inspect_dataset: "inspect_dataset · 数据集安全概览",
  update_plan: "update_plan · 更新任务计划",
  register_artifact: "register_artifact · 登记分析产物",
  read: "read · 读取文件",
  write: "write · 写入文件",
  edit: "edit · 编辑文件",
  bash: "bash · 终端命令",
};

function ToolCard({ tc }: { tc: ToolCallItem }) {
  const isPython = tc.name === "execute_python" && typeof tc.args?.code === "string";
  const [open, setOpen] = useState(
    () => tc.state === "input-available" || tc.state === "output-error"
  );
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (tc.state === "output-error") {
      setOpen(true);
    }
  }, [tc.state]);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    userToggledRef.current = true;
    setOpen(nextOpen);
  }, []);

  return (
    <Tool open={open} onOpenChange={handleOpenChange}>
      <ToolHeader
        type="dynamic-tool"
        toolName={tc.name}
        title={TOOL_LABELS[tc.name] ?? tc.name}
        state={tc.state}
      />
      <ToolContent>
        {isPython ? (
          <div className="space-y-2">
            <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
              Python Code
            </h4>
            <CodeBlock code={String(tc.args.code)} language="python" />
          </div>
        ) : (
          <ToolInput input={tc.args} />
        )}
        {(tc.outputText || tc.errorText) && (
          <ToolOutput
            output={
              tc.outputText ? (
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed text-foreground/90">
                  {tc.outputText}
                </pre>
              ) : undefined
            }
            errorText={tc.errorText}
          />
        )}
      </ToolContent>
    </Tool>
  );
}

const QUICK_PROMPTS = [
  "先概览当前目录的数据集，然后制定完整建模计划",
  "对数据做缺失值、异常值与类别分布 EDA，保存高质量图表并登记产物",
  "按防数据泄漏原则划分训练/测试集，建立 Baseline 并迭代优化记录到 experiment_log.jsonl",
];

export function ChatPane({
  session,
  health,
  providersState,
  modelsLoading,
  isStreaming,
  sidebarCollapsed,
  inspectorOpen,
  pendingFiles,
  draft,
  onDraftChange,
  onAddFiles,
  onRemovePendingFile,
  onSend,
  onStop,
  onExpandSidebar,
  onToggleInspector,
  onOpenFolderDialog,
  onOpenSettings,
  onSelectModel,
  onRefreshModels,
}: ChatPaneProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!isStreaming && (draft.trim() || pendingFiles.length > 0)) {
          onSend();
        }
      }
    },
    [draft, isStreaming, onSend, pendingFiles.length]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const dropped = Array.from(e.dataTransfer.files);
      if (dropped.length > 0) {
        onAddFiles(dropped);
      }
    },
    [onAddFiles]
  );

  return (
    <section
      className="relative flex h-full min-w-0 flex-col bg-background"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Top breadcrumb header matching Antigravity */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          {sidebarCollapsed && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              onClick={onExpandSidebar}
              aria-label="展开侧边栏"
            >
              <PanelLeftOpen className="size-4" />
            </Button>
          )}
          <button
            type="button"
            onClick={onOpenFolderDialog}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            title={session?.workspaceDir ?? "点击打开本地数据工作区目录"}
          >
            <FolderOpen className="size-3.5 shrink-0" />
            <span className="truncate max-w-[140px]">
              {session?.workspaceName ?? "临时会话"}
            </span>
          </button>
          <span className="text-muted-foreground/40 text-xs">/</span>
          <h1 className="truncate text-xs font-medium text-foreground">
            {session?.title ?? "新数据科学对话"}
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {session && (
            <Badge
              variant="outline"
              className={cn(
                "h-5 px-2 text-[10px] font-mono",
                session.mode === "full"
                  ? "border-brand/40 text-brand bg-brand/10"
                  : "border-muted-foreground/30 text-muted-foreground"
              )}
            >
              {session.mode.replace("-", " ").toUpperCase()}
            </Badge>
          )}

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  onClick={onToggleInspector}
                  aria-label="切换右侧检视栏"
                >
                  {inspectorOpen ? (
                    <PanelRightClose className="size-4" />
                  ) : (
                    <PanelRightOpen className="size-4" />
                  )}
                </Button>
              }
            />
            <TooltipContent side="bottom">
              {inspectorOpen ? "隐藏右侧产物栏" : "显示右侧产物栏"}
            </TooltipContent>
          </Tooltip>
        </div>
      </header>

      {/* Drag-and-drop overlay */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-brand bg-background/85 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 text-center">
            <FileSpreadsheet className="size-10 text-brand" />
            <p className="text-sm font-medium">松开即可上传 CSV / Excel 数据集</p>
            <p className="text-xs text-muted-foreground">
              {session?.workspaceDir
                ? `文件将直接写入当前工作区：${session.workspaceDir}`
                : "松开后将自动创建新会话并上传数据集"}
            </p>
          </div>
        </div>
      )}

      {/* Streaming conversation feed powered by Vercel AI Elements */}
      <Conversation className="flex-1 min-h-0">
        <ConversationContent className="mx-auto w-full max-w-3xl gap-6 px-5 py-6">
          {!session || session.messages.length === 0 ? (
            <ConversationEmptyState className="py-16">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-brand/12 text-brand mb-2">
                <Sparkles className="size-6" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                开始新的数据科学分析任务
              </h2>
              <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                将 CSV / Excel 文件拖入此窗口，或直接分析当前本地目录（
                <span className="font-mono text-foreground/80">
                  {session?.workspaceName ?? "当前工作区"}
                </span>
                ）中的数据集。PiLab 会自动规划步骤、在有状态 Python Kernel 中迭代建模并生成带图报告。
              </p>
              <div className="mt-4 grid w-full max-w-xl gap-2">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onDraftChange(q)}
                    className="rounded-xl border border-border bg-card/70 px-3.5 py-2.5 text-left text-xs text-foreground/85 hover:border-brand/50 hover:bg-accent/60 transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </ConversationEmptyState>
          ) : (
            session.messages.map((msg) => (
              <Message key={msg.id} from={msg.role}>
                {msg.role === "user" ? (
                  <MessageContent className="rounded-2xl border border-border/70 bg-secondary/90 px-4 py-3 text-sm leading-relaxed">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="mb-1.5 flex flex-wrap gap-1.5">
                        {msg.attachments.map((name) => (
                          <span
                            key={name}
                            className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 px-2 py-0.5 font-mono text-[11px] text-foreground/85"
                          >
                            <FileSpreadsheet className="size-3 text-brand" />
                            {name}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </MessageContent>
                ) : (
                  <div className="flex w-full flex-col gap-3">
                    {msg.reasoning && (
                      <Reasoning
                        isStreaming={Boolean(msg.isReasoningStreaming)}
                        duration={msg.reasoningDurationSec}
                        className="mb-0"
                      >
                        <ReasoningTrigger
                          getThinkingMessage={(streaming, duration) =>
                            streaming ? (
                              <span className="text-xs text-brand">正在思考与规划…</span>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                已思考 {duration ?? 3}s
                              </span>
                            )
                          }
                        />
                        <ReasoningContent className="mt-2 rounded-xl border border-border/70 bg-card/70 p-3 text-xs leading-relaxed">
                          {msg.reasoning}
                        </ReasoningContent>
                      </Reasoning>
                    )}

                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="space-y-2">
                        {msg.toolCalls.map((tc) => (
                          <ToolCard key={tc.id} tc={tc} />
                        ))}
                      </div>
                    )}

                    {msg.content && (
                      <MessageContent className="w-full max-w-none bg-transparent p-0 text-sm leading-relaxed">
                        <MessageResponse isAnimating={Boolean(msg.isStreaming)}>
                          {msg.content}
                        </MessageResponse>
                      </MessageContent>
                    )}
                  </div>
                )}
              </Message>
            ))
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      {/* Floating rounded composer box inspired by Antigravity client */}
      <div className="shrink-0 px-4 pb-4 pt-1">
        <div className="mx-auto w-full max-w-3xl">
          <div className="rounded-2xl border border-input bg-card shadow-sm transition-colors focus-within:border-brand/60">
            {/* Pending file attachments */}
            {pendingFiles.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
                {pendingFiles.map((file, idx) => (
                  <span
                    key={`${file.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-xs"
                  >
                    <FileSpreadsheet className="size-3.5 text-brand" />
                    <span className="max-w-[180px] truncate font-mono text-[11px]">
                      {file.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemovePendingFile(idx)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label="移除附件"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
              placeholder="输入分析目标，或拖入 CSV / Excel 文件开始（Enter 发送，Shift+Enter 换行）..."
              className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
            />

            <div className="flex items-center justify-between px-3 pb-2.5">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.tsv,.xlsx,.xls,.parquet,.json"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) onAddFiles(files);
                    e.target.value = "";
                  }}
                />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 rounded-full text-muted-foreground hover:text-foreground"
                        onClick={() => fileInputRef.current?.click()}
                        aria-label="上传数据集文件"
                      >
                        <Paperclip className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipContent>上传 CSV / Excel 数据集</TooltipContent>
                </Tooltip>

                <ModelSelectorPopover
                  health={health}
                  providersState={providersState}
                  modelsLoading={modelsLoading}
                  onSelectModel={onSelectModel}
                  onRefreshModels={onRefreshModels}
                  onOpenSettings={onOpenSettings}
                />
              </div>

              <div className="flex items-center gap-2">
                {isStreaming ? (
                  <Button
                    type="button"
                    size="icon"
                    onClick={onStop}
                    className="size-8 rounded-full bg-destructive text-white hover:bg-destructive/90"
                    aria-label="停止生成"
                  >
                    <Square className="size-3.5 fill-current" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="icon"
                    onClick={onSend}
                    disabled={
                      session?.deletion === "pending" ||
                      (!draft.trim() && pendingFiles.length === 0)
                    }
                    className="size-8 rounded-full bg-brand text-brand-foreground hover:bg-brand/90 disabled:opacity-40"
                    aria-label="发送消息"
                  >
                    <ArrowUp className="size-4" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
