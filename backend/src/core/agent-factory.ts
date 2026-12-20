import fs from "node:fs";
import path from "node:path";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, validateSessionId, type PiLabConfig } from "../config.js";
import { forwardEvent, type PiLabStreamEvent } from "../events.js";
import { domainExtensions } from "../extensions/domain.js";
import { profile } from "../metrics.js";
import { createContextTelemetryExtension } from "../plugins/context/index.js";
import { McpManager } from "../plugins/mcp-manager.js";
import { PluginRegistry } from "../plugins/registry.js";
import { createPiLabAuthExtension } from "../tui-auth-extension.js";
import type { SwarmOrchestrator, SwarmRoleContext } from "../swarm/orchestrator.js";
import type { Experiment } from "./experiment.js";
import { PiLabApplication } from "./application.js";
import { createNativeModelRuntime, resolveModelAndRuntime, type ModelResolutionSource } from "./model-service.js";
import { importLegacyState, resolveSessionPaths } from "./paths.js";
import { ProjectsStore } from "./projects.js";
import { discoverSkills, isolatedResources } from "./resources.js";
import { SessionContext, stateDirectory } from "./session-context.js";

export interface SessionOptions {
  sessionId: string;
  webSessionId?: string;
  workspaceDir?: string;
  metricsDir?: string;
  kernelIdOverride?: string;
  sessionHistoryDirOverride?: string;
  configOverrides?: Partial<PiLabConfig>;
  inMemorySession?: boolean;
  onEvent?: (event: PiLabStreamEvent) => void;
  datasetFilename?: string;
  application?: PiLabApplication;
  experiment?: Experiment;
  swarmRole?: SwarmRoleContext;
}

async function openSession(cwd: string, dir: string, id: string, memory?: boolean) {
  // PiLab 0.1 accepted trailing '-' and '_', which Pi disallows.
  const nativeId = /[-_]$/.test(id) ? undefined : { id };
  if (memory) return SessionManager.inMemory(cwd, nativeId);
  const file = SessionManager.findById(cwd, id, dir);
  if (file) return SessionManager.open(file, dir);
  const legacy = path.join(dir, id);
  if (fs.existsSync(legacy)) {
    const [recent] = await SessionManager.list(cwd, legacy);
    if (recent) return SessionManager.open(recent.path, dir);
  }
  return SessionManager.create(cwd, nativeId ? dir : legacy, nativeId);
}

