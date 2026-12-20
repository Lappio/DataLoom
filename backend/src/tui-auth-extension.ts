import fs from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionFactory,
  ModelRuntime,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { ThinkingLevelOption } from "./config.js";

export interface CuratedProviderInfo {
  id: string;
  name: string;
  description: string;
  placeholder: string;
}

/** Curated providers surfaced first in Settings -> Providers and /apikey wizard. */
export const CURATED_PROVIDERS: CuratedProviderInfo[] = [
  {
    id: "opencode-go",
    name: "OpenCode Go",
    description: "Multi-model gateway (Claude, MiniMax, Qwen, GLM) via OpenCode Go API key",
    placeholder: "sk-...",
  },
  {
    id: "deepseek",
    name: "DeepSeek (API)",
    description: "Official DeepSeek API models with high cost efficiency",
    placeholder: "sk-...",
  },
];

export interface SaveProviderConfigInput {
  providerId: string;
  apiKey?: string;
  modelId?: string;
  baseUrl?: string;
  apiProtocol?: string;
  contextWindow?: number;
  setAsDefault?: boolean;
  thinkingLevel?: ThinkingLevelOption;
}

/**
 * Persists a custom OpenAI-compatible provider definition into Pi's native models.json.
 */
export function upsertCustomModelInModelsJson(
  modelsJsonPath: string,
  input: {
    providerId: string;
    baseUrl: string;
    modelId: string;
    apiKey?: string;
    apiProtocol?: string;
    contextWindow?: number;
    reasoning?: boolean;
  },
): void {
  let doc: { providers: Record<string, any> } = { providers: {} };
  if (fs.existsSync(modelsJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(modelsJsonPath, "utf-8"));
      if (parsed && typeof parsed === "object") {
        doc = { providers: { ...(parsed.providers ?? {}) } };
      }
    } catch {
      doc = { providers: {} };
    }
  }

  const existingProvider = doc.providers[input.providerId] ?? {};
  const existingModels: Array<{ id: string; [k: string]: unknown }> = Array.isArray(
    existingProvider.models,
  )
    ? existingProvider.models
    : [];

  const api = input.apiProtocol || existingProvider.api || "openai-completions";
  const idx = existingModels.findIndex((m) => m.id === input.modelId);
  const existingModel = existingModels[idx];
  const previousWindow = existingModel?.contextWindow;
  const contextWindow = input.contextWindow
    ?? (typeof previousWindow === "number" ? previousWindow : 128_000);
  const previousMaxTokens = existingModel?.maxTokens;
  const modelEntry = {
    id: input.modelId,
    name: input.modelId,
    api,
    baseUrl: input.baseUrl,
    reasoning: Boolean(input.reasoning),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: Math.min(typeof previousMaxTokens === "number" ? previousMaxTokens : 8_192, contextWindow),
  };

  if (idx >= 0) {
    existingModels[idx] = { ...existingModels[idx], ...modelEntry };
  } else {
    existingModels.push(modelEntry);
  }

  doc.providers[input.providerId] = {
    ...existingProvider,
    baseUrl: input.baseUrl,
    api,
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    models: existingModels,
  };

  fs.mkdirSync(path.dirname(modelsJsonPath), { recursive: true });
  fs.writeFileSync(modelsJsonPath, JSON.stringify(doc, null, 2) + "\n", "utf-8");
}

/**
 * Saves credentials & default model strictly via Pi native files:
 * - Built-in providers -> auth.json (via modelRuntime.login) + settings.json (via settingsManager)
 * - Custom endpoints   -> models.json + modelRuntime.refresh() + settings.json
 */
export async function saveProviderCredentialNative(
  modelRuntime: ModelRuntime,
  settingsManager: SettingsManager,
  agentDir: string,
  input: SaveProviderConfigInput,
): Promise<Model<Api>> {
  const providerId = input.providerId.trim();
  const baseUrl = input.baseUrl?.trim();
  const apiKey = input.apiKey?.trim();

  if (baseUrl) {
    const modelId = input.modelId?.trim();
    if (!modelId) {
      throw new Error("A model ID is required when configuring a custom OpenAI-compatible Base URL.");
    }
    const modelsJsonPath = path.join(agentDir, "models.json");
    upsertCustomModelInModelsJson(modelsJsonPath, {
      providerId,
      baseUrl,
      modelId,
      apiKey,
      apiProtocol: input.apiProtocol,
      contextWindow: input.contextWindow ?? modelRuntime.getModel(providerId, modelId)?.contextWindow,
      reasoning: (input.thinkingLevel ?? "off") !== "off",
    });
    await modelRuntime.refresh();
    if (apiKey) {
      await modelRuntime.setRuntimeApiKey(providerId, apiKey);
    }
    const model = modelRuntime.getModel(providerId, modelId);
    if (!model) {
      throw new Error(`Failed to load custom model "${providerId}/${modelId}" from models.json.`);
    }
    if (input.setAsDefault !== false) {
      settingsManager.setDefaultModelAndProvider(providerId, model.id);
    }
    return model;
  }

  // Built-in Pi provider: persist API key into auth.json using Pi's native login()
  if (apiKey) {
    await modelRuntime.login(providerId, "api_key", {
      prompt: async () => apiKey,
      notify: () => {},
    });
  }

  const providerModels = modelRuntime.getModels(providerId);
  if (providerModels.length === 0) {
    throw new Error(
      `Provider "${providerId}" has no built-in models in Pi catalog. Pass a custom baseUrl to register it in models.json.`,
    );
  }

  let targetModel: Model<Api> | undefined;
  if (input.modelId?.trim()) {
    targetModel = modelRuntime.getModel(providerId, input.modelId.trim());
    if (!targetModel) {
      throw new Error(
        `Model "${input.modelId.trim()}" was not found under provider "${providerId}". Available examples: ${providerModels
          .slice(0, 5)
          .map((m) => m.id)
          .join(", ")}.`,
      );
    }
  } else {
    const available = await modelRuntime.getAvailable(providerId);
    targetModel = available[0] ?? providerModels[0];
  }

  if (input.setAsDefault !== false) {
    settingsManager.setDefaultModelAndProvider(providerId, targetModel.id);
  }

  return targetModel;
}

