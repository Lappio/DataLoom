import {
  uploadPendingAttachmentsForSend,
  type PendingAttachment,
  type UploadFileFn,
} from "./pending-uploads";
import type {
  ChatMessage,
  RetryAttachmentRecord,
  RetryMessagePayload,
} from "./types";

export function formatChatSendError(err: unknown): string {
  if (err instanceof TypeError) {
    return "无法连接 DataLoom 后端，请检查服务后重试。";
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return "发送失败，请重试。";
}

export function toRetryAttachmentRecords(
  items: readonly PendingAttachment[]
): RetryAttachmentRecord[] {
  return items.map((item) => ({
    id: item.id,
    file: item.file,
    uploadedFilename: item.uploadedFilename,
    uploadedSessionId: item.uploadedSessionId,
    conflictPolicy: item.conflictPolicy,
    resolution: item.resolution,
  }));
}

export function toPendingAttachmentsForRetry(
  records: readonly RetryAttachmentRecord[],
  sessionId: string
): PendingAttachment[] {
  return records.map((rec) => {
    const alreadyUploadedForSession = Boolean(
      rec.uploadedFilename &&
        (!rec.uploadedSessionId || rec.uploadedSessionId === sessionId)
    );
    if (alreadyUploadedForSession) {
      return {
        id: rec.id,
        file: rec.file,
        status: "uploaded" as const,
        uploadedFilename: rec.uploadedFilename,
        uploadedSessionId: rec.uploadedSessionId ?? sessionId,
        conflictPolicy: rec.conflictPolicy,
        resolution: rec.resolution,
      };
    }
    return {
      id: rec.id,
      file: rec.file,
      status: "pending" as const,
      uploadedFilename: undefined,
      uploadedSessionId: undefined,
      conflictPolicy:
        rec.uploadedSessionId && rec.uploadedSessionId !== sessionId
          ? undefined
          : rec.conflictPolicy,
      resolution: undefined,
    };
  });
}

export interface PrepareRetryAttachmentsResult {
  ok: boolean;
  aborted: boolean;
  uploadedNames: string[];
  files: RetryAttachmentRecord[];
  errorMessage?: string;
}

/**
 * Ensures all attachments for a retried message are uploaded to `sessionId`
 * without touching the composer's current pending files. Already-uploaded files
 * for `sessionId` are reused as-is (avoiding 409 FILE_EXISTS); files missing an
 * upload for `sessionId` are uploaded from their preserved `File` references.
 */
export async function prepareRetryAttachments(params: {
  files: readonly RetryAttachmentRecord[];
  sessionId: string;
  workspaceDir?: string;
  signal?: AbortSignal;
  uploader?: UploadFileFn;
}): Promise<PrepareRetryAttachmentsResult> {
  const { files, sessionId, workspaceDir, signal, uploader } = params;
  if (files.length === 0) {
    return { ok: true, aborted: false, uploadedNames: [], files: [] };
  }

  let current = toPendingAttachmentsForRetry(files, sessionId);

  const uploadRes = await uploadPendingAttachmentsForSend({
    items: current,
    sessionId,
    workspaceDir,
    signal,
    uploader,
    onUpdate: (id, updater) => {
      current = current.map((item) => (item.id === id ? updater(item) : item));
    },
  });

  if (uploadRes.aborted || signal?.aborted) {
    return {
      ok: false,
      aborted: true,
      uploadedNames: [],
      files: toRetryAttachmentRecords(current),
      errorMessage: "已取消发送，可重新重试。",
    };
  }

  if (!uploadRes.ok) {
    const failed = current.find(
      (item) => item.status === "error" || item.status === "conflict"
    );
    return {
      ok: false,
      aborted: false,
      uploadedNames: [],
      files: toRetryAttachmentRecords(current),
      errorMessage: failed?.errorMessage || "附件上传失败，请重试。",
    };
  }

  return {
    ok: true,
    aborted: false,
    uploadedNames: uploadRes.uploadedNames,
    files: toRetryAttachmentRecords(uploadRes.uploadedAttachments),
  };
}

/**
 * Marks a user message as failed when a chat request fails before any SSE event
 * arrives, removing only its empty placeholder assistant message and preserving
 * the single user message with its attachments and retry payload.
 */
export function markPreStreamSendFailed(
  messages: readonly ChatMessage[],
  params: {
    userMessageId: string;
    assistantMessageId: string;
    errorMessage: string;
    retryPayload: RetryMessagePayload;
  }
): ChatMessage[] {
  const { userMessageId, assistantMessageId, errorMessage, retryPayload } =
    params;
  const next: ChatMessage[] = [];
  for (const m of messages) {
    if (m.id === assistantMessageId) continue;
    if (m.id === userMessageId) {
      next.push({
        ...m,
        attachments:
          retryPayload.uploadedNames.length > 0
            ? retryPayload.uploadedNames
            : m.attachments,
        sendStatus: "failed",
        sendError: errorMessage,
        retryPayload,
      });
    } else {
      next.push(m);
    }
  }
  return next;
}

export function markMessageRetrying(
  messages: readonly ChatMessage[],
  messageId: string
): ChatMessage[] {
  return messages.map((m) =>
    m.id === messageId
      ? {
          ...m,
          sendStatus: "retrying" as const,
          sendError: undefined,
        }
      : m
  );
}

export function markRetryFailedBeforeStream(
  messages: readonly ChatMessage[],
  params: {
    messageId: string;
    errorMessage: string;
    retryPayload: RetryMessagePayload;
  }
): ChatMessage[] {
  const { messageId, errorMessage, retryPayload } = params;
  return messages.map((m) =>
    m.id === messageId
      ? {
          ...m,
          attachments:
            retryPayload.uploadedNames.length > 0
              ? retryPayload.uploadedNames
              : m.attachments,
          sendStatus: "failed" as const,
          sendError: errorMessage,
          retryPayload,
        }
      : m
  );
}

/**
 * Transitions a single failed user message into retrying state and pairs it
 * chronologically with its new streaming assistant placeholder (never creating
 * a duplicate user message).
 */
export function attachAssistantForRetry(
  messages: readonly ChatMessage[],
  params: {
    messageId: string;
    content: string;
    attachments?: string[];
    retryPayload: RetryMessagePayload;
    assistantMessage: ChatMessage;
    createdAt?: string;
  }
): ChatMessage[] {
  const {
    messageId,
    content,
    attachments,
    retryPayload,
    assistantMessage,
    createdAt,
  } = params;
  const target = messages.find((m) => m.id === messageId);
  if (!target) {
    return [...messages];
  }
  const updatedUser: ChatMessage = {
    ...target,
    content,
    attachments,
    sendStatus: "retrying",
    sendError: undefined,
    retryPayload,
    ...(createdAt ? { createdAt } : {}),
  };
  const others = messages.filter((m) => m.id !== messageId);
  return [...others, updatedUser, assistantMessage];
}

export function clearMessageRetryState(
  messages: readonly ChatMessage[],
  messageId: string
): ChatMessage[] {
  let changed = false;
  const next = messages.map((m) => {
    if (
      m.id === messageId &&
      (m.sendStatus !== undefined ||
        m.sendError !== undefined ||
        m.retryPayload !== undefined)
    ) {
      changed = true;
      return {
        ...m,
        sendStatus: undefined,
        sendError: undefined,
        retryPayload: undefined,
      };
    }
    return m;
  });
  return changed ? next : [...messages];
}
