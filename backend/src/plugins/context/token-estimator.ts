import {
  CONTEXT_CATEGORY_LABELS,
  CONTEXT_CATEGORY_ORDER,
  type ContextCategoryBreakdown,
  type ContextCategoryKey,
} from "./types.js";

export interface RawCategoryAccumulator {
  tokens: number;
  bytes: number;
  itemCount: number;
}

export function createEmptyCategoryMap(): Record<ContextCategoryKey, RawCategoryAccumulator> {
  return {
    system: { tokens: 0, bytes: 0, itemCount: 0 },
    tools: { tokens: 0, bytes: 0, itemCount: 0 },
    injected: { tokens: 0, bytes: 0, itemCount: 0 },
    user: { tokens: 0, bytes: 0, itemCount: 0 },
    assistant: { tokens: 0, bytes: 0, itemCount: 0 },
    tool_results: { tokens: 0, bytes: 0, itemCount: 0 },
  };
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * Fast, zero-dependency token estimator calibrated for mixed CJK, Latin prose,
 * and source code / JSON schemas.
 *
 * Heuristics aligned with modern BPE tokenizers (cl100k/o200k/Claude/DeepSeek):
 * - CJK ideographs & kana/hangul: ~0.70 tokens/char (~1.43 chars/token)
 * - Code / JSON punctuation & digits: ~0.42 tokens/char (~2.4 chars/token)
 * - ASCII letters & whitespace: ~0.25 tokens/char (~4 chars/token)
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let symbolsAndDigits = 0;
  let other = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x21 && code <= 0x2f) ||
      (code >= 0x3a && code <= 0x40) ||
      (code >= 0x5b && code <= 0x60) ||
      (code >= 0x7b && code <= 0x7e)
    ) {
      symbolsAndDigits++;
    } else {
      other++;
    }
  }

  const raw = cjk * 0.7 + symbolsAndDigits * 0.42 + other * 0.25;
  return Math.max(1, Math.ceil(raw));
}

export function estimateContentTokens(content: unknown): { tokens: number; bytes: number; text: string } {
  if (content === null || content === undefined) {
    return { tokens: 0, bytes: 0, text: "" };
  }
  if (typeof content === "string") {
    return {
      tokens: estimateTextTokens(content),
      bytes: byteLength(content),
      text: content,
    };
  }
  if (Array.isArray(content)) {
    let tokens = 0;
    let bytes = 0;
    const parts: string[] = [];
    for (const block of content) {
      if (!block || typeof block !== "object") {
        const s = String(block ?? "");
        tokens += estimateTextTokens(s);
        bytes += byteLength(s);
        parts.push(s);
        continue;
      }
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        tokens += estimateTextTokens(b.text);
        bytes += byteLength(b.text);
        parts.push(b.text);
      } else if (b.type === "thinking" && typeof b.thinking === "string") {
        tokens += estimateTextTokens(b.thinking);
        bytes += byteLength(b.thinking);
        parts.push(`[thinking]\n${b.thinking}`);
      } else if (b.type === "toolCall") {
        const argsJson = safeJsonStringify(b.arguments ?? {});
        const callText = `tool_call:${String(b.name ?? "tool")}(${argsJson})`;
        tokens += estimateTextTokens(callText) + 8;
        bytes += byteLength(callText);
        parts.push(callText);
      } else if (b.type === "image") {
        const mime = typeof b.mimeType === "string" ? b.mimeType : "image";
        const dataLen = typeof b.data === "string" ? b.data.length : 0;
        // Standard multimodal image token cost heuristic
        tokens += 1000;
        bytes += Math.floor((dataLen * 3) / 4);
        parts.push(`[image:${mime}]`);
      } else {
        const serialized = safeJsonStringify(b);
        tokens += estimateTextTokens(serialized);
        bytes += byteLength(serialized);
        parts.push(serialized);
      }
    }
    return { tokens, bytes, text: parts.join("\n") };
  }
  const serialized = safeJsonStringify(content);
  return {
    tokens: estimateTextTokens(serialized),
    bytes: byteLength(serialized),
    text: serialized,
  };
}

export function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return "{}";
  }
}

/**
 * Provider-anchored normalization using Hamilton (largest-remainder) apportionment
 * so integer category token counts sum EXACTLY to the provider anchor when available.
 */
