import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { SwarmConnectionState, SwarmSseEvent } from "../src/lib/api";
import type {
  ChatMessage,
  SwarmBoardMessage,
  SwarmMemberRecord,
  SwarmSnapshot,
  SwarmTimelineItem,
} from "../src/lib/types";

type ResolveHook = (
  specifier: string,
  context: { parentURL?: string },
  nextResolve: (specifier: string, context: { parentURL?: string }) => unknown
) => unknown;

const moduleWithHooks = module as unknown as {
  registerHooks?: (hooks: { resolve: ResolveHook }) => void;
};

moduleWithHooks.registerHooks?.({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const candidate = path.resolve(parentDir, `${specifier}.ts`);
        if (fs.existsSync(candidate)) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
      throw err;
    }
  },
});

const apiMod = await import("../src/lib/api");
const reducerMod = await import("../src/lib/swarm-reducer");

const { subscribeSwarmEvents } = apiMod;
const {
  applyCoordinatorTurnToMessages,
  createInitialSwarmState,
  deriveSwarmSummary,
  swarmReducer,
} = reducerMod;

function makeMember(
  name: string,
  overrides: Partial<SwarmMemberRecord> = {}
): SwarmMemberRecord {
  return {
    name,
    role: name === "coordinator" ? "coordinator" : "worker",
    state: "waiting",
    parentName: name === "coordinator" ? null : "coordinator",
    workspaceMode: "inherit",
    workspaceDir: "/tmp/ws",
    outputSubdir: `workers/${name}`,
    kernelId: name === "coordinator" ? "s1" : `s1__${name}`,
    model: { provider: "openai", model: "gpt-4o" },
    lastReadSeq: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    stats: { turns: 1, toolCalls: 2, tokens: 1200, costUsd: 0.004 },
    ...overrides,
  };
}

function makeBoardMessage(
  seq: number,
  overrides: Partial<SwarmBoardMessage> = {}
): SwarmBoardMessage {
  return {
    seq,
    id: `msg_${seq}`,
    from: "coordinator",
    mentions: ["eda"],
    content: `@eda run exploratory analysis #${seq}`,
    kind: "message",
    createdAt: "2026-01-01T00:01:00Z",
    ...overrides,
  };
}

function makeTimelineItem(
  id: string,
  overrides: Partial<SwarmTimelineItem> = {}
): SwarmTimelineItem {
  return {
    id,
    workerName: "eda",
    kind: "figure",
    path: `figures/eda_${id}.png`,
    title: `Chart ${id}`,
    createdAt: "2026-01-01T00:02:00Z",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    swarmId: "swarm_1",
    sessionId: "s1",
    active: true,
    title: "Sales Analysis Swarm",
    goal: "Run parallel EDA and baseline modeling",
    workGroups: [
      {
        id: "wg_1",
        title: "EDA",
        status: "in_progress",
        owners: ["eda"],
        summary: "Checking missing values",
        updatedAt: "2026-01-01T00:01:00Z",
      },
    ],
    members: [
      makeMember("coordinator", { state: "waiting" }),
      makeMember("eda", { state: "working", currentActivity: "Running Python" }),
    ],
    board: [makeBoardMessage(2), makeBoardMessage(1, { kind: "brief" })],
    timeline: [makeTimelineItem("t1")],
    workerMessages: {
      eda: [
        {
          id: "turn_0",
          role: "assistant",
          content: "Loaded dataset.",
          reasoning: "Inspect schema first",
          toolCalls: [
            {
              toolCallId: "tc_0",
              toolName: "execute_python",
              args: { code: "df.info()" },
              text: "100 rows x 10 cols",
              status: "done",
            },
          ],
          createdAt: "2026-01-01T00:00:30Z",
        },
      ],
    },
    updatedAt: "2026-01-01T00:02:00Z",
    ...overrides,
  };
}

function sseStreamFromChunks(
  chunks: Array<string | Error>
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      const next = chunks[index++];
      if (next instanceof Error) {
        controller.error(next);
        return;
      }
      controller.enqueue(encoder.encode(next));
    },
  });
}

