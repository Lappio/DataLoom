"use client";

import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Cpu,
  Loader2,
  OctagonX,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  Conversation,
  ConversationContent,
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
import type { WorkerLiveState } from "@/lib/swarm-reducer";
import type {
  ChatMessage,
  ProvidersStateResponse,
  SwarmMemberRecord,
  SwarmNormalizedWorkerMessage,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { ToolCard } from "../chat-pane";
import { SwarmModelSwitcher } from "./swarm-model-switcher";
import {
  formatCompactTokens,
  formatCostUsd,
  formatMemberDisplayName,
  formatShortKernelId,
  getMemberStateMeta,
  sortSwarmMembers,
} from "./swarm-utils";

interface SwarmWorkerDetailProps {
  members: SwarmMemberRecord[];
  workers: Record<string, WorkerLiveState>;
  coordinatorChatMessages?: ChatMessage[];
  selectedWorkerName: string | null;
  onSelectWorker: (name: string) => void;
  providersState?: ProvidersStateResponse | null;
  onSwitchWorkerModel: (
    workerName: string,
    provider: string,
    model: string
  ) => Promise<void>;
  onAbortWorker: (workerName: string) => Promise<void>;
  onKillWorker: (workerName: string) => Promise<void>;
  onSendBoardMessage: (content: string, targetMember?: string) => Promise<void>;
}

export function SwarmWorkerDetail({
  members,
  workers,
  coordinatorChatMessages = [],
  selectedWorkerName,
  onSelectWorker,
  providersState,
  onSwitchWorkerModel,
  onAbortWorker,
  onKillWorker,
  onSendBoardMessage,
}: SwarmWorkerDetailProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [killing, setKilling] = useState(false);
  const [killDialogOpen, setKillDialogOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const sortedMembers = useMemo(() => sortSwarmMembers(members), [members]);

  const selectedMember = useMemo(() => {
    if (selectedWorkerName) {
      const found = sortedMembers.find((m) => m.name === selectedWorkerName);
      if (found) return found;
    }
    return (
      sortedMembers.find((m) => m.role === "worker" && m.state !== "killed") ??
      sortedMembers[0] ??
      null
    );
  }, [selectedWorkerName, sortedMembers]);

  const transcriptMessages: SwarmNormalizedWorkerMessage[] = useMemo(() => {
    if (!selectedMember) return [];
    const live = workers[selectedMember.name]?.messages ?? [];
    if (live.length > 0) return live;
    if (selectedMember.role === "coordinator" && coordinatorChatMessages.length > 0) {
      return coordinatorChatMessages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        reasoning: m.reasoning,
        isReasoningStreaming: m.isReasoningStreaming,
        reasoningDurationSec: m.reasoningDurationSec,
        toolCalls: m.toolCalls,
        createdAt: m.createdAt,
        isStreaming: m.isStreaming,
      }));
    }
    return [];
  }, [selectedMember, workers, coordinatorChatMessages]);

  const handleAbort = useCallback(async () => {
    if (!selectedMember || aborting) return;
    setAborting(true);
    setActionError(null);
    try {
      await onAbortWorker(selectedMember.name);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "中止任务失败，请稍后重试。"
      );
    } finally {
      setAborting(false);
    }
  }, [aborting, onAbortWorker, selectedMember]);

  const handleConfirmKill = useCallback(async () => {
    if (!selectedMember || killing) return;
    setKilling(true);
    setActionError(null);
    try {
      await onKillWorker(selectedMember.name);
      setKillDialogOpen(false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "终止成员失败，请稍后重试。"
      );
    } finally {
      setKilling(false);
    }
  }, [killing, onKillWorker, selectedMember]);

  const handleSendSteer = useCallback(async () => {
    const trimmed = draft.trim();
    if (!selectedMember || !trimmed || sending) return;
    setSending(true);
    setActionError(null);
    try {
      const mentionPrefix = `@${selectedMember.name}`;
      const content = trimmed
        .toLowerCase()
        .startsWith(mentionPrefix.toLowerCase())
        ? trimmed
        : `${mentionPrefix} ${trimmed}`;
      await onSendBoardMessage(content, selectedMember.name);
      setDraft("");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "发送定向消息失败，请稍后重试。"
      );
    } finally {
      setSending(false);
    }
  }, [draft, onSendBoardMessage, selectedMember, sending]);

  if (!selectedMember) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <Terminal className="size-8 text-muted-foreground/35 mb-2.5" />
        <p className="text-xs font-medium text-foreground/80">暂无可查看的成员</p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          当 Coordinator 派生 Worker 后，可在此实时透视其推理、Python 代码与工具输出。
        </p>
      </div>
    );
  }

  const stateMeta = getMemberStateMeta(selectedMember.state);
  const canKill =
    selectedMember.role === "worker" && selectedMember.state !== "killed";
  const canAbort = selectedMember.state === "working";
  const isKilled = selectedMember.state === "killed";

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {/* Top member switcher pills */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/70 px-3 py-2">
        {sortedMembers.map((m) => {
          const meta = getMemberStateMeta(m.state);
          const active = m.name === selectedMember.name;
          return (
            <button
              key={m.name}
              type="button"
              onClick={() => {
                setActionError(null);
                onSelectWorker(m.name);
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer",
                active
                  ? "border-brand/55 bg-brand/15 text-foreground font-medium"
                  : "border-border/80 bg-card/70 text-muted-foreground hover:border-border hover:text-foreground",
                m.state === "killed" && "opacity-60 line-through"
              )}
            >
              <span className="relative flex size-2 shrink-0">
                {meta.pulse && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                )}
                <span
                  className={cn(
                    "relative inline-flex size-2 rounded-full",
                    meta.dotClass
                  )}
                />
              </span>
              <span>{formatMemberDisplayName(m.name)}</span>
            </button>
          );
        })}
      </div>

      {/* Selected member control strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3.5 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge
            variant="outline"
            className={cn("h-5 px-1.5 font-mono text-[10px]", stateMeta.badgeClass)}
          >
            {stateMeta.label}
          </Badge>

          <SwarmModelSwitcher
            memberName={selectedMember.name}
            memberState={selectedMember.state}
            currentModel={selectedMember.model}
            providersState={providersState}
            onSwitchModel={(provider, model) =>
              onSwitchWorkerModel(selectedMember.name, provider, model)
            }
          />

          <span
            title={`Jupyter Kernel: ${selectedMember.kernelId}`}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
          >
            <Cpu className="size-3 text-brand/80" />
            <span className="max-w-[120px] truncate">
              {formatShortKernelId(selectedMember.kernelId)}
            </span>
          </span>

          <span className="font-mono text-[10px] text-muted-foreground">
            {formatCompactTokens(selectedMember.stats.tokens)} tok ·{" "}
            {formatCostUsd(selectedMember.stats.costUsd)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canAbort && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={aborting}
              onClick={() => void handleAbort()}
              className="h-6 gap-1 rounded-md border-amber-500/45 bg-amber-500/10 px-2 text-[11px] text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
            >
              {aborting ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Square className="size-2.5 fill-current" />
              )}
              <span>中止</span>
            </Button>
          )}
          {canKill && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setKillDialogOpen(true)}
              className="h-6 gap-1 rounded-md border-destructive/40 bg-destructive/10 px-2 text-[11px] text-destructive hover:bg-destructive/20"
            >
              <Trash2 className="size-3" />
              <span>终止</span>
            </Button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="mx-3 mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {actionError}
        </div>
      )}

      {selectedMember.lastError && (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{selectedMember.lastError}</span>
        </div>
      )}

      {/* Live transcript area reusing Vercel AI Elements */}
      {transcriptMessages.length === 0 ? (
        <div className="flex flex-1 min-h-0 flex-col items-center justify-center p-6 text-center">
          {selectedMember.state === "working" ? (
            <>
              <Loader2 className="size-7 animate-spin text-brand mb-2.5" />
              <p className="text-xs font-medium text-foreground/85">
                {formatMemberDisplayName(selectedMember.name)} 正在启动并执行任务…
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                推理过程、Python 代码与执行结果将实时流式呈现在这里。
              </p>
            </>
          ) : (
            <>
              <Terminal className="size-8 text-muted-foreground/35 mb-2.5" />
              <p className="text-xs font-medium text-foreground/80">
                暂无执行记录
              </p>
              <p className="mt-1 max-w-xs text-[11px] text-muted-foreground">
                {isKilled
                  ? "该 Worker 已被永久终止。"
                  : `可在下方直接向 @${selectedMember.name} 发送定向指令唤醒它。`}
              </p>
            </>
          )}
        </div>
      ) : (
        <Conversation className="flex-1 min-h-0">
          <ConversationContent className="gap-4 px-4 py-4">
            {transcriptMessages.map((msg) => (
              <Message key={msg.id} from={msg.role}>
                {msg.role === "user" ? (
                  <MessageContent className="rounded-xl border border-border/70 bg-secondary/85 px-3 py-2 text-xs leading-relaxed">
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </MessageContent>
                ) : (
                  <div className="flex w-full flex-col gap-2.5">
                    {msg.reasoning && (
                      <Reasoning
                        isStreaming={Boolean(msg.isReasoningStreaming)}
                        duration={msg.reasoningDurationSec}
                        className="mb-0"
                      >
                        <ReasoningTrigger
                          getThinkingMessage={(streaming, duration) =>
                            streaming ? (
                              <span className="text-xs text-brand">
                                正在推理与分析…
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                已思考 {duration ?? 2}s
                              </span>
                            )
                          }
                        />
                        <ReasoningContent className="mt-1.5 rounded-xl border border-border/70 bg-card/70 p-2.5 text-xs leading-relaxed">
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
                      <MessageContent className="w-full max-w-none bg-transparent p-0 text-xs leading-relaxed">
                        <MessageResponse isAnimating={Boolean(msg.isStreaming)}>
                          {msg.content}
                        </MessageResponse>
                      </MessageContent>
                    )}
                  </div>
                )}
              </Message>
            ))}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      )}

      {/* Bottom direct @worker steering composer */}
      <div className="shrink-0 border-t border-border bg-background/95 p-3">
        <div
          className={cn(
            "flex items-end gap-2 rounded-xl border border-input bg-card px-3 py-2 transition-colors focus-within:border-brand/60",
            isKilled && "opacity-60"
          )}
        >
          <span className="mb-1 shrink-0 rounded bg-brand/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-brand">
            @{selectedMember.name}
          </span>
          <textarea
            value={draft}
            disabled={isKilled || sending}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSendSteer();
              }
            }}
            rows={1}
            placeholder={
              isKilled
                ? "该成员已终止，无法接收消息"
                : `定向发送指令给 @${selectedMember.name}…`
            }
            className="flex-1 resize-none bg-transparent py-0.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none disabled:cursor-not-allowed"
          />
          <Button
            type="button"
            size="icon"
            disabled={isKilled || !draft.trim() || sending}
            onClick={() => void handleSendSteer()}
            className="size-7 shrink-0 rounded-full bg-brand text-brand-foreground hover:bg-brand/90 disabled:opacity-40"
            aria-label={`发送消息给 ${selectedMember.name}`}
          >
            {sending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <ArrowUp className="size-3.5" />
            )}
          </Button>
        </div>
      </div>

      {/* Kill Worker Confirmation Dialog */}
      <Dialog open={killDialogOpen} onOpenChange={setKillDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <OctagonX className="size-4" />
              确认永久终止 @{selectedMember.name}？
            </DialogTitle>
            <DialogDescription>
              此操作将立即中止 <code className="font-mono">@{selectedMember.name}</code>{" "}
              正在运行的任务，并永久关闭其专属 Jupyter Kernel（
              <code className="font-mono">{selectedMember.kernelId}</code>
              ）。终止后的 Worker 无法重新唤醒。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={killing}
              onClick={() => setKillDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={killing}
              onClick={() => void handleConfirmKill()}
            >
              {killing ? (
                <>
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  正在终止…
                </>
              ) : (
                "确认永久终止"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
