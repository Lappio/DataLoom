import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { PiLabSseEvent } from "../src/lib/api";
import type { ChatMessage } from "../src/lib/types";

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
const recoveryMod = await import("../src/lib/stream-recovery");

const { StreamInterruptedError, streamSessionChat } = apiMod;
const { finalizeAssistantMessageOnStreamError } = recoveryMod;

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

function makeAssistantMessage(
  overrides: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id: "a_1",
    role: "assistant",
    content: "",
    reasoning: "",
    isReasoningStreaming: false,
    toolCalls: [],
    createdAt: "12:00",
    isStreaming: true,
    ...overrides,
  };
}

describe("streamSessionChat SSE disconnect detection", () => {
  it("completes normally when a terminal done event arrives", async () => {
    const events: PiLabSseEvent[] = [];
    const body = sseStreamFromChunks([
      'event: text_delta\ndata: {"type":"text_delta","delta":"Hello "}\n\n',
      'event: text_delta\ndata: {"type":"text_delta","delta":"world"}\n\n',
      'event: done\ndata: {"type":"done","finalText":"Hello world","metrics":{"sessionId":"s1","mode":"full","enableCustomTools":true,"enableSkills":true,"activeTools":[],"activeSkills":[],"startedAt":"2026-01-01T00:00:00Z","durationMs":10,"totalToolCalls":0,"toolCallsByName":{},"codeExecutions":{"total":0,"succeeded":0,"failed":0,"firstTrySuccessRate":null,"selfCorrectionCount":0},"tokens":{"input":1,"output":2,"cacheRead":0,"cacheWrite":0,"total":3},"estimatedCostUsd":0}}\n\n',
    ]);

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        await streamSessionChat({ sessionId: "s1", prompt: "hi" }, (ev) => {
          events.push(ev);
        });
      }
    );

    assert.equal(events.length, 3);
    assert.equal(events[2].type, "done");
  });

  it("parses CRLF frames and a final done event without trailing blank line", async () => {
    const events: PiLabSseEvent[] = [];
    const body = sseStreamFromChunks([
      'event: text_delta\r\ndata: {"type":"text_delta","delta":"ok"}\r\n\r\n',
      'event: done\r\ndata: {"type":"done","finalText":"ok","metrics":{"sessionId":"s1","mode":"full","enableCustomTools":true,"enableSkills":true,"activeTools":[],"activeSkills":[],"startedAt":"2026-01-01T00:00:00Z","durationMs":10,"totalToolCalls":0,"toolCallsByName":{},"codeExecutions":{"total":0,"succeeded":0,"failed":0,"firstTrySuccessRate":null,"selfCorrectionCount":0},"tokens":{"input":1,"output":2,"cacheRead":0,"cacheWrite":0,"total":3},"estimatedCostUsd":0}}',
    ]);

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        await streamSessionChat({ sessionId: "s1", prompt: "hi" }, (ev) => {
          events.push(ev);
        });
      }
    );

    assert.equal(events.length, 2);
    assert.equal(events[1].type, "done");
  });

  it("treats backend error event as terminal without throwing StreamInterruptedError", async () => {
    const events: PiLabSseEvent[] = [];
    const body = sseStreamFromChunks([
      'event: text_delta\ndata: {"type":"text_delta","delta":"partial"}\n\n',
      'event: error\ndata: {"type":"error","message":"model rate limited"}\n\n',
    ]);

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        await streamSessionChat({ sessionId: "s1", prompt: "hi" }, (ev) => {
          events.push(ev);
        });
      }
    );

    assert.equal(events.length, 2);
    assert.equal(events[1].type, "error");
  });

  it("throws StreamInterruptedError when stream hits EOF mid-response without done/error", async () => {
    const events: PiLabSseEvent[] = [];
    const body = sseStreamFromChunks([
      'event: text_delta\ndata: {"type":"text_delta","delta":"半截回复"}\n\n',
      'event: text_delta\ndata: {"type":"text_delta","delta":"被截断',
    ]);

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        await assert.rejects(
          () =>
            streamSessionChat({ sessionId: "s1", prompt: "hi" }, (ev) => {
              events.push(ev);
            }),
          (err: unknown) => err instanceof StreamInterruptedError
        );
      }
    );

    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { type: "text_delta", delta: "半截回复" });
  });

  it("throws StreamInterruptedError when reader errors mid-stream", async () => {
    const events: PiLabSseEvent[] = [];
    const body = sseStreamFromChunks([
      'event: text_delta\ndata: {"type":"text_delta","delta":"已有内容"}\n\n',
      new TypeError("terminated"),
    ]);

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        await assert.rejects(
          () =>
            streamSessionChat({ sessionId: "s1", prompt: "hi" }, (ev) => {
              events.push(ev);
            }),
          (err: unknown) =>
            err instanceof StreamInterruptedError &&
            err.message.includes("terminated")
        );
      }
    );

    assert.equal(events.length, 1);
  });

  it("propagates manual abort without wrapping as StreamInterruptedError", async () => {
    const controller = new AbortController();
    let onPullStarted: (() => void) | undefined;
    const pullStarted = new Promise<void>((resolve) => {
      onPullStarted = resolve;
    });
    const body = new ReadableStream<Uint8Array>({
      pull(streamController) {
        onPullStarted?.();
        return new Promise((_resolve, reject) => {
          const fail = () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            streamController.error(abortErr);
            reject(abortErr);
          };
          if (controller.signal.aborted) {
            fail();
            return;
          }
          controller.signal.addEventListener("abort", fail, { once: true });
        });
      },
    });

    await withMockFetch(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      async () => {
        const promise = streamSessionChat(
          { sessionId: "s1", prompt: "hi", signal: controller.signal },
          () => {}
        );
        await pullStarted;
        controller.abort();
        await assert.rejects(
          () => promise,
          (err: unknown) => !(err instanceof StreamInterruptedError)
        );
      }
    );
  });
});

