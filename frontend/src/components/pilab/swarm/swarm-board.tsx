"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Loader2,
  MessageSquare,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SwarmBoardMessage, SwarmMemberRecord } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  formatMemberDisplayName,
  formatSwarmTime,
  getMemberBadgeClass,
  splitMentionSegments,
} from "./swarm-utils";

interface SwarmBoardProps {
  messages: SwarmBoardMessage[];
  members: SwarmMemberRecord[];
  onSendBoardMessage: (content: string, targetMember?: string) => Promise<void>;
  onSelectWorker?: (workerName: string) => void;
}

const COLLAPSE_CHAR_LIMIT = 320;
const COLLAPSE_LINE_LIMIT = 7;

function isLongBrief(msg: SwarmBoardMessage): boolean {
  if (msg.kind !== "brief" && msg.content.length < 500) return false;
  return (
    msg.content.length > COLLAPSE_CHAR_LIMIT ||
    msg.content.split("\n").length > COLLAPSE_LINE_LIMIT
  );
}

function MentionHighlightedText({
  content,
  onClickMention,
}: {
  content: string;
  onClickMention?: (target: string) => void;
}) {
  const segments = useMemo(() => splitMentionSegments(content), [content]);
  return (
    <span className="whitespace-pre-wrap break-words">
      {segments.map((seg, idx) => {
        if (seg.type === "mention" && seg.target) {
          const isAll = seg.target === "all";
          return (
            <button
              key={`${seg.value}-${idx}`}
              type="button"
              onClick={() => {
                if (!isAll && onClickMention) onClickMention(seg.target!);
              }}
              className={cn(
                "mx-0.5 inline-flex items-center rounded px-1 py-0 font-mono text-[11px] font-medium align-baseline",
                isAll
                  ? "bg-brand/15 text-brand"
                  : getMemberBadgeClass(seg.target),
                !isAll && onClickMention ? "cursor-pointer hover:opacity-80" : "cursor-default"
              )}
            >
              {seg.value}
            </button>
          );
        }
        return <span key={idx}>{seg.value}</span>;
      })}
    </span>
  );
}

