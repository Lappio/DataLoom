"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  abortSwarmWorker,
  fetchSwarmState,
  killSwarmWorker,
  postSwarmBoardMessage,
  stopSwarm,
  subscribeSwarmEvents,
  switchSwarmWorkerModel,
  type SwarmConnectionState,
  type SwarmSseEvent,
} from "./api";
import {
  createInitialSwarmState,
  deriveSwarmSummary,
  swarmReducer,
  type SwarmStoreState,
  type WorkerLiveState,
} from "./swarm-reducer";
import type { SwarmSnapshot, SwarmSummary } from "./types";

export interface UseSwarmOptions {
  sessionId: string | null;
  enabled: boolean;
  isBoardVisible: boolean;
  onCoordinatorTurn?: (
    sessionId: string,
    event: Extract<SwarmSseEvent, { type: "swarm_coordinator_turn" }>
  ) => void;
  onWorkspaceArtifactsChanged?: (sessionId: string) => void;
  onSwarmSummaryChange?: (
    sessionId: string,
    summary: SwarmSummary | null,
    active: boolean
  ) => void;
}

export interface UseSwarmResult {
  state: SwarmStoreState;
  snapshot: SwarmSnapshot | null;
  workers: Record<string, WorkerLiveState>;
  summary: SwarmSummary | null;
  unreadBoardCount: number;
  connectionState: SwarmConnectionState;
  isLoading: boolean;
  hydrateFromActivated: (snapshot: SwarmSnapshot) => void;
  markBoardRead: () => void;
  refreshSwarm: () => Promise<void>;
  sendBoardMessage: (content: string, targetMember?: string) => Promise<void>;
  switchWorkerModel: (
    workerName: string,
    provider: string,
    model: string
  ) => Promise<void>;
  abortWorker: (workerName: string) => Promise<void>;
  killWorker: (workerName: string) => Promise<void>;
  stopAll: () => Promise<void>;
}

