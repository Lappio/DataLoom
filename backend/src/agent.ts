import fs from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type AgentSessionEvent,
  type AgentSessionRuntime,
  createAgentSession,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  DefaultResourceLoader,
  loadSkillsFromDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type Skill,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, type PiLabConfig, validateSessionId } from "./config.js";
import { type RunMetricsSnapshot, SessionMetricsTracker } from "./metrics.js";
import { PythonRuntimeClient } from "./runtime-client.js";
import { buildCustomTools } from "./tools/index.js";
import type { ArtifactRecord } from "./tools/register_artifact.js";
import type { PlanDocument } from "./tools/update_plan.js";
import { createPiLabAuthExtension } from "./tui-auth-extension.js";

export type PiLabStreamEvent =
  | { type: "session_ready"; sessionId: string; activeTools: string[]; activeSkills: string[]; mode: string }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_end"; toolCallId: string; toolName: string; isError: boolean; text: string; details?: unknown }
  | { type: "plan_update"; plan: PlanDocument }
  | { type: "artifact_registered"; artifact: ArtifactRecord; artifacts: ArtifactRecord[] }
  | { type: "metrics"; metrics: RunMetricsSnapshot }
  | { type: "done"; finalText: string; metrics: RunMetricsSnapshot }
  | { type: "error"; message: string };

export interface CreateDataScienceSessionOptions {
  sessionId: string;
  /** Optional decoupled workspace directory (file I/O + Python cwd). Falls back to workspaceRoot/<sessionId>. */
  workspaceDir?: string;
  /** Optional directory for run_metrics.json and trajectory.jsonl. Defaults to sessionWorkspace. */
  metricsDir?: string;
  configOverrides?: Partial<PiLabConfig>;
  inMemorySession?: boolean;
  onEvent?: (event: PiLabStreamEvent) => void;
}

export interface DataScienceAgentHandle {
  sessionId: string;
  sessionWorkspace: string;
  metricsDir: string;
  config: PiLabConfig;
  activeTools: string[];
  activeSkills: string[];
  hasConfiguredAuth: boolean;
  resolvedModel: { provider: string; model: string } | null;
  resolutionSource: ModelResolutionSource;
  session: AgentSession;
  metricsTracker: SessionMetricsTracker;
  runtimeClient: PythonRuntimeClient;
  runPrompt: (prompt: string) => Promise<{ finalText: string; metrics: RunMetricsSnapshot }>;
  dispose: () => Promise<void>;
}

export type ModelResolutionSource = "explicit" | "settings" | "available" | "none";

export interface ResolvedModelResult {
  modelRuntime: ModelRuntime;
  model: Model<Api> | undefined;
  hasConfiguredAuth: boolean;
  resolutionSource: ModelResolutionSource;
}

export const FULL_MODE_SYSTEM_APPEND = `
You are PiLab, an autonomous Data Science Agent running inside an isolated session workspace.
All file paths you read, write, or inspect are relative to your current working directory (the session workspace).

Recommended End-to-End Workflow:
1. Call update_plan immediately with concrete stages (EDA, Preprocessing, Modeling, Evaluation, Reporting).
2. Read the relevant domain skills (eda, modeling, evaluation, reporting) and follow their standards strictly.
3. Inspect datasets with inspect_dataset before writing Python code; perform stateful analysis in execute_python.
4. Enforce anti-leakage discipline (split before fitting any preprocessor, use sklearn Pipeline, fix random_state=42) and append every modeling iteration to experiment_log.jsonl.
5. Register all key charts, trained models, and the final Markdown report (reports/analysis_report.md) via register_artifact.
6. Update plan.md as each stage finishes, and conclude with a concise, data-backed summary.
`.trim();

export interface ResolvedSessionPaths {
  sessionWorkspace: string;
  metricsDir: string;
  agentDir: string;
  sessionHistoryDir: string;
  isCustomWorkspace: boolean;
}

/**
 * Decouples sessionId (kernel memory, conversation history, metrics ID) from workspaceDir (file I/O & Python cwd).
 * Global Pi native auth.json, settings.json, models.json live in ~/.pilab/agent so the repo stays clean.
 */
