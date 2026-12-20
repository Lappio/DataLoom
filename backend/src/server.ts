import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  createDataScienceSession,
  createNativeModelRuntime,
  type DataScienceAgentHandle,
  type PiLabStreamEvent,
  resolveModelAndRuntime,
  type SwarmStreamEvent,
} from "./agent.js";
import { loadConfig, type PiLabConfig, resolveSafeWorkspacePath, validateSessionId } from "./config.js";
import { PiLabApplication } from "./core/application.js";
import { pickLocalDirectory, type PickDirectoryResult } from "./core/directory-picker.js";
import { annotateSessionExperiments } from "./core/experiment.js";
import { normalizeProjectKey, projectCapabilities, ProjectsStore } from "./core/projects.js";
import { handleProjectsRoutes } from "./core/projects-routes.js";
import { stateDirectory } from "./core/session-context.js";
import { saveUploadedFile, UploadError } from "./core/upload.js";
import { WebSessions } from "./core/web-sessions.js";
import { handleContextRoutes, purgeSessionInsightsData } from "./plugins/context/index.js";
import { handleExtensionsRoutes } from "./plugins/extensions-routes.js";
import { SwarmOrchestrator } from "./swarm/orchestrator.js";
import {
  buildSnapshotFromLoaded,
  hasPersistedSwarm,
  readPersistedSwarmMemberSessionIds,
  readPersistedSwarmSummary,
  readPersistedSwarmWorkerRunIds,
  SwarmStore,
} from "./swarm/store.js";
import { loadArtifacts } from "./tools/register_artifact.js";
import { CURATED_PROVIDERS, saveProviderCredentialNative } from "./tui-auth-extension.js";

interface ActiveSessionEntry {
  handle: DataScienceAgentHandle;
  listeners: Set<(ev: PiLabStreamEvent) => void>;
  busy: boolean;
  pendingModel?: { provider: string; model: string; forceRefresh?: boolean };
}

class SessionClosingError extends Error {}

class WorkspaceForbiddenError extends Error {
  readonly statusCode = 403;
  readonly code = "FORBIDDEN_WORKSPACE";

  constructor(message: string) {
    super(message);
    this.name = "WorkspaceForbiddenError";
  }
}

const IGNORED_LIST_ENTRIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".pytest_cache",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const LOOPBACK_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_HOST_REGEX = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function isPublicHealthRoute(method: string | undefined, pathname: string): boolean {
  return method === "GET" && pathname === "/api/health";
}

function parseConfiguredAllowedOrigins(extra?: string[]): Set<string> {
  const set = new Set<string>();
  const envVal = process.env.PILAB_ALLOWED_ORIGINS ?? "";
  for (const item of envVal.split(",")) {
    const trimmed = item.trim().replace(/\/+$/, "");
    if (trimmed) set.add(trimmed.toLowerCase());
  }
  for (const item of extra ?? []) {
    const trimmed = item.trim().replace(/\/+$/, "");
    if (trimmed) set.add(trimmed.toLowerCase());
  }
  return set;
}

function parseConfiguredAllowedHosts(extraOrigins: Set<string>): Set<string> {
  const hosts = new Set<string>();
  for (const origin of extraOrigins) {
    try {
      const parsed = new URL(origin);
      if (parsed.host) hosts.add(parsed.host.toLowerCase());
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore non-URL origin entries
    }
  }
  return hosts;
}

function isAllowedHostHeader(hostHeader: string | undefined, extraHosts: Set<string>): boolean {
  if (typeof hostHeader !== "string") return false;
  const trimmed = hostHeader.trim();
  if (!trimmed) return false;
  if (LOOPBACK_HOST_REGEX.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (extraHosts.has(lower)) return true;
  const withoutPort = lower.startsWith("[")
    ? lower.replace(/\]:\d+$/, "]")
    : lower.replace(/:\d+$/, "");
  return extraHosts.has(withoutPort);
}

function isAllowedOrigin(origin: string, extraAllowed: Set<string>): boolean {
  const normalized = origin.trim().replace(/\/+$/, "");
  if (!normalized) return false;
  if (LOOPBACK_ORIGIN_REGEX.test(normalized)) return true;
  return extraAllowed.has(normalized.toLowerCase());
}

function buildCorsHeaders(
  req: IncomingMessage,
  extraAllowed: Set<string>,
): { blocked: boolean; headers: Record<string, string> } {
  const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-PiLab-Token, Authorization",
    Vary: "Origin",
  };

  if (rawOrigin) {
    if (!isAllowedOrigin(rawOrigin, extraAllowed)) {
      return { blocked: true, headers: { Vary: "Origin" } };
    }
    return {
      blocked: false,
      headers: {
        ...baseHeaders,
        "Access-Control-Allow-Origin": rawOrigin,
      },
    };
  }

  return {
    blocked: false,
    headers: baseHeaders,
  };
}

function canonicalizePathForContainment(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    const real = fs.realpathSync(resolved);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    let current = resolved;
    const tail: string[] = [];
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) break;
      tail.unshift(path.basename(current));
      current = parent;
      try {
        const realAncestor = fs.realpathSync(current);
        const combined = path.join(realAncestor, ...tail);
        return process.platform === "win32" ? combined.toLowerCase() : combined;
      } catch {
        // Keep walking up until an existing ancestor is found
      }
    }
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

function isSameOrInsideDirectory(candidate: string, forbiddenRoot: string): boolean {
  const lexicalCandidate =
    process.platform === "win32" ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const lexicalRoot =
    process.platform === "win32"
      ? path.resolve(forbiddenRoot).toLowerCase()
      : path.resolve(forbiddenRoot);
  const lexicalRel = path.relative(lexicalRoot, lexicalCandidate);
  if (lexicalRel === "" || (!lexicalRel.startsWith("..") && !path.isAbsolute(lexicalRel))) {
    return true;
  }

  const realCandidate = canonicalizePathForContainment(candidate);
  const realRoot = canonicalizePathForContainment(forbiddenRoot);
  const realRel = path.relative(realRoot, realCandidate);
  return realRel === "" || (!realRel.startsWith("..") && !path.isAbsolute(realRel));
}

function assertWorkspaceDirAllowed(explicitWorkspaceDir: string, pilabHomeDir: string): string {
  const resolved = path.resolve(explicitWorkspaceDir.trim());
  if (isSameOrInsideDirectory(resolved, pilabHomeDir)) {
    throw new WorkspaceForbiddenError(
      "Access to DataLoom internal home directory as a session workspace is forbidden.",
    );
  }
  return resolved;
}

function extractRequestToken(req: IncomingMessage): string {
  const headerToken = req.headers["x-pilab-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    return headerToken.trim();
  }
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  return "";
}

