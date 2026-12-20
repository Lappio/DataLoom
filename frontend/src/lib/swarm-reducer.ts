import type { PiLabSseEvent, SwarmConnectionState, SwarmSseEvent } from "./api";
import type {
  ChatMessage,
  SwarmBoardMessage,
  SwarmMemberRecord,
  SwarmNormalizedWorkerMessage,
  SwarmSnapshot,
  SwarmSummary,
  SwarmTimelineItem,
  SwarmWorkerMessage,
  SwarmWorkerToolCall,
  ToolCallItem,
} from "./types";

export interface WorkerLiveState {
  messages: SwarmNormalizedWorkerMessage[];
  activeTurnId: string | null;
  isStreaming: boolean;
  reasoningStartMs: number | null;
}

export interface SwarmStoreState {
  sessionId: string | null;
  snapshot: SwarmSnapshot | null;
  workers: Record<string, WorkerLiveState>;
  unreadBoardCount: number;
  lastSeenBoardSeq: number;
  connectionState: SwarmConnectionState;
  error: string | null;
}

export type SwarmReducerAction =
  | { type: "reset"; sessionId?: string | null }
  | {
      type: "connection";
      connectionState: SwarmConnectionState;
      error?: string | null;
    }
  | { type: "mark_board_read" }
  | {
      type: "event";
      event: SwarmSseEvent;
      isBoardVisible?: boolean;
      nowMs?: number;
    };

export function createInitialSwarmState(
  sessionId: string | null = null
): SwarmStoreState {
  return {
    sessionId,
    snapshot: null,
    workers: {},
    unreadBoardCount: 0,
    lastSeenBoardSeq: 0,
    connectionState: "idle",
    error: null,
  };
}

export function deriveSwarmSummary(
  snapshot: SwarmSnapshot | null
): SwarmSummary | null {
  if (!snapshot) return null;
  let workingCount = 0;
  let waitingCount = 0;
  let totalMembers = 0;
  for (const member of snapshot.members) {
    if (member.state !== "killed") {
      totalMembers += 1;
    }
    if (member.state === "working") {
      workingCount += 1;
    } else if (member.state === "waiting") {
      waitingCount += 1;
    }
  }
  return {
    title: snapshot.title || "Swarm 协作",
    workingCount,
    waitingCount,
    totalMembers,
  };
}