export function resolveSessionPaths(
  config: PiLabConfig,
  sessionId: string,
  options: {
    workspaceDir?: string;
    metricsDir?: string;
    archiveMetricsInHome?: boolean;
  } = {},
): ResolvedSessionPaths {
  const agentDir = path.join(config.pilabHomeDir, "agent");
  const sessionHistoryDir = path.join(agentDir, "sessions", sessionId);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(sessionHistoryDir, { recursive: true });

  const isCustomWorkspace = Boolean(options.workspaceDir && options.workspaceDir.trim());
  let sessionWorkspace: string;
  if (isCustomWorkspace) {
    sessionWorkspace = path.resolve(options.workspaceDir!);
    fs.mkdirSync(sessionWorkspace, { recursive: true });
  } else {
    sessionWorkspace = path.join(config.workspaceRoot, sessionId);
    fs.mkdirSync(sessionWorkspace, { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "figures"), { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "models"), { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "reports"), { recursive: true });
  }

  let metricsDir: string;
  if (options.metricsDir && options.metricsDir.trim()) {
    metricsDir = path.resolve(options.metricsDir);
  } else if (options.archiveMetricsInHome && isCustomWorkspace) {
    metricsDir = path.join(config.pilabHomeDir, "metrics", sessionId);
  } else {
    metricsDir = sessionWorkspace;
  }
  fs.mkdirSync(metricsDir, { recursive: true });

  return {
    sessionWorkspace,
    metricsDir,
    agentDir,
    sessionHistoryDir,
    isCustomWorkspace,
  };
}

export function discoverSkills(config: PiLabConfig): Skill[] {
  if (!config.enableSkills) return [];

  const collected: Skill[] = [];
  const seenNames = new Set<string>();

  const scanDir = (dir: string, source: string) => {
    if (!fs.existsSync(dir)) return;
    const { skills } = loadSkillsFromDir({ dir, source });
    for (const skill of skills) {
      const key = skill.name.toLowerCase();
      if (!seenNames.has(key)) {
        seenNames.add(key);
        collected.push(skill);
      }
    }
  };

  // 1. Built-in PiLab data science skills (backend/src/skills/)
  scanDir(config.skillsDir, "pilab");
  // 2. Optional user-installed skills in ~/.pilab/skills/
  scanDir(path.join(config.pilabHomeDir, "skills"), "pilab-user");

  if (config.enabledSkills.length === 0) {
    return collected;
  }

  const whitelist = new Set(config.enabledSkills.map((s) => s.trim().toLowerCase()));
  return collected.filter((skill) => whitelist.has(skill.name.toLowerCase()));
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
 * Unified 4-level model resolution chain shared across TUI, Web, and CLI:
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
          contextWindow: 128_000,
          maxTokens: 8_192,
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
      Boolean(config.apiKey) ||
      availableForProvider.length > 0 ||
      modelRuntime.hasConfiguredAuth(config.provider);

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

    const picked = availableForProvider[0] ?? (providerHasAuth ? modelRuntime.getModels(config.provider)[0] : undefined);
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

  // Level 2: Pi native settings.json defaultProvider + defaultModel (must have valid auth)
  const savedProvider = settingsManager?.getDefaultProvider();
  const savedModelId = settingsManager?.getDefaultModel();
  if (savedProvider && savedModelId) {
    const savedAvailable = await modelRuntime.getAvailable(savedProvider);
    const hasAuth = savedAvailable.length > 0 || modelRuntime.hasConfiguredAuth(savedProvider);
    if (hasAuth) {
      const savedModel =
        savedAvailable.find((m) => m.id === savedModelId) ??
        modelRuntime.getModel(savedProvider, savedModelId);
      if (savedModel) {
        return {
          modelRuntime,
          model: savedModel,
          hasConfiguredAuth: true,
          resolutionSource: "settings",
        };
      }
    }
  }

  // Level 3: Auto-discover any authenticated model from auth.json + env vars + models.json
  const availableModels = await modelRuntime.getAvailable();
  if (availableModels.length > 0) {
    const preferred =
      (savedProvider ? availableModels.find((m) => m.provider === savedProvider) : undefined) ??
      availableModels[0];
    return {
      modelRuntime,
      model: preferred,
      hasConfiguredAuth: true,
      resolutionSource: "available",
    };
  }

  // Level 4: No authenticated provider available — do not fabricate a broken default
  return {
    modelRuntime,
    model: undefined,
    hasConfiguredAuth: false,
    resolutionSource: "none",
  };
}

