import {
  getDisplayAttachmentName,
  snapshotDraftFiles,
  type PendingAttachment,
} from "./pending-uploads";
import type { SessionRecord } from "./types";

export interface SavedDraftState {
  text: string;
  files: PendingAttachment[];
}

export const DEFAULT_LOCAL_DRAFT_TITLE = "临时草稿";

/**
 * Returns true only when the composer has non-whitespace text or at least one pending attachment.
 */
export function hasMeaningfulDraft(
  draftText: string,
  pendingFiles: readonly PendingAttachment[]
): boolean {
  return draftText.trim().length > 0 || pendingFiles.length > 0;
}

/**
 * Derives the sidebar title for a localDraft entry from the first non-empty line
 * of draft text, falling back to the first pending attachment name.
 */
export function deriveLocalDraftTitle(
  draftText: string,
  pendingFiles: readonly PendingAttachment[]
): string {
  const firstLine = draftText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) return firstLine;
  if (pendingFiles.length > 0) {
    return (
      getDisplayAttachmentName(pendingFiles[0]) || DEFAULT_LOCAL_DRAFT_TITLE
    );
  }
  return DEFAULT_LOCAL_DRAFT_TITLE;
}

export type DraftSessionAction =
  | { type: "create"; entry: SessionRecord }
  | { type: "update_title"; id: string; title: string; updatedAt: string }
  | { type: "remove_local_draft"; id: string }
  | { type: "none" };

export interface PlanDraftSwitchParams {
  currentSessionId: string | null;
  targetSessionId: string | null;
  discard: boolean;
  draftText: string;
  pendingFiles: PendingAttachment[];
  drafts: Map<string, SavedDraftState>;
  nowTime: string;
  createLocalDraftSession: (
    id: string,
    title: string,
    updatedAt: string
  ) => SessionRecord;
  generateDraftId: () => string;
}

export interface PlanDraftSwitchResult {
  sessionAction: DraftSessionAction;
  restoredText: string;
  restoredFiles: PendingAttachment[];
}

/**
 * Updates the in-memory `drafts` map for a conversation switch and returns a
 * pure, idempotent `sessionAction` suitable for React's functional `setSessions`.
 */
export function planDraftSwitch(
  params: PlanDraftSwitchParams
): PlanDraftSwitchResult {
  const {
    currentSessionId,
    targetSessionId,
    discard,
    draftText,
    pendingFiles,
    drafts,
    nowTime,
    createLocalDraftSession,
    generateDraftId,
  } = params;

  let sessionAction: DraftSessionAction = { type: "none" };

  if (!discard && hasMeaningfulDraft(draftText, pendingFiles)) {
    const key = currentSessionId ?? generateDraftId();
    const title = deriveLocalDraftTitle(draftText, pendingFiles);
    if (!currentSessionId) {
      sessionAction = {
        type: "create",
        entry: createLocalDraftSession(key, title, nowTime),
      };
    } else {
      sessionAction = {
        type: "update_title",
        id: currentSessionId,
        title,
        updatedAt: nowTime,
      };
    }
    drafts.set(key, {
      text: draftText,
      files: snapshotDraftFiles(pendingFiles),
    });
  } else if (currentSessionId) {
    drafts.delete(currentSessionId);
    sessionAction = {
      type: "remove_local_draft",
      id: currentSessionId,
    };
  }

  const restored = targetSessionId ? drafts.get(targetSessionId) : undefined;
  if (targetSessionId) {
    drafts.delete(targetSessionId);
  }

  return {
    sessionAction,
    restoredText: restored?.text ?? "",
    restoredFiles: restored?.files ?? [],
  };
}

/**
 * Applies a `DraftSessionAction` purely to the sessions list without touching
 * non-`localDraft` sessions on update or removal.
 */
export function applyDraftSessionTransition(
  sessions: readonly SessionRecord[],
  action: DraftSessionAction
): SessionRecord[] {
  if (action.type === "create") {
    return [action.entry, ...sessions];
  }
  if (action.type === "update_title") {
    let changed = false;
    const next = sessions.map((s) => {
      if (s.id === action.id && s.localDraft) {
        changed = true;
        return {
          ...s,
          title: action.title,
          updatedAt: action.updatedAt,
        };
      }
      return s;
    });
    return changed ? next : [...sessions];
  }
  if (action.type === "remove_local_draft") {
    const hasMatch = sessions.some(
      (s) => s.id === action.id && s.localDraft
    );
    return hasMatch
      ? sessions.filter((s) => !(s.id === action.id && s.localDraft))
      : [...sessions];
  }
  return [...sessions];
}
