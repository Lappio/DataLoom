import type { IncomingMessage, ServerResponse } from "node:http";
import type { DataScienceAgentHandle } from "../../agent.js";
import { validateSessionId } from "../../config.js";
import type { WebSessions } from "../../core/web-sessions.js";
import type { SwarmSnapshot } from "../../swarm/types.js";
import {
  analyzeQuickContext,
  analyzeSessionContext,
  compactSessionContext,
  pruneSessionContextEntry,
} from "./analyzer.js";
import { buildGlobalContextInsights } from "./insights-aggregator.js";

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
    const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

    const snapshot = analyzeQuickContext({
      pilabHomeDir: deps.pilabHomeDir,
      sessionId,
      workspaceDir: dirs.sessionWorkspace,
      metricsDir: dirs.metricsDir,
      history: deps.history,
      liveHandle,
      swarmSnapshot,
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
    const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

    const snapshot = analyzeSessionContext({
      pilabHomeDir: deps.pilabHomeDir,
      sessionId,
      workspaceDir: dirs.sessionWorkspace,
      metricsDir: dirs.metricsDir,
      history: deps.history,
      liveHandle,
      swarmSnapshot,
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
      const liveHandle =
        deps.getActiveSessionHandle(sessionId) ??
        (await deps.getOrCreateSessionHandle(sessionId, { workspaceDir: body.workspaceDir }));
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
      const msg = error instanceof Error ? error.message : String(error);
      const isBusyErr =
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: string }).code === "SESSION_BUSY";
      deps.sendJson(res, isBusyErr ? 409 : 400, {
        error: msg,
        ...(isBusyErr ? { code: "SESSION_BUSY" } : {}),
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

    const liveHandle = deps.getActiveSessionHandle(sessionId) ?? null;
    const dirs = deps.resolveSessionDirs(sessionId, body.workspaceDir);
    const swarmSnapshot = deps.getSwarmSnapshot?.(sessionId) ?? null;

    try {
      const result = pruneSessionContextEntry({
        pilabHomeDir: deps.pilabHomeDir,
        sessionId,
        workspaceDir: dirs.sessionWorkspace,
        metricsDir: dirs.metricsDir,
        history: deps.history,
        liveHandle,
        swarmSnapshot,
        entryId: body.entryId.trim(),
        replacementText: body.replacementText,
      });
      deps.sendJson(res, 200, result);
    } catch (error) {
      deps.sendJson(res, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  return false;
}
