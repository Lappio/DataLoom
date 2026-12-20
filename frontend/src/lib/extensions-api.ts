import { authorizedBackendFetch, BACKEND_URL } from "./api";

export type PluginSurface =
  | "sidebar-page"
  | "right-pane"
  | "slash-command"
  | "backend-extension";

export interface PluginManifest {
  id: string;
  name: string;
  subtitle?: string;
  description: string;
  version: string;
  icon: string;
  builtin: boolean;
  enabled: boolean;
  surfaces: PluginSurface[];
  supportsSidebarPin: boolean;
  showInSidebar: boolean;
  sourcePath?: string;
}

export interface ExtensionsUiPreferences {
  sidebarExtensionsCollapsed: boolean;
}

export interface SkillItemRecord {
  name: string;
  description: string;
  source: "pilab" | "pilab-user";
  filePath: string;
  enabled: boolean;
  builtin: boolean;
  content?: string;
}

export interface SubAgentTemplateRecord {
  id: string;
  name: string;
  role: string;
  description: string;
  systemPrompt: string;
  defaultModel?: { provider: string; model: string } | null;
  builtin: boolean;
  enabled: boolean;
}

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

export interface McpServerItemRecord {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys?: string[];
  headersKeys?: string[];
  enabled: boolean;
  exposure: McpExposure;
  scope: "global" | "project";
  source: string;
  description?: string;
  trusted?: boolean;
}

export interface ProjectMcpTrustStatus {
  workspaceDir: string;
  configPath: string;
  exists: boolean;
  trusted: boolean;
  serverCount: number;
}

export interface ExtensionsStateResponse {
  plugins: PluginManifest[];
  skills: SkillItemRecord[];
  subAgents: SubAgentTemplateRecord[];
  mcpServers: McpServerItemRecord[];
  projectMcp?: ProjectMcpTrustStatus | null;
  preferences: ExtensionsUiPreferences;
}

export const SIDEBAR_EXTENSIONS_COLLAPSED_STORAGE_KEY =
  "pilab-sidebar-extensions-collapsed";

export const DEFAULT_EXTENSIONS_STATE: ExtensionsStateResponse = {
  plugins: [
    {
      id: "pilab-context",
      name: "上下文洞察",
      subtitle: "dsh-context",
      description:
        "实时洞察会话上下文六大类构成、Token 与耗时联动、演化时间线、手动压缩与剪枝，以及跨会话热力图分析。",
      version: "0.4.0",
      icon: "context-insights",
      builtin: true,
      enabled: true,
      surfaces: [
        "sidebar-page",
        "right-pane",
        "slash-command",
        "backend-extension",
      ],
      supportsSidebarPin: true,
      showInSidebar: true,
    },
    {
      id: "pilab-swarm",
      name: "蜂群协作",
      subtitle: "Swarm Multi-Agent",
      description:
        "多智能体协作编排面板，支持 Coordinator + Workers 分工执行、共享消息板与独立工作区隔离。",
      version: "0.4.0",
      icon: "swarm",
      builtin: true,
      enabled: true,
      surfaces: ["right-pane", "slash-command"],
      supportsSidebarPin: false,
      showInSidebar: false,
    },
  ],
  skills: [],
  subAgents: [],
  mcpServers: [],
  preferences: {
    sidebarExtensionsCollapsed: false,
  },
};

export function readCachedSidebarExtensionsCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem(SIDEBAR_EXTENSIONS_COLLAPSED_STORAGE_KEY) ===
      "1"
    );
  } catch {
    return false;
  }
}

export function writeCachedSidebarExtensionsCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      SIDEBAR_EXTENSIONS_COLLAPSED_STORAGE_KEY,
      collapsed ? "1" : "0"
    );
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function getSidebarPinCandidates(
  plugins: PluginManifest[]
): PluginManifest[] {
  return plugins.filter((plugin) => plugin.enabled && plugin.supportsSidebarPin);
}

export function getSidebarPinnedPlugins(
  plugins: PluginManifest[]
): PluginManifest[] {
  return plugins.filter(
    (plugin) =>
      plugin.enabled && plugin.supportsSidebarPin && plugin.showInSidebar
  );
}

export function isPluginEnabled(
  plugins: PluginManifest[],
  pluginId: string
): boolean {
  const found = plugins.find((plugin) => plugin.id === pluginId);
  return Boolean(found?.enabled);
}

export type ExtensionsFilterMode = "all" | "enabled";

export interface FilteredExtensionsSections {
  plugins: PluginManifest[];
  skills: SkillItemRecord[];
  subAgents: SubAgentTemplateRecord[];
  mcpServers: McpServerItemRecord[];
}

export function filterExtensionsByQuery(
  state: ExtensionsStateResponse,
  query: string,
  filterMode: ExtensionsFilterMode = "all"
): FilteredExtensionsSections {
  const needle = query.trim().toLowerCase();
  const matchesText = (...fields: Array<string | undefined | null>) => {
    if (!needle) return true;
    return fields.some(
      (field) => typeof field === "string" && field.toLowerCase().includes(needle)
    );
  };

  const plugins = state.plugins.filter((item) => {
    if (filterMode === "enabled" && !item.enabled) return false;
    return matchesText(
      item.id,
      item.name,
      item.subtitle,
      item.description,
      item.version
    );
  });

  const skills = state.skills.filter((item) => {
    if (filterMode === "enabled" && !item.enabled) return false;
    return matchesText(item.name, item.description, item.source, item.filePath);
  });

  const subAgents = state.subAgents.filter((item) => {
    if (filterMode === "enabled" && !item.enabled) return false;
    return matchesText(
      item.id,
      item.name,
      item.role,
      item.description,
      item.systemPrompt,
      item.defaultModel?.provider,
      item.defaultModel?.model
    );
  });

  const mcpServers = state.mcpServers.filter((item) => {
    if (filterMode === "enabled" && !item.enabled) return false;
    return matchesText(
      item.name,
      item.transport,
      item.command,
      item.args?.join(" "),
      item.url,
      item.exposure,
      item.scope,
      item.description
    );
  });

  return { plugins, skills, subAgents, mcpServers };
}

