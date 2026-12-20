import { authorizedBackendFetch, BACKEND_URL } from "./api";
import type { Profile, ProjectMetadata, SessionRecord } from "./types";
import { workspaceKey } from "./workbench";

export interface UpdateProjectInput {
  workspaceDir: string;
  displayName?: string | null;
  instructions?: string | null;
  notes?: string | null;
  defaultMode?: Profile;
  archived?: boolean;
}

export interface UpdateProjectResponse {
  project: ProjectMetadata;
  projects: ProjectMetadata[];
}

export interface RemoveProjectResponse {
  removed: boolean;
  key: string;
  workspaceDir: string;
  deletedSessionIds: string[];
  projects: ProjectMetadata[];
}

export interface SidebarProjectGroup {
  /** Normalized workspace key, or "" for temporary sessions. */
  key: string;
  workspaceDir: string;
  /** Displayed project name (custom alias if set, otherwise folder basename, or "临时会话"). */
  name: string;
  /** Default folder basename (for placeholder / reset hint). */
  defaultName: string;
  displayName: string;
  instructions: string;
  notes: string;
  defaultMode: Profile;
  archived: boolean;
  archivedAt?: string;
  items: SessionRecord[];
}

export interface PartitionedSidebarProjects {
  activeGroups: SidebarProjectGroup[];
  archivedGroups: SidebarProjectGroup[];
  activeProjectCount: number;
  archivedProjectCount: number;
}

export const PROJECT_MODE_OPTIONS: ReadonlyArray<{
  value: Profile;
  label: string;
  description: string;
}> = [
  {
    value: "full",
    label: "完整模式",
    description: "启用自定义数据科学工具与领域技能（推荐）",
  },
  {
    value: "tools-only",
    label: "仅工具",
    description: "仅启用 Python 执行、产物与实验工具",
  },
  {
    value: "skills-only",
    label: "仅技能",
    description: "仅加载数据科学工作流技能提示",
  },
  {
    value: "bare",
    label: "基础模式",
    description: "仅保留基础对话与通用文件能力",
  },
];

async function parseProjectError(resp: Response, fallback: string): Promise<string> {
  const errText = await resp.text().catch(() => "");
  if (!errText) return `${fallback} (${resp.status})`;
  try {
    const parsed = JSON.parse(errText) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // Keep raw text fallback
  }
  return errText;
}

export function defaultProjectBasename(dirPath: string): string {
  const cleaned = dirPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned || "临时会话";
}

export async function fetchProjects(): Promise<ProjectMetadata[]> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/projects`, {
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(await parseProjectError(resp, "无法加载项目列表"));
  }
  const data = (await resp.json()) as { projects?: ProjectMetadata[] };
  return Array.isArray(data.projects) ? data.projects : [];
}

export async function updateProject(
  input: UpdateProjectInput
): Promise<UpdateProjectResponse> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/projects`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!resp.ok) {
    throw new Error(await parseProjectError(resp, "保存项目设置失败"));
  }
  return (await resp.json()) as UpdateProjectResponse;
}