export function useSwarm({
  sessionId,
  enabled,
  isBoardVisible,
  onCoordinatorTurn,
  onWorkspaceArtifactsChanged,
  onSwarmSummaryChange,
}: UseSwarmOptions): UseSwarmResult {
  const [state, dispatch] = useReducer(
    swarmReducer,
    sessionId,
    createInitialSwarmState
  );
  const [isLoading, setIsLoading] = useState(false);

  const isBoardVisibleRef = useRef(isBoardVisible);
  const onCoordinatorTurnRef = useRef(onCoordinatorTurn);
  const onWorkspaceArtifactsChangedRef = useRef(onWorkspaceArtifactsChanged);
  const onSwarmSummaryChangeRef = useRef(onSwarmSummaryChange);

  useEffect(() => {
    isBoardVisibleRef.current = isBoardVisible;
    onCoordinatorTurnRef.current = onCoordinatorTurn;
    onWorkspaceArtifactsChangedRef.current = onWorkspaceArtifactsChanged;
    onSwarmSummaryChangeRef.current = onSwarmSummaryChange;
  }, [
    isBoardVisible,
    onCoordinatorTurn,
    onWorkspaceArtifactsChanged,
    onSwarmSummaryChange,
  ]);

  const prevSessionIdRef = useRef<string | null>(sessionId);

  // Reset state only when switching to a different session
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId;
      dispatch({ type: "reset", sessionId });
    }
  }, [sessionId]);

  // Mark board messages read whenever user opens the Board sub-view
  useEffect(() => {
    if (isBoardVisible && state.unreadBoardCount > 0) {
      dispatch({ type: "mark_board_read" });
    }
  }, [isBoardVisible, state.unreadBoardCount]);

  // Sync derived summary back to session list/header whenever snapshot changes
  const summary = deriveSwarmSummary(state.snapshot);
  const summaryKey = summary
    ? `${state.snapshot?.sessionId ?? ""}::${summary.title}::${summary.workingCount}::${summary.waitingCount}::${summary.totalMembers}::${state.snapshot?.active ? "1" : "0"}`
    : "";

  useEffect(() => {
    if (!state.snapshot || !summary) return;
    onSwarmSummaryChangeRef.current?.(
      state.snapshot.sessionId,
      summary,
      state.snapshot.active
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryKey]);

  // Persistent SSE subscription while session has an active Swarm
  useEffect(() => {
    if (!sessionId || !enabled) {
      dispatch({ type: "connection", connectionState: "idle", error: null });
      return;
    }

    const controller = new AbortController();
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleWorkspaceRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (!controller.signal.aborted) {
          onWorkspaceArtifactsChangedRef.current?.(sessionId);
        }
      }, 300);
    };

    void subscribeSwarmEvents(
      sessionId,
      (ev) => {
        if (controller.signal.aborted) return;

        if (ev.type === "swarm_coordinator_turn") {
          onCoordinatorTurnRef.current?.(sessionId, ev);
          if (
            ev.phase === "end" ||
            ev.event?.type === "artifact_registered" ||
            ev.event?.type === "plan_update"
          ) {
            scheduleWorkspaceRefresh();
          }
          return;
        }

        dispatch({
          type: "event",
          event: ev,
          isBoardVisible: isBoardVisibleRef.current,
        });

        if (
          ev.type === "swarm_timeline_item" ||
          (ev.type === "swarm_worker_event" &&
            (ev.event.type === "artifact_registered" ||
              ev.event.type === "done"))
        ) {
          scheduleWorkspaceRefresh();
        }
      },
      controller.signal,
      {
        onConnectionChange: (connectionState, error) => {
          if (!controller.signal.aborted) {
            dispatch({ type: "connection", connectionState, error: error ?? null });
          }
        },
      }
    );

    return () => {
      controller.abort();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [sessionId, enabled]);

  const hydrateFromActivated = useCallback((snapshot: SwarmSnapshot) => {
    prevSessionIdRef.current = snapshot.sessionId;
    dispatch({
      type: "event",
      event: { type: "swarm_snapshot", snapshot },
      isBoardVisible: isBoardVisibleRef.current,
    });
  }, []);

  const markBoardRead = useCallback(() => {
    dispatch({ type: "mark_board_read" });
  }, []);

  const refreshSwarm = useCallback(async () => {
    if (!sessionId) return;
    setIsLoading(true);
    try {
      const res = await fetchSwarmState(sessionId);
      if (res.snapshot) {
        dispatch({
          type: "event",
          event: { type: "swarm_snapshot", snapshot: res.snapshot },
          isBoardVisible: isBoardVisibleRef.current,
        });
      }
    } finally {
      setIsLoading(false);
    }
  }, [sessionId]);

  const sendBoardMessage = useCallback(
    async (content: string, targetMember?: string) => {
      if (!sessionId) return;
      const res = await postSwarmBoardMessage(sessionId, {
        content,
        ...(targetMember ? { targetMember } : {}),
      });
      if (res.message) {
        dispatch({
          type: "event",
          event: { type: "swarm_board_message", message: res.message },
          isBoardVisible: isBoardVisibleRef.current,
        });
      }
    },
    [sessionId]
  );

  const switchWorkerModel = useCallback(
    async (workerName: string, provider: string, model: string) => {
      if (!sessionId) return;
      const res = await switchSwarmWorkerModel(sessionId, workerName, {
        provider,
        model,
      });
      if (res.member) {
        dispatch({
          type: "event",
          event: { type: "swarm_member_status", member: res.member },
        });
      }
    },
    [sessionId]
  );

  const abortWorker = useCallback(
    async (workerName: string) => {
      if (!sessionId) return;
      await abortSwarmWorker(sessionId, workerName);
    },
    [sessionId]
  );

  const killWorker = useCallback(
    async (workerName: string) => {
      if (!sessionId) return;
      const res = await killSwarmWorker(sessionId, workerName);
      if (res.member) {
        dispatch({
          type: "event",
          event: { type: "swarm_member_status", member: res.member },
        });
      }
    },
    [sessionId]
  );

  const stopAll = useCallback(async () => {
    if (!sessionId) return;
    await stopSwarm(sessionId);
    await refreshSwarm().catch(() => {});
  }, [sessionId, refreshSwarm]);

  return {
    state,
    snapshot: state.snapshot,
    workers: state.workers,
    summary,
    unreadBoardCount: state.unreadBoardCount,
    connectionState: state.connectionState,
    isLoading,
    hydrateFromActivated,
    markBoardRead,
    refreshSwarm,
    sendBoardMessage,
    switchWorkerModel,
    abortWorker,
    killWorker,
    stopAll,
  };
}
