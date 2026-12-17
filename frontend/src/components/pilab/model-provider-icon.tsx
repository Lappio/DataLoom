"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

export type ModelBrand =
  | "qwen"
  | "deepseek"
  | "openai"
  | "anthropic"
  | "google"
  | "kimi"
  | "zhipu"
  | "minimax"
  | "xai"
  | "meta"
  | "mistral"
  | "doubao"
  | "cohere"
  | "groq"
  | "perplexity"
  | "openrouter"
  | "ollama"
  | "default";

const OPENAI_O_SERIES_RE = /(^|[/:_.\-\s])o[134]($|[/:_.\-\s]|mini|pro|preview)/;

function matchModelFamily(text: string): ModelBrand | null {
  if (!text) return null;

  // Check explicit model families first so aggregator gateways (OpenRouter,
  // OpenCode Go, SiliconFlow, Together, custom-openai) show the true model icon.
  if (
    text.includes("qwen") ||
    text.includes("qwq") ||
    text.includes("qvq") ||
    text.includes("tongyi")
  ) {
    return "qwen";
  }
  if (text.includes("deepseek")) {
    return "deepseek";
  }
  if (text.includes("claude") || text.includes("anthropic")) {
    return "anthropic";
  }
  if (text.includes("gemini") || text.includes("gemma") || text.includes("palm")) {
    return "google";
  }
  if (text.includes("kimi") || text.includes("moonshot")) {
    return "kimi";
  }
  if (
    text.includes("chatglm") ||
    text.includes("glm") ||
    text.includes("zhipu") ||
    text.includes("bigmodel")
  ) {
    return "zhipu";
  }
  if (text.includes("minimax") || text.includes("abab")) {
    return "minimax";
  }
  if (
    text.includes("grok") ||
    text.includes("x-ai") ||
    /(^|[/:_.\-\s])xai($|[/:_.\-\s])/.test(text)
  ) {
    return "xai";
  }
  if (text.includes("llama") || text.includes("meta-llama")) {
    return "meta";
  }
  if (
    text.includes("mistral") ||
    text.includes("mixtral") ||
    text.includes("codestral") ||
    text.includes("pixtral") ||
    text.includes("ministral") ||
    text.includes("devstral")
  ) {
    return "mistral";
  }
  if (
    text.includes("doubao") ||
    text.includes("bytedance") ||
    text.includes("skylark") ||
    /(^|[/:_.\-\s])seed($|[-_.\d])/.test(text)
  ) {
    return "doubao";
  }
  if (
    text.includes("cohere") ||
    text.includes("command-") ||
    text.includes("command_") ||
    text.includes("command-r")
  ) {
    return "cohere";
  }
  if (text.includes("sonar") || text.includes("perplexity")) {
    return "perplexity";
  }
  if (
    text.includes("gpt") ||
    text.includes("chatgpt") ||
    text.includes("codex") ||
    text.includes("openai") ||
    text.includes("davinci") ||
    OPENAI_O_SERIES_RE.test(text)
  ) {
    return "openai";
  }

  return null;
}

function matchProviderBrand(text: string): ModelBrand | null {
  if (!text) return null;

  if (
    text.includes("qwen") ||
    text.includes("dashscope") ||
    text.includes("alibaba") ||
    text.includes("aliyun") ||
    text.includes("bailian") ||
    text.includes("tongyi")
  ) {
    return "qwen";
  }
  if (text.includes("deepseek")) return "deepseek";
  if (text.includes("anthropic") || text.includes("claude")) return "anthropic";
  if (text.includes("google") || text.includes("gemini") || text.includes("vertex")) {
    return "google";
  }
  const isOpenAiCompatibleGateway =
    text.includes("compat") ||
    text.includes("custom") ||
    text.includes("proxy") ||
    text.includes("gateway");

  if (
    !isOpenAiCompatibleGateway &&
    (text.includes("openai") ||
      text.includes("codex") ||
      text.includes("chatgpt") ||
      text.includes("azure"))
  ) {
    return "openai";
  }
  if (text.includes("moonshot") || text.includes("kimi")) return "kimi";
  if (text.includes("zhipu") || text.includes("bigmodel") || text.includes("glm")) {
    return "zhipu";
  }
  if (text.includes("minimax")) return "minimax";
  if (text.includes("xai") || text.includes("x-ai") || text.includes("grok")) return "xai";
  if (text.includes("meta") || text.includes("llama")) return "meta";
  if (text.includes("mistral")) return "mistral";
  if (
    text.includes("doubao") ||
    text.includes("bytedance") ||
    text.includes("volcengine") ||
    text.includes("ark") ||
    text.includes("seed")
  ) {
    return "doubao";
  }
  if (text.includes("cohere")) return "cohere";
  if (text.includes("groq")) return "groq";
  if (text.includes("perplexity")) return "perplexity";
  if (
    text.includes("ollama") ||
    text.includes("lmstudio") ||
    text.includes("vllm") ||
    text.includes("local")
  ) {
    return "ollama";
  }
  if (text.includes("openrouter")) return "openrouter";

  return null;
}