function formatShortTime(nowMs?: number): string {
  const d = new Date(nowMs ?? Date.now());
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function dedupeAndSortBoard(messages: SwarmBoardMessage[]): SwarmBoardMessage[] {
  const bySeq = new Map<number, SwarmBoardMessage>();
  for (const msg of messages) {
    bySeq.set(msg.seq, msg);
  }
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

function dedupeTimeline(items: SwarmTimelineItem[]): SwarmTimelineItem[] {
  const byId = new Map<string, SwarmTimelineItem>();
  const order: string[] = [];
  for (const item of items) {
    if (!byId.has(item.id)) {
      order.push(item.id);
    }
    byId.set(item.id, item);
  }
  return order.map((id) => byId.get(id)!);
}

function normalizeWorkerToolCall(
  tc: ToolCallItem | SwarmWorkerToolCall
): ToolCallItem {
  if ("toolCallId" in tc) {
    const isError = Boolean(tc.isError || tc.status === "error");
    const state: ToolCallItem["state"] =
      tc.status === "running"
        ? "input-available"
        : isError
          ? "output-error"
          : "output-available";
    return {
      id: tc.toolCallId,
      name: tc.toolName,
      args:
        tc.args && typeof tc.args === "object"
          ? (tc.args as Record<string, unknown>)
          : {},
      state,
      outputText: isError ? undefined : tc.text,
      errorText: isError ? tc.text : undefined,
      details: tc.details,
    };
  }
  return tc;
}

function normalizeWorkerMessage(
  msg: SwarmWorkerMessage
): SwarmNormalizedWorkerMessage {
  return {
    ...msg,
    toolCalls: msg.toolCalls?.map(normalizeWorkerToolCall),
  };
}

function dedupeWorkerMessages(
  messages: SwarmWorkerMessage[]
): SwarmNormalizedWorkerMessage[] {
  const byId = new Map<string, SwarmNormalizedWorkerMessage>();
  const order: string[] = [];
  for (const msg of messages) {
    if (!byId.has(msg.id)) {
      order.push(msg.id);
    }
    byId.set(msg.id, normalizeWorkerMessage(msg));
  }
  return order.map((id) => byId.get(id)!);
}

function upsertToolCall(
  existing: ToolCallItem[],
  incoming: ToolCallItem
): ToolCallItem[] {
  const idx = existing.findIndex((tc) => tc.id === incoming.id);
  if (idx === -1) {
    return [...existing, incoming];
  }
  const next = [...existing];
  next[idx] = { ...existing[idx], ...incoming };
  return next;
}

function applyStreamEventToMessage<
  T extends Pick<
    ChatMessage,
    | "id"
    | "content"
    | "reasoning"
    | "isReasoningStreaming"
    | "reasoningDurationSec"
    | "toolCalls"
    | "isStreaming"
  >,
>(
  msg: T,
  inner: PiLabSseEvent,
  reasoningStartMs: number | null,
  nowMs?: number
): { message: T; nextReasoningStartMs: number | null; finished: boolean } {
  const ts = nowMs ?? Date.now();

  if (inner.type === "thinking_delta") {
    const startMs = reasoningStartMs ?? ts;
    return {
      message: {
        ...msg,
        reasoning: (msg.reasoning ?? "") + inner.delta,
        isReasoningStreaming: true,
        isStreaming: true,
      },
      nextReasoningStartMs: startMs,
      finished: false,
    };
  }

  if (inner.type === "text_delta") {
    const elapsedSec =
      reasoningStartMs && !msg.reasoningDurationSec
        ? Math.max(1, Math.round((ts - reasoningStartMs) / 1000))
        : msg.reasoningDurationSec;
    return {
      message: {
        ...msg,
        content: msg.content + inner.delta,
        isReasoningStreaming: false,
        isStreaming: true,
        ...(elapsedSec !== undefined ? { reasoningDurationSec: elapsedSec } : {}),
      },
      nextReasoningStartMs: reasoningStartMs,
      finished: false,
    };
  }

  if (inner.type === "tool_start") {
    const nextToolCalls = upsertToolCall(msg.toolCalls ?? [], {
      id: inner.toolCallId,
      name: inner.toolName,
      args:
        inner.args && typeof inner.args === "object"
          ? (inner.args as Record<string, unknown>)
          : {},
      state: "input-available",
    });
    return {
      message: {
        ...msg,
        isReasoningStreaming: false,
        isStreaming: true,
        toolCalls: nextToolCalls,
      },
      nextReasoningStartMs: reasoningStartMs,
      finished: false,
    };
  }

  if (inner.type === "tool_end") {
    const existingList = msg.toolCalls ?? [];
    const idx = existingList.findIndex((tc) => tc.id === inner.toolCallId);
    const updatedItem: ToolCallItem =
      idx >= 0
        ? {
            ...existingList[idx],
            state: inner.isError ? "output-error" : "output-available",
            outputText: inner.isError ? undefined : inner.text,
            errorText: inner.isError ? inner.text : undefined,
            details: inner.details,
          }
        : {
            id: inner.toolCallId,
            name: inner.toolName,
            args: {},
            state: inner.isError ? "output-error" : "output-available",
            outputText: inner.isError ? undefined : inner.text,
            errorText: inner.isError ? inner.text : undefined,
            details: inner.details,
          };
    const nextToolCalls =
      idx >= 0
        ? existingList.map((tc, i) => (i === idx ? updatedItem : tc))
        : [...existingList, updatedItem];

    return {
      message: {
        ...msg,
        toolCalls: nextToolCalls,
      },
      nextReasoningStartMs: reasoningStartMs,
      finished: false,
    };
  }

  if (inner.type === "done") {
    return {
      message: {
        ...msg,
        isStreaming: false,
        isReasoningStreaming: false,
        content: !msg.content && inner.finalText ? inner.finalText : msg.content,
      },
      nextReasoningStartMs: null,
      finished: true,
    };
  }

  if (inner.type === "error") {
    const errLine = `> **运行出错**：${inner.message}`;
    const alreadyPresent = msg.content.includes(errLine);
    return {
      message: {
        ...msg,
        isStreaming: false,
        isReasoningStreaming: false,
        content: alreadyPresent
          ? msg.content
          : (msg.content ? `${msg.content}\n\n` : "") + errLine,
      },
      nextReasoningStartMs: null,
      finished: true,
    };
  }

  return {
    message: msg,
    nextReasoningStartMs: reasoningStartMs,
    finished: false,
  };
}

function createEmptyWorkerState(): WorkerLiveState {
  return {
    messages: [],
    activeTurnId: null,
    isStreaming: false,
    reasoningStartMs: null,
  };
}

function reconcileWorkersOnSnapshot(
  prevState: SwarmStoreState,
  snapshot: SwarmSnapshot
): Record<string, WorkerLiveState> {
  const sameSession =
    prevState.sessionId !== null && prevState.sessionId === snapshot.sessionId;
  const memberStateByName = new Map<string, SwarmMemberRecord["state"]>(
    snapshot.members.map((m) => [m.name, m.state])
  );

  const workerNames = new Set<string>();
  for (const m of snapshot.members) workerNames.add(m.name);
  if (snapshot.workerMessages) {
    for (const name of Object.keys(snapshot.workerMessages)) {
      workerNames.add(name);
    }
  }
  if (sameSession) {
    for (const name of Object.keys(prevState.workers)) {
      workerNames.add(name);
    }
  }

  const nextWorkers: Record<string, WorkerLiveState> = {};

  for (const name of workerNames) {
    const prevWorker = sameSession ? prevState.workers[name] : undefined;
    const memberState = memberStateByName.get(name);
    const hasSnapshotMessages =
      snapshot.workerMessages !== undefined &&
      Object.prototype.hasOwnProperty.call(snapshot.workerMessages, name);

    if (!hasSnapshotMessages) {
      if (prevWorker) {
        const finalized =
          memberState && memberState !== "working"
            ? {
                ...prevWorker,
                isStreaming: false,
                activeTurnId: null,
                reasoningStartMs: null,
                messages: prevWorker.messages.map((m) =>
                  m.isStreaming || m.isReasoningStreaming
                    ? { ...m, isStreaming: false, isReasoningStreaming: false }
                    : m
                ),
              }
            : prevWorker;
        nextWorkers[name] = finalized;
      } else {
        nextWorkers[name] = createEmptyWorkerState();
      }
      continue;
    }

    const baseMessages = dedupeWorkerMessages(
      snapshot.workerMessages?.[name] ?? []
    );

    if (
      prevWorker &&
      prevWorker.isStreaming &&
      prevWorker.activeTurnId &&
      memberState === "working"
    ) {
      const liveTurn = prevWorker.messages.find(
        (m) => m.id === prevWorker.activeTurnId
      );
      if (liveTurn) {
        const existingIdx = baseMessages.findIndex((m) => m.id === liveTurn.id);
        if (existingIdx === -1) {
          nextWorkers[name] = {
            messages: [...baseMessages, liveTurn],
            activeTurnId: prevWorker.activeTurnId,
            isStreaming: true,
            reasoningStartMs: prevWorker.reasoningStartMs,
          };
          continue;
        }
        const snapMsg = baseMessages[existingIdx];
        const liveIsRicher =
          liveTurn.content.length >= snapMsg.content.length &&
          (liveTurn.toolCalls?.length ?? 0) >= (snapMsg.toolCalls?.length ?? 0);
        const merged = [...baseMessages];
        merged[existingIdx] = liveIsRicher ? liveTurn : snapMsg;
        nextWorkers[name] = {
          messages: merged,
          activeTurnId: prevWorker.activeTurnId,
          isStreaming: true,
          reasoningStartMs: prevWorker.reasoningStartMs,
        };
        continue;
      }
    }

    const hasStreamingMsg = baseMessages.some((m) => m.isStreaming);
    nextWorkers[name] = {
      messages:
        memberState && memberState !== "working" && hasStreamingMsg
          ? baseMessages.map((m) =>
              m.isStreaming || m.isReasoningStreaming
                ? { ...m, isStreaming: false, isReasoningStreaming: false }
                : m
            )
          : baseMessages,
      activeTurnId:
        memberState === "working" && hasStreamingMsg
          ? (baseMessages.findLast((m) => m.isStreaming)?.id ?? null)
          : null,
      isStreaming: Boolean(memberState === "working" && hasStreamingMsg),
      reasoningStartMs: null,
    };
  }

  return nextWorkers;
}

export function swarmReducer(
  state: SwarmStoreState,
  action: SwarmReducerAction
): SwarmStoreState {
  if (action.type === "reset") {
    return createInitialSwarmState(action.sessionId ?? null);
  }

  if (action.type === "connection") {
    return {
      ...state,
      connectionState: action.connectionState,
      error: action.error !== undefined ? action.error : state.error,
    };
  }

  if (action.type === "mark_board_read") {
    const maxSeq =
      state.snapshot?.board.reduce((acc, m) => Math.max(acc, m.seq), 0) ??
      state.lastSeenBoardSeq;
    return {
      ...state,
      lastSeenBoardSeq: Math.max(state.lastSeenBoardSeq, maxSeq),
      unreadBoardCount: 0,
    };
  }

  const { event, isBoardVisible = false, nowMs } = action;

  if (event.type === "swarm_snapshot") {
    const cleanBoard = dedupeAndSortBoard(event.snapshot.board ?? []);
    const cleanTimeline = dedupeTimeline(event.snapshot.timeline ?? []);
    const normalizedSnapshot: SwarmSnapshot = {
      ...event.snapshot,
      board: cleanBoard,
      timeline: cleanTimeline,
    };

    const maxSeq = cleanBoard.reduce((acc, m) => Math.max(acc, m.seq), 0);
    const isInitialForSession =
      state.snapshot === null || state.sessionId !== normalizedSnapshot.sessionId;
    const nextLastSeenSeq =
      isInitialForSession || isBoardVisible
        ? Math.max(isInitialForSession ? 0 : state.lastSeenBoardSeq, maxSeq)
        : state.lastSeenBoardSeq;
    const nextUnread =
      isInitialForSession || isBoardVisible
        ? 0
        : cleanBoard.filter((m) => m.seq > nextLastSeenSeq).length;

    return {
      ...state,
      sessionId: normalizedSnapshot.sessionId,
      snapshot: normalizedSnapshot,
      workers: reconcileWorkersOnSnapshot(state, normalizedSnapshot),
      lastSeenBoardSeq: nextLastSeenSeq,
      unreadBoardCount: nextUnread,
      error: null,
    };
  }

  if (event.type === "swarm_updated") {
    if (!state.snapshot) return state;
    return {
      ...state,
      snapshot: {
        ...state.snapshot,
        title: event.title,
        goal: event.goal,
        workGroups: event.workGroups,
        active: event.active,
        pausedReason: event.pausedReason ?? null,
        updatedAt: event.updatedAt,
      },
    };
  }

  if (event.type === "swarm_member_status") {
    if (!state.snapshot) return state;
    const existingIdx = state.snapshot.members.findIndex(
      (m) => m.name === event.member.name
    );
    const nextMembers =
      existingIdx >= 0
        ? state.snapshot.members.map((m, i) =>
            i === existingIdx ? event.member : m
          )
        : [...state.snapshot.members, event.member];

    const existingWorker =
      state.workers[event.member.name] ?? createEmptyWorkerState();
    const nextWorker: WorkerLiveState =
      event.member.state !== "working" && existingWorker.isStreaming
        ? {
            ...existingWorker,
            isStreaming: false,
            activeTurnId: null,
            reasoningStartMs: null,
            messages: existingWorker.messages.map((m) =>
              m.isStreaming || m.isReasoningStreaming
                ? { ...m, isStreaming: false, isReasoningStreaming: false }
                : m
            ),
          }
        : existingWorker;

    return {
      ...state,
      snapshot: {
        ...state.snapshot,
        members: nextMembers,
        updatedAt: event.member.updatedAt || state.snapshot.updatedAt,
      },
      workers: {
        ...state.workers,
        [event.member.name]: nextWorker,
      },
    };
  }

  if (event.type === "swarm_board_message") {
    if (!state.snapshot) return state;
    const nextBoard = dedupeAndSortBoard([
      ...state.snapshot.board,
      event.message,
    ]);
    const maxSeq = nextBoard.reduce((acc, m) => Math.max(acc, m.seq), 0);
    const nextLastSeenSeq = isBoardVisible
      ? Math.max(state.lastSeenBoardSeq, maxSeq)
      : state.lastSeenBoardSeq;
    const nextUnread = isBoardVisible
      ? 0
      : nextBoard.filter((m) => m.seq > nextLastSeenSeq).length;

    return {
      ...state,
      snapshot: {
        ...state.snapshot,
        board: nextBoard,
        updatedAt: event.message.createdAt || state.snapshot.updatedAt,
      },
      lastSeenBoardSeq: nextLastSeenSeq,
      unreadBoardCount: nextUnread,
    };
  }

  if (event.type === "swarm_timeline_item") {
    if (!state.snapshot) return state;
    const nextTimeline = dedupeTimeline([
      ...state.snapshot.timeline,
      event.item,
    ]);
    return {
      ...state,
      snapshot: {
        ...state.snapshot,
        timeline: nextTimeline,
        updatedAt: event.item.createdAt || state.snapshot.updatedAt,
      },
    };
  }

  if (event.type === "swarm_worker_event") {
    const { workerName, turnId, event: inner } = event;
    const prevWorker = state.workers[workerName] ?? createEmptyWorkerState();
    const msgIdx = prevWorker.messages.findIndex((m) => m.id === turnId);

    const isContentfulStart =
      inner.type === "thinking_delta" ||
      inner.type === "text_delta" ||
      inner.type === "tool_start" ||
      inner.type === "tool_end" ||
      inner.type === "done" ||
      inner.type === "error";

    if (msgIdx === -1 && !isContentfulStart) {
      return state;
    }

    const targetMsg: SwarmNormalizedWorkerMessage =
      msgIdx >= 0
        ? prevWorker.messages[msgIdx]
        : {
            id: turnId,
            role: "assistant",
            content: "",
            reasoning: "",
            isReasoningStreaming: false,
            toolCalls: [],
            createdAt: formatShortTime(nowMs),
            isStreaming: true,
          };

    const { message: updatedMsg, nextReasoningStartMs, finished } =
      applyStreamEventToMessage(
        targetMsg,
        inner,
        prevWorker.activeTurnId === turnId ? prevWorker.reasoningStartMs : null,
        nowMs
      );

    const nextMessages =
      msgIdx >= 0
        ? prevWorker.messages.map((m, i) => (i === msgIdx ? updatedMsg : m))
        : [...prevWorker.messages, updatedMsg];

    const nextWorker: WorkerLiveState = {
      messages: nextMessages,
      activeTurnId: finished
        ? prevWorker.activeTurnId === turnId
          ? null
          : prevWorker.activeTurnId
        : turnId,
      isStreaming: finished
        ? nextMessages.some((m) => m.isStreaming)
        : true,
      reasoningStartMs: finished ? null : nextReasoningStartMs,
    };

    return {
      ...state,
      workers: {
        ...state.workers,
        [workerName]: nextWorker,
      },
    };
  }

  return state;
}

/**
 * Pure helper for merging backend `swarm_coordinator_turn` SSE events into
 * ChatPane's message list when the Coordinator is asynchronously woken by workers.
 */
export function applyCoordinatorTurnToMessages(
  messages: ChatMessage[],
  turnEvent: Extract<SwarmSseEvent, { type: "swarm_coordinator_turn" }>,
  reasoningStartMap?: Map<string, number>,
  nowMs?: number
): ChatMessage[] {
  const { phase, messageId, event: inner, finalText, error } = turnEvent;
  const idx = messages.findIndex((m) => m.id === messageId);

  if (phase === "start") {
    if (idx >= 0) {
      return messages.map((m, i) =>
        i === idx ? { ...m, isStreaming: true } : m
      );
    }
    const created: ChatMessage = {
      id: messageId,
      role: "assistant",
      content: "",
      reasoning: "",
      isReasoningStreaming: false,
      toolCalls: [],
      createdAt: formatShortTime(nowMs),
      isStreaming: true,
    };
    return [...messages, created];
  }

  if (phase === "event" && inner) {
    const baseMsg: ChatMessage =
      idx >= 0
        ? messages[idx]
        : {
            id: messageId,
            role: "assistant",
            content: "",
            reasoning: "",
            isReasoningStreaming: false,
            toolCalls: [],
            createdAt: formatShortTime(nowMs),
            isStreaming: true,
          };

    const startMs = reasoningStartMap?.get(messageId) ?? null;
    const { message: updated, nextReasoningStartMs, finished } =
      applyStreamEventToMessage(baseMsg, inner, startMs, nowMs);

    if (reasoningStartMap) {
      if (finished || nextReasoningStartMs === null) {
        reasoningStartMap.delete(messageId);
      } else {
        reasoningStartMap.set(messageId, nextReasoningStartMs);
      }
    }

    if (idx >= 0) {
      return messages.map((m, i) => (i === idx ? updated : m));
    }
    return [...messages, updated];
  }

  if (phase === "end") {
    reasoningStartMap?.delete(messageId);
    if (idx === -1) {
      if (!finalText && !error) return messages;
      const errSuffix = error ? `> **运行出错**：${error}` : "";
      const content = finalText
        ? error
          ? `${finalText}\n\n${errSuffix}`
          : finalText
        : errSuffix;
      return [
        ...messages,
        {
          id: messageId,
          role: "assistant",
          content,
          reasoning: "",
          isReasoningStreaming: false,
          toolCalls: [],
          createdAt: formatShortTime(nowMs),
          isStreaming: false,
        },
      ];
    }

    const existing = messages[idx];
    let nextContent =
      !existing.content && finalText ? finalText : existing.content;
    if (error) {
      const errLine = `> **运行出错**：${error}`;
      if (!nextContent.includes(errLine)) {
        nextContent = (nextContent ? `${nextContent}\n\n` : "") + errLine;
      }
    }

    return messages.map((m, i) =>
      i === idx
        ? {
            ...m,
            content: nextContent,
            isStreaming: false,
            isReasoningStreaming: false,
          }
        : m
    );
  }

  return messages;
}
