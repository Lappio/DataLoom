import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { DataScienceAgentHandle } from "../../agent.js";
import { validateSessionId } from "../../config.js";
import { stateDirectory } from "../../core/session-context.js";
import type { WebSessions } from "../../core/web-sessions.js";
import { createNativeModelRuntime } from "../../core/model-service.js";
import type { SwarmSnapshot } from "../../swarm/types.js";
import {
  analyzeQuickContext,
  analyzeSessionContext,
  compactSessionContext,
  findPiSessionFile,
  pruneSessionContextEntry,
} from "./analyzer.js";
import { buildGlobalContextInsights } from "./insights-aggregator.js";
import { isOrphanedWebSession } from "./session-cleanup.js";
import { ledgerPathForStateDir } from "./telemetry-extension.js";

function classifyContextActionError(error: unknown): {
  status: number;
  message: string;
  code?: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;
  const name = error instanceof Error ? error.name : undefined;

  if (code === "SESSION_BUSY") {
    return { status: 409, message, code: "SESSION_BUSY" };
  }
  if (code === "SESSION_CLOSING" || name === "SessionClosingError" || /is closing/i.test(message)) {
    return { status: 409, message, code: "SESSION_CLOSING" };
  }
  if (code === "SESSION_NOT_FOUND") {
    return { status: 404, message, code: "SESSION_NOT_FOUND" };
  }
  return { status: 400, message };
}

export interface ContextRoutesDeps {
  pilabHomeDir: string;
  history: WebSessions;
  getActiveSessionHandle: (sessionId: string) => DataScienceAgentHandle | null | undefined;
  getOrCreateSessionHandle: (
    sessionId: string,
    options?: { workspaceDir?: string },
  ) => Promise<DataScienceAgentHandle>;
  isSessionBusy?: (sessionId: string) => boolean;
  withSessionExclusiveLock?: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>;
  resolveSessionDirs: (
    sessionId: string,
    explicitWorkspaceDir?: string,
  ) => { sessionWorkspace: string; metricsDir: string };
  getSwarmSnapshot?: (sessionId: string) => SwarmSnapshot | null | undefined;
  hasSessionSwarm?: (sessionId: string) => boolean;
  sendJson: (res: ServerResponse, statusCode: number, data: unknown) => void;
  readJsonBody: <T>(req: IncomingMessage) => Promise<T>;
}

function collectKnownWebSessionIds(history: WebSessions): Set<string> {
  const knownWebIds = new Set<string>();
  for (const rec of history.list()) {
    knownWebIds.add(rec.sessionId);
    knownWebIds.add(rec.nativeId);
  }
  return knownWebIds;
}

function sessionExistsForContext(
  deps: ContextRoutesDeps,
  sessionId: string,
  dirs: { sessionWorkspace: string; metricsDir: string },
): boolean {
  if (deps.getActiveSessionHandle(sessionId)) return true;
  if (deps.history.get(sessionId)) return true;

  // Reject pre-existing orphaned Web sessions whose WebSessions record was deleted
  const knownWebIds = collectKnownWebSessionIds(deps.history);
  if (isOrphanedWebSession(deps.pilabHomeDir, sessionId, knownWebIds)) {
    return false;
  }

  // Legitimate non-Web (CLI) session: require at least one persisted transcript/telemetry/metrics artifact
  if (findPiSessionFile(deps.pilabHomeDir, sessionId, sessionId, dirs.sessionWorkspace)) {
    return true;
  }
  const stateDir = stateDirectory(deps.pilabHomeDir, sessionId);
  if (
    fs.existsSync(ledgerPathForStateDir(stateDir)) ||
    fs.existsSync(path.join(stateDir, "run_metrics.json")) ||
    fs.existsSync(path.join(dirs.metricsDir, "run_metrics.json")) ||
    fs.existsSync(path.join(deps.pilabHomeDir, "metrics", sessionId, "run_metrics.json"))
  ) {
    return true;
  }
  return false;
}

/**
 * Handles all Context Insights REST routes:
 * - GET  /api/context/insights?days=90&date=YYYY-MM-DD
 * - GET  /api/sessions/:id/context
 * - GET  /api/sessions/:id/context/quick
 * - POST /api/sessions/:id/context/compact
 * - POST /api/sessions/:id/context/prune
 *
 * Returns true if the request was matched and handled; false otherwise.
 */