export function parseContextSlashCommand(input: string): {
  isContextCommand: boolean;
  args: string;
} {
  const trimmed = input.trim();
  const match = /^\/context(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) {
    return { isContextCommand: false, args: "" };
  }
  return {
    isContextCommand: true,
    args: (match[1] ?? "").trim(),
  };
}

export function parseKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (key) {
      result[key] = value;
    }
  }
  return result;
}

async function parseApiError(resp: Response, fallback: string): Promise<string> {
  const text = await resp.text().catch(() => "");
  if (!text) return `${fallback} (${resp.status})`;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    // Keep plain error text
  }
  return text;
}

function workspaceQuery(workspaceDir?: string): string {
  return workspaceDir
    ? `?workspaceDir=${encodeURIComponent(workspaceDir)}`
    : "";
}

export async function fetchExtensionsState(
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/extensions${qs}`, {
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "加载扩展插件状态失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function updateExtensionsPreferences(
  patch: Partial<ExtensionsUiPreferences>,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/preferences${qs}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "更新扩展偏好设置失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function updateExtensionPlugin(
  id: string,
  patch: { enabled?: boolean; showInSidebar?: boolean },
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/plugins/${encodeURIComponent(id)}${qs}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "更新插件状态失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function createLocalPlugin(
  payload: {
    id: string;
    name: string;
    description: string;
    icon?: string;
    supportsSidebarPin?: boolean;
  },
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/plugins${qs}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "创建本地插件失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function deleteLocalPlugin(
  id: string,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/plugins/${encodeURIComponent(id)}${qs}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "卸载本地插件失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function fetchSkillDetail(name: string): Promise<SkillItemRecord> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/skills/${encodeURIComponent(name)}`,
    { cache: "no-store" }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "读取技能详情失败"));
  }
  const data = (await resp.json()) as
    | SkillItemRecord
    | { skill?: SkillItemRecord };
  if (data && typeof data === "object" && "skill" in data && data.skill) {
    return data.skill;
  }
  return data as SkillItemRecord;
}

export async function saveUserSkill(
  payload: {
    name: string;
    description: string;
    content: string;
  },
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/skills${qs}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "保存技能失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function toggleExtensionSkill(
  name: string,
  enabled: boolean,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/skills/${encodeURIComponent(name)}${qs}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "切换技能状态失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function deleteUserSkill(
  name: string,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/skills/${encodeURIComponent(name)}${qs}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "删除技能失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function createSubAgentTemplate(
  payload: {
    id?: string;
    name: string;
    role: string;
    description: string;
    systemPrompt: string;
    defaultModel?: { provider: string; model: string } | null;
    enabled?: boolean;
  },
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/subagents${qs}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "创建自定义子 Agent 失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function updateSubAgentTemplate(
  id: string,
  patch: Partial<{
    name: string;
    role: string;
    description: string;
    systemPrompt: string;
    defaultModel: { provider: string; model: string } | null;
    enabled: boolean;
  }>,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/subagents/${encodeURIComponent(id)}${qs}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "更新自定义子 Agent 失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function deleteSubAgentTemplate(
  id: string,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceQuery(workspaceDir);
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/subagents/${encodeURIComponent(id)}${qs}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "删除自定义子 Agent 失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export type SaveMcpServerPayload =
  | {
      name: string;
      transport: "stdio" | "http";
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      enabled?: boolean;
      exposure?: McpExposure;
      description?: string;
    }
  | {
      rawJson: string;
    };

export async function setMcpProjectTrust(
  workspaceDir: string,
  trusted: boolean
): Promise<ExtensionsStateResponse> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/extensions/mcp/trust`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceDir, trusted }),
  });
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "更新项目 MCP 授权状态失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function saveMcpServer(
  payload: SaveMcpServerPayload,
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceDir
    ? `?workspaceDir=${encodeURIComponent(workspaceDir)}`
    : "";
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/extensions/mcp${qs}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "保存 MCP 服务器失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function updateMcpServer(
  name: string,
  patch: {
    enabled?: boolean;
    exposure?: McpExposure;
    scope?: "global" | "project";
  },
  workspaceDir?: string
): Promise<ExtensionsStateResponse> {
  const qs = workspaceDir
    ? `?workspaceDir=${encodeURIComponent(workspaceDir)}`
    : "";
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/mcp/${encodeURIComponent(name)}${qs}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "更新 MCP 服务器配置失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}

export async function deleteMcpServer(
  name: string,
  workspaceDir?: string,
  scope?: "global" | "project"
): Promise<ExtensionsStateResponse> {
  const params = new URLSearchParams();
  if (workspaceDir) params.set("workspaceDir", workspaceDir);
  if (scope) params.set("scope", scope);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/extensions/mcp/${encodeURIComponent(name)}${qs}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(await parseApiError(resp, "删除 MCP 服务器失败"));
  }
  return (await resp.json()) as ExtensionsStateResponse;
}