async function withMockFetch(
  impl: typeof fetch,
  run: () => Promise<void>
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

describe("swarmReducer", () => {
  it("hydrates initial snapshot, sorts board, normalizes backend toolCalls, and derives summary", () => {
    const initial = createInitialSwarmState("s1");
    const snap = makeSnapshot();

    const state = swarmReducer(initial, {
      type: "event",
      event: { type: "swarm_snapshot", snapshot: snap },
    });

    assert.equal(state.sessionId, "s1");
    assert.equal(state.snapshot?.title, "Sales Analysis Swarm");
    assert.deepEqual(
      state.snapshot?.board.map((m) => m.seq),
      [1, 2]
    );
    assert.equal(state.lastSeenBoardSeq, 2);
    assert.equal(state.unreadBoardCount, 0);

    // Backend SwarmWorkerToolCall normalized to ToolCallItem
    const edaMessages = state.workers.eda?.messages ?? [];
    assert.equal(edaMessages.length, 1);
    assert.equal(edaMessages[0].toolCalls?.[0].id, "tc_0");
    assert.equal(edaMessages[0].toolCalls?.[0].name, "execute_python");
    assert.equal(edaMessages[0].toolCalls?.[0].state, "output-available");
    assert.equal(edaMessages[0].toolCalls?.[0].outputText, "100 rows x 10 cols");

    const summary = deriveSwarmSummary(state.snapshot);
    assert.deepEqual(summary, {
      title: "Sales Analysis Swarm",
      workingCount: 1,
      waitingCount: 1,
      totalMembers: 2,
    });
  });

  it("applies incremental deltas: swarm_updated, swarm_member_status, swarm_board_message, swarm_timeline_item", () => {
    let state = swarmReducer(createInitialSwarmState("s1"), {
      type: "event",
      event: { type: "swarm_snapshot", snapshot: makeSnapshot() },
    });

    // swarm_updated with pausedReason
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_updated",
        title: "Updated Swarm",
        goal: "New goal",
        workGroups: [
          {
            id: "wg_1",
            title: "EDA",
            status: "completed",
            owners: ["eda"],
            summary: "Done",
            updatedAt: "2026-01-01T00:05:00Z",
          },
        ],
        active: true,
        pausedReason: "Reached maxAutonomousTurns (24)",
        updatedAt: "2026-01-01T00:05:00Z",
      },
    });
    assert.equal(state.snapshot?.title, "Updated Swarm");
    assert.equal(state.snapshot?.pausedReason, "Reached maxAutonomousTurns (24)");
    assert.equal(state.snapshot?.workGroups[0].status, "completed");

    // swarm_member_status adds new worker lgbm
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_member_status",
        member: makeMember("lgbm", { state: "working" }),
      },
    });
    assert.equal(state.snapshot?.members.length, 3);
    assert.equal(state.snapshot?.members[2].name, "lgbm");

    // swarm_board_message increments unread when board is hidden
    state = swarmReducer(state, {
      type: "event",
      isBoardVisible: false,
      event: {
        type: "swarm_board_message",
        message: makeBoardMessage(3, { from: "eda", mentions: ["coordinator"] }),
      },
    });
    assert.equal(state.snapshot?.board.length, 3);
    assert.equal(state.unreadBoardCount, 1);

    // mark_board_read clears unread count
    state = swarmReducer(state, { type: "mark_board_read" });
    assert.equal(state.unreadBoardCount, 0);
    assert.equal(state.lastSeenBoardSeq, 3);

    // swarm_board_message while board is visible keeps unread at 0
    state = swarmReducer(state, {
      type: "event",
      isBoardVisible: true,
      event: {
        type: "swarm_board_message",
        message: makeBoardMessage(4, { from: "lgbm", mentions: ["coordinator"] }),
      },
    });
    assert.equal(state.unreadBoardCount, 0);
    assert.equal(state.lastSeenBoardSeq, 4);

    // swarm_timeline_item appends and dedupes
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_timeline_item",
        item: makeTimelineItem("t2", { workerName: "lgbm", title: "ROC Curve" }),
      },
    });
    assert.equal(state.snapshot?.timeline.length, 2);
    assert.equal(state.snapshot?.timeline[1].title, "ROC Curve");
  });

  it("accumulates worker live reasoning, tool calls, and text deltas cleanly by turnId", () => {
    let state = swarmReducer(createInitialSwarmState("s1"), {
      type: "event",
      event: { type: "swarm_snapshot", snapshot: makeSnapshot() },
    });

    const t0 = 1_700_000_000_000;

    state = swarmReducer(state, {
      type: "event",
      nowMs: t0,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: { type: "thinking_delta", delta: "First inspect nulls. " },
      },
    });
    state = swarmReducer(state, {
      type: "event",
      nowMs: t0 + 1000,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: { type: "thinking_delta", delta: "Then plot distribution." },
      },
    });
    state = swarmReducer(state, {
      type: "event",
      nowMs: t0 + 2000,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: {
          type: "tool_start",
          toolCallId: "tc_py_1",
          toolName: "execute_python",
          args: { code: "print(df.isna().sum())" },
        },
      },
    });
    state = swarmReducer(state, {
      type: "event",
      nowMs: t0 + 3000,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: {
          type: "tool_end",
          toolCallId: "tc_py_1",
          toolName: "execute_python",
          isError: false,
          text: "age: 12\nincome: 0",
        },
      },
    });
    state = swarmReducer(state, {
      type: "event",
      nowMs: t0 + 4000,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: { type: "text_delta", delta: "Found 12 missing values in age." },
      },
    });

    const liveTurn = state.workers.eda.messages.find((m) => m.id === "turn_1");
    assert.ok(liveTurn);
    assert.equal(
      liveTurn.reasoning,
      "First inspect nulls. Then plot distribution."
    );
    assert.equal(liveTurn.reasoningDurationSec, 4);
    assert.equal(liveTurn.isReasoningStreaming, false);
    assert.equal(liveTurn.isStreaming, true);
    assert.equal(liveTurn.toolCalls?.length, 1);
    assert.equal(liveTurn.toolCalls?.[0].state, "output-available");
    assert.equal(liveTurn.toolCalls?.[0].outputText, "age: 12\nincome: 0");
    assert.equal(liveTurn.content, "Found 12 missing values in age.");

    // Finalize via done event
    state = swarmReducer(state, {
      type: "event",
      nowMs: t0 + 5000,
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_1",
        event: {
          type: "done",
          finalText: "Found 12 missing values in age.",
          metrics: {} as never,
        },
      },
    });
    const doneTurn = state.workers.eda.messages.find((m) => m.id === "turn_1");
    assert.equal(doneTurn?.isStreaming, false);
    assert.equal(state.workers.eda.isStreaming, false);
    assert.equal(state.workers.eda.activeTurnId, null);
  });

  it("is idempotent across duplicate events and snapshot replays on reconnect", () => {
    let state = swarmReducer(createInitialSwarmState("s1"), {
      type: "event",
      event: { type: "swarm_snapshot", snapshot: makeSnapshot() },
    });

    // Start live turn on eda
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_live",
        event: {
          type: "tool_start",
          toolCallId: "tc_dup",
          toolName: "execute_python",
          args: { code: "x = 1" },
        },
      },
    });
    // Duplicate tool_start with same toolCallId
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_live",
        event: {
          type: "tool_start",
          toolCallId: "tc_dup",
          toolName: "execute_python",
          args: { code: "x = 1" },
        },
      },
    });
    // Partial streamed content
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_worker_event",
        workerName: "eda",
        turnId: "turn_live",
        event: { type: "text_delta", delta: "Streaming insight..." },
      },
    });

    // Duplicate board message seq=2 and new seq=3
    state = swarmReducer(state, {
      type: "event",
      isBoardVisible: false,
      event: {
        type: "swarm_board_message",
        message: makeBoardMessage(2),
      },
    });
    assert.equal(state.snapshot?.board.length, 2);
    assert.equal(state.unreadBoardCount, 0);

    // Reconnect snapshot arrives with seq=3 added, still missing in-flight turn_live
    const reconnectSnap = makeSnapshot({
      board: [
        makeBoardMessage(1, { kind: "brief" }),
        makeBoardMessage(2),
        makeBoardMessage(3, { from: "eda", mentions: ["coordinator"] }),
      ],
      timeline: [makeTimelineItem("t1"), makeTimelineItem("t1")],
    });
    state = swarmReducer(state, {
      type: "event",
      isBoardVisible: false,
      event: { type: "swarm_snapshot", snapshot: reconnectSnap },
    });

    assert.equal(state.snapshot?.board.length, 3);
    assert.equal(state.unreadBoardCount, 1);
    assert.equal(state.snapshot?.timeline.length, 1);

    // Persisted turn_0 + in-flight turn_live preserved without duplication
    const edaMsgs = state.workers.eda.messages;
    assert.deepEqual(
      edaMsgs.map((m) => m.id),
      ["turn_0", "turn_live"]
    );
    const liveMsg = edaMsgs.find((m) => m.id === "turn_live");
    assert.equal(liveMsg?.toolCalls?.length, 1);
    assert.equal(liveMsg?.content, "Streaming insight...");

    // Member transitions to waiting -> clears stale streaming flag
    state = swarmReducer(state, {
      type: "event",
      event: {
        type: "swarm_member_status",
        member: makeMember("eda", { state: "waiting" }),
      },
    });
    assert.equal(state.workers.eda.isStreaming, false);
    assert.equal(
      state.workers.eda.messages.find((m) => m.id === "turn_live")?.isStreaming,
      false
    );
  });
});