export async function createDataScienceSession(
  options: CreateDataScienceSessionOptions,
): Promise<DataScienceAgentHandle> {
  const sessionId = validateSessionId(options.sessionId);
  const config = loadConfig(options.configOverrides);

  const { sessionWorkspace, metricsDir, agentDir, sessionHistoryDir, isCustomWorkspace } =
    resolveSessionPaths(config, sessionId, {
      workspaceDir: options.workspaceDir,
      metricsDir: options.metricsDir,
    });

  const runtimeClient = new PythonRuntimeClient(config.runtimeUrl, {
    workspaceRoot: config.workspaceRoot,
  });
  const emit = (ev: PiLabStreamEvent) => options.onEvent?.(ev);

  const customTools = buildCustomTools({
    sessionId,
    sessionWorkspace,
    runtimeClient,
    enableCustomTools: config.enableCustomTools,
    enabledTools: config.enabledTools,
    onPlanUpdate: (plan) => emit({ type: "plan_update", plan }),
    onArtifactRegistered: (artifact, artifacts) =>
      emit({ type: "artifact_registered", artifact, artifacts }),
  });

  const skills = discoverSkills(config);
  const builtinTools = ["read", "write", "edit", "bash"];
  const activeToolNames = [...builtinTools, ...customTools.map((t) => t.name)];
  const activeSkillNames = skills.map((s) => s.name);

  const systemAppends: string[] = [];
  if (config.enableCustomTools || config.enableSkills) {
    systemAppends.push(FULL_MODE_SYSTEM_APPEND);
    systemAppends.push(
      `PiLab Environment Info:\n` +
        `- Global config & user skills directory: "${config.pilabHomeDir}" (NOT ~/.pi or .pi).\n` +
        `- Built-in data science skills directory: "${config.skillsDir}".\n` +
        `- Active tools (${activeToolNames.length}): ${activeToolNames.join(", ")}.\n` +
        `- Loaded skills (${activeSkillNames.length}): ${activeSkillNames.join(", ") || "none"}.`,
    );
  }
  if (isCustomWorkspace) {
    systemAppends.push(
      `Your active working directory is "${sessionWorkspace}". You can directly read, inspect, and analyze files in this directory using relative paths.`,
    );
  }

  // Use Pi native SettingsManager backed by ~/.pilab/agent/settings.json
  const settingsManager = SettingsManager.create(sessionWorkspace, agentDir);
  const resourceLoader = new DefaultResourceLoader({
    cwd: sessionWorkspace,
    agentDir,
    settingsManager,
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    noSkills: true,
    skillsOverride: () => ({
      skills,
      diagnostics: [],
    }),
    appendSystemPrompt: systemAppends,
  });
  await resourceLoader.reload();

  const { modelRuntime, model, hasConfiguredAuth, resolutionSource } =
    await resolveModelAndRuntime(config, agentDir, settingsManager);

  const sessionManager = options.inMemorySession
    ? SessionManager.inMemory(sessionWorkspace)
    : SessionManager.create(sessionWorkspace, sessionHistoryDir);

  const { session } = await createAgentSession({
    cwd: sessionWorkspace,
    agentDir,
    modelRuntime,
    model,
    thinkingLevel: config.thinkingLevel,
    tools: activeToolNames,
    customTools,
    resourceLoader,
    sessionManager,
    settingsManager,
  });

  const metricsTracker = new SessionMetricsTracker({
    sessionId,
    sessionWorkspace: metricsDir,
    enableCustomTools: config.enableCustomTools,
    enableSkills: config.enableSkills,
    activeTools: activeToolNames,
    activeSkills: activeSkillNames,
  });

  const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    metricsTracker.handleEvent(event);

    if (event.type === "message_update") {
      const sub = event.assistantMessageEvent;
      if (sub.type === "text_delta") {
        emit({ type: "text_delta", delta: sub.delta });
      } else if (sub.type === "thinking_delta") {
        emit({ type: "thinking_delta", delta: sub.delta });
      }
    } else if (event.type === "tool_execution_start") {
      emit({
        type: "tool_start",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      });
    } else if (event.type === "tool_execution_end") {
      const contentArr = (event.result?.content ?? []) as Array<{ type?: string; text?: string }>;
      const text = contentArr
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("\n");
      emit({
        type: "tool_end",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: Boolean(event.isError),
        text,
        details: event.result?.details,
      });
    }
  });

  const modeLabel =
    config.enableCustomTools && config.enableSkills
      ? "full"
      : !config.enableCustomTools && !config.enableSkills
        ? "bare"
        : "custom";

  emit({
    type: "session_ready",
    sessionId,
    activeTools: activeToolNames,
    activeSkills: activeSkillNames,
    mode: modeLabel,
  });

  return {
    sessionId,
    sessionWorkspace,
    metricsDir,
    config,
    activeTools: activeToolNames,
    activeSkills: activeSkillNames,
    hasConfiguredAuth,
    resolvedModel: model ? { provider: model.provider, model: model.id } : null,
    resolutionSource,
    session,
    metricsTracker,
    runtimeClient,
    async runPrompt(prompt: string) {
      if (!session.model || !hasConfiguredAuth) {
        throw new Error(
          "No authenticated LLM provider configured. Open Settings -> Providers (or run /login / /apikey in pilab TUI) to configure an API key.",
        );
      }
      await session.prompt(prompt);
      const stats = session.getSessionStats();
      const metrics = metricsTracker.save(stats, true);
      const finalText = session.getLastAssistantText() ?? "";
      emit({ type: "metrics", metrics });
      emit({ type: "done", finalText, metrics });
      return { finalText, metrics };
    },
    async dispose() {
      unsubscribe();
      session.dispose();
      if (runtimeClient.isManagedRuntimeRunning) {
        await runtimeClient.shutdownSession(sessionId);
        await runtimeClient.stopManagedRuntime();
      }
    },
  };
}