export function maskApiKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export interface ApiKeyExtensionOptions {
  modelRuntime: ModelRuntime;
  settingsManager: SettingsManager;
  agentDir: string;
  thinkingLevel: ThinkingLevelOption;
}

/**
 * Registers the in-TUI `/apikey` command backed purely by Pi's native auth.json,
 * settings.json, and models.json (no separate .env file duplication).
 */
export function createPiLabAuthExtension(options: ApiKeyExtensionOptions): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.registerCommand("apikey", {
      description: "Save an API key to Pi auth.json & activate model immediately (wizard or quick args)",
      handler: async (args, ctx) => {
        const trimmed = args.trim();
        let input: SaveProviderConfigInput | null = null;

        if (trimmed) {
          // Quick forms:
          //   /apikey <provider> <api_key>
          //   /apikey <provider> <model> <api_key>
          //   /apikey custom <base_url> <model> <api_key>
          const parts = trimmed.split(/\s+/);
          if (parts[0].toLowerCase() === "custom" && parts.length >= 4) {
            input = {
              providerId: "custom-openai",
              baseUrl: parts[1],
              modelId: parts[2],
              apiKey: parts.slice(3).join(" "),
              setAsDefault: true,
              thinkingLevel: options.thinkingLevel,
            };
          } else if (parts.length === 2) {
            input = {
              providerId: parts[0],
              apiKey: parts[1],
              setAsDefault: true,
              thinkingLevel: options.thinkingLevel,
            };
          } else if (parts.length >= 3) {
            input = {
              providerId: parts[0],
              modelId: parts[1],
              apiKey: parts.slice(2).join(" "),
              setAsDefault: true,
              thinkingLevel: options.thinkingLevel,
            };
          } else {
            ctx.ui.notify(
              "Usage: /apikey | /apikey opencode-go <key> | /apikey deepseek <key> | /apikey custom <baseUrl> <model> <key>",
              "warning",
            );
            return;
          }
        } else {
          // Interactive wizard
          const wizardChoices = [
            ...CURATED_PROVIDERS.map((p) => ({
              label: `${p.name} (${p.id})`,
              providerId: p.id,
              isCustom: false,
            })),
            { label: "OpenAI (openai)", providerId: "openai", isCustom: false },
            { label: "Google Gemini (google)", providerId: "google", isCustom: false },
            { label: "Anthropic (anthropic)", providerId: "anthropic", isCustom: false },
            { label: "OpenRouter (openrouter)", providerId: "openrouter", isCustom: false },
            { label: "Custom OpenAI-Compatible (models.json)", providerId: "custom-openai", isCustom: true },
          ];

          const selectedLabel = await ctx.ui.select(
            "Select Provider",
            wizardChoices.map((c) => c.label),
          );
          if (!selectedLabel) return;
          const chosen = wizardChoices.find((c) => c.label === selectedLabel) ?? wizardChoices[0];

          let baseUrl: string | undefined;
          let modelId: string | undefined;

          if (chosen.isCustom) {
            const urlInput = await ctx.ui.input(
              "OpenAI-compatible Base URL",
              "https://api.deepseek.com/v1",
            );
            if (!urlInput?.trim()) return;
            baseUrl = urlInput.trim();

            const mInput = await ctx.ui.input("Model ID", "deepseek-chat");
            if (!mInput?.trim()) return;
            modelId = mInput.trim();
          } else {
            const builtinModels = options.modelRuntime.getModels(chosen.providerId);
            const defaultModelId = builtinModels[0]?.id ?? "";
            const mInput = await ctx.ui.input(
              `Model ID for ${chosen.providerId} (default: ${defaultModelId})`,
              defaultModelId,
            );
            if (mInput === undefined) return;
            modelId = mInput.trim() || defaultModelId || undefined;
          }

          const keyInput = await ctx.ui.input(
            `Paste ${chosen.providerId} API Key (saved to auth.json)`,
            "sk-...",
          );
          if (!keyInput?.trim()) {
            ctx.ui.notify("Cancelled: empty API key.", "warning");
            return;
          }

          input = {
            providerId: chosen.providerId,
            apiKey: keyInput.trim(),
            modelId,
            baseUrl,
            setAsDefault: true,
            thinkingLevel: options.thinkingLevel,
          };
        }

        try {
          const model = await saveProviderCredentialNative(
            options.modelRuntime,
            options.settingsManager,
            options.agentDir,
            input,
          );
          await pi.setModel(model);
          ctx.ui.notify(
            `Saved ${input.apiKey ? maskApiKey(input.apiKey) : "config"} to Pi native store & activated ${model.provider}/${model.id}.`,
            "info",
          );
        } catch (err) {
          ctx.ui.notify(
            `Failed to configure provider: ${err instanceof Error ? err.message : String(err)}`,
            "error",
          );
        }
      },
    });
  };
}