export function normalizeCompositionToAnchor(
  raw: Record<ContextCategoryKey, RawCategoryAccumulator>,
  anchorTokens: number | null,
  contextWindow: number,
): {
  composition: ContextCategoryBreakdown[];
  totalTokens: number;
  source: "provider_anchored" | "estimated";
} {
  const safeWindow = Math.max(1, Math.round(contextWindow || 128_000));
  const rawTotal = CONTEXT_CATEGORY_ORDER.reduce((acc, key) => acc + Math.max(0, raw[key].tokens), 0);

  const useAnchor = anchorTokens !== null && Number.isFinite(anchorTokens) && anchorTokens > 0;
  const targetTotal = useAnchor ? Math.round(anchorTokens) : Math.round(rawTotal);
  const source: "provider_anchored" | "estimated" = useAnchor ? "provider_anchored" : "estimated";

  const allocated: Record<ContextCategoryKey, number> = {
    system: 0,
    tools: 0,
    injected: 0,
    user: 0,
    assistant: 0,
    tool_results: 0,
  };

  if (targetTotal > 0 && rawTotal > 0) {
    if (useAnchor) {
      const exactShares = CONTEXT_CATEGORY_ORDER.map((category) => {
        const exact = (Math.max(0, raw[category].tokens) / rawTotal) * targetTotal;
        const floored = Math.floor(exact);
        return { category, floored, remainder: exact - floored };
      });
      let remainderToDistribute =
        targetTotal - exactShares.reduce((acc, item) => acc + item.floored, 0);
      for (const item of exactShares) {
        allocated[item.category] = item.floored;
      }
      const byRemainder = [...exactShares].sort((a, b) => b.remainder - a.remainder);
      for (let i = 0; i < byRemainder.length && remainderToDistribute > 0; i++) {
        allocated[byRemainder[i].category] += 1;
        remainderToDistribute -= 1;
      }
    } else {
      for (const category of CONTEXT_CATEGORY_ORDER) {
        allocated[category] = Math.round(Math.max(0, raw[category].tokens));
      }
    }
  } else if (targetTotal > 0 && rawTotal === 0) {
    // Provider reported usage tokens, but transcript had no inspectable bodies (e.g. only system overhead)
    allocated.system = targetTotal;
  }

  const finalTotal = CONTEXT_CATEGORY_ORDER.reduce((acc, key) => acc + allocated[key], 0);
  const composition: ContextCategoryBreakdown[] = CONTEXT_CATEGORY_ORDER.map((category) => {
    const tokens = allocated[category];
    return {
      category,
      label: CONTEXT_CATEGORY_LABELS[category],
      tokens,
      bytes: raw[category].bytes,
      ratio: finalTotal > 0 ? round4(tokens / finalTotal) : 0,
      windowRatio: safeWindow > 0 ? round4(tokens / safeWindow) : 0,
      itemCount: raw[category].itemCount,
    };
  });

  return {
    composition,
    totalTokens: finalTotal,
    source,
  };
}

/**
 * Fallback context window lookup for historical closed sessions when live Model metadata is absent.
 */
export function inferContextWindow(provider?: string | null, modelId?: string | null): number {
  const p = (provider ?? "").toLowerCase();
  const m = (modelId ?? "").toLowerCase();

  if (!m && !p) return 128_000;

  // 1M+ window models
  if (m.includes("1m") || m.includes("gemini-1.5") || m.includes("gemini-2") || m.includes("gemini-3")) {
    return 1_000_000;
  }
  if (m.includes("gpt-4.1")) {
    return 1_047_576;
  }
  if (m.includes("gpt-5")) {
    return 400_000;
  }
  if (m.includes("claude") || p === "anthropic") {
    return 200_000;
  }
  if (m.includes("o1") || m.includes("o3") || m.includes("o4")) {
    return 200_000;
  }
  if (m.includes("deepseek")) {
    return 128_000;
  }
  if (m.includes("gpt-4o") || m.includes("gpt-4-turbo") || m.includes("codex")) {
    return 128_000;
  }
  if (m.includes("qwen") || m.includes("kimi") || m.includes("moonshot") || m.includes("glm") || m.includes("minimax")) {
    return 128_000;
  }
  return 128_000;
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