export function SwarmBoard({
  messages,
  members,
  onSendBoardMessage,
  onSelectWorker,
}: SwarmBoardProps) {
  const [filterMember, setFilterMember] = useState<string>("all");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const feedRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const filterChoices = useMemo(() => {
    const names = new Set<string>();
    for (const m of members) names.add(m.name);
    for (const msg of messages) {
      if (msg.from) names.add(msg.from);
    }
    return Array.from(names);
  }, [members, messages]);

  const filteredMessages = useMemo(() => {
    if (filterMember === "all") return messages;
    return messages.filter(
      (msg) =>
        msg.from === filterMember ||
        msg.mentions.includes(filterMember) ||
        msg.mentions.includes("all")
    );
  }, [messages, filterMember]);

  const mentionTargets = useMemo(() => {
    const activeNames = members
      .filter((m) => m.state !== "killed")
      .map((m) => m.name);
    return ["all", ...activeNames];
  }, [members]);

  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 140) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filteredMessages.length]);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const insertMention = useCallback((target: string) => {
    const token = `@${target} `;
    setDraft((prev) => {
      if (!prev) return token;
      return prev.endsWith(" ") ? `${prev}${token}` : `${prev} ${token}`;
    });
    inputRef.current?.focus();
  }, []);

  const handleSend = useCallback(async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendBoardMessage(trimmed);
      setDraft("");
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "发送消息失败，请稍后重试。"
      );
    } finally {
      setSending(false);
    }
  }, [draft, sending, onSendBoardMessage]);

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {/* Filter chips bar */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/70 px-3.5 py-2">
        <button
          type="button"
          onClick={() => setFilterMember("all")}
          className={cn(
            "shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
            filterMember === "all"
              ? "border-brand/50 bg-brand/15 text-brand"
              : "border-border bg-secondary/50 text-muted-foreground hover:text-foreground"
          )}
        >
          全部 ({messages.length})
        </button>
        {filterChoices.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() =>
              setFilterMember((prev) => (prev === name ? "all" : name))
            }
            className={cn(
              "shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors cursor-pointer",
              filterMember === name
                ? getMemberBadgeClass(name)
                : "border-border/70 bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            {formatMemberDisplayName(name)}
          </button>
        ))}
      </div>

      {/* Board feed */}
      <div
        ref={feedRef}
        className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-2.5"
      >
        {filteredMessages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <MessageSquare className="size-8 text-muted-foreground/35 mb-2.5" />
            <p className="text-xs font-medium text-foreground/80">
              消息板暂无记录
            </p>
            <p className="mt-1 max-w-xs text-[11px] text-muted-foreground">
              Coordinator 下发任务 Brief、Worker 汇报结论或用户 @mention 插话都会实时同步在这里。
            </p>
          </div>
        ) : (
          filteredMessages.map((msg) => {
            const collapsible = isLongBrief(msg);
            const isExpanded = expandedIds.has(msg.id);
            const previewText =
              collapsible && !isExpanded
                ? `${msg.content.slice(0, COLLAPSE_CHAR_LIMIT).trimEnd()}…`
                : msg.content;

            return (
              <article
                key={`${msg.seq}-${msg.id}`}
                className={cn(
                  "rounded-xl border p-3 text-xs transition-colors",
                  msg.from === "user"
                    ? "border-brand/35 bg-brand/5"
                    : msg.kind === "system" || msg.kind === "status"
                      ? "border-border/70 bg-muted/35"
                      : "border-border bg-card/80"
                )}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-[10px] text-muted-foreground/75">
                      #{msg.seq}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          msg.from !== "user" &&
                          msg.from !== "system" &&
                          onSelectWorker
                        ) {
                          onSelectWorker(msg.from);
                        }
                      }}
                      className={cn(
                        "inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium",
                        getMemberBadgeClass(msg.from),
                        msg.from !== "user" && msg.from !== "system"
                          ? "cursor-pointer hover:opacity-80"
                          : "cursor-default"
                      )}
                    >
                      {formatMemberDisplayName(msg.from)}
                    </button>
                    {msg.kind !== "message" && (
                      <Badge
                        variant="outline"
                        className="h-4 px-1 font-mono text-[9px] uppercase text-muted-foreground"
                      >
                        {msg.kind}
                      </Badge>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {formatSwarmTime(msg.createdAt)}
                  </span>
                </div>

                <div className="leading-relaxed text-foreground/90">
                  <MentionHighlightedText
                    content={previewText}
                    onClickMention={(target) => {
                      if (
                        onSelectWorker &&
                        members.some((m) => m.name === target)
                      ) {
                        onSelectWorker(target);
                      }
                    }}
                  />
                </div>

                {collapsible && (
                  <button
                    type="button"
                    onClick={() => toggleExpand(msg.id)}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand hover:text-brand/80 cursor-pointer"
                  >
                    {isExpanded ? (
                      <>
                        <ChevronUp className="size-3" />
                        <span>收起内容</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="size-3" />
                        <span>展开完整 Brief</span>
                      </>
                    )}
                  </button>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Bottom human-in-the-loop @mention composer */}
      <div className="shrink-0 border-t border-border bg-background/95 p-3 space-y-2">
        {/* Quick @mention chips */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[10px] text-muted-foreground mr-0.5">
            快捷提及:
          </span>
          {mentionTargets.map((target) => (
            <button
              key={target}
              type="button"
              onClick={() => insertMention(target)}
              className="shrink-0 rounded-md border border-border/80 bg-secondary/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground/85 transition-colors hover:border-brand/50 hover:bg-secondary cursor-pointer"
            >
              @{target}
            </button>
          ))}
        </div>

        {sendError && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
            {sendError}
          </p>
        )}

        <div className="flex items-end gap-2 rounded-xl border border-input bg-card px-3 py-2 focus-within:border-brand/60">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            rows={2}
            placeholder="输入 @worker 或 @all 向消息板发送指令（Enter 发送，Shift+Enter 换行）"
            className="flex-1 resize-none bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
          />
          <Button
            type="button"
            size="icon"
            disabled={!draft.trim() || sending}
            onClick={() => void handleSend()}
            className="size-7 shrink-0 rounded-full bg-brand text-brand-foreground hover:bg-brand/90 disabled:opacity-40"
            aria-label="发送到消息板"
          >
            {sending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <ArrowUp className="size-3.5" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
