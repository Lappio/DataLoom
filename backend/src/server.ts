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
} from "./agent.js";
import { loadConfig, type PiLabConfig, resolveSafeWorkspacePath, validateSessionId } from "./config.js";
import { PiLabApplication } from "./core/application.js";
import { stateDirectory } from "./core/session-context.js";
import { WebSessions } from "./core/web-sessions.js";
import { loadArtifacts } from "./tools/register_artifact.js";
import { CURATED_PROVIDERS, saveProviderCredentialNative } from "./tui-auth-extension.js";

interface ActiveSessionEntry {
  handle: DataScienceAgentHandle;
  listeners: Set<(ev: PiLabStreamEvent) => void>;
  busy: boolean;
}

class SessionClosingError extends Error {}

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

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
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
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export function createBackendServer(configOverrides: Partial<PiLabConfig> = {}) {
  const baseConfig = loadConfig(configOverrides);
  const agentDir = path.join(baseConfig.pilabHomeDir, "agent");
  fs.mkdirSync(agentDir, { recursive: true });

  const application = new PiLabApplication(baseConfig);
  const runtimeClient = application.client;
  const history = new WebSessions(baseConfig.pilabHomeDir);
  const opening = new Map<string, Promise<ActiveSessionEntry>>();
  const closing = new Map<string, Promise<boolean>>();
  const sessions = new Map<string, ActiveSessionEntry>();
  /** Remembers custom workspaceDir bindings per sessionId even before first prompt or after lookup. */
  const sessionWorkspaces = new Map<string, string>();

  async function inspectGlobalModelState() {
    const cfg = loadConfig(configOverrides);
    const settingsManager = SettingsManager.create(cfg.workspaceRoot, agentDir);
    return resolveModelAndRuntime(cfg, agentDir, settingsManager);
  }

  async function buildProvidersPayload() {
    const cfg = loadConfig(configOverrides);
    const settingsManager = SettingsManager.create(cfg.workspaceRoot, agentDir);
    const resolved = await resolveModelAndRuntime(cfg, agentDir, settingsManager);
    const { modelRuntime } = resolved;

    const providers = await Promise.all(
      CURATED_PROVIDERS.map(async (item) => {
        const models = modelRuntime.getModels(item.id).map((m) => ({
          id: m.id,
          name: m.name || m.id,
        }));
        const available = await modelRuntime.getAvailable(item.id);
        const authStatus = modelRuntime.getProviderAuthStatus(item.id);
        return {
          id: item.id,
          name: item.name,
          description: item.description,
          placeholder: item.placeholder,
          configured: available.length > 0 || authStatus.configured,
          authSource: authStatus.source ?? null,
          models,
        };
      }),
    );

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

  async function invalidateIdleSessions() {
    for (const [id, entry] of sessions.entries()) {
      if (!entry.busy && !closing.has(id)) {
        await entry.handle.dispose();
        sessions.delete(id);
      }
    }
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
    try {
      if (entry) {
        try {
          if (entry.busy) await entry.handle.abort();
        } finally {
          await entry.handle.dispose();
        }
      }
      history.forget(id);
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
    const bound = explicitWorkspaceDir?.trim()
      ? path.resolve(explicitWorkspaceDir.trim())
      : sessionWorkspaces.get(sessionId);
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
    const existing = sessions.get(validId);
    if (existing) return existing;
    const pending = opening.get(validId);
    if (pending) return pending;
    const saved = history.get(validId);
    const effectiveWorkspaceDir = saved?.workspaceDir ?? (
      options.workspaceDir?.trim()
        ? path.resolve(options.workspaceDir.trim())
        : sessionWorkspaces.get(validId));

    const listeners = new Set<(ev: PiLabStreamEvent) => void>();
    const created = createDataScienceSession({
      application,
      sessionId: validId,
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
      }
      return entry;
    }).finally(() => opening.delete(validId));
    opening.set(validId, created);
    return created;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const pathname = url.pathname;

      // 1. Health check (reflects real 4-level resolved model & auth status)
      if (req.method === "GET" && pathname === "/api/health") {
        let runtimeStatus: unknown = { status: "lazy_idle" };
        try {
          runtimeStatus = await runtimeClient.health();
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
          pilabHomeDir: baseConfig.pilabHomeDir,
          enableCustomTools: baseConfig.enableCustomTools,
          enableSkills: baseConfig.enableSkills,
          activeAgentSessions: sessions.size,
          runtime: runtimeStatus,
        });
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
          setAsDefault?: boolean;
        }>(req);

        if (!body.providerId?.trim()) {
          sendJson(res, 400, { error: "Missing 'providerId'." });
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
            setAsDefault: body.setAsDefault ?? true,
            thinkingLevel: cfg.thinkingLevel,
          },
        );
        await invalidateIdleSessions();

        sendJson(res, 200, {
          saved: true,
          activated: { provider: activated.provider, model: activated.id },
          ...(await buildProvidersPayload()),
        });
        return;
      }

      // 4. Settings: remove stored credential for a provider via Pi native logout()
      const deleteProviderMatch = pathname.match(/^\/api\/settings\/providers\/([^/]+)$/);
      if (req.method === "DELETE" && deleteProviderMatch) {
        const providerId = decodeURIComponent(deleteProviderMatch[1]);
        const modelRuntime = await createNativeModelRuntime(agentDir);
        await modelRuntime.logout(providerId);
        await invalidateIdleSessions();
        sendJson(res, 200, {
          removed: providerId,
          ...(await buildProvidersPayload()),
        });
        return;
      }

      // 5. List active sessions
      if (req.method === "GET" && pathname === "/api/sessions") {
        if (url.searchParams.has("history")) {
          sendJson(res, 200, { sessions: history.list() });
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
        const entry = await getOrCreateSession(sessionId, {
          workspaceDir: body.workspaceDir,
          provider: body.provider,
          model: body.model,
          enableCustomTools: body.enableCustomTools,
          enableSkills: body.enableSkills,
        });
        assertNotClosing(sessionId);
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
        const { sessionWorkspace } = resolveSessionDirs(sessionId, queryWorkspace);
        fs.mkdirSync(sessionWorkspace, { recursive: true });

        const contentType = req.headers["content-type"] ?? "";
        let filename: string;
        let fileBuffer: Buffer;

        if (contentType.includes("application/json")) {
          const body = await readJsonBody<{
            filename: string;
            contentBase64?: string;
            contentText?: string;
            workspaceDir?: string;
          }>(req);
          if (!body.filename) {
            sendJson(res, 400, { error: "Missing 'filename' in JSON upload payload." });
            return;
          }
          const resolvedDir = body.workspaceDir
            ? resolveSessionDirs(sessionId, body.workspaceDir).sessionWorkspace
            : sessionWorkspace;
          fs.mkdirSync(resolvedDir, { recursive: true });
          filename = path.basename(body.filename);
          fileBuffer = body.contentBase64
            ? Buffer.from(body.contentBase64, "base64")
            : Buffer.from(body.contentText ?? "", "utf-8");
          const dstPath = resolveSafeWorkspacePath(resolvedDir, filename);
          fs.writeFileSync(dstPath, fileBuffer);
          sendJson(res, 200, {
            sessionId,
            workspaceDir: resolvedDir,
            filename,
            size_bytes: fileBuffer.length,
          });
          return;
        }

        const queryName = url.searchParams.get("filename");
        if (!queryName) {
          sendJson(res, 400, { error: "Missing ?filename= query parameter for raw upload." });
          return;
        }
        filename = path.basename(queryName);
        fileBuffer = await readBodyBuffer(req);

        const dstPath = resolveSafeWorkspacePath(sessionWorkspace, filename);
        fs.writeFileSync(dstPath, fileBuffer);
        sendJson(res, 200, {
          sessionId,
          workspaceDir: sessionWorkspace,
          filename,
          size_bytes: fileBuffer.length,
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

      // 8. SSE streaming chat endpoint (also accepts optional workspaceDir / provider / model)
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
        }>(req);
        const prompt = (body.prompt ?? body.message ?? "").trim();
        if (!prompt) {
          sendJson(res, 400, { error: "Missing 'prompt' or 'message' in request body." });
          return;
        }

        const entry = await getOrCreateSession(sessionId, {
          workspaceDir: body.workspaceDir,
          provider: body.provider,
          model: body.model,
          enableCustomTools: body.enableCustomTools,
          enableSkills: body.enableSkills,
        });

        assertNotClosing(sessionId);
        if (entry.busy) {
          sendJson(res, 409, { error: `Session "${sessionId}" is already processing a prompt.` });
          return;
        }

        if (res.destroyed) return;
        history.save(sessionId, entry.handle, prompt);
        entry.busy = true;
        const disconnect = () => { if (!res.writableEnded) void entry.handle.abort(); };
        res.once("close", disconnect);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });

        const sendSse = (ev: PiLabStreamEvent) => {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        };

        entry.listeners.add(sendSse);
        try {
          await entry.handle.runPrompt(prompt);
        } catch (err) {
          sendSse({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        } finally {
          res.off("close", disconnect);
          entry.listeners.delete(sendSse);
          entry.busy = false;
          res.end();
        }
        return;
      }

      // 9. Inspect session state (plan, artifacts, experiments, metrics)
      const stateMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/state$/);
      if (req.method === "GET" && stateMatch) {
        const sessionId = validateSessionId(decodeURIComponent(stateMatch[1]));
        const queryWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
        const { sessionWorkspace, metricsDir } = resolveSessionDirs(sessionId, queryWorkspace);
        const planDir = sessions.get(sessionId)?.handle.planDir ?? metricsDir;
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
          experiments: readJsonlIfExists(path.join(sessionWorkspace, "experiment_log.jsonl")),
          metrics: readJsonIfExists(path.join(metricsDir, "run_metrics.json")),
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
          "Access-Control-Allow-Origin": "*",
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
      sendJson(res, err instanceof SessionClosingError ? 409 : 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return {
    server,
    async shutdownAll() {
      await Promise.allSettled([...opening.values(), ...closing.values()]);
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
      `[PiLab Backend] Listening on http://${cfg.backendHost}:${cfg.backendPort} (runtime=${cfg.runtimeUrl}, home=${cfg.pilabHomeDir})`,
    );
  });

  const gracefulExit = async () => {
    await shutdownAll();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", gracefulExit);
  process.on("SIGTERM", gracefulExit);
}