export async function createPiLabAgent(options: SessionOptions, interactive: boolean) {
  const { experiment } = options;
  const id = validateSessionId(options.sessionId);
  const config = loadConfig(options.configOverrides);
  const app = options.application ?? new PiLabApplication(config);
  const paths = resolveSessionPaths(config, id, {
    workspaceDir: options.workspaceDir,
    metricsDir: options.metricsDir,
    archiveMetricsInHome: interactive,
  });
  const { agentDir, sessionWorkspace } = paths;
  const sessionHistoryDir = options.sessionHistoryDirOverride
    ? path.resolve(options.sessionHistoryDirOverride)
    : paths.sessionHistoryDir;
  fs.mkdirSync(sessionHistoryDir, { recursive: true });
  const manager = await openSession(sessionWorkspace, sessionHistoryDir, id, options.inMemorySession);
  const emit = (event: PiLabStreamEvent) => options.onEvent?.(event);
  const explicit = config.provider || config.model || config.baseUrl;
  const override = explicit ? await resolveModelAndRuntime(config, agentDir) : undefined;
  const modelRuntime = override?.modelRuntime ?? (await createNativeModelRuntime(agentDir));
  let current!: SessionContext;
  let enableSwarmFn: ((role: SwarmRoleContext) => void) | undefined;
  let swarmRuntimeEnabled = Boolean(options.swarmRole);
  let source: ModelResolutionSource = "none";

  const runtime = await createAgentSessionRuntime(
    async ({ cwd, sessionManager, sessionStartEvent }) => {
      const sessionId = validateSessionId(sessionManager.getSessionId());
      const metricsDir = options.application
        ? (options.metricsDir ?? stateDirectory(config.pilabHomeDir, sessionId))
        : sessionManager === manager
          ? paths.metricsDir
          : path.join(config.pilabHomeDir, "metrics", sessionId);
      const webSessionId = options.webSessionId
        ? validateSessionId(options.webSessionId)
        : options.swarmRole?.orchestrator.sessionId;
      const context = new SessionContext(
        config,
        sessionId,
        cwd,
        metricsDir,
        app.client,
        options.kernelIdOverride,
        webSessionId,
      );
      const historyFile = sessionManager.getSessionFile();
      if (
        historyFile &&
        path.dirname(historyFile) === path.join(sessionHistoryDir, id) &&
        fs.existsSync(historyFile)
      )
        importLegacyState(cwd, id, context.stateDir, config.workspaceRoot);
      const skills = discoverSkills(config, Boolean(options.experiment), {
        includeSwarmSkill: Boolean(options.swarmRole),
      });
      const { activeTools, factories, enableSwarm } = domainExtensions(context, skills, emit, {
        swarmRole: options.swarmRole,
        allowDynamicSwarm: !options.experiment,
      });
      enableSwarmFn = enableSwarm;
      const sessionActiveTools = [...activeTools];
      const pluginRegistry = new PluginRegistry(config.pilabHomeDir);
      if (pluginRegistry.isPluginEnabled("pilab-context")) {
        factories.push(createContextTelemetryExtension(context, emit));
      }
      // Keep ablation/experiment sessions strictly isolated from user MCP servers.
      // Only load global MCP servers by default; project `.pi/mcp.json` requires explicit trust.
      if (!options.experiment) {
        const mcpManager = new McpManager(agentDir);
        const projectMcpTrusted = pluginRegistry.isMcpProjectTrusted(cwd);
        const mcpExposures = mcpManager.getEnabledExposures(cwd, {
          trustProject: projectMcpTrusted,
        });
        if (mcpExposures.hasEnabled) {
          if (mcpExposures.needsCodemode) {
            factories.push(createCodemodeExtension());
            sessionActiveTools.push("codemode");
          }
          if (mcpExposures.needsToolSearch) {
            factories.push(createToolSearchExtension());
            sessionActiveTools.push("tool_search");
          }
          factories.push(
            createMcpExtension({
              loadConfig: (extCtx) =>
                mcpManager.loadConfig(extCtx.cwd, {
                  trustProject: new PluginRegistry(config.pilabHomeDir).isMcpProjectTrusted(extCtx.cwd),
                }),
              logPath: path.join(agentDir, "mcp.log"),
              updateConfig: (entry, patch) => {
                mcpManager.updateConfigEntry(entry.override ?? entry.source, entry.name, patch, {
                  override: entry.override !== undefined,
                });
              },
            }),
          );
          sessionActiveTools.push(
            "mcp__*",
            "list_mcp_resources",
            "list_mcp_resource_templates",
            "read_mcp_resource",
          );
        }
      }
      const settingsManager = SettingsManager.create(cwd, agentDir);
      if (interactive)
        factories.push(
          createPiLabAuthExtension({
            modelRuntime,
            settingsManager,
            agentDir,
            thinkingLevel: config.thinkingLevel,
          }),
        );
      const appendSystemPrompt: string[] = [];
      if (options.datasetFilename && manager === sessionManager) {
        appendSystemPrompt.push("Target dataset: " + options.datasetFilename);
      }
      if (!options.experiment && paths.isCustomWorkspace) {
        const projectMeta = new ProjectsStore(config.pilabHomeDir).get(cwd);
        const projectInstructions = projectMeta?.instructions?.trim();
        if (projectInstructions) {
          appendSystemPrompt.push(
            `Project-specific instructions (from DataLoom Project Settings):\n${projectInstructions}`,
          );
        }
      }
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        modelRuntime,
        settingsManager,
        resourceLoaderOptions: {
          ...isolatedResources,
          extensionFactories: factories,
          skillsOverride: () => ({ skills, diagnostics: [] }),
          appendSystemPrompt,
        },
      });
      const created = await createAgentSessionFromServices({
        services,
        sessionManager,
        sessionStartEvent,
        tools: sessionActiveTools,
        model: override?.model,
        thinkingLevel:
          options.configOverrides?.thinkingLevel ??
          (process.env.PILAB_THINKING_LEVEL ? config.thinkingLevel : undefined),
      });
      const { session } = created;
      if (override?.model) {
        const lastModelEntry = [...session.sessionManager.getBranch()]
          .reverse()
          .find((e) => e.type === "model_change");
        if (
          lastModelEntry?.type === "model_change" &&
          (lastModelEntry.provider !== override.model.provider ||
            lastModelEntry.modelId !== override.model.id)
        ) {
          session.sessionManager.appendModelChange(override.model.provider, override.model.id);
        }
      }
      if (
        experiment &&
        (session.thinkingLevel !== experiment.thinkingLevel ||
          session.model?.provider !== experiment.provider ||
          session.model.id !== experiment.model)
      ) {
        session.dispose();
        throw new Error("The SDK could not honor the experiment model or thinking level.");
      }
      const model = session.model?.provider === "unknown" ? undefined : session.model;
      source =
        override?.resolutionSource ??
        (!model
          ? "none"
          : model.provider === settingsManager.getDefaultProvider() &&
              model.id === settingsManager.getDefaultModel()
            ? "settings"
            : "available");
      context.bind(
        session,
        session.subscribe((event) => {
          if (event.type === "agent_end") context.tracker.handleEvent(event);
          forwardEvent(event, emit);
        }),
      );
      current = context;
      if (!interactive) await session.bindExtensions({});
      if (interactive) context.save();
      return { ...created, services, diagnostics: services.diagnostics };
    },
    { cwd: sessionWorkspace, agentDir, sessionManager: manager },
  );

  const mode = profile(config.enableCustomTools, config.enableSkills);
  const activeSkills = () => runtime.session.resourceLoader.getSkills().skills.map((s) => s.name);
  emit({
    type: "session_ready",
    sessionId: current.sessionId,
    mode,
    activeTools: runtime.session.getActiveToolNames(),
    activeSkills: activeSkills(),
  });

  const hasAuth = () => {
    const model = runtime.session.model;
    if (!model) return false;
    if (override?.model && model.provider === override.model.provider && model.id === override.model.id) {
      return override.hasConfiguredAuth;
    }
    return modelRuntime.hasConfiguredAuth(model.provider);
  };
  const close = async () => {
    try {
      await runtime.dispose();
      return await current.close();
    } finally {
      if (!options.application) await app.close();
    }
  };
  let closing: ReturnType<typeof close> | undefined;
  const cleanup = () => (closing ??= close());
  return {
    runtime,
    config,
    agentDir,
    runtimeClient: app.client,
    get session() {
      return runtime.session;
    },
    get sessionId() {
      return current.sessionId;
    },
    get webSessionId() {
      return current.webSessionId;
    },
    get sessionWorkspace() {
      return current.cwd;
    },
    get kernelId() {
      return current.kernelId;
    },
    get planDir() {
      return current.planDir;
    },
    get metricsDir() {
      return current.metricsDir;
    },
    get metricsTracker() {
      return current.tracker;
    },
    get activeTools() {
      return runtime.session.getActiveToolNames();
    },
    get activeSkills() {
      return activeSkills();
    },
    get resolutionSource() {
      return source;
    },
    get hasConfiguredAuth() {
      return hasAuth();
    },
    get resolvedModel() {
      const model = runtime.session.model;
      return model && model.provider !== "unknown" ? { provider: model.provider, model: model.id } : null;
    },
    async setModel(providerId: string, modelId: string, setOptions?: { forceRefresh?: boolean }) {
      const pid = providerId.trim();
      const mid = modelId.trim();
      let target = modelRuntime.getModel(pid, mid);
      if (setOptions?.forceRefresh || !target || !modelRuntime.hasConfiguredAuth(pid)) {
        await modelRuntime.refresh({ providers: [pid] });
        target = modelRuntime.getModel(pid, mid);
      }
      if (!target) {
        throw new Error(`Model "${pid}/${mid}" was not found in Pi catalog or models.json.`);
      }
      const cur = runtime.session.model;
      if (!cur || cur.provider !== target.provider || cur.id !== target.id || setOptions?.forceRefresh) {
        await runtime.session.setModel(target);
      }
      source = "settings";
      return { provider: target.provider, model: target.id };
    },
    async runPrompt(prompt: string) {
      if (!hasAuth()) {
        const model = runtime.session.model;
        if (model) {
          await modelRuntime.refresh({ providers: [model.provider] });
        }
        if (!hasAuth()) {
          throw new Error("No authenticated LLM provider configured. Open Settings → Providers.");
        }
      }
      let timedOut = false;
      const timer =
        experiment &&
        setTimeout(() => {
          timedOut = true;
          void runtime.session.abort();
        }, experiment.budgetSeconds * 1000);
      try {
        await runtime.session.prompt(prompt);
      } finally {
        clearTimeout(timer);
        if (experiment) {
          current.save(true);
          fs.writeFileSync(
            path.join(current.tracker.archiveDir, "experiment.json"),
            JSON.stringify({ ...experiment, mode, timedOut }, null, 2),
          );
        }
      }
      if (timedOut) throw new Error("Experiment time budget exceeded.");
      const metrics = current.save(true);
      const last = runtime.session.messages.at(-1);
      if (last?.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted"))
        throw new Error(last.errorMessage || last.stopReason);
      const finalText = runtime.session.getLastAssistantText() ?? "";
      emit({ type: "metrics", metrics });
      emit({ type: "done", finalText, metrics });
      return { finalText, metrics };
    },
    get swarmEnabled() {
      return swarmRuntimeEnabled;
    },
    enableSwarmRuntime(orchestrator: SwarmOrchestrator) {
      if (swarmRuntimeEnabled) return;
      swarmRuntimeEnabled = true;
      enableSwarmFn?.({
        orchestrator,
        memberName: "coordinator",
        role: "coordinator",
        parentName: null,
        outputSubdir: "",
      });
    },
    abort: () => runtime.session.abort(),
    cleanup,
    async dispose() {
      await cleanup();
    },
  };
}