export async function handleContextRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: ContextRoutesDeps,
): Promise<boolean> {
  const pathname = url.pathname;
  const method = req.method ?? "GET";
  const loadModelCatalog = () => createNativeModelRuntime(path.join(deps.pilabHomeDir, "agent"));

  // 1. Global Context Insights dashboard
  if (method === "GET" && pathname === "/api/context/insights") {
    const rawDays = url.searchParams.get("days");
    const parsedDays = rawDays ? Number.parseInt(rawDays, 10) : 90;
    const days = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 90;
    const date = url.searchParams.get("date");
    const workspaceDir = url.searchParams.get("workspaceDir");

    const dashboard = buildGlobalContextInsights({
      pilabHomeDir: deps.pilabHomeDir,
      history: deps.history,
      days,
      date,
      workspaceDir,
      getActiveSessionHandle: deps.getActiveSessionHandle,
      getSwarmSnapshot: deps.getSwarmSnapshot,
      hasSessionSwarm: deps.hasSessionSwarm,
      modelCatalog: await loadModelCatalog(),
    });
    deps.sendJson(res, 200, dashboard);
    return true;
  }

  // 2. Quick session context snapshot (for /context modal & occupancy pill)
  const quickMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context\/quick$/);
  if (method === "GET" && quickMatch) {
    const sessionId = validateSessionId(decodeURIComponent(quickMatch[1]));
    const explicitWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
    const liveHandle = deps.getActiveSessionHandle(sessionId) ?? null;
    const dirs = deps.resolveSessionDirs(sessionId, explicitWorkspace);
    if (!sessionExistsForContext(deps, sessionId, dirs)) {
      deps.sendJson(res, 404, {
        error: `Session "${sessionId}" not found.`,
        code: "SESSION_NOT_FOUND",
      });
      return true;
    }
    const modelCatalog = await loadModelCatalog();
    const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

    const snapshot = analyzeQuickContext({
      pilabHomeDir: deps.pilabHomeDir,
      sessionId,
      workspaceDir: dirs.sessionWorkspace,
      metricsDir: dirs.metricsDir,
      history: deps.history,
      liveHandle,
      swarmSnapshot,
      modelCatalog,
    });
    deps.sendJson(res, 200, snapshot);
    return true;
  }

  // 3. Full session context snapshot
  const fullMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context$/);
  if (method === "GET" && fullMatch) {
    const sessionId = validateSessionId(decodeURIComponent(fullMatch[1]));
    const explicitWorkspace = url.searchParams.get("workspaceDir") ?? undefined;
    const liveHandle = deps.getActiveSessionHandle(sessionId) ?? null;
    const dirs = deps.resolveSessionDirs(sessionId, explicitWorkspace);
    if (!sessionExistsForContext(deps, sessionId, dirs)) {
      deps.sendJson(res, 404, {
        error: `Session "${sessionId}" not found.`,
        code: "SESSION_NOT_FOUND",
      });
      return true;
    }
    const modelCatalog = await loadModelCatalog();
    const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

    const snapshot = analyzeSessionContext({
      pilabHomeDir: deps.pilabHomeDir,
      sessionId,
      workspaceDir: dirs.sessionWorkspace,
      metricsDir: dirs.metricsDir,
      history: deps.history,
      liveHandle,
      swarmSnapshot,
      modelCatalog,
    });
    deps.sendJson(res, 200, snapshot);
    return true;
  }

  // 4. Active context compaction
  const compactMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context\/compact$/);
  if (method === "POST" && compactMatch) {
    const sessionId = validateSessionId(decodeURIComponent(compactMatch[1]));
    if (deps.isSessionBusy?.(sessionId)) {
      deps.sendJson(res, 409, {
        error: "当前会话正在生成回复，请等待回复完成后再执行上下文压缩。",
        code: "SESSION_BUSY",
      });
      return true;
    }
    const body = await deps.readJsonBody<{
      customInstructions?: string;
      workspaceDir?: string;
    }>(req);
    // Re-check busy status after reading body to prevent race with a just-started turn
    if (deps.isSessionBusy?.(sessionId)) {
      deps.sendJson(res, 409, {
        error: "当前会话正在生成回复，请等待回复完成后再执行上下文压缩。",
        code: "SESSION_BUSY",
      });
      return true;
    }

    const executeCompact = async () => {
      let liveHandle = deps.getActiveSessionHandle(sessionId) ?? null;
      if (!liveHandle) {
        const saved = deps.history.get(sessionId);
        const explicitWorkspace =
          typeof body.workspaceDir === "string" && body.workspaceDir.trim()
            ? body.workspaceDir.trim()
            : undefined;
        const located = findPiSessionFile(
          deps.pilabHomeDir,
          sessionId,
          saved?.nativeId ?? sessionId,
          saved?.workspaceDir ?? explicitWorkspace,
        );
        if (!saved && (!located || isOrphanedWebSession(deps.pilabHomeDir, sessionId, collectKnownWebSessionIds(deps.history)))) {
          const notFoundErr = new Error(
            `Session "${sessionId}" not found; cannot compact a non-existent session.`,
          ) as Error & { code?: string };
          notFoundErr.code = "SESSION_NOT_FOUND";
          throw notFoundErr;
        }
        liveHandle = await deps.getOrCreateSessionHandle(sessionId, {
          workspaceDir: explicitWorkspace,
        });
      }
      const dirs = deps.resolveSessionDirs(sessionId, body.workspaceDir);
      const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

      return compactSessionContext({
        pilabHomeDir: deps.pilabHomeDir,
        sessionId,
        workspaceDir: dirs.sessionWorkspace,
        metricsDir: dirs.metricsDir,
        history: deps.history,
        liveHandle,
        swarmSnapshot,
        customInstructions: body.customInstructions,
      });
    };

    try {
      const result = deps.withSessionExclusiveLock
        ? await deps.withSessionExclusiveLock(sessionId, executeCompact)
        : await executeCompact();
      deps.sendJson(res, 200, result);
    } catch (error) {
      const classified = classifyContextActionError(error);
      deps.sendJson(res, classified.status, {
        error: classified.message,
        ...(classified.code ? { code: classified.code } : {}),
      });
    }
    return true;
  }

  // 5. Active context entry prune (append-only ContextEditEntry)
  const pruneMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context\/prune$/);
  if (method === "POST" && pruneMatch) {
    const sessionId = validateSessionId(decodeURIComponent(pruneMatch[1]));
    if (deps.isSessionBusy?.(sessionId)) {
      deps.sendJson(res, 409, {
        error: "当前会话正在生成回复，请等待回复完成后再执行上下文剪枝。",
        code: "SESSION_BUSY",
      });
      return true;
    }
    const body = await deps.readJsonBody<{
      entryId?: string;
      replacementText?: string | null;
      workspaceDir?: string;
    }>(req);
    if (deps.isSessionBusy?.(sessionId)) {
      deps.sendJson(res, 409, {
        error: "当前会话正在生成回复，请等待回复完成后再执行上下文剪枝。",
        code: "SESSION_BUSY",
      });
      return true;
    }
    if (!body.entryId || typeof body.entryId !== "string" || !body.entryId.trim()) {
      deps.sendJson(res, 400, { error: "Missing required 'entryId'." });
      return true;
    }
    const trimmedEntryId = body.entryId.trim();

    const executePrune = async () => {
      const liveHandle = deps.getActiveSessionHandle(sessionId) ?? null;
      const dirs = deps.resolveSessionDirs(sessionId, body.workspaceDir);
      if (!sessionExistsForContext(deps, sessionId, dirs)) {
        const notFoundErr = new Error(
          `Session "${sessionId}" not found; cannot prune a non-existent session.`,
        ) as Error & { code?: string };
        notFoundErr.code = "SESSION_NOT_FOUND";
        throw notFoundErr;
      }
      const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

      return pruneSessionContextEntry({
        pilabHomeDir: deps.pilabHomeDir,
        sessionId,
        workspaceDir: dirs.sessionWorkspace,
        metricsDir: dirs.metricsDir,
        history: deps.history,
        liveHandle,
        swarmSnapshot,
        entryId: trimmedEntryId,
        replacementText: body.replacementText,
        modelCatalog: await loadModelCatalog(),
      });
    };

    try {
      const result = deps.withSessionExclusiveLock
        ? await deps.withSessionExclusiveLock(sessionId, executePrune)
        : await executePrune();
      deps.sendJson(res, 200, result);
    } catch (error) {
      const classified = classifyContextActionError(error);
      deps.sendJson(res, classified.status, {
        error: classified.message,
        ...(classified.code ? { code: classified.code } : {}),
      });
    }
    return true;
  }

  return false;
}