export async function removeProject(
  workspaceDir: string
): Promise<RemoveProjectResponse> {
  const qs = new URLSearchParams({ workspaceDir });
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/projects?${qs.toString()}`,
    {
      method: "DELETE",
    }
  );
  if (!resp.ok) {
    throw new Error(await parseProjectError(resp, "移除项目失败"));
  }
  return (await resp.json()) as RemoveProjectResponse;
}

/**
 * Syncs custom project display names onto loaded SessionRecords so both sidebar and
 * ChatPane workspace pill reflect updated aliases immediately.
 */
export function applyProjectDisplayNamesToSessions(
  sessions: SessionRecord[],
  projects: ProjectMetadata[]
): SessionRecord[] {
  if (projects.length === 0 || sessions.length === 0) return sessions;
  const byKey = new Map<string, ProjectMetadata>();
  for (const proj of projects) {
    byKey.set(workspaceKey(proj.workspaceDir), proj);
  }
  let changed = false;
  const next = sessions.map((session) => {
    if (session.temporary) return session;
    const key = workspaceKey(session.workspaceDir);
    const meta = byKey.get(key);
    const desiredName =
      meta?.displayName?.trim() || defaultProjectBasename(session.workspaceDir);
    if (session.workspaceName === desiredName) return session;
    changed = true;
    return { ...session, workspaceName: desiredName };
  });
  return changed ? next : sessions;
}

/**
 * Groups sessions and persisted project metadata into active vs archived sidebar groups.
 * Temporary sessions (key === "") are always placed at the end of `activeGroups`.
 */
export function partitionSidebarProjects(
  sessions: SessionRecord[],
  projects: ProjectMetadata[]
): PartitionedSidebarProjects {
  const metaByKey = new Map<string, ProjectMetadata>();
  for (const proj of projects) {
    metaByKey.set(workspaceKey(proj.workspaceDir), proj);
  }

  const groupMap = new Map<string, SidebarProjectGroup>();

  for (const session of sessions) {
    const key = session.temporary ? "" : workspaceKey(session.workspaceDir);
    let group = groupMap.get(key);
    if (!group) {
      if (key === "") {
        group = {
          key: "",
          workspaceDir: session.workspaceDir,
          name: "临时会话",
          defaultName: "临时会话",
          displayName: "",
          instructions: "",
          notes: "",
          defaultMode: "full",
          archived: false,
          items: [],
        };
      } else {
        const meta = metaByKey.get(key);
        const dir = meta?.workspaceDir || session.workspaceDir;
        const defaultName = defaultProjectBasename(dir);
        const displayName = meta?.displayName?.trim() || "";
        group = {
          key,
          workspaceDir: dir,
          name: displayName || defaultName,
          defaultName,
          displayName,
          instructions: meta?.instructions ?? "",
          notes: meta?.notes ?? "",
          defaultMode: meta?.defaultMode ?? "full",
          archived: Boolean(meta?.archived),
          archivedAt: meta?.archivedAt,
          items: [],
        };
      }
      groupMap.set(key, group);
    }
    group.items.push(session);
  }

  // Ensure persisted projects with 0 sessions remain visible so users can manage or chat in them.
  for (const [key, meta] of metaByKey.entries()) {
    if (groupMap.has(key)) continue;
    const defaultName = defaultProjectBasename(meta.workspaceDir);
    const displayName = meta.displayName?.trim() || "";
    groupMap.set(key, {
      key,
      workspaceDir: meta.workspaceDir,
      name: displayName || defaultName,
      defaultName,
      displayName,
      instructions: meta.instructions ?? "",
      notes: meta.notes ?? "",
      defaultMode: meta.defaultMode ?? "full",
      archived: Boolean(meta.archived),
      archivedAt: meta.archivedAt,
      items: [],
    });
  }

  const activeGroups: SidebarProjectGroup[] = [];
  const archivedGroups: SidebarProjectGroup[] = [];

  for (const group of groupMap.values()) {
    if (group.key !== "" && group.archived) {
      archivedGroups.push(group);
    } else {
      activeGroups.push(group);
    }
  }

  // Keep real projects before the temporary sessions group (matches groupSessions).
  activeGroups.sort((a, b) => Number(!a.key) - Number(!b.key));

  // Sort archived projects with most recently archived first.
  archivedGroups.sort((a, b) =>
    (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "") ||
    a.name.localeCompare(b.name)
  );

  return {
    activeGroups,
    archivedGroups,
    activeProjectCount: activeGroups.filter((g) => g.key !== "").length,
    archivedProjectCount: archivedGroups.length,
  };
}

/**
 * Selects a clean fallback active session when the currently active session belongs
 * to a project that was just archived or removed.
 */
export function pickFallbackSessionAfterProjectAction(params: {
  sessions: SessionRecord[];
  activeSessionId: string | null;
  affectedProjectKey: string;
  projects: ProjectMetadata[];
}): { shouldSwitch: boolean; nextSessionId: string | null } {
  const { sessions, activeSessionId, affectedProjectKey, projects } = params;
  if (!activeSessionId) {
    return { shouldSwitch: false, nextSessionId: null };
  }
  const current = sessions.find((s) => s.id === activeSessionId);
  if (!current || current.temporary) {
    return { shouldSwitch: false, nextSessionId: activeSessionId };
  }
  if (workspaceKey(current.workspaceDir) !== affectedProjectKey) {
    return { shouldSwitch: false, nextSessionId: activeSessionId };
  }

  const archivedKeys = new Set(
    projects
      .filter((p) => p.archived)
      .map((p) => workspaceKey(p.workspaceDir))
  );
  archivedKeys.add(affectedProjectKey);

  const fallback = sessions.find((s) => {
    if (s.deletion === "pending") return false;
    if (s.temporary) return true;
    return !archivedKeys.has(workspaceKey(s.workspaceDir));
  });

  return {
    shouldSwitch: true,
    nextSessionId: fallback?.id ?? null,
  };
}