export function resolveModelBrand(
  providerId?: string | null,
  modelId?: string | null
): ModelBrand {
  const normModel = (modelId ?? "").trim().toLowerCase();
  const normProvider = (providerId ?? "").trim().toLowerCase();

  return (
    matchModelFamily(normModel) ??
    matchProviderBrand(normProvider) ??
    "default"
  );
}

export interface ModelProviderIconProps {
  providerId?: string | null;
  modelId?: string | null;
  className?: string;
}

export function ModelProviderIcon({
  providerId,
  modelId,
  className,
}: ModelProviderIconProps) {
  const uid = useId();
  const brand = resolveModelBrand(providerId, modelId);
  const svgClass = cn("size-4 shrink-0", className);

  switch (brand) {
    case "qwen":
      // Qwen geometric 6-petal Möbius star mark (#615CED)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="qwen"
          className={svgClass}
        >
          <g fill="#615CED">
            <path d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z" />
            <path
              d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z"
              transform="rotate(60 12 12)"
            />
            <path
              d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z"
              transform="rotate(120 12 12)"
            />
            <path
              d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z"
              transform="rotate(180 12 12)"
            />
            <path
              d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z"
              transform="rotate(240 12 12)"
            />
            <path
              d="M12 2.2L15.1 4.1L14.3 9.2L11.2 7.4L12 2.2Z"
              transform="rotate(300 12 12)"
            />
          </g>
          <path
            d="M12 7.2L16.16 9.6V14.4L12 16.8L7.84 14.4V9.6L12 7.2Z"
            stroke="#615CED"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="2.1" fill="#615CED" />
        </svg>
      );

    case "deepseek":
      // DeepSeek whale mark (#4D6BFE)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="deepseek"
          className={svgClass}
        >
          <path
            d="M21.3 10.8c-.4-2.9-2.9-5.3-6.5-5.3-2.5 0-4.7 1.1-6.1 2.8-.9 1.1-1.8 1.5-2.7 1.3-.9-.2-1.2-1.1-.8-2.1.3-.7-.1-1.3-.8-1.1-1.5.5-2.4 2.1-2.1 3.7.2 1.1.9 1.9 1.8 2.4-.9.4-1.5 1.1-1.7 1.9-.2.7.4 1.2 1.1 1 1.2-.3 2.2-.2 3.1.5 1.5 1.3 3.6 2.1 6.1 2.1 4.6 0 8.2-2.7 8.6-6.2.1-.4 0-.7 0-1Z"
            fill="#4D6BFE"
          />
          <circle cx="15.8" cy="10.4" r="1.15" fill="white" />
          <path
            d="M13.2 13.8c1.1.7 2.6.8 4 .1"
            stroke="white"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <path
            d="M11.6 15.2c-.8 1.1-1.2 2.2-.9 3 .2.5.9.6 1.4.2 1-.7 1.8-1.6 2.2-2.7"
            fill="#4D6BFE"
          />
        </svg>
      );

    case "openai":
      // OpenAI hexagonal blossom knot mark (#10A37F)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="openai"
          className={svgClass}
        >
          <path
            d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.08Zm-9.02 12.61a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.13-1.64ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.38 2.02-1.17a.08.08 0 0 1 .07 0l4.83 2.79a4.5 4.5 0 0 1-.68 8.11V12.44a.79.79 0 0 0-.4-.68Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.8.8 0 0 0-.39.68v6.72Zm1.1-2.36 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"
            fill="#10A37F"
          />
        </svg>
      );

    case "anthropic":
      // Claude warm terracotta starburst/spark mark (#D97757)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="anthropic"
          className={svgClass}
        >
          <path
            d="M12 2.2v6.1M12 15.7v6.1M2.2 12h6.1M15.7 12h6.1M4.7 4.7l4.4 4.4M14.9 14.9l4.4 4.4M19.3 4.7l-4.4 4.4M9.1 14.9l-4.4 4.4M7.2 3.4l2.9 5.4M13.9 15.2l2.9 5.4M3.4 16.8l5.4-2.9M15.2 10.1l5.4-2.9"
            stroke="#D97757"
            strokeWidth="2.05"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.1" fill="#D97757" />
        </svg>
      );

    case "google": {
      // Gemini 4-point gradient star mark (#4285F4 -> #8B5CF6)
      const gradId = `${uid}-gemini`;
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="google"
          className={svgClass}
        >
          <defs>
            <linearGradient
              id={gradId}
              x1="3"
              y1="3"
              x2="21"
              y2="21"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="55%" stopColor="#6366F1" />
              <stop offset="100%" stopColor="#8B5CF6" />
            </linearGradient>
          </defs>
          <path
            d="M12 1.8C12 7.45 16.55 12 22.2 12C16.55 12 12 16.55 12 22.2C12 16.55 7.45 12 1.8 12C7.45 12 12 7.45 12 1.8Z"
            fill={`url(#${gradId})`}
          />
        </svg>
      );
    }

    case "kimi":
      // Moonshot / Kimi crisp K with lunar dot accent
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="kimi"
          className={svgClass}
        >
          <path
            d="M6.2 4.5v15M6.2 12.6L15.4 4.5M10.4 10.6L17.6 19.5"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="18.2" cy="6.2" r="2.2" fill="#3B82F6" />
        </svg>
      );

    case "zhipu":
      // Zhipu / GLM geometric Z indigo-blue mark (#3B5BFF)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="zhipu"
          className={svgClass}
        >
          <path
            d="M4.5 5.5h15l-9.2 13h9.2"
            stroke="#3B5BFF"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M4.5 18.5h3.2"
            stroke="#60A5FA"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "minimax": {
      // MiniMax coral-pink acoustic wave / prism mark
      const gradId = `${uid}-minimax`;
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="minimax"
          className={svgClass}
        >
          <defs>
            <linearGradient
              id={gradId}
              x1="2"
              y1="4"
              x2="22"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FF5A79" />
              <stop offset="100%" stopColor="#E11D48" />
            </linearGradient>
          </defs>
          <rect x="2.8" y="9" width="2.7" height="6" rx="1.35" fill={`url(#${gradId})`} />
          <rect x="7.4" y="5" width="2.7" height="14" rx="1.35" fill={`url(#${gradId})`} />
          <rect x="12" y="7.5" width="2.7" height="9" rx="1.35" fill={`url(#${gradId})`} />
          <rect x="16.6" y="4" width="2.7" height="16" rx="1.35" fill={`url(#${gradId})`} />
        </svg>
      );
    }

    case "xai":
      // xAI sharp diagonal slash / X mark
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="xai"
          className={svgClass}
        >
          <path
            d="M4 19.5L15.2 4.5h3.6L7.6 19.5H4Z"
            fill="currentColor"
          />
          <path
            d="M15.8 11.4L19.8 19.5h-3.4l-2.6-5.4 2-2.7Z"
            fill="currentColor"
          />
          <path
            d="M4.2 4.5h3.5l3.2 4.9-1.9 2.6L4.2 4.5Z"
            fill="currentColor"
            opacity="0.78"
          />
        </svg>
      );

    case "meta":
      // Meta infinity loop mark (#0668E1)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="meta"
          className={svgClass}
        >
          <path
            d="M6.8 7.5c-2.6 0-4.3 2.5-4.3 5.2 0 2.4 1.3 4.1 3.3 4.1 1.9 0 3.3-1.4 5.2-4.6l1-1.7c1.9-3.2 3.3-4.6 5.2-4.6 2 0 3.3 1.7 3.3 4.1 0 2.7-1.7 5.2-4.3 5.2-1.8 0-3.1-1.2-4.6-3.7"
            stroke="#0668E1"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12.4 12.5c-1.5-2.5-2.8-5-5.6-5"
            stroke="#0668E1"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      );

    case "mistral":
      // Mistral iconic pixel M in orange-gold spectrum
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="mistral"
          className={svgClass}
        >
          <rect x="3" y="4" width="3.6" height="3.2" fill="#FFD800" />
          <rect x="17.4" y="4" width="3.6" height="3.2" fill="#FFD800" />
          <rect x="3" y="7.2" width="7.2" height="3.2" fill="#FFAF00" />
          <rect x="13.8" y="7.2" width="7.2" height="3.2" fill="#FFAF00" />
          <rect x="3" y="10.4" width="18" height="3.2" fill="#FF8205" />
          <rect x="3" y="13.6" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="10.2" y="13.6" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="17.4" y="13.6" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="3" y="16.8" width="5.4" height="3.2" fill="#E10500" />
          <rect x="15.6" y="16.8" width="5.4" height="3.2" fill="#E10500" />
        </svg>
      );

    case "doubao": {
      // Doubao / Volcengine blue-cyan geometric prism mark
      const gradId = `${uid}-doubao`;
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="doubao"
          className={svgClass}
        >
          <defs>
            <linearGradient
              id={gradId}
              x1="3"
              y1="4"
              x2="21"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#06B6D4" />
              <stop offset="100%" stopColor="#2563EB" />
            </linearGradient>
          </defs>
          <path
            d="M12 3L3.5 18.5h5.2L12 12.2l3.3 6.3h5.2L12 3Z"
            fill={`url(#${gradId})`}
          />
          <circle cx="12" cy="18.2" r="2.1" fill="#38BDF8" />
        </svg>
      );
    }

    case "cohere":
      // Cohere organic pebble/node mark
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="cohere"
          className={svgClass}
        >
          <path
            d="M8.5 5.2c3.5 0 6.8 1.2 6.8 4.1 0 2.5-2.6 3.7-5.9 4.2-2.9.4-5.9-.5-5.9-3.7 0-2.8 2.1-4.6 5-4.6Z"
            fill="#39594D"
          />
          <circle cx="17.2" cy="15.4" r="3.4" fill="#D18EE2" />
          <path
            d="M6.4 15.2c1.8 0 3.3 1.2 3.3 2.8 0 1.5-1.3 2.5-3.1 2.5-1.9 0-3.2-1.1-3.2-2.6 0-1.6 1.2-2.7 3-2.7Z"
            fill="#FF7759"
          />
        </svg>
      );

    case "groq":
      // Groq orange geometric G / bolt mark (#F55036)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="groq"
          className={svgClass}
        >
          <path
            d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"
            stroke="#F55036"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M12.5 12h7v6.2"
            stroke="#F55036"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "perplexity":
      // Perplexity geometric prism mark (#20B8CD)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="perplexity"
          className={svgClass}
        >
          <path
            d="M12 2.5v19M5.5 6.5L12 12l6.5-5.5M5.5 17.5L12 12l6.5 5.5M5.5 6.5v11M18.5 6.5v11"
            stroke="#20B8CD"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "openrouter":
      // OpenRouter routing arrows mark (#6366F1)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="openrouter"
          className={svgClass}
        >
          <path
            d="M3.5 12h5.2c1.6 0 2.6-.9 3.6-2.4l1.1-1.7c.9-1.4 2-2.1 3.6-2.1h3.2"
            stroke="#6366F1"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M8.7 12c1.6 0 2.6.9 3.6 2.4l1.1 1.7c.9 1.4 2 2.1 3.6 2.1h3.2"
            stroke="#6366F1"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M17.8 3.6L20.5 5.8L17.8 8M17.8 16L20.5 18.2L17.8 20.4"
            stroke="#6366F1"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "ollama":
      // Ollama minimalist llama silhouette mark
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="ollama"
          className={svgClass}
        >
          <path
            d="M8.2 9.2V4.5c0-1 .7-1.6 1.5-1.6s1.5.7 1.5 1.7v3.3h1.6V4.6c0-1 .7-1.7 1.5-1.7s1.5.6 1.5 1.6v4.7c1.6.9 2.7 2.6 2.7 4.6 0 3.2-2.6 5.8-6.5 5.8s-6.5-2.6-6.5-5.8c0-2 1.1-3.7 2.7-4.6Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <circle cx="9.8" cy="13.2" r="1" fill="currentColor" />
          <circle cx="14.2" cy="13.2" r="1" fill="currentColor" />
          <path
            d="M10.7 15.8c.4.5 2.2.5 2.6 0"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );

    default:
      // Neutral CPU / model chip fallback (never generic Sparkles)
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          data-brand="default"
          className={cn("size-4 shrink-0 text-muted-foreground", className)}
        >
          <rect
            x="6"
            y="6"
            width="12"
            height="12"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.9"
          />
          <rect
            x="9.5"
            y="9.5"
            width="5"
            height="5"
            rx="1"
            fill="currentColor"
            opacity="0.85"
          />
          <path
            d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}
