import type { Models } from "@earendil-works/pi-ai";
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
      windowRatio: contextWindow > 0 ? round4(tokens / contextWindow) : 0,
      itemCount: raw[category].itemCount,
    };
  });

  return {
    composition,
    totalTokens: finalTotal,
    source,
  };
}

export type ContextModelCatalog = Pick<Models, "getModel" | "getModels">;

export function catalogContextWindow(
  catalog: ContextModelCatalog | undefined,
  provider?: string,
  modelId?: string,
): number {
  if (!catalog || !modelId) return 0;
  if (provider) return catalog.getModel(provider, modelId)?.contextWindow ?? 0;

  // Some archived metrics only stored a model ID. Providers may expose different limits.
  const windows = new Set(catalog.getModels().filter((m) => m.id === modelId).map((m) => m.contextWindow));
  return windows.size === 1 ? (windows.values().next().value ?? 0) : 0;
}

export function historicalContextWindow(
  catalog: ContextModelCatalog | undefined,
  provider?: string,
  modelId?: string,
  recordedWindow?: number,
): number {
  // Older Context Insights used 128k for DeepSeek whenever model metadata was missing.
  if (!recordedWindow || (recordedWindow === 128_000 && provider === "opencode-go" &&
      (modelId === "deepseek-v4.1-flash" || modelId === "deepseek-v4-pro"))) {
    return catalogContextWindow(catalog, provider, modelId) || recordedWindow || 0;
  }
  return recordedWindow;
}

export function contextOccupancyPercent(tokens: number | null, contextWindow: number): number | null {
  return tokens !== null && contextWindow > 0 ? round2((tokens / contextWindow) * 100) : null;
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
