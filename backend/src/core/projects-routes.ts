import type { IncomingMessage, ServerResponse } from "node:http";
import {
  defaultProjectName,
  normalizeProjectKey,
  ProjectsStore,
  ProjectValidationError,
  type ProjectDefaultMode,
  type ProjectSummary,
  type UpdateProjectPatch,
} from "./projects.js";
import type { WebSessions } from "./web-sessions.js";

export interface ProjectsRouteDeps {
  projectsStore: ProjectsStore;
  history: WebSessions;
  listActiveSessionWorkspaces: () => Array<{ sessionId: string; workspaceDir: string }>;
  assertWorkspaceDirAllowed: (workspaceDir: string) => string;
  deleteSession: (sessionId: string) => Promise<boolean>;
  invalidateIdleSessionsForWorkspace: (projectKey: string) => Promise<void>;
  sendJson: (res: ServerResponse, statusCode: number, data: unknown) => void;
  readJsonBody: <T>(req: IncomingMessage) => Promise<T>;
}

function isTemporarySessionWorkspace(workspaceDir: string, sessionId: string): boolean {
  return defaultProjectName(workspaceDir) === sessionId;
}

export function collectProjectSummaries(deps: Pick<ProjectsRouteDeps, "projectsStore" | "history" | "listActiveSessionWorkspaces">): ProjectSummary[] {
  const storedByKey = new Map(
    deps.projectsStore.listRecords().map((rec) => [rec.key, rec] as const),
  );
  const sessionsByProject = new Map<string, { workspaceDir: string; sessionIds: Set<string>; latestUpdatedAt: string }>();

  const registerSession = (sessionId: string, workspaceDir: string, updatedAt = "") => {
    if (!workspaceDir || isTemporarySessionWorkspace(workspaceDir, sessionId)) return;
    const key = normalizeProjectKey(workspaceDir);
    const entry = sessionsByProject.get(key) ?? {
      workspaceDir,
      sessionIds: new Set<string>(),
      latestUpdatedAt: updatedAt,
    };
    entry.sessionIds.add(sessionId);
    if (updatedAt && updatedAt > entry.latestUpdatedAt) {
      entry.latestUpdatedAt = updatedAt;
    }
    sessionsByProject.set(key, entry);
  };

  for (const item of deps.history.list()) {
    registerSession(item.sessionId, item.workspaceDir, item.updatedAt);
  }
  for (const active of deps.listActiveSessionWorkspaces()) {
    registerSession(active.sessionId, active.workspaceDir);
  }

  const allKeys = new Set<string>([...storedByKey.keys(), ...sessionsByProject.keys()]);
  const summaries: Array<{ summary: ProjectSummary; sortKey: string }> = [];

  for (const key of allKeys) {
    const record = storedByKey.get(key);
    const discovered = sessionsByProject.get(key);
    const workspaceDir = record?.workspaceDir || discovered?.workspaceDir;
    if (!workspaceDir) continue;
    const sessionCount = discovered?.sessionIds.size ?? 0;
    const summary = deps.projectsStore.toSummary(record, workspaceDir, sessionCount);
    const sortKey = discovered?.latestUpdatedAt || record?.updatedAt || record?.createdAt || "";
    summaries.push({ summary, sortKey });
  }

  return summaries
    .sort((a, b) => b.sortKey.localeCompare(a.sortKey) || a.summary.name.localeCompare(b.summary.name))
    .map((item) => item.summary);
}

export async function handleProjectsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: ProjectsRouteDeps,
): Promise<boolean> {
  const pathname = url.pathname;
  if (pathname !== "/api/projects") {
    return false;
  }

  try {
    // GET /api/projects
    if (req.method === "GET") {
      deps.sendJson(res, 200, {
        projects: collectProjectSummaries(deps),
      });
      return true;
    }

    // PATCH /api/projects
    if (req.method === "PATCH") {
      const body = await deps.readJsonBody<{
        workspaceDir?: unknown;
        displayName?: unknown;
        instructions?: unknown;
        notes?: unknown;
        defaultMode?: unknown;
        archived?: unknown;
      }>(req);

      if (typeof body.workspaceDir !== "string" || !body.workspaceDir.trim()) {
        throw new ProjectValidationError(400, "INVALID_WORKSPACE", "Missing 'workspaceDir'.");
      }

      const resolvedDir = deps.assertWorkspaceDirAllowed(body.workspaceDir);
      const patch: UpdateProjectPatch = {};
      if ("displayName" in body) patch.displayName = body.displayName as string | null;
      if ("instructions" in body) patch.instructions = body.instructions as string | null;
      if ("notes" in body) patch.notes = body.notes as string | null;
      if ("defaultMode" in body) patch.defaultMode = body.defaultMode as ProjectDefaultMode;
      if ("archived" in body) patch.archived = body.archived as boolean;

      const { record, runtimeChanged } = deps.projectsStore.upsert(resolvedDir, patch);
      if (runtimeChanged) {
        await deps.invalidateIdleSessionsForWorkspace(record.key);
      }

      const projects = collectProjectSummaries(deps);
      const project =
        projects.find((item) => item.key === record.key) ??
        deps.projectsStore.toSummary(record, resolvedDir, 0);

      deps.sendJson(res, 200, {
        project,
        projects,
      });
      return true;
    }

    // DELETE /api/projects
    if (req.method === "DELETE") {
      let rawWorkspaceDir = url.searchParams.get("workspaceDir") ?? "";
      if (!rawWorkspaceDir.trim()) {
        const body = await deps.readJsonBody<{ workspaceDir?: unknown }>(req);
        if (typeof body.workspaceDir === "string") {
          rawWorkspaceDir = body.workspaceDir;
        }
      }
      if (!rawWorkspaceDir.trim()) {
        throw new ProjectValidationError(400, "INVALID_WORKSPACE", "Missing 'workspaceDir'.");
      }

      const resolvedDir = deps.assertWorkspaceDirAllowed(rawWorkspaceDir);
      const targetKey = normalizeProjectKey(resolvedDir);

      // Collect all session IDs belonging to this project workspace (never deleting files on disk).
      const matchingSessionIds = new Set<string>();
      for (const item of deps.history.list()) {
        if (
          !isTemporarySessionWorkspace(item.workspaceDir, item.sessionId) &&
          normalizeProjectKey(item.workspaceDir) === targetKey
        ) {
          matchingSessionIds.add(item.sessionId);
        }
      }
      for (const active of deps.listActiveSessionWorkspaces()) {
        if (
          !isTemporarySessionWorkspace(active.workspaceDir, active.sessionId) &&
          normalizeProjectKey(active.workspaceDir) === targetKey
        ) {
          matchingSessionIds.add(active.sessionId);
        }
      }

      const deletedSessionIds: string[] = [];
      for (const sessionId of matchingSessionIds) {
        await deps.deleteSession(sessionId);
        deletedSessionIds.push(sessionId);
      }

      deps.projectsStore.remove(resolvedDir);

      deps.sendJson(res, 200, {
        removed: true,
        key: targetKey,
        workspaceDir: resolvedDir,
        deletedSessionIds,
        projects: collectProjectSummaries(deps),
      });
      return true;
    }

    return false;
  } catch (err) {
    if (err instanceof ProjectValidationError) {
      deps.sendJson(res, err.statusCode, { error: err.message, code: err.code });
      return true;
    }
    throw err;
  }
}
