import type { SwarmMemberRecord } from "./types.js";

export const WORKER_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,23}$/;

const RESERVED_WORKER_NAMES = new Set(["all", "coordinator", "user", "system"]);

export function isValidWorkerName(name: string): boolean {
  if (!WORKER_NAME_REGEX.test(name)) return false;
  if (RESERVED_WORKER_NAMES.has(name)) return false;
  if (name.startsWith("coordinator-") || name.startsWith("coordinator_")) return false;
  return true;
}

export function validateWorkerName(rawName: string): string {
  const name = rawName.trim();
  if (!isValidWorkerName(name)) {
    throw new Error(
      `Invalid worker name "${rawName}": must match ^[a-z0-9][a-z0-9_-]{0,23}$ and cannot be "all", "coordinator", "coordinator-*", "user", or "system".`,
    );
  }
  return name;
}

/**
 * Strips fenced code blocks (``` or ~~~) and inline code spans (`...`) so `@mentions`
 * inside code examples or decorators are never treated as Swarm wakeup mentions.
 */
function stripCodeBlocks(text: string): string {
  // Remove fenced code blocks first (multiline)
  let cleaned = text.replace(/```[\s\S]*?```/g, " ");
  cleaned = cleaned.replace(/~~~[\s\S]*?~~~/g, " ");
  // Remove inline code spans (single or multiple backticks)
  cleaned = cleaned.replace(/`[^`\n]*`/g, " ");
  return cleaned;
}

/**
 * Parses unique `@mentions` from board text while ignoring code blocks and email addresses.
 * Returns normalized lowercase mention tokens (e.g. ["eda", "coordinator", "all"]).
 */
export function parseMentions(text: string): string[] {
  const cleaned = stripCodeBlocks(text);
  // Preceded by start-of-string or a char that cannot be the local-part of an email.
  // Followed by a valid mention name not continuing with identifier/domain chars.
  const regex = /(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9_-]{0,23})(?![A-Za-z0-9_-])/g;
  const seen = new Set<string>();
  const mentions: string[] = [];

  for (const match of cleaned.matchAll(regex)) {
    const token = match[1].toLowerCase();
    // Ignore email-like domain suffixes such as "@example.com" when preceded by whitespace?
    // Check if immediately followed by "." + ASCII letter (like "@gmail.com")
    const endIdx = (match.index ?? 0) + match[0].length;
    const tail = cleaned.slice(endIdx);
    if (/^\.[A-Za-z]{2,}/.test(tail)) {
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      mentions.push(token);
    }
  }

  return mentions;
}

/**
 * Expands parsed mentions against the current Swarm roster:
 * - `@all` expands to every non-`killed` member except the sender.
 * - Named mentions resolve only to existing non-`killed` members (and exclude the sender).
 */
export function resolveMentionTargets(
  mentions: string[],
  members: Iterable<SwarmMemberRecord>,
  sender: string,
): string[] {
  const activeMembers = new Map<string, SwarmMemberRecord>();
  for (const member of members) {
    if (member.state !== "killed") {
      activeMembers.set(member.name, member);
    }
  }

  const targets = new Set<string>();
  for (const raw of mentions) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === "all") {
      for (const name of activeMembers.keys()) {
        if (name !== sender) targets.add(name);
      }
    } else if (activeMembers.has(token) && token !== sender) {
      targets.add(token);
    }
  }

  return Array.from(targets);
}
