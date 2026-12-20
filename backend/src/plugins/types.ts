import type { McpExposure } from "@earendil-works/pi-coding-agent";

export type PluginSurface = "sidebar-page" | "right-pane" | "slash-command" | "backend-extension";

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
  /** True for global servers or project servers whose workspace has been explicitly trusted. */
  trusted?: boolean;
}

export interface ProjectMcpTrustStatus {
  workspaceDir: string;
  configPath: string;
  exists: boolean;
  trusted: boolean;
  serverCount: number;
}

export interface ExtensionsHubPayload {
  plugins: PluginManifest[];
  skills: SkillItemRecord[];
  subAgents: SubAgentTemplateRecord[];
  mcpServers: McpServerItemRecord[];
  projectMcp?: ProjectMcpTrustStatus | null;
  preferences: ExtensionsUiPreferences;
}

export interface CreatePluginInput {
  id?: string;
  name: string;
  subtitle?: string;
  description?: string;
  version?: string;
  icon?: string;
  supportsSidebarPin?: boolean;
  surfaces?: PluginSurface[];
}

export interface UpdatePluginInput {
  enabled?: boolean;
  showInSidebar?: boolean;
}

export interface UpsertSkillInput {
  name: string;
  description?: string;
  content?: string;
}

export interface CreateSubAgentInput {
  id?: string;
  name: string;
  role?: string;
  description?: string;
  systemPrompt?: string;
  defaultModel?: { provider: string; model: string } | null;
  enabled?: boolean;
}

export interface UpdateSubAgentInput {
  name?: string;
  role?: string;
  description?: string;
  systemPrompt?: string;
  defaultModel?: { provider: string; model: string } | null;
  enabled?: boolean;
}

export interface UpsertMcpServerInput {
  /** Single-server creation/update */
  name?: string;
  transport?: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  exposure?: McpExposure;
  description?: string;
  timeout?: number;
  /** Bulk import raw JSON containing `{ mcpServers: { ... } }` or a map of server configs */
  rawJson?: string;
}

export interface PatchMcpServerInput {
  enabled?: boolean;
  exposure?: McpExposure;
  scope?: "global" | "project";
}

export class ExtensionsError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "ExtensionsError";
    this.statusCode = statusCode;
  }
}
