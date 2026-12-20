import fs from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { isolatedResources } from "./resources.js";
import type { PiLabConfig } from "../config.js";

export type ModelResolutionSource = "explicit" | "settings" | "available" | "none";

export interface ResolvedModelResult {
  modelRuntime: ModelRuntime;
  model: Model<Api> | undefined;
  hasConfiguredAuth: boolean;
  resolutionSource: ModelResolutionSource;
}

export async function createNativeModelRuntime(agentDir: string): Promise<ModelRuntime> {
  fs.mkdirSync(agentDir, { recursive: true });
  return ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"),
    modelsStorePath: path.join(agentDir, "models-store.json"),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
}

/**
 * Explicit overrides and read-only provider previews. Normal sessions let Pi select/restore.
 *   1. Explicit override (CLI --provider/--model, frontend params, or explicit env vars)
 *   2. Pi native settings.json defaultProvider + defaultModel (only if that provider has valid auth)
 *   3. Auto-discovery via modelRuntime.getAvailable() (auth.json + env vars + models.json)
 *   4. None -> returns model: undefined, hasConfiguredAuth: false (never falls back to an unauthenticated fake default)
 */
export async function resolveModelAndRuntime(
  config: PiLabConfig,
  agentDir: string,
  settingsManager?: SettingsManager,
): Promise<ResolvedModelResult> {
  const modelRuntime = await createNativeModelRuntime(agentDir);

  // Level 1: Explicit override (CLI flags, frontend request params, or explicit env vars)
  if (config.baseUrl) {
    const providerId = config.provider || "custom-openai";
    const modelId = config.model;
    if (!modelId) {
      throw new Error("PILAB_BASE_URL is set but no model ID was specified (set PILAB_MODEL or --model).");
    }
    const configuredModel = modelRuntime.getModel(providerId, modelId);
    modelRuntime.registerProvider(providerId, {
      name: providerId,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey ?? "EMPTY",
      api: config.apiProtocol as Api,
      models: [
        {
          id: modelId,
          name: modelId,
          api: config.apiProtocol as Api,
          baseUrl: config.baseUrl,
          reasoning: config.thinkingLevel !== "off",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: configuredModel?.contextWindow ?? 128_000,
          maxTokens: configuredModel?.maxTokens ?? 8_192,
        },
      ],
    });
    if (config.apiKey) {
      await modelRuntime.setRuntimeApiKey(providerId, config.apiKey);
    }
    const customModel = modelRuntime.getModel(providerId, modelId);
    return {
      modelRuntime,
      model: customModel,
      hasConfiguredAuth: Boolean(customModel),
      resolutionSource: customModel ? "explicit" : "none",
    };
  }

  if (config.provider) {
    if (config.apiKey) {
      await modelRuntime.setRuntimeApiKey(config.provider, config.apiKey);
    }
    const availableForProvider = await modelRuntime.getAvailable(config.provider);
    const providerHasAuth =
      Boolean(config.apiKey) || availableForProvider.length > 0 || modelRuntime.hasConfiguredAuth(config.provider);

    if (config.model) {
      const explicitModel = modelRuntime.getModel(config.provider, config.model);
      if (explicitModel) {
        return {
          modelRuntime,
          model: explicitModel,
          hasConfiguredAuth: providerHasAuth,
          resolutionSource: "explicit",
        };
      }
      throw new Error(
        `Explicit model "${config.provider}/${config.model}" was not found in Pi catalog or models.json.`,
      );
    }

    const picked =
      availableForProvider[0] ?? (providerHasAuth ? modelRuntime.getModels(config.provider)[0] : undefined);
    if (picked) {
      return {
        modelRuntime,
        model: picked,
        hasConfiguredAuth: providerHasAuth,
        resolutionSource: "explicit",
      };
    }
  } else if (config.model) {
    const allAvailable = await modelRuntime.getAvailable();
    const matched = allAvailable.find((m) => m.id === config.model);
    if (matched) {
      return {
        modelRuntime,
        model: matched,
        hasConfiguredAuth: true,
        resolutionSource: "explicit",
      };
    }
  }

  if (config.model || config.provider) throw new Error("Explicit provider/model is unavailable.");

  // Preview the same default the SDK would choose for a new session. There is
  // no public standalone findInitialModel in this SDK release.
  const cwd = config.workspaceRoot;
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    modelRuntime,
    resourceLoaderOptions: isolatedResources,
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    noTools: "all",
  });
  try {
    const model = session.model?.provider === "unknown" ? undefined : session.model;
    return {
      modelRuntime,
      model,
      hasConfiguredAuth: !!model && modelRuntime.hasConfiguredAuth(model.provider),
      resolutionSource: !model
        ? "none"
        : model.provider === services.settingsManager.getDefaultProvider() &&
            model.id === services.settingsManager.getDefaultModel()
          ? "settings"
          : "available",
    };
  } finally {
    session.dispose();
  }
}