describe("finalizeAssistantMessageOnStreamError", () => {
  it("preserves partial reply, clears streaming flags, settles running tools, and appends disconnect notice", () => {
    const partial = makeAssistantMessage({
      content: "这里是已经生成的一半分析结果。",
      reasoning: "先检查缺失值",
      isReasoningStreaming: true,
      isStreaming: true,
      toolCalls: [
        {
          id: "tc_done",
          name: "inspect_dataset",
          args: { path: "sales.csv" },
          state: "output-available",
          outputText: "100 rows",
        },
        {
          id: "tc_running",
          name: "execute_python",
          args: { code: "print(1)" },
          state: "input-available",
        },
      ],
    });

    const settled = finalizeAssistantMessageOnStreamError(
      partial,
      new StreamInterruptedError("流式连接在回复完成前意外中断"),
      false
    );

    assert.equal(settled.isStreaming, false);
    assert.equal(settled.isReasoningStreaming, false);
    assert.equal(settled.reasoning, "先检查缺失值");
    assert.ok(settled.content.startsWith("这里是已经生成的一半分析结果。"));
    assert.ok(settled.content.includes("连接中断"));
    assert.ok(settled.content.includes("已保留"));
    assert.equal(settled.toolCalls?.[0].state, "output-available");
    assert.equal(settled.toolCalls?.[1].state, "output-error");
    assert.ok(settled.toolCalls?.[1].errorText?.includes("连接中断"));
  });

  it("preserves partial reply even if a non-StreamInterruptedError occurs mid-stream", () => {
    const partial = makeAssistantMessage({
      content: "第一段分析已完成",
      isStreaming: true,
    });

    const settled = finalizeAssistantMessageOnStreamError(
      partial,
      new Error("socket hang up"),
      false
    );

    assert.equal(settled.isStreaming, false);
    assert.ok(settled.content.startsWith("第一段分析已完成"));
    assert.ok(settled.content.includes("连接中断"));
    assert.ok(!settled.content.includes("请先运行"));
  });

  it("shows backend connection hint when request fails before any output arrives", () => {
    const empty = makeAssistantMessage({ content: "", isStreaming: true });
    const settled = finalizeAssistantMessageOnStreamError(
      empty,
      new TypeError("Failed to fetch"),
      false
    );

    assert.equal(settled.isStreaming, false);
    assert.ok(settled.content.includes("无法连接 DataLoom 后端服务"));
    assert.ok(settled.content.includes("Failed to fetch"));
  });

  it("handles manual stop cleanly while preserving partial output", () => {
    const partial = makeAssistantMessage({
      content: "半截输出",
      isStreaming: true,
      isReasoningStreaming: true,
      toolCalls: [
        {
          id: "tc_1",
          name: "execute_python",
          args: { code: "import time" },
          state: "input-available",
        },
      ],
    });

    const settled = finalizeAssistantMessageOnStreamError(partial, null, true);
    assert.equal(settled.isStreaming, false);
    assert.equal(settled.isReasoningStreaming, false);
    assert.equal(settled.content, "半截输出\n\n_(已手动停止生成)_");
    assert.equal(settled.toolCalls?.[0].state, "output-error");
  });
});
