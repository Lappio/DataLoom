import { BACKEND_URL, StreamInterruptedError } from "./api";
import type { ChatMessage, ToolCallItem } from "./types";

function settlePendingToolCalls(
  toolCalls: ToolCallItem[] | undefined,
  errorText: string
): ToolCallItem[] | undefined {
  if (!toolCalls || toolCalls.length === 0) return toolCalls;
  let changed = false;
  const next = toolCalls.map((tc) => {
    if (tc.state !== "input-available") return tc;
    changed = true;
    return {
      ...tc,
      state: "output-error" as const,
      errorText: tc.errorText || errorText,
    };
  });
  return changed ? next : toolCalls;
}

function hasPartialAssistantOutput(msg: ChatMessage): boolean {
  return Boolean(
    msg.content.trim() ||
      msg.reasoning?.trim() ||
      (msg.toolCalls && msg.toolCalls.length > 0)
  );
}

/**
 * Transitions an in-flight assistant message out of streaming state on manual stop,
 * mid-stream disconnect, or request error while preserving any partial reply already received.
 */
export function finalizeAssistantMessageOnStreamError(
  msg: ChatMessage,
  err: unknown,
  isAbort: boolean
): ChatMessage {
  const toolCalls = settlePendingToolCalls(
    msg.toolCalls,
    isAbort ? "已手动停止生成" : "连接中断，未收到工具返回结果"
  );

  if (isAbort) {
    const abortedNotice = "_(已手动停止生成)_";
    return {
      ...msg,
      isStreaming: false,
      isReasoningStreaming: false,
      toolCalls,
      content: msg.content
        ? `${msg.content}\n\n${abortedNotice}`
        : abortedNotice,
    };
  }

  const hasPartial = hasPartialAssistantOutput(msg);
  if (err instanceof StreamInterruptedError || hasPartial) {
    const detail =
      err instanceof Error && err.message ? `（${err.message}）` : "";
    const interruptNotice = hasPartial
      ? `> **连接中断**：回复在完成前断开${detail}，以上已生成内容已保留，你可以继续发送消息。`
      : `> **连接中断**：回复在完成前断开${detail}，请重新发送消息。`;
    return {
      ...msg,
      isStreaming: false,
      isReasoningStreaming: false,
      toolCalls,
      content: msg.content
        ? `${msg.content}\n\n${interruptNotice}`
        : interruptNotice,
    };
  }

  return {
    ...msg,
    isStreaming: false,
    isReasoningStreaming: false,
    toolCalls,
    content: `无法连接 PiLab 后端服务（\`${BACKEND_URL}\`）。\n\n请先运行 \`npm --prefix backend run dev\` 启动后端 SSE 服务（Python 计算底座会在首次执行代码时自动懒加载）。\n\n> 错误详情：${err instanceof Error ? err.message : String(err)}`,
  };
}