export interface CreateInteractiveRuntimeOptions {
  sessionId: string;
  /** Optional working directory (e.g. process.cwd()). Defaults to workspaceRoot/<sessionId> when omitted. */
  workspaceDir?: string;
  /** Optional explicit directory for run_metrics.json and trajectory.jsonl. */
  metricsDir?: string;
  configOverrides?: Partial<PiLabConfig>;
  datasetFilename?: string;
}

export interface InteractiveRuntimeHandle {
  sessionId: string;
  sessionWorkspace: string;
  metricsDir: string;
  agentDir: string;
  config: PiLabConfig;
  activeTools: string[];
  activeSkills: string[];
  hasConfiguredAuth: boolean;
  resolvedModel: { provider: string; model: string } | null;
  resolutionSource: ModelResolutionSource;
  runtime: AgentSessionRuntime;
  runtimeClient: PythonRuntimeClient;
  metricsTracker: SessionMetricsTracker;
  cleanup: () => Promise<RunMetricsSnapshot>;
}

/**
 * Creates an official Pi AgentSessionRuntime wired with PiLab's lazy Python runtime,
 * 4 plug-and-play custom tools, 4 domain skills, Pi native `/apikey` command,
 * and automatic run_metrics.json / trajectory.jsonl recording.
 */
export async function createDataScienceInteractiveRuntime(
  options: CreateInteractiveRuntimeOptions,
): Promise<InteractiveRuntimeHandle> {
  const sessionId = validateSessionId(options.sessionId);
  const config = loadConfig(options.configOverrides);
  const { sessionWorkspace, metricsDir, agentDir, sessionHistoryDir, isCustomWorkspace } =
    resolveSessionPaths(config, sessionId, {
      workspaceDir: options.workspaceDir,
      metricsDir: options.metricsDir,
      archiveMetricsInHome: true,
    });

  const runtimeClient = new PythonRuntimeClient(config.runtimeUrl, {
    workspaceRoot: config.workspaceRoot,
  });

  const customTools = buildCustomTools({
    sessionId,
    sessionWorkspace,
    runtimeClient,
    enableCustomTools: config.enableCustomTools,
    enabledTools: config.enabledTools,
  });

  const skills = discoverSkills(config);
  const builtinTools = ["read", "write", "edit", "bash"];
  const activeTools = [...builtinTools, ...customTools.map((t) => t.name)];
  const activeSkills = skills.map((s) => s.name);

  const metricsTracker = new SessionMetricsTracker({
    sessionId,
    sessionWorkspace: metricsDir,
    enableCustomTools: config.enableCustomTools,
    enableSkills: config.enableSkills,
    activeTools,
    activeSkills,
  });

  const systemAppends: string[] = [];
  if (config.enableCustomTools || config.enableSkills) {
    systemAppends.push(FULL_MODE_SYSTEM_APPEND);
    systemAppends.push(
      `PiLab Environment Info:\n` +
        `- Global config & user skills directory: "${config.pilabHomeDir}" (NOT ~/.pi or .pi).\n` +
        `- Built-in data science skills directory: "${config.skillsDir}".\n` +
        `- Active tools (${activeTools.length}): ${activeTools.join(", ")}.\n` +
        `- Loaded skills (${activeSkills.length}): ${activeSkills.join(", ") || "none"}.`,
    );
  }
  if (isCustomWorkspace) {
    systemAppends.push(
      `Your active working directory is "${sessionWorkspace}". You can directly list, inspect, and analyze files in this directory using relative paths.`,
    );
  }
  if (options.datasetFilename) {
    systemAppends.push(
      `Target dataset file in working directory: "${options.datasetFilename}".`,
    );
  }

  const settingsManager = SettingsManager.create(sessionWorkspace, agentDir);
  const { modelRuntime, model, hasConfiguredAuth, resolutionSource } =
    await resolveModelAndRuntime(config, agentDir, settingsManager);
  const sessionManager = SessionManager.create(sessionWorkspace, sessionHistoryDir);

  const authExtension = createPiLabAuthExtension({
    modelRuntime,
    settingsManager,
    agentDir,
    thinkingLevel: config.thinkingLevel,
  });

  let unsubscribeMetrics: (() => void) | undefined;
  const attachMetrics = (session: AgentSession) => {
    unsubscribeMetrics?.();
    unsubscribeMetrics = session.subscribe((event: AgentSessionEvent) => {
      metricsTracker.handleEvent(event);
      if (event.type === "agent_end" || event.type === "turn_end") {
        try {
          metricsTracker.save(session.getSessionStats(), false);
        } catch {
          // Best-effort incremental metrics persistence
        }
      }
    });
  };

  const runtime = await createAgentSessionRuntime(
    async ({ cwd, agentDir: targetAgentDir, sessionManager: sm, sessionStartEvent }) => {
      const services = await createAgentSessionServices({
        cwd,
        agentDir: targetAgentDir,
        settingsManager,
        modelRuntime,
        resourceLoaderOptions: {
          noExtensions: true,
          extensionFactories: [authExtension],
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          noSkills: true,
          skillsOverride: () => ({
            skills,
            diagnostics: [],
          }),
          appendSystemPrompt: systemAppends,
        },
      });

      const created = await createAgentSessionFromServices({
        services,
        sessionManager: sm,
        sessionStartEvent,
        model,
        thinkingLevel: config.thinkingLevel,
        tools: activeTools,
        customTools,
      });

      attachMetrics(created.session);
      return {
        ...created,
        services,
        diagnostics: services.diagnostics,
      };
    },
    {
      cwd: sessionWorkspace,
      agentDir,
      sessionManager,
    },
  );

  // Persist an initial metrics snapshot immediately so run_metrics.json always exists for the session
  metricsTracker.save(runtime.session.getSessionStats(), false);

  let cleanedUp = false;
  return {
    sessionId,
    sessionWorkspace,
    metricsDir,
    agentDir,
    config,
    activeTools,
    activeSkills,
    hasConfiguredAuth,
    resolvedModel: model ? { provider: model.provider, model: model.id } : null,
    resolutionSource,
    runtime,
    runtimeClient,
    metricsTracker,
    async cleanup() {
      if (cleanedUp) {
        return metricsTracker.snapshot(undefined, true);
      }
      cleanedUp = true;

      let finalMetrics: RunMetricsSnapshot;
      try {
        finalMetrics = metricsTracker.save(runtime.session.getSessionStats(), true);
      } catch {
        finalMetrics = metricsTracker.save(undefined, true);
      }

      unsubscribeMetrics?.();
      try {
        await runtime.dispose();
      } catch {
        // ignore dispose errors during exit
      }

      if (runtimeClient.isManagedRuntimeRunning) {
        await runtimeClient.shutdownSession(sessionId);
        await runtimeClient.stopManagedRuntime();
      }
      return finalMetrics;
    },
  };
}
