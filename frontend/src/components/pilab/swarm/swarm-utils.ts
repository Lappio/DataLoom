import type { SwarmMemberRecord, SwarmMemberState } from "@/lib/types";

const MEMBER_COLOR_PALETTE = [
  "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
  "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  "border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300",
  "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  "border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
  "border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
  "border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-300",
] as const;

export function getMemberBadgeClass(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "coordinator") {
    return "border-brand/45 bg-brand/15 text-brand";
  }
  if (lower === "user") {
    return "border-foreground/25 bg-secondary text-foreground";
  }
  if (lower === "system") {
    return "border-border bg-muted text-muted-foreground";
  }
  let hash = 0;
  for (let i = 0; i < lower.length; i += 1) {
    hash = (hash * 31 + lower.charCodeAt(i)) >>> 0;
  }
  return MEMBER_COLOR_PALETTE[hash % MEMBER_COLOR_PALETTE.length];
}

export function formatMemberDisplayName(name: string): string {
  if (name === "coordinator" || name === "user" || name === "system") {
    return name;
  }
  return `@${name}`;
}

export function getMemberStateMeta(state: SwarmMemberState): {
  label: string;
  dotClass: string;
  pulse: boolean;
  badgeClass: string;
} {
  switch (state) {
    case "working":
      return {
        label: "working",
        dotClass: "bg-emerald-500",
        pulse: true,
        badgeClass:
          "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
      };
    case "waiting":
      return {
        label: "waiting",
        dotClass: "bg-amber-500",
        pulse: false,
        badgeClass:
          "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300",
      };
    case "stopped":
      return {
        label: "stopped",
        dotClass: "bg-muted-foreground/60",
        pulse: false,
        badgeClass: "border-border bg-muted/60 text-muted-foreground",
      };
    case "killed":
      return {
        label: "killed",
        dotClass: "bg-muted-foreground/35",
        pulse: false,
        badgeClass: "border-border/70 bg-muted/40 text-muted-foreground/70",
      };
  }
}

export function sortSwarmMembers(
  members: SwarmMemberRecord[]
): SwarmMemberRecord[] {
  const stateRank: Record<SwarmMemberState, number> = {
    working: 0,
    waiting: 1,
    stopped: 2,
    killed: 3,
  };
  return [...members].sort((a, b) => {
    if (a.role === "coordinator" && b.role !== "coordinator") return -1;
    if (b.role === "coordinator" && a.role !== "coordinator") return 1;
    const rankDiff = stateRank[a.state] - stateRank[b.state];
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

export function formatCostUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(3)}`;
}

export function formatSwarmTime(isoOrTime: string | undefined): string {
  if (!isoOrTime) return "";
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(isoOrTime)) return isoOrTime;
  const parsed = new Date(isoOrTime);
  if (Number.isNaN(parsed.getTime())) return isoOrTime;
  return parsed.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatShortKernelId(kernelId: string): string {
  if (!kernelId) return "kernel";
  const parts = kernelId.split("__");
  if (parts.length > 1) {
    return parts[parts.length - 1];
  }
  return kernelId.length > 14 ? `${kernelId.slice(0, 12)}…` : kernelId;
}

export interface MentionSegment {
  type: "text" | "mention";
  value: string;
  target?: string;
}

/**
 * Splits board message text into plain text and @mention segments for rich inline highlighting.
 */
export function splitMentionSegments(content: string): MentionSegment[] {
  const segments: MentionSegment[] = [];
  const regex = /(^|[\s([{"'，。！？：；、])(@(?:all|coordinator|[a-z0-9][a-z0-9_-]{0,23}))\b/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const prefix = match[1];
    const mentionText = match[2];
    const mentionStart = match.index + prefix.length;

    if (mentionStart > lastIndex) {
      segments.push({
        type: "text",
        value: content.slice(lastIndex, mentionStart),
      });
    }
    segments.push({
      type: "mention",
      value: mentionText,
      target: mentionText.slice(1).toLowerCase(),
    });
    lastIndex = mentionStart + mentionText.length;
  }

  if (lastIndex < content.length) {
    segments.push({
      type: "text",
      value: content.slice(lastIndex),
    });
  }

  return segments;
}