describe("applyCoordinatorTurnToMessages", () => {
  it("merges async coordinator wake-up turns into ChatPane messages cleanly", () => {
    const reasoningStarts = new Map<string, number>();
    let messages: ChatMessage[] = [
      {
        id: "u_1",
        role: "user",
        content: "/swarm analyze churn",
        createdAt: "12:00",
      },
    ];

    messages = applyCoordinatorTurnToMessages(
      messages,
      { type: "swarm_coordinator_turn", phase: "start", messageId: "coord_1" },
      reasoningStarts,
      1_700_000_000_000
    );
    // Duplicate start is idempotent
    messages = applyCoordinatorTurnToMessages(
      messages,
      { type: "swarm_coordinator_turn", phase: "start", messageId: "coord_1" },
      reasoningStarts,
      1_700_000_000_500
    );
    assert.equal(messages.length, 2);
    assert.equal(messages[1].isStreaming, true);

    messages = applyCoordinatorTurnToMessages(
      messages,
      {
        type: "swarm_coordinator_turn",
        phase: "event",
        messageId: "coord_1",
        event: { type: "thinking_delta", delta: "Synthesizing EDA and LGBM..." },
      },
      reasoningStarts,
      1_700_000_001_000
    );
    messages = applyCoordinatorTurnToMessages(
      messages,
      {
        type: "swarm_coordinator_turn",
        phase: "event",
        messageId: "coord_1",
        event: {
          type: "tool_start",
          toolCallId: "tc_c1",
          toolName: "swarm",
          args: { action: "overview" },
        },
      },
      reasoningStarts,
      1_700_000_002_000
    );
    messages = applyCoordinatorTurnToMessages(
      messages,
      {
        type: "swarm_coordinator_turn",
        phase: "event",
        messageId: "coord_1",
        event: {
          type: "tool_end",
          toolCallId: "tc_c1",
          toolName: "swarm",
          isError: false,
          text: "Overview updated",
        },
      },
      reasoningStarts,
      1_700_000_003_000
    );
    messages = applyCoordinatorTurnToMessages(
      messages,
      {
        type: "swarm_coordinator_turn",
        phase: "event",
        messageId: "coord_1",
        event: { type: "text_delta", delta: "Both workers finished." },
      },
      reasoningStarts,
      1_700_000_004_000
    );
    messages = applyCoordinatorTurnToMessages(
      messages,
      {
        type: "swarm_coordinator_turn",
        phase: "end",
        messageId: "coord_1",
        finalText: "Both workers finished.",
      },
      reasoningStarts,
      1_700_000_005_000
    );

    assert.equal(messages.length, 2);
    assert.equal(messages[1].isStreaming, false);
    assert.equal(messages[1].isReasoningStreaming, false);
    assert.equal(messages[1].reasoning, "Synthesizing EDA and LGBM...");
    assert.equal(messages[1].reasoningDurationSec, 3);
    assert.equal(messages[1].toolCalls?.length, 1);
    assert.equal(messages[1].toolCalls?.[0].outputText, "Overview updated");
    assert.equal(messages[1].content, "Both workers finished.");
  });
});