function verifyLocalToken(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function persistLocalSessionToken(pilabHomeDir: string, token: string): string {
  const runtimeDir = path.join(pilabHomeDir, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const tokenPath = path.join(runtimeDir, "server-token");
  const tmpPath = `${tokenPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, token + "\n", { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmpPath, tokenPath);
  try {
    fs.chmodSync(tokenPath, 0o600);
  } catch {
    // Windows ignores POSIX chmod
  }
  return tokenPath;
}

function sendJsonWithHeaders(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
  corsHeaders: Record<string, string>,
): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...corsHeaders,
  });
  res.end(JSON.stringify(data));
}

async function readBodyBuffer(req: IncomingMessage, maxBytes = 50 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Request payload exceeds limit (${maxBytes} bytes).`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const raw = (await readBodyBuffer(req)).toString("utf-8").trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function readJsonlIfExists(filePath: string): unknown[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    return fs
      .readFileSync(filePath, "utf-8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap(line => {
        try {
          const row = JSON.parse(line);
          return row && typeof row === "object" && !Array.isArray(row) ? [row] : [];
        } catch {
          // A partially written last line must not erase earlier experiments.
          return [];
        }
      });
  } catch {
    return [];
  }
}

export interface BackendServerOptions {
  pickDirectory?: typeof pickLocalDirectory;
  createSession?: typeof createDataScienceSession;
  /** Override generated per-process local session token (for deterministic tests). */
  authToken?: string;
  /** Additional allowed CORS origins beyond loopback hosts. */
  allowedOrigins?: string[];
}

export function createBackendServer(
  configOverrides: Partial<PiLabConfig> = {},
  serverOptions: BackendServerOptions = {},
) {
  const baseConfig = loadConfig(configOverrides);
  const pickDirectory = serverOptions.pickDirectory ?? pickLocalDirectory;
  const createSession = serverOptions.createSession ?? createDataScienceSession;
  const authToken =
    serverOptions.authToken?.trim() ||
    process.env.PILAB_LOCAL_AUTH_TOKEN?.trim() ||
    crypto.randomBytes(32).toString("hex");
  const authTokenPath = persistLocalSessionToken(baseConfig.pilabHomeDir, authToken);
  const extraAllowedOrigins = parseConfiguredAllowedOrigins(serverOptions.allowedOrigins);
  const extraAllowedHosts = parseConfiguredAllowedHosts(extraAllowedOrigins);
  const agentDir = path.join(baseConfig.pilabHomeDir, "agent");
  fs.mkdirSync(agentDir, { recursive: true });

  const application = new PiLabApplication(baseConfig);
  const runtimeClient = application.client;
  const history = new WebSessions(baseConfig.pilabHomeDir);
  const projectsStore = new ProjectsStore(baseConfig.pilabHomeDir);
  const opening = new Map<string, Promise<ActiveSessionEntry>>();
  const closing = new Map<string, Promise<boolean>>();
  const exclusiveLocks = new Set<string>();
  const sessions = new Map<string, ActiveSessionEntry>();
  const swarms = new Map<string, SwarmOrchestrator>();
  const pendingSwarmListeners = new Map<
    string,
    Set<{ send: (ev: SwarmStreamEvent) => void; onAttach: (unsub: () => void) => void }>
  >();
  const swarmSseClients = new Map<string, Set<ServerResponse>>();
  /** Remembers custom workspaceDir bindings per sessionId even before first prompt or after lookup. */
  const sessionWorkspaces = new Map<string, string>();
  let inFlightPickDirectory: Promise<PickDirectoryResult> | null = null;

  function hasSessionSwarm(sessionId: string): boolean {
    if (swarms.has(sessionId)) return true;
    return hasPersistedSwarm(baseConfig.pilabHomeDir, sessionId);
  }

  function getSessionSwarmSummary(sessionId: string) {
    const active = swarms.get(sessionId);
    if (active) return active.getSummary();
    return readPersistedSwarmSummary(baseConfig.pilabHomeDir, sessionId);
  }

  function getSessionSwarmMemberSessionIds(sessionId: string): string[] {
    const active = swarms.get(sessionId);
    if (active) return active.getMemberSessionIds();
    return readPersistedSwarmMemberSessionIds(baseConfig.pilabHomeDir, sessionId);
  }

  function getSessionSwarmWorkerRunIds(sessionId: string): string[] {
    const active = swarms.get(sessionId);
    if (active) return active.getWorkerRunIds();
    return readPersistedSwarmWorkerRunIds(baseConfig.pilabHomeDir, sessionId);
  }

  function bindCoordinatorToSwarm(
    sessionId: string,
    entry: ActiveSessionEntry,
    orchestrator: SwarmOrchestrator,
  ) {
    entry.handle.enableSwarmRuntime?.(orchestrator);
    orchestrator.bindCoordinator({
      getModel: () => entry.handle.resolvedModel,
      getKernelId: () => entry.handle.kernelId ?? sessionId,
      getSessionFile: () => entry.handle.session?.sessionManager?.getSessionFile(),
      setModel: (provider, model) => entry.handle.setModel(provider, model),
      abort: () => entry.handle.abort(),
      isBusy: () => entry.busy || exclusiveLocks.has(sessionId),
      runAutonomousTurn: async (prompt, onEvent) => {
        if (closing.has(sessionId) || sessions.get(sessionId) !== entry) {
          throw new Error(`Session "${sessionId}" is no longer active.`);
        }
        entry.busy = true;
        entry.listeners.add(onEvent);
        try {
          const result = await entry.handle.runPrompt(prompt);
          history.save(sessionId, entry.handle);
          return result;
        } finally {
          entry.listeners.delete(onEvent);
          try {
            await flushPendingModel(sessionId, entry);
          } finally {
            entry.busy = false;
          }
        }
      },
    });
  }

  function attachPendingSwarmListeners(sessionId: string, orchestrator: SwarmOrchestrator) {
    const waiting = pendingSwarmListeners.get(sessionId);
    if (!waiting || waiting.size === 0) return;
    const snap = orchestrator.getSnapshot();
    for (const item of waiting) {
      item.send({ type: "swarm_snapshot", snapshot: snap });
      item.onAttach(orchestrator.subscribe(item.send));
    }
    pendingSwarmListeners.delete(sessionId);
  }

  function getOrLoadSwarm(
    sessionId: string,
    options: { activate?: boolean; workspaceDir?: string; entry?: ActiveSessionEntry } = {},
  ): SwarmOrchestrator | null {
    let orchestrator = swarms.get(sessionId);
    if (!orchestrator) {
      if (!options.activate && !hasPersistedSwarm(baseConfig.pilabHomeDir, sessionId)) {
        return null;
      }
      const workspaceDir =
        options.entry?.handle.sessionWorkspace ??
        resolveSessionDirs(sessionId, options.workspaceDir).sessionWorkspace;
      orchestrator = new SwarmOrchestrator({
        sessionId,
        workspaceDir,
        config: loadConfig(configOverrides),
        application,
      });
      swarms.set(sessionId, orchestrator);
    }

    const activeEntry = options.entry ?? sessions.get(sessionId);
    if (activeEntry) {
      bindCoordinatorToSwarm(sessionId, activeEntry, orchestrator);
    }
    if (options.activate && !orchestrator.isActive) {
      orchestrator.activate();
    }
    attachPendingSwarmListeners(sessionId, orchestrator);
    return orchestrator;
  }

  function parseSwarmSlashPrompt(rawPrompt: string): { isSwarmCommand: boolean; cleanedPrompt: string } {
    const match = rawPrompt.match(/^\/swarm(?:\s+([\s\S]*))?$/i);
    if (!match) {
      return { isSwarmCommand: false, cleanedPrompt: rawPrompt };
    }
    const rest = (match[1] ?? "").trim();
    return {
      isSwarmCommand: true,
      cleanedPrompt:
        rest ||
        "Activate Swarm collaboration mode. Inspect the workspace, propose work groups via swarm(title/overview), and delegate tasks to specialized workers.",
    };
  }

  async function inspectGlobalModelState() {
    const cfg = loadConfig(configOverrides);
    const settingsManager = SettingsManager.create(cfg.workspaceRoot, agentDir);
    return resolveModelAndRuntime(cfg, agentDir, settingsManager);
  }

  const PROVIDER_DISPLAY_OVERRIDES: Record<string, string> = {
    "openai-codex": "ChatGPT 订阅",
    azure: "Azure OpenAI",
  };

  const PROVIDER_PRIORITY = [
    "openai-codex",
    "anthropic",
    "openai",
    "openrouter",
    "google",
    "opencode-go",
    "deepseek",
  ];

  function extractSafeAccountLabel(entry: unknown): string | null {
    if (!entry || typeof entry !== "object") return null;
    const obj = entry as Record<string, unknown>;
    for (const field of ["email", "accountEmail", "account_email", "username", "account"]) {
      const val = obj[field];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
    return null;
  }

  async function buildProvidersPayload() {
    const cfg = loadConfig(configOverrides);
    const settingsManager = SettingsManager.create(cfg.workspaceRoot, agentDir);
    const resolved = await resolveModelAndRuntime(cfg, agentDir, settingsManager);
    const { modelRuntime } = resolved;

    const curatedById = new Map(CURATED_PROVIDERS.map((item) => [item.id, item]));
    const runtimeProviders = modelRuntime.getProviders();
    const runtimeById = new Map(runtimeProviders.map((p) => [p.id, p]));

    const authDoc = readJsonIfExists<Record<string, unknown>>(path.join(agentDir, "auth.json")) ?? {};
    const modelsDoc = readJsonIfExists<{
      providers?: Record<string, { baseUrl?: string; api?: string }>;
    }>(path.join(agentDir, "models.json"));
    const customProvidersMap = modelsDoc?.providers ?? {};

    const providerIds = new Set<string>();
    for (const item of CURATED_PROVIDERS) providerIds.add(item.id);
    for (const p of runtimeProviders) providerIds.add(p.id);
    for (const customId of Object.keys(customProvidersMap)) providerIds.add(customId);

    const rawProviders = await Promise.all(
      Array.from(providerIds).map(async (id) => {
        const curated = curatedById.get(id);
        const runtimeProvider = runtimeById.get(id);
        const customEntry = customProvidersMap[id];
        const models = modelRuntime.getModels(id).map((m) => ({
          id: m.id,
          name: m.name || m.id,
          contextWindow: m.contextWindow,
        }));
        const available = await modelRuntime.getAvailable(id);
        const authStatus = modelRuntime.getProviderAuthStatus(id);
        const configured = available.length > 0 || authStatus.configured;
        const isCustom = Boolean(customEntry);

        // Omit empty placeholder built-in providers unless configured or custom
        if (models.length === 0 && !configured && !isCustom && !curated) {
          return null;
        }

        const providerAuth = runtimeProvider?.auth;
        const supportsOAuth = Boolean(providerAuth?.oauth);
        const supportsApiKey = isCustom
          ? true
          : providerAuth
            ? Boolean(providerAuth.apiKey) || !supportsOAuth
            : true;

        const name =
          PROVIDER_DISPLAY_OVERRIDES[id] ??
          curated?.name ??
          runtimeProvider?.name ??
          id;

        const description =
          curated?.description ??
          (isCustom
            ? customEntry?.baseUrl
              ? `Custom endpoint (${customEntry.baseUrl})`
              : "Custom OpenAI-compatible provider"
            : providerAuth?.oauth?.name ??
              (models.length > 0 ? `${models.length} models available` : id));

        return {
          id,
          name,
          description,
          placeholder: curated?.placeholder ?? "sk-...",
          configured,
          authSource: authStatus.source ?? null,
          accountLabel: extractSafeAccountLabel(authDoc[id]),
          supportsApiKey,
          supportsOAuth,
          isCustom,
          baseUrl: customEntry?.baseUrl ?? runtimeProvider?.baseUrl ?? null,
          apiProtocol: customEntry?.api ?? null,
          models,
        };
      }),
    );

    const priorityIndex = new Map(PROVIDER_PRIORITY.map((id, idx) => [id, idx]));
    const providers = rawProviders
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => {
        const pa = priorityIndex.get(a.id);
        const pb = priorityIndex.get(b.id);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return a.name.localeCompare(b.name, "en");
      });

    return {
      agentDir,
      defaultProvider: settingsManager.getDefaultProvider() ?? null,
      defaultModel: settingsManager.getDefaultModel() ?? null,
      activeProvider: resolved.model?.provider ?? null,
      activeModel: resolved.model?.id ?? null,
      hasConfiguredAuth: resolved.hasConfiguredAuth,
      resolutionSource: resolved.resolutionSource,
      providers,
    };
  }

  function isSessionLockedOrBusy(sessionId: string): boolean {
    return (
      exclusiveLocks.has(sessionId) ||
      Boolean(sessions.get(sessionId)?.busy) ||
      opening.has(sessionId) ||
      closing.has(sessionId)
    );
  }

  async function invalidateIdleSessions() {
    for (const [id, entry] of sessions.entries()) {
      if (!entry.busy && !exclusiveLocks.has(id) && !closing.has(id)) {
        await entry.handle.dispose();
        sessions.delete(id);
      }
    }
  }

  async function invalidateIdleSessionsForWorkspace(projectKey: string) {
    for (const [id, entry] of sessions.entries()) {
      if (
        !entry.busy &&
        !exclusiveLocks.has(id) &&
        !closing.has(id) &&
        normalizeProjectKey(entry.handle.sessionWorkspace) === projectKey
      ) {
        await entry.handle.dispose();
        sessions.delete(id);
      }
    }
  }

  async function syncSessionsToModel(provider: string, model: string, forceRefresh = false) {
    for (const [id, entry] of sessions.entries()) {
      if (closing.has(id)) continue;
      if (entry.busy || exclusiveLocks.has(id)) {
        entry.pendingModel = { provider, model, forceRefresh };
        continue;
      }
      entry.pendingModel = undefined;
      try {
        await entry.handle.setModel(provider, model, { forceRefresh });
      } catch {
        // Fallback: if the live runtime cannot adopt the new provider/credential in-place, drop it so next turn reopens cleanly.
        if (sessions.get(id) === entry && !entry.busy && !exclusiveLocks.has(id) && !closing.has(id)) {
          sessions.delete(id);
          await entry.handle.dispose();
        }
      }
    }
  }

  async function flushPendingModel(sessionId: string, entry: ActiveSessionEntry) {
    const pending = entry.pendingModel;
    if (!pending || closing.has(sessionId) || sessions.get(sessionId) !== entry) return;
    entry.pendingModel = undefined;
    try {
      await entry.handle.setModel(pending.provider, pending.model, {
        forceRefresh: pending.forceRefresh,
      });
    } catch {
      // Next prompt will re-resolve or reopen cleanly if needed.
    }
  }

  async function resolveDesiredChatModel(
    cfg: PiLabConfig,
    explicit?: { provider?: string; model?: string },
  ): Promise<{ provider: string; model: string } | undefined> {
    const expProvider = explicit?.provider?.trim();
    const expModel = explicit?.model?.trim();
    if (expProvider && expModel) {
      return { provider: expProvider, model: expModel };
    }
    if (cfg.baseUrl || cfg.provider || cfg.model) {
      return undefined;
    }
    const resolved = await inspectGlobalModelState();
    if (resolved.model && resolved.hasConfiguredAuth) {
      return { provider: resolved.model.provider, model: resolved.model.id };
    }
    return undefined;
  }

  function deleteSession(id: string): Promise<boolean> {
    const pending = closing.get(id);
    if (pending) return pending;

    const deletion = closeAndForget(id).finally(() => closing.delete(id));
    closing.set(id, deletion);
    return deletion;
  }

  async function closeAndForget(id: string) {
    // A failed open still reports its error to its caller. DELETE has no
    // handle to release in that case, but must still remove the saved record.
    const entry = sessions.get(id) ?? await opening.get(id)?.catch(() => undefined);
    const saved = history.get(id);
    const swarm = swarms.get(id);
    const hadSwarm = Boolean(swarm) || hasPersistedSwarm(baseConfig.pilabHomeDir, id);
    const swarmMemberIds = hadSwarm ? getSessionSwarmMemberSessionIds(id) : [];
    const swarmWorkerRunIds = hadSwarm ? getSessionSwarmWorkerRunIds(id) : [];
    const nativeId = entry?.handle.sessionId ?? saved?.nativeId ?? id;
    const workspaceDir = entry?.handle.sessionWorkspace ?? saved?.workspaceDir ?? sessionWorkspaces.get(id);
    const extraRunIds = new Set<string>(swarmWorkerRunIds);
    const initialRunId = entry?.handle.metricsTracker?.runId;
    if (initialRunId) extraRunIds.add(initialRunId);
    try {
      const sseClients = swarmSseClients.get(id);
      if (sseClients) {
        for (const clientRes of sseClients) {
          if (!clientRes.writableEnded) clientRes.end();
        }
        swarmSseClients.delete(id);
      }
      pendingSwarmListeners.delete(id);
      if (swarm) {
        swarms.delete(id);
        await swarm.dispose();
      }
      if (hadSwarm) {
        new SwarmStore(baseConfig.pilabHomeDir, id).deleteAll();
      }
      if (entry) {
        try {
          if (entry.busy) await entry.handle.abort();
        } finally {
          await entry.handle.dispose();
          const finalRunId = entry.handle.metricsTracker?.runId;
          if (finalRunId) extraRunIds.add(finalRunId);
        }
      }
      history.forget(id);
      purgeSessionInsightsData({
        pilabHomeDir: baseConfig.pilabHomeDir,
        sessionId: id,
        nativeId,
        workspaceDir,
        extraSessionIds: swarmMemberIds,
        extraRunIds,
      });
      return Boolean(entry);
    } finally {
      sessions.delete(id);
      sessionWorkspaces.delete(id);
    }
  }

  function assertNotClosing(id: string) {
    if (closing.has(id)) throw new SessionClosingError(`Session "${id}" is closing.`);
  }

  function resolveSessionDirs(
    sessionId: string,
    explicitWorkspaceDir?: string,
  ): { sessionWorkspace: string; metricsDir: string } {
    const validatedExplicit = explicitWorkspaceDir?.trim()
      ? assertWorkspaceDirAllowed(explicitWorkspaceDir, baseConfig.pilabHomeDir)
      : undefined;
    const active = sessions.get(sessionId);
    if (active) {
      return {
        sessionWorkspace: active.handle.sessionWorkspace,
        metricsDir: active.handle.metricsDir,
      };
    }

    const saved = history.get(sessionId);
    if (saved) return {
      sessionWorkspace: saved.workspaceDir, metricsDir: stateDirectory(baseConfig.pilabHomeDir, saved.nativeId),
    };
    const bound = validatedExplicit ?? sessionWorkspaces.get(sessionId);
    if (bound) {
      sessionWorkspaces.set(sessionId, bound);
      return { sessionWorkspace: bound, metricsDir: bound };
    }

    const tempWorkspace = path.join(baseConfig.workspaceRoot, sessionId);
    return { sessionWorkspace: tempWorkspace, metricsDir: tempWorkspace };
  }

  async function getOrCreateSession(
    sessionId: string,
    options: {
      workspaceDir?: string;
      provider?: string;
      model?: string;
      enableCustomTools?: boolean;
      enableSkills?: boolean;
    } = {},
  ): Promise<ActiveSessionEntry> {
    const validId = validateSessionId(sessionId);
    assertNotClosing(validId);
    const validatedExplicit = options.workspaceDir?.trim()
      ? assertWorkspaceDirAllowed(options.workspaceDir, baseConfig.pilabHomeDir)
      : undefined;
    const existing = sessions.get(validId);
    if (existing) return existing;
    const pending = opening.get(validId);
    if (pending) return pending;
    const saved = history.get(validId);
    const effectiveWorkspaceDir = saved?.workspaceDir ?? (validatedExplicit ?? sessionWorkspaces.get(validId));

    const listeners = new Set<(ev: PiLabStreamEvent) => void>();
    const created = createSession({
      application,
      sessionId: validId,
      webSessionId: validId,
      workspaceDir: effectiveWorkspaceDir,
      configOverrides: {
        ...configOverrides,
        ...(saved && { enableCustomTools: saved.enableCustomTools, enableSkills: saved.enableSkills }),
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.enableCustomTools !== undefined
          ? { enableCustomTools: options.enableCustomTools }
          : {}),
        ...(options.enableSkills !== undefined ? { enableSkills: options.enableSkills } : {}),
      },
      onEvent(ev) {
        for (const listener of listeners) {
          listener(ev);
        }
      },
    }).then(async handle => {
      const entry = { handle, listeners, busy: false };
      // A concurrent DELETE owns this handle. Don't publish it for a new chat.
      if (!closing.has(validId)) {
        try {
          history.save(validId, handle);
        } catch (error) {
          await handle.dispose();
          throw error;
        }
        sessionWorkspaces.set(validId, handle.sessionWorkspace);
        sessions.set(validId, entry);
        if (hasSessionSwarm(validId)) {
          getOrLoadSwarm(validId, { entry });
        }
      }
      return entry;
    }).finally(() => opening.delete(validId));
    opening.set(validId, created);
    return created;
  }

  const server = http.createServer(async (req, res) => {
    const cors = buildCorsHeaders(req, extraAllowedOrigins);
    const sendJson = (targetRes: ServerResponse, statusCode: number, data: unknown) =>
      sendJsonWithHeaders(targetRes, statusCode, data, cors.headers);

    try {
      if (!isAllowedHostHeader(req.headers.host, extraAllowedHosts)) {
        sendJson(res, 403, {
          error: "Disallowed Host header. Only local loopback hosts are permitted.",
          code: "FORBIDDEN_HOST",
        });
        return;
      }

      if (cors.blocked) {
        sendJson(res, 403, {
          error: "Cross-origin request blocked. Only local loopback origins are permitted.",
          code: "FORBIDDEN_ORIGIN",
        });
        return;
      }

      if (req.method === "OPTIONS") {
        res.writeHead(204, cors.headers);
        res.end();
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { error: "Malformed request URL.", code: "INVALID_URL" });
        return;
      }
      const pathname = url.pathname;

      if (!isPublicHealthRoute(req.method, pathname)) {
        const providedToken = extractRequestToken(req);
        if (!verifyLocalToken(providedToken, authToken)) {
          sendJson(res, 401, {
            error: "Missing or invalid local session token.",
            code: "UNAUTHORIZED",
          });
          return;
        }
      }

      // 1. Health check (minimal public status; omits local filesystem paths)
      if (req.method === "GET" && pathname === "/api/health") {
        let runtimeStatus: { status: string; active_sessions?: number } = { status: "lazy_idle" };
        try {
          const rawRuntime = await runtimeClient.health();
          runtimeStatus = {
            status: rawRuntime.status ?? "ok",
            ...(typeof rawRuntime.active_sessions === "number"
              ? { active_sessions: rawRuntime.active_sessions }
              : {}),
          };
        } catch {
          runtimeStatus = { status: "lazy_idle" };
        }
        const resolved = await inspectGlobalModelState();
        sendJson(res, 200, {
          status: "ok",
          provider: resolved.model?.provider ?? null,
          model: resolved.model?.id ?? null,
          hasConfiguredAuth: resolved.hasConfiguredAuth,
          resolutionSource: resolved.resolutionSource,
          enableCustomTools: baseConfig.enableCustomTools,
          enableSkills: baseConfig.enableSkills,
          activeAgentSessions: sessions.size,
          runtime: runtimeStatus,
        });
        return;
      }

      // 1b. System: native OS directory picker (Finder / File Explorer / zenity / kdialog)
      if (req.method === "POST" && pathname === "/api/system/pick-directory") {
        const body = await readJsonBody<{ prompt?: string }>(req);
        if (!inFlightPickDirectory) {
          const prompt = typeof body.prompt === "string" ? body.prompt : undefined;
          inFlightPickDirectory = pickDirectory({ prompt }).finally(() => {
            inFlightPickDirectory = null;
          });
        }
        const result = await inFlightPickDirectory;
        sendJson(res, 200, result);
        return;
      }

      // 2. Settings: list curated providers & Pi native auth/default model state
      if (req.method === "GET" && pathname === "/api/settings/providers") {
        sendJson(res, 200, await buildProvidersPayload());
        return;
      }

      // 3. Settings: save provider API key and/or default model into Pi native auth.json + settings.json (+ models.json)
      if (req.method === "POST" && pathname === "/api/settings/providers") {
        const body = await readJsonBody<{
          providerId?: string;
          apiKey?: string;
          modelId?: string;
          baseUrl?: string;
          apiProtocol?: string;
          contextWindow?: number;
          setAsDefault?: boolean;
        }>(req);

        if (!body.providerId?.trim()) {
          sendJson(res, 400, { error: "Missing 'providerId'." });
          return;
        }
        if (body.contextWindow !== undefined &&
          (!Number.isSafeInteger(body.contextWindow) || body.contextWindow <= 0)) {
          sendJson(res, 400, { error: "上下文窗口必须是正整数。" });
          return;
        }

        const cfg = loadConfig(configOverrides);
        const settingsManager = SettingsManager.create(cfg.workspaceRoot, agentDir);
        const modelRuntime = await createNativeModelRuntime(agentDir);
        const activated = await saveProviderCredentialNative(
          modelRuntime,
          settingsManager,
          agentDir,
          {
            providerId: body.providerId,
            apiKey: body.apiKey,
            modelId: body.modelId,
            baseUrl: body.baseUrl,
            apiProtocol: body.apiProtocol,
            contextWindow: body.contextWindow,
            setAsDefault: body.setAsDefault ?? true,
            thinkingLevel: cfg.thinkingLevel,
          },
        );
        if (body.setAsDefault !== false) {
          await syncSessionsToModel(
            activated.provider,
            activated.id,
            Boolean(body.apiKey?.trim() || body.baseUrl?.trim()),
          );
        } else if (body.apiKey?.trim() || body.baseUrl?.trim()) {
          await invalidateIdleSessions();
        }

        sendJson(res, 200, {
          saved: true,
          activated: { provider: activated.provider, model: activated.id },
          ...(await buildProvidersPayload()),
        });
        return;
      }

      // 4. Settings: remove stored credential for a provider via Pi native logout() (+ custom models.json cleanup)
      const deleteProviderMatch = pathname.match(/^\/api\/settings\/providers\/([^/]+)$/);
      if (req.method === "DELETE" && deleteProviderMatch) {
        const providerId = decodeURIComponent(deleteProviderMatch[1]);
        const modelRuntime = await createNativeModelRuntime(agentDir);
        await modelRuntime.logout(providerId);
        const modelsJsonPath = path.join(agentDir, "models.json");
        const modelsDoc = readJsonIfExists<{ providers?: Record<string, unknown> }>(modelsJsonPath);
        if (modelsDoc?.providers && Object.prototype.hasOwnProperty.call(modelsDoc.providers, providerId)) {
          delete modelsDoc.providers[providerId];
          fs.writeFileSync(modelsJsonPath, JSON.stringify(modelsDoc, null, 2) + "\n", "utf-8");
        }
        await invalidateIdleSessions();
        sendJson(res, 200, {
          removed: providerId,
          ...(await buildProvidersPayload()),
        });
        return;
      }

      // 4b. Extensions Hub: plugins, skills, sub-agents, MCP servers & sidebar preferences
      if (
        await handleExtensionsRoutes(req, res, url, {
          config: loadConfig(configOverrides),
          agentDir,
          sendJson,
          readJsonBody,
          onExtensionsMutated: () => invalidateIdleSessions(),
        })
      ) {
        return;
      }

      // 4c. Context Insights (pilab-context): global dashboard, session context, compact & prune
      if (
        await handleContextRoutes(req, res, url, {
          pilabHomeDir: baseConfig.pilabHomeDir,
          history,
          getActiveSessionHandle: (sessionId) => sessions.get(sessionId)?.handle,
          getOrCreateSessionHandle: async (sessionId, opts) => {
            const entry = await getOrCreateSession(sessionId, {
              workspaceDir: opts?.workspaceDir,
            });
            return entry.handle;
          },
          isSessionBusy: (sessionId) => isSessionLockedOrBusy(sessionId),
          withSessionExclusiveLock: async (sessionId, fn) => {
            assertNotClosing(sessionId);
            if (isSessionLockedOrBusy(sessionId)) {
              const busyErr = new Error("当前会话正在生成回复，请等待回复完成后再执行上下文操作。") as Error & {
                code?: string;
              };
              busyErr.code = "SESSION_BUSY";
              throw busyErr;
            }
            exclusiveLocks.add(sessionId);
            const existing = sessions.get(sessionId);
            if (existing) existing.busy = true;
            try {
              return await fn();
            } finally {
              const current = sessions.get(sessionId);
              try {
                if (current) {
                  await flushPendingModel(sessionId, current);
                }
              } finally {
                if (current) {
                  current.busy = false;
                }
                exclusiveLocks.delete(sessionId);
              }
            }
          },
          resolveSessionDirs,
          getSwarmSnapshot: (sessionId) => {
            const active = swarms.get(sessionId);
            if (active) return active.getSnapshot();
            if (!hasPersistedSwarm(baseConfig.pilabHomeDir, sessionId)) return null;
            const loaded = new SwarmStore(baseConfig.pilabHomeDir, sessionId).loadOrNull();
            return loaded ? buildSnapshotFromLoaded(loaded) : null;
          },
          hasSessionSwarm,
          sendJson,
          readJsonBody,
        })
      ) {
        return;
      }

      // 4d. Projects: list, update project settings / archive state, remove project metadata & sessions
      if (
        await handleProjectsRoutes(req, res, url, {
          projectsStore,
          history,
          listActiveSessionWorkspaces: () => {
            const items: Array<{ sessionId: string; workspaceDir: string }> = [];
            for (const [sessionId, entry] of sessions.entries()) {
              items.push({ sessionId, workspaceDir: entry.handle.sessionWorkspace });
            }
            for (const [sessionId, workspaceDir] of sessionWorkspaces.entries()) {
              if (!sessions.has(sessionId)) {
                items.push({ sessionId, workspaceDir });
              }
            }
            return items;
          },
          assertWorkspaceDirAllowed: (dir) => assertWorkspaceDirAllowed(dir, baseConfig.pilabHomeDir),
          deleteSession,
          invalidateIdleSessionsForWorkspace,
          sendJson,
          readJsonBody,
        })
      ) {
        return;
      }

      // 5. List active sessions
      if (req.method === "GET" && pathname === "/api/sessions") {
        if (url.searchParams.has("history")) {
          const list = history.list().map((item) => ({
            ...item,
            hasSwarm: hasSessionSwarm(item.sessionId),
          }));
          sendJson(res, 200, { sessions: list });
          return;
        }
        const list = Array.from(sessions.entries()).map(([sessionId, entry]) => ({
          sessionId,
          workspaceDir: entry.handle.sessionWorkspace,
          metricsDir: entry.handle.metricsDir,
          activeTools: entry.handle.activeTools,
          activeSkills: entry.handle.activeSkills,
          resolvedModel: entry.handle.resolvedModel,
          hasConfiguredAuth: entry.handle.hasConfiguredAuth,
          hasSwarm: hasSessionSwarm(sessionId),
          busy: entry.busy,
        }));
        sendJson(res, 200, { sessions: list });
        return;
      }

      // 6. Create or bind session (supports optional local workspaceDir like Antigravity, or temp fallback)
      if (req.method === "POST" && pathname === "/api/sessions") {
        const body = await readJsonBody<{
          sessionId?: string;
          workspaceDir?: string;
          provider?: string;
          model?: string;
          enableCustomTools?: boolean;
          enableSkills?: boolean;
        }>(req);
        const sessionId = validateSessionId(body.sessionId ?? `sess_${Date.now()}`);
        const cfg = loadConfig(configOverrides);
        const desired = await resolveDesiredChatModel(cfg, {
          provider: body.provider,
          model: body.model,
        });
        const resolvedProjectDir = body.workspaceDir?.trim()
          ? assertWorkspaceDirAllowed(body.workspaceDir, baseConfig.pilabHomeDir)
          : undefined;
        const projectRecord =
          resolvedProjectDir && !history.get(sessionId)
            ? projectsStore.get(resolvedProjectDir)
            : undefined;
        const inheritedCaps =
          projectRecord?.defaultMode &&
          body.enableCustomTools === undefined &&
          body.enableSkills === undefined
            ? projectCapabilities(projectRecord.defaultMode)
            : undefined;
        const entry = await getOrCreateSession(sessionId, {
          workspaceDir: resolvedProjectDir,
          provider: desired?.provider ?? body.provider,
          model: desired?.model ?? body.model,
          enableCustomTools: body.enableCustomTools ?? inheritedCaps?.enableCustomTools,
          enableSkills: body.enableSkills ?? inheritedCaps?.enableSkills,
        });
        assertNotClosing(sessionId);
        if (desired && !entry.busy && !exclusiveLocks.has(sessionId)) {
          const cur = entry.handle.resolvedModel;
          if (!cur || cur.provider !== desired.provider || cur.model !== desired.model) {
            await entry.handle.setModel(desired.provider, desired.model);
          }
        }
        sendJson(res, 200, {
          sessionId,
          workspace: entry.handle.sessionWorkspace,
          workspaceDir: entry.handle.sessionWorkspace,
          metricsDir: entry.handle.metricsDir,
          activeTools: entry.handle.activeTools,
          activeSkills: entry.handle.activeSkills,
          resolvedModel: entry.handle.resolvedModel,
          hasConfiguredAuth: entry.handle.hasConfiguredAuth,
        });
        return;
      }

      // 7. Upload dataset file to session workspace
      const uploadMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/upload$/);
      if (req.method === "POST" && uploadMatch) {
        const sessionId = validateSessionId(decodeURIComponent(uploadMatch[1]));
        const queryWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
        const queryConflict = url.searchParams.has("conflict")
          ? url.searchParams.get("conflict")
          : undefined;
        const contentType = req.headers["content-type"] ?? "";

        if (contentType.includes("application/json")) {
          const body = await readJsonBody<{
            filename?: string;
            contentBase64?: string | null;
            contentText?: string | null;
            workspaceDir?: string;
            conflict?: unknown;
          }>(req);
          if (body.filename === undefined || body.filename === null || body.filename === "") {
            sendJson(res, 400, {
              error: "Missing 'filename' in JSON upload payload.",
              code: "INVALID_FILENAME",
            });
            return;
          }
          const resolvedDir = resolveSessionDirs(
            sessionId,
            body.workspaceDir ?? queryWorkspace,
          ).sessionWorkspace;
          const fileBuffer =
            body.contentBase64 !== undefined && body.contentBase64 !== null
              ? Buffer.from(String(body.contentBase64), "base64")
              : Buffer.from(typeof body.contentText === "string" ? body.contentText : "", "utf-8");
          const rawConflict =
            body.conflict !== undefined && body.conflict !== null ? body.conflict : queryConflict;
          const saved = saveUploadedFile({
            workspaceDir: resolvedDir,
            filename: body.filename,
            buffer: fileBuffer,
            conflict: rawConflict,
          });
          sendJson(res, 200, {
            sessionId,
            workspaceDir: resolvedDir,
            ...saved,
          });
          return;
        }

        const queryName = url.searchParams.get("filename");
        const fileBuffer = await readBodyBuffer(req);
        if (queryName === null || queryName === "") {
          sendJson(res, 400, {
            error: "Missing ?filename= query parameter for raw upload.",
            code: "INVALID_FILENAME",
          });
          return;
        }
        const { sessionWorkspace } = resolveSessionDirs(sessionId, queryWorkspace);
        const saved = saveUploadedFile({
          workspaceDir: sessionWorkspace,
          filename: queryName,
          buffer: fileBuffer,
          conflict: queryConflict,
        });
        sendJson(res, 200, {
          sessionId,
          workspaceDir: sessionWorkspace,
          ...saved,
        });
        return;
      }

      const abortMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/abort$/);
      if (req.method === "POST" && abortMatch) {
        const id = validateSessionId(decodeURIComponent(abortMatch[1]));
        const entry = sessions.get(id);
        const aborted = Boolean(entry?.busy);
        if (aborted) await entry!.handle.abort();
        sendJson(res, 200, { aborted });
        return;
      }

      // 8. SSE streaming chat endpoint (also accepts optional workspaceDir / provider / model / swarm)
      const chatMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/chat$/);
      if (req.method === "POST" && chatMatch) {
        const sessionId = validateSessionId(decodeURIComponent(chatMatch[1]));
        assertNotClosing(sessionId);
        const body = await readJsonBody<{
          prompt?: string;
          message?: string;
          workspaceDir?: string;
          provider?: string;
          model?: string;
          enableCustomTools?: boolean;
          enableSkills?: boolean;
          swarm?: boolean;
        }>(req);
        const rawPrompt = (body.prompt ?? body.message ?? "").trim();
        if (!rawPrompt) {
          sendJson(res, 400, { error: "Missing 'prompt' or 'message' in request body." });
          return;
        }
        const { isSwarmCommand, cleanedPrompt } = parseSwarmSlashPrompt(rawPrompt);
        const wantsSwarm = Boolean(body.swarm) || isSwarmCommand;
        const prompt = isSwarmCommand ? cleanedPrompt : rawPrompt;

        const cfg = loadConfig(configOverrides);
        const desired = await resolveDesiredChatModel(cfg, {
          provider: body.provider,
          model: body.model,
        });

        assertNotClosing(sessionId);
        if (exclusiveLocks.has(sessionId)) {
          sendJson(res, 409, { error: `Session "${sessionId}" is busy with an exclusive context operation.` });
          return;
        }
        const resolvedProjectDir = body.workspaceDir?.trim()
          ? assertWorkspaceDirAllowed(body.workspaceDir, baseConfig.pilabHomeDir)
          : undefined;
        const projectRecord =
          resolvedProjectDir && !history.get(sessionId)
            ? projectsStore.get(resolvedProjectDir)
            : undefined;
        const inheritedCaps =
          projectRecord?.defaultMode &&
          body.enableCustomTools === undefined &&
          body.enableSkills === undefined
            ? projectCapabilities(projectRecord.defaultMode)
            : undefined;
        const entry = await getOrCreateSession(sessionId, {
          workspaceDir: resolvedProjectDir,
          provider: desired?.provider ?? body.provider,
          model: desired?.model ?? body.model,
          enableCustomTools: body.enableCustomTools ?? inheritedCaps?.enableCustomTools,
          enableSkills: body.enableSkills ?? inheritedCaps?.enableSkills,
        });

        assertNotClosing(sessionId);
        if (entry.busy || exclusiveLocks.has(sessionId)) {
          sendJson(res, 409, { error: `Session "${sessionId}" is already processing a prompt.` });
          return;
        }
        entry.busy = true;

        let sseStarted = false;
        let disconnect: (() => void) | undefined;
        let sendSse: ((ev: PiLabStreamEvent) => void) | undefined;
        let activeSwarm: SwarmOrchestrator | null = null;
        let coordinatorArtifactTap: ((ev: PiLabStreamEvent) => void) | undefined;
        let runMetrics:
          | { totalToolCalls?: number; tokens?: { total?: number }; estimatedCostUsd?: number }
          | undefined;

        try {
          const explicitTarget =
            body.provider?.trim() && body.model?.trim()
              ? { provider: body.provider.trim(), model: body.model.trim(), forceRefresh: false }
              : undefined;
          const targetModel =
            explicitTarget ??
            entry.pendingModel ??
            (desired ? { ...desired, forceRefresh: false } : undefined);
          entry.pendingModel = undefined;

          if (targetModel) {
            const cur = entry.handle.resolvedModel;
            if (
              !cur ||
              cur.provider !== targetModel.provider ||
              cur.model !== targetModel.model ||
              targetModel.forceRefresh
            ) {
              await entry.handle.setModel(targetModel.provider, targetModel.model, {
                forceRefresh: targetModel.forceRefresh,
              });
            }
          }

          if (res.destroyed) return;
          const title = history.save(sessionId, entry.handle, rawPrompt);
          disconnect = () => { if (!res.writableEnded) void entry.handle.abort(); };
          res.once("close", disconnect);
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            ...cors.headers,
          });
          sseStarted = true;

          sendSse = (ev: PiLabStreamEvent) => {
            res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          };
          if (title) sendSse({ type: "session_title", title });

          const existingSwarm = hasSessionSwarm(sessionId);
          if (wantsSwarm || existingSwarm) {
            const wasActive = swarms.get(sessionId)?.isActive ?? false;
            activeSwarm = getOrLoadSwarm(sessionId, {
              activate: true,
              entry,
            });
            if (activeSwarm) {
              const snap = activeSwarm.activate(
                undefined,
                wantsSwarm && !activeSwarm.getSnapshot().goal ? prompt : undefined,
              );
              if (wantsSwarm || !wasActive) {
                sendSse({ type: "swarm_activated", snapshot: snap });
              }
              activeSwarm.onUserMessageStarted();
              coordinatorArtifactTap = (ev: PiLabStreamEvent) => {
                if (ev.type === "artifact_registered") {
                  activeSwarm?.recordArtifact("coordinator", ev.artifact);
                }
              };
              entry.listeners.add(coordinatorArtifactTap);
            }
          }

          entry.listeners.add(sendSse);
          const result = await entry.handle.runPrompt(prompt);
          runMetrics = result.metrics;
        } catch (err) {
          if (sseStarted && sendSse) {
            sendSse({
              type: "error",
              message: err instanceof Error ? err.message : String(err),
            });
          } else {
            throw err;
          }
        } finally {
          if (disconnect) res.off("close", disconnect);
          if (sendSse) entry.listeners.delete(sendSse);
          if (coordinatorArtifactTap) entry.listeners.delete(coordinatorArtifactTap);
          if (sseStarted && !res.writableEnded) {
            res.end();
          }
          try {
            await flushPendingModel(sessionId, entry);
          } finally {
            entry.busy = false;
            if (activeSwarm) {
              activeSwarm.onUserMessageFinished(runMetrics);
            }
          }
        }
        return;
      }

      // 8b. Swarm: inspect current Swarm snapshot
      const swarmGetMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/swarm$/);
      if (req.method === "GET" && swarmGetMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmGetMatch[1]));
        const swarm = getOrLoadSwarm(sessionId);
        if (!swarm) {
          sendJson(res, 200, { active: false, snapshot: null });
          return;
        }
        sendJson(res, 200, {
          active: swarm.isActive,
          snapshot: swarm.getSnapshot(),
        });
        return;
      }

      // 8c. Swarm: persistent SSE stream with 20s heartbeat
      const swarmEventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/swarm\/events$/);
      if (req.method === "GET" && swarmEventsMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmEventsMatch[1]));
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          ...cors.headers,
        });
        res.flushHeaders?.();
        res.write(": connected\n\n");

        let clients = swarmSseClients.get(sessionId);
        if (!clients) {
          clients = new Set();
          swarmSseClients.set(sessionId, clients);
        }
        clients.add(res);

        const sendEvent = (ev: SwarmStreamEvent) => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          }
        };

        let unsubscribe: (() => void) | undefined;
        let pendingEntry:
          | { send: (ev: SwarmStreamEvent) => void; onAttach: (unsub: () => void) => void }
          | undefined;
        const swarm = getOrLoadSwarm(sessionId);
        if (swarm) {
          sendEvent({ type: "swarm_snapshot", snapshot: swarm.getSnapshot() });
          unsubscribe = swarm.subscribe(sendEvent);
        } else {
          let pending = pendingSwarmListeners.get(sessionId);
          if (!pending) {
            pending = new Set();
            pendingSwarmListeners.set(sessionId, pending);
          }
          pendingEntry = {
            send: sendEvent,
            onAttach: (unsub) => {
              unsubscribe = unsub;
            },
          };
          pending.add(pendingEntry);
        }

        const heartbeat = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(": heartbeat\n\n");
          }
        }, 20_000);
        heartbeat.unref?.();

        const cleanupSse = () => {
          clearInterval(heartbeat);
          unsubscribe?.();
          if (pendingEntry) pendingSwarmListeners.get(sessionId)?.delete(pendingEntry);
          const set = swarmSseClients.get(sessionId);
          set?.delete(res);
          if (set && set.size === 0) swarmSseClients.delete(sessionId);
        };
        req.once("close", cleanupSse);
        res.once("close", cleanupSse);
        return;
      }

      // 8d. Swarm: user posts to shared board (with optional targetMember)
      const swarmBoardMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/swarm\/board$/);
      if (req.method === "POST" && swarmBoardMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmBoardMatch[1]));
        assertNotClosing(sessionId);
        const body = await readJsonBody<{ content?: string; targetMember?: string }>(req);
        const rawContent = (body.content ?? "").trim();
        if (!rawContent) {
          sendJson(res, 400, { error: "Missing 'content' in request body." });
          return;
        }
        const swarm = getOrLoadSwarm(sessionId);
        if (!swarm) {
          sendJson(res, 404, { error: `No active Swarm for session "${sessionId}".` });
          return;
        }
        // Ensure coordinator session is loaded & bound so @coordinator or worker follow-up wakes work after restart.
        if (!sessions.has(sessionId)) {
          const entry = await getOrCreateSession(sessionId);
          bindCoordinatorToSwarm(sessionId, entry, swarm);
        }
        const target = body.targetMember?.trim().replace(/^@/, "");
        const effectiveContent =
          target && !new RegExp(`@${target}\\b`, "i").test(rawContent)
            ? `@${target} ${rawContent}`
            : rawContent;
        const result = swarm.postToBoard(
          "user",
          effectiveContent,
          "message",
          target ? [target] : undefined,
        );
        sendJson(res, 200, result);
        return;
      }

      // 8e. Swarm: switch worker/member model (only when waiting/stopped)
      const swarmWorkerModelMatch = pathname.match(
        /^\/api\/sessions\/([^/]+)\/swarm\/workers\/([^/]+)\/model$/,
      );
      if (req.method === "POST" && swarmWorkerModelMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmWorkerModelMatch[1]));
        const workerName = decodeURIComponent(swarmWorkerModelMatch[2]);
        const body = await readJsonBody<{ provider?: string; model?: string }>(req);
        if (!body.provider?.trim() || !body.model?.trim()) {
          sendJson(res, 400, { error: "Missing 'provider' or 'model' in request body." });
          return;
        }
        const swarm = getOrLoadSwarm(sessionId);
        if (!swarm) {
          sendJson(res, 404, { error: `No active Swarm for session "${sessionId}".` });
          return;
        }
        try {
          const member = await swarm.switchModel(
            "user",
            workerName,
            body.provider.trim(),
            body.model.trim(),
          );
          sendJson(res, 200, { member });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("not found") ? 404 : msg.includes("working") || msg.includes("killed") ? 409 : 400;
          sendJson(res, status, { error: msg });
        }
        return;
      }

      // 8f. Swarm: abort a worker/member turn
      const swarmWorkerAbortMatch = pathname.match(
        /^\/api\/sessions\/([^/]+)\/swarm\/workers\/([^/]+)\/abort$/,
      );
      if (req.method === "POST" && swarmWorkerAbortMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmWorkerAbortMatch[1]));
        const workerName = decodeURIComponent(swarmWorkerAbortMatch[2]);
        const swarm = getOrLoadSwarm(sessionId);
        if (!swarm) {
          sendJson(res, 404, { error: `No active Swarm for session "${sessionId}".` });
          return;
        }
        const aborted = await swarm.abortMember(workerName);
        sendJson(res, 200, { aborted });
        return;
      }

      // 8g. Swarm: permanently kill a worker and release its Jupyter kernel
      const swarmWorkerDeleteMatch = pathname.match(
        /^\/api\/sessions\/([^/]+)\/swarm\/workers\/([^/]+)$/,
      );
      if (req.method === "DELETE" && swarmWorkerDeleteMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmWorkerDeleteMatch[1]));
        const workerName = decodeURIComponent(swarmWorkerDeleteMatch[2]);
        const swarm = getOrLoadSwarm(sessionId);
        if (!swarm) {
          sendJson(res, 404, { error: `No active Swarm for session "${sessionId}".` });
          return;
        }
        try {
          const member = await swarm.killWorker("user", workerName);
          sendJson(res, 200, { killed: true, member });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("not found") ? 404 : 400;
          sendJson(res, status, { error: msg });
        }
        return;
      }

      // 8h. Swarm: stop all running workers & coordinator
      const swarmStopMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/swarm\/stop$/);
      if (req.method === "POST" && swarmStopMatch) {
        const sessionId = validateSessionId(decodeURIComponent(swarmStopMatch[1]));
        const swarm = getOrLoadSwarm(sessionId);
        if (swarm) {
          await swarm.stopAll();
        }
        sendJson(res, 200, { stopped: true });
        return;
      }

      // 9. Inspect session state (plan, artifacts, experiments, metrics, swarm summary)
      const stateMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/state$/);
      if (req.method === "GET" && stateMatch) {
        const sessionId = validateSessionId(decodeURIComponent(stateMatch[1]));
        const queryWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
        const { sessionWorkspace, metricsDir } = resolveSessionDirs(sessionId, queryWorkspace);
        const planDir = sessions.get(sessionId)?.handle.planDir ?? metricsDir;
        const hasSwarm = hasSessionSwarm(sessionId);
        const swarmSummary = hasSwarm ? getSessionSwarmSummary(sessionId) : null;
        const nativeId = sessions.get(sessionId)?.handle.sessionId ?? history.get(sessionId)?.nativeId;
        const rawExperiments = readJsonlIfExists(path.join(sessionWorkspace, "experiment_log.jsonl"));
        const experiments = annotateSessionExperiments(rawExperiments, {
          webSessionId: sessionId,
          nativeId,
          swarmMemberSessionIds: hasSwarm ? getSessionSwarmMemberSessionIds(sessionId) : [],
          swarmWorkerRunIds: hasSwarm ? getSessionSwarmWorkerRunIds(sessionId) : [],
        });
        sendJson(res, 200, {
          sessionId,
          workspaceDir: sessionWorkspace,
          ...(url.searchParams.has("history") && { messages: history.messages(sessionId) }),
          plan: readJsonIfExists(path.join(planDir, "plan.json")),
          planMarkdown: fs.existsSync(path.join(planDir, "plan.md"))
            ? fs.readFileSync(path.join(planDir, "plan.md"), "utf-8")
            : null,
          hasDefaultReport: fs.existsSync(path.join(sessionWorkspace, "reports", "analysis_report.md")),
          artifacts: loadArtifacts(sessionWorkspace),
          nativeId,
          experiments,
          metrics: readJsonIfExists(path.join(metricsDir, "run_metrics.json")),
          hasSwarm,
          ...(swarmSummary ? { swarmSummary } : {}),
        });
        return;
      }

      // 10. List files in the session's active workspace directory
      const listFilesMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/workspace\/files$/);
      if (req.method === "GET" && listFilesMatch) {
        const sessionId = validateSessionId(decodeURIComponent(listFilesMatch[1]));
        const queryWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
        const subPath = url.searchParams.get("path") ?? "";
        const { sessionWorkspace } = resolveSessionDirs(sessionId, queryWorkspace);
        const targetDir = subPath
          ? resolveSafeWorkspacePath(sessionWorkspace, subPath)
          : sessionWorkspace;

        if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          sendJson(res, 404, { error: "Directory not found." });
          return;
        }

        const entries = fs
          .readdirSync(targetDir, { withFileTypes: true })
          .filter((d) => !IGNORED_LIST_ENTRIES.has(d.name))
          .map((d) => {
            const full = path.join(targetDir, d.name);
            const rel = path.relative(sessionWorkspace, full).split(path.sep).join("/");
            const stat = d.isFile() ? fs.statSync(full) : null;
            return {
              name: d.name,
              path: rel,
              type: d.isDirectory() ? "directory" : "file",
              ...(stat ? { size_bytes: stat.size } : {}),
            };
          })
          .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));

        sendJson(res, 200, {
          sessionId,
          workspaceDir: sessionWorkspace,
          path: subPath,
          entries,
        });
        return;
      }

      // 11. Serve workspace static files
      const fileMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/files\/(.+)$/);
      if (req.method === "GET" && fileMatch) {
        const sessionId = validateSessionId(decodeURIComponent(fileMatch[1]));
        const relFilePath = decodeURIComponent(fileMatch[2]);
        const queryWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
        const { sessionWorkspace } = resolveSessionDirs(sessionId, queryWorkspace);
        const absPath = resolveSafeWorkspacePath(sessionWorkspace, relFilePath);

        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
          sendJson(res, 404, { error: "File not found." });
          return;
        }
        const ext = path.extname(absPath).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
          "X-Content-Type-Options": "nosniff",
          ...cors.headers,
        });
        fs.createReadStream(absPath).pipe(res);
        return;
      }

      // 12. Delete / cleanup session
      const deleteMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (req.method === "DELETE" && deleteMatch) {
        const sessionId = validateSessionId(decodeURIComponent(deleteMatch[1]));
        const disposed = await deleteSession(sessionId);
        sendJson(res, 200, { sessionId, disposed });
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof UploadError) {
        sendJson(res, err.statusCode, err.toResponseBody());
        return;
      }
      if (err instanceof WorkspaceForbiddenError) {
        sendJson(res, err.statusCode, { error: err.message, code: err.code });
        return;
      }
      if (err instanceof URIError) {
        sendJson(res, 400, { error: "Malformed URL encoding in request path.", code: "INVALID_URL" });
        return;
      }
      sendJson(res, err instanceof SessionClosingError ? 409 : 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return {
    server,
    authToken,
    authTokenPath,
    async shutdownAll() {
      for (const clients of swarmSseClients.values()) {
        for (const clientRes of clients) {
          if (!clientRes.writableEnded) clientRes.end();
        }
      }
      swarmSseClients.clear();
      pendingSwarmListeners.clear();
      await Promise.allSettled([...opening.values(), ...closing.values()]);
      await Promise.allSettled([...swarms.values()].map((swarm) => swarm.dispose()));
      swarms.clear();
      for (const entry of sessions.values()) {
        await entry.handle.dispose();
      }
      sessions.clear();
      sessionWorkspaces.clear();
      await application.close();
    },
  };
}

// Start standalone HTTP/SSE server when executed directly
const isEntryPoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isEntryPoint) {
  const cfg = loadConfig();
  const { server, shutdownAll } = createBackendServer();
  server.listen(cfg.backendPort, cfg.backendHost, () => {
    console.log(
      `[DataLoom Backend] Listening on http://${cfg.backendHost}:${cfg.backendPort} (runtime=${cfg.runtimeUrl}, home=${cfg.pilabHomeDir})`,
    );
  });

  const gracefulExit = async () => {
    await shutdownAll();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", gracefulExit);
  process.on("SIGTERM", gracefulExit);
}