describe("subscribeSwarmEvents persistent SSE client", () => {
  it("parses events, ignores heartbeats, reconnects on stream drop, and stops on abort", async () => {
    const controller = new AbortController();
    const received: SwarmSseEvent[] = [];
    const states: SwarmConnectionState[] = [];
    let callCount = 0;

    await withMockFetch(
      async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response(
            sseStreamFromChunks([
              ": heartbeat\n\n",
              `event: swarm_snapshot\ndata: ${JSON.stringify({
                type: "swarm_snapshot",
                snapshot: makeSnapshot(),
              })}\n\n`,
              // Drop connection abruptly to trigger reconnect
            ]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } }
          );
        }
        return new Response(
          sseStreamFromChunks([
            `event: swarm_board_message\ndata: ${JSON.stringify({
              type: "swarm_board_message",
              message: makeBoardMessage(3),
            })}\n\n`,
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      },
      async () => {
        await subscribeSwarmEvents(
          "s1",
          (ev) => {
            received.push(ev);
            if (ev.type === "swarm_board_message" && ev.message.seq === 3) {
              controller.abort();
            }
          },
          controller.signal,
          {
            baseRetryMs: 5,
            maxRetryMs: 20,
            onConnectionChange: (s) => states.push(s),
          }
        );
      }
    );

    assert.equal(callCount, 2);
    assert.deepEqual(
      received.map((e) => e.type),
      ["swarm_snapshot", "swarm_board_message"]
    );
    assert.ok(states.includes("connecting"));
    assert.ok(states.includes("connected"));
    assert.ok(states.includes("reconnecting"));
    assert.equal(states[states.length - 1], "disconnected");
  });
});
