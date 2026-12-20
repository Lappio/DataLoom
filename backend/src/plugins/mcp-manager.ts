import fs from "node:fs";
import path from "node:path";
import type {
  LoadedMcpConfig,
  McpExposure,
  McpServerConfig,
  McpServerEntry,
} from "@earendil-works/pi-coding-agent";
import {
  ExtensionsError,
  type McpServerItemRecord,
  type PatchMcpServerInput,
  type ProjectMcpTrustStatus,
  type UpsertMcpServerInput,
} from "./types.js";

const SERVER_NAME_REGEX = /^[A-Za-z0-9_-]+$/;
const MCP_EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];
const MCP_EXPOSURE_SET = new Set<string>(MCP_EXPOSURES);
const MCP_EXPOSURE_ALIASES: Record<string, McpExposure> = {
  "codemode-deferred": "codemode",
};
const OVERRIDE_KEYS = new Set(["enabled", "exposure", "toolExposure"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const STATELESS_PROTOCOL_VERSION = "2025-11-25";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function mcpNamespace(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

function isMcpServerOverride(entry: Record<string, unknown>): boolean {
  return entry.command === undefined && entry.url === undefined && entry.type === undefined;
}

function resolveExposureAlias(value: unknown): unknown {
  return typeof value === "string" ? (MCP_EXPOSURE_ALIASES[value] ?? value) : value;
}

function resolveExposureAliases(raw: Record<string, unknown>): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...raw };
  if (raw.exposure !== undefined) {
    resolved.exposure = resolveExposureAlias(raw.exposure);
  }
  if (isRecord(raw.toolExposure)) {
    resolved.toolExposure = Object.fromEntries(
      Object.entries(raw.toolExposure).map(([tool, entry]) => [tool, resolveExposureAlias(entry)]),
    );
  }
  return resolved;
}

/**
 * Validates one server entry matching `@earendil-works/pi-coding-agent` / `@earendil-works/pi-mcp`
 * `mcp.json` schema. Returns validated config copy or an error message string.
 */
export function validateMcpServerConfig(name: string, raw: unknown): McpServerConfig | string {
  if (!SERVER_NAME_REGEX.test(name)) {
    return `invalid server name "${name}" (use letters, digits, "_" and "-")`;
  }
  if (!isRecord(raw)) {
    return `server "${name}" must be an object`;
  }

  const entry = resolveExposureAliases(raw);
  const { enabled, timeout, description, protocol, exposure, toolExposure, type, url, command } = entry;

  if (enabled !== undefined && typeof enabled !== "boolean") {
    return `server "${name}": enabled must be a boolean`;
  }
  if (protocol !== undefined && protocol !== "auto" && protocol !== STATELESS_PROTOCOL_VERSION) {
    return `server "${name}": protocol must be "auto" or "${STATELESS_PROTOCOL_VERSION}"`;
  }
  if (description !== undefined && typeof description !== "string") {
    return `server "${name}": description must be a string`;
  }
  if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) {
    return `server "${name}": timeout must be a positive number of seconds`;
  }
  if (exposure !== undefined && (typeof exposure !== "string" || !MCP_EXPOSURE_SET.has(exposure))) {
    return `server "${name}": exposure must be one of ${MCP_EXPOSURES.map((v) => `"${v}"`).join(", ")}`;
  }
  if (toolExposure !== undefined) {
    if (!isRecord(toolExposure)) {
      return `server "${name}": toolExposure must map tool names to exposures`;
    }
    for (const [tool, value] of Object.entries(toolExposure)) {
      if (typeof value !== "string" || !MCP_EXPOSURE_SET.has(value)) {
        return `server "${name}": toolExposure "${tool}" must be one of ${MCP_EXPOSURES.map((v) => `"${v}"`).join(", ")}`;
      }
    }
  }

  if (type === "sse") {
    return `server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`;
  }

  if (typeof url === "string" && (type === undefined || type === "http" || type === "streamable-http")) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return `server "${name}": url must be an http or https URL`;
    }
    if (!/^https?:$/.test(parsedUrl.protocol)) {
      return `server "${name}": url must be an http or https URL`;
    }
    if (entry.headers !== undefined && !isStringRecord(entry.headers)) {
      return `server "${name}": headers must map names to strings`;
    }
    if (entry.auth !== undefined) {
      if (!isRecord(entry.auth) || typeof entry.auth.provider !== "string" || !entry.auth.provider) {
        return `server "${name}": auth.provider must be a provider name`;
      }
      if (parsedUrl.protocol !== "https:" && !LOOPBACK_HOSTS.has(parsedUrl.hostname)) {
        return `server "${name}": auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]`;
      }
    }
    return entry as unknown as McpServerConfig;
  }

  if (typeof command === "string" && command.trim() && (type === undefined || type === "stdio")) {
    if (entry.args !== undefined && !(Array.isArray(entry.args) && entry.args.every((a) => typeof a === "string"))) {
      return `server "${name}": args must be an array of strings`;
    }
    if (entry.env !== undefined && !isStringRecord(entry.env)) {
      return `server "${name}": env must map names to strings`;
    }
    if (entry.cwd !== undefined && typeof entry.cwd !== "string") {
      return `server "${name}": cwd must be a string`;
    }
    return entry as unknown as McpServerConfig;
  }

  return `server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`;
}

function readConfigFile(
  filePath: string,
  scope: "global" | "project",
  state: { servers: Map<string, McpServerEntry>; autoEnableCodemode?: boolean; errors: string[] },
): void {
  if (!fs.existsSync(filePath)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(fs.readFileSync(filePath, "utf-8")));
  } catch (error) {
    state.errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    state.errors.push(`${filePath}: expected an object with an "mcpServers" object`);
    return;
  }

  if (typeof parsed.autoEnableCodemode === "boolean") {
    state.autoEnableCodemode = parsed.autoEnableCodemode;
  } else if (parsed.autoEnableCodemode !== undefined) {
    state.errors.push(`${filePath}: autoEnableCodemode must be a boolean`);
  }

  const serversObj = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
  for (const [name, value] of Object.entries(serversObj)) {
    if (scope === "project" && isRecord(value) && isMcpServerOverride(value)) {
      const base = state.servers.get(name);
      const extra = Object.keys(value).filter((k) => !OVERRIDE_KEYS.has(k));
      if (!base) {
        state.errors.push(`${filePath}: server "${name}" needs "command" or "url", or a global server to override`);
      } else if (extra.length > 0) {
        state.errors.push(`${filePath}: server "${name}": an override can only set enabled, exposure, toolExposure`);
      } else {
        const merged = validateMcpServerConfig(name, { ...base.config, ...value });
        if (typeof merged === "string") {
          state.errors.push(`${filePath}: ${merged}`);
        } else {
          state.servers.set(name, { ...base, config: merged, override: filePath });
        }
      }
      continue;
    }

    const validated = validateMcpServerConfig(name, value);
    if (typeof validated === "string") {
      state.errors.push(`${filePath}: ${validated}`);
      continue;
    }
    const clash = [...state.servers.keys()].find(
      (other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
    );
    if (clash) {
      state.errors.push(`${filePath}: server "${name}" conflicts with "${clash}"`);
      continue;
    }
    if (scope === "project" && "url" in validated && (validated as { auth?: unknown }).auth) {
      state.errors.push(`${filePath}: server "${name}": auth is only allowed in the global mcp.json`);
      continue;
    }
    state.servers.set(name, { name, config: validated, source: filePath, scope });
  }
}

function editMcpServersFile(
  filePath: string,
  edit: (servers: Record<string, unknown> | undefined, parsed: Record<string, unknown>) => boolean,
): void {
  const text = fs.existsSync(filePath) ? stripBom(fs.readFileSync(filePath, "utf-8")) : undefined;
  let parsed: unknown;
  try {
    parsed = text === undefined ? {} : JSON.parse(text);
  } catch (err) {
    throw new ExtensionsError(
      400,
      `Failed to parse "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    throw new ExtensionsError(400, `${filePath}: expected an object with an "mcpServers" object`);
  }
  const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  if (!edit(servers, parsed)) return;

  const indent = (text && /^([ \t]+)\S/m.exec(text)?.[1]) || "  ";
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, indent) + "\n", "utf-8");
  fs.renameSync(tmpPath, filePath);
}

function toItemRecord(entry: McpServerEntry, projectTrusted: boolean): McpServerItemRecord {
  const cfg = entry.config;
  const isHttp = "url" in cfg && typeof cfg.url === "string";
  const exposure: McpExposure = cfg.exposure ?? "codemode";
  const enabled = cfg.enabled !== false;
  const scope: "global" | "project" = entry.scope === "project" ? "project" : "global";
  const trusted = scope === "global" ? true : projectTrusted;

  if (isHttp) {
    const headersKeys = cfg.headers ? Object.keys(cfg.headers).sort() : undefined;
    return {
      name: entry.name,
      transport: "http",
      url: cfg.url,
      ...(headersKeys && headersKeys.length > 0 ? { headersKeys } : {}),
      enabled,
      exposure,
      scope,
      source: entry.source,
      trusted,
      ...(cfg.description ? { description: cfg.description } : {}),
    };
  }

  const stdioCfg = cfg as {
    command: string;
    args?: string[];
    env?: Record<string, string>;
    description?: string;
  };
  const envKeys = stdioCfg.env ? Object.keys(stdioCfg.env).sort() : undefined;
  return {
    name: entry.name,
    transport: "stdio",
    command: stdioCfg.command,
    ...(stdioCfg.args && stdioCfg.args.length > 0 ? { args: [...stdioCfg.args] } : {}),
    ...(envKeys && envKeys.length > 0 ? { envKeys } : {}),
    enabled,
    exposure,
    scope,
    source: entry.source,
    trusted,
    ...(stdioCfg.description ? { description: stdioCfg.description } : {}),
  };
}

function inspectUntrustedProjectEntries(
  filePath: string,
  globalMap: Map<string, McpServerEntry>,
): McpServerItemRecord[] {
  if (!fs.existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(fs.readFileSync(filePath, "utf-8")));
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return [];

  const items: McpServerItemRecord[] = [];
  for (const [name, value] of Object.entries(parsed.mcpServers)) {
    if (isRecord(value) && isMcpServerOverride(value)) {
      const base = globalMap.get(name);
      const extra = Object.keys(value).filter((k) => !OVERRIDE_KEYS.has(k));
      if (!base || extra.length > 0) continue;
      const merged = validateMcpServerConfig(name, { ...base.config, ...value });
      if (typeof merged === "string") continue;
      items.push(
        toItemRecord(
          { name, config: merged, source: filePath, scope: "project", override: filePath },
          false,
        ),
      );
      continue;
    }

    const validated = validateMcpServerConfig(name, value);
    if (typeof validated === "string") continue;
    if ("url" in validated && (validated as { auth?: unknown }).auth) continue;
    items.push(
      toItemRecord({ name, config: validated, source: filePath, scope: "project" }, false),
    );
  }
  return items;
}

function hasProjectServerEntry(filePath: string | undefined, name: string): boolean {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(filePath, "utf-8")));
    if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return false;
    return Object.prototype.hasOwnProperty.call(parsed.mcpServers, name);
  } catch {
    return false;
  }
}

export class McpManager {
  readonly agentDir: string;
  readonly globalConfigPath: string;

  constructor(agentDir: string) {
    this.agentDir = path.resolve(agentDir);
    this.globalConfigPath = path.join(this.agentDir, "mcp.json");
  }

  projectConfigPath(workspaceDir?: string): string | undefined {
    const trimmed = workspaceDir?.trim();
    if (!trimmed) return undefined;
    return path.join(path.resolve(trimmed), ".pi", "mcp.json");
  }

  loadConfig(
    workspaceDir?: string,
    options: { trustProject?: boolean } = {},
  ): LoadedMcpConfig {
    const state: {
      servers: Map<string, McpServerEntry>;
      autoEnableCodemode?: boolean;
      errors: string[];
    } = { servers: new Map(), errors: [] };

    readConfigFile(this.globalConfigPath, "global", state);
    const projectConfig = this.projectConfigPath(workspaceDir);
    const trustProject = options.trustProject === true;
    if (trustProject && projectConfig) {
      readConfigFile(projectConfig, "project", state);
    }

    return {
      servers: [...state.servers.values()],
      ...(state.autoEnableCodemode === undefined
        ? {}
        : { autoEnableCodemode: state.autoEnableCodemode }),
      errors: state.errors,
      ...(trustProject && projectConfig && fs.existsSync(projectConfig) ? { projectConfig } : {}),
    };
  }

  getProjectMcpStatus(workspaceDir: string | undefined, trusted: boolean): ProjectMcpTrustStatus | null {
    const trimmed = workspaceDir?.trim();
    if (!trimmed) return null;
    const resolvedDir = path.resolve(trimmed);
    const configPath = this.projectConfigPath(resolvedDir)!;
    const exists = fs.existsSync(configPath);
    if (!exists) {
      return {
        workspaceDir: resolvedDir,
        configPath,
        exists: false,
        trusted,
        serverCount: 0,
      };
    }

    let rawCount = 0;
    try {
      const parsed = JSON.parse(stripBom(fs.readFileSync(configPath, "utf-8")));
      if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
        rawCount = Object.keys(parsed.mcpServers).length;
      }
    } catch {
      // Ignore parse error; count stays 0
    }

    return {
      workspaceDir: resolvedDir,
      configPath,
      exists: true,
      trusted,
      serverCount: rawCount,
    };
  }

  listServers(
    workspaceDir?: string,
    options: { projectTrusted?: boolean; includeUntrustedProject?: boolean } = {},
  ): McpServerItemRecord[] {
    const projectTrusted = options.projectTrusted === true;
    if (projectTrusted) {
      const loaded = this.loadConfig(workspaceDir, { trustProject: true });
      return loaded.servers
        .map((entry) => toItemRecord(entry, true))
        .sort((a, b) => a.name.localeCompare(b.name, "en"));
    }

    // Untrusted workspace: keep global servers completely intact (never overwritten or masked
    // by untrusted .pi/mcp.json entries or overrides) and surface untrusted project entries
    // separately with scope: "project", trusted: false.
    const globalLoaded = this.loadConfig(workspaceDir, { trustProject: false });
    const items = globalLoaded.servers.map((entry) => toItemRecord(entry, false));
    if (options.includeUntrustedProject === true) {
      const projectConfig = this.projectConfigPath(workspaceDir);
      if (projectConfig && fs.existsSync(projectConfig)) {
        const globalMap = new Map(globalLoaded.servers.map((entry) => [entry.name, entry]));
        items.push(...inspectUntrustedProjectEntries(projectConfig, globalMap));
      }
    }
    return items.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, "en");
      if (byName !== 0) return byName;
      if (a.scope === b.scope) return 0;
      return a.scope === "global" ? -1 : 1;
    });
  }

  getEnabledExposures(
    workspaceDir?: string,
    options: { trustProject?: boolean } = {},
  ): {
    hasEnabled: boolean;
    needsCodemode: boolean;
    needsToolSearch: boolean;
  } {
    const loaded = this.loadConfig(workspaceDir, options);
    let hasEnabled = false;
    let needsCodemode = false;
    let needsToolSearch = false;

    for (const entry of loaded.servers) {
      if (entry.config.enabled === false) continue;
      hasEnabled = true;
      const baseExposure: McpExposure = entry.config.exposure ?? "codemode";
      const allExposures = new Set<McpExposure>([
        baseExposure,
        ...Object.values(entry.config.toolExposure ?? {}),
      ]);
      if (allExposures.has("codemode")) needsCodemode = true;
      if (allExposures.has("deferred")) needsToolSearch = true;
    }

    return { hasEnabled, needsCodemode, needsToolSearch };
  }

  hasEnabledMcpServers(
    workspaceDir?: string,
    options: { trustProject?: boolean } = {},
  ): boolean {
    return this.getEnabledExposures(workspaceDir, options).hasEnabled;
  }

  upsertServers(input: UpsertMcpServerInput): McpServerItemRecord[] {
    if (typeof input.rawJson === "string" && input.rawJson.trim()) {
      return this.importRawJson(input.rawJson);
    }

    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new ExtensionsError(400, "MCP server 'name' (or 'rawJson') is required.");
    }

    const transport =
      input.transport ??
      (typeof input.url === "string" && input.url.trim() ? "http" : "stdio");

    const rawConfig: Record<string, unknown> = {};
    if (transport === "http") {
      rawConfig.url = typeof input.url === "string" ? input.url.trim() : "";
      if (input.headers && Object.keys(input.headers).length > 0) {
        rawConfig.headers = input.headers;
      }
    } else {
      rawConfig.command = typeof input.command === "string" ? input.command.trim() : "";
      if (Array.isArray(input.args) && input.args.length > 0) {
        rawConfig.args = input.args;
      }
      if (input.env && Object.keys(input.env).length > 0) {
        rawConfig.env = input.env;
      }
      if (typeof input.cwd === "string" && input.cwd.trim()) {
        rawConfig.cwd = input.cwd.trim();
      }
    }

    if (input.enabled === false) {
      rawConfig.enabled = false;
    }
    if (input.exposure && input.exposure !== "codemode") {
      rawConfig.exposure = input.exposure;
    }
    if (typeof input.description === "string" && input.description.trim()) {
      rawConfig.description = input.description.trim();
    }
    if (typeof input.timeout === "number") {
      rawConfig.timeout = input.timeout;
    }

    const validated = validateMcpServerConfig(name, rawConfig);
    if (typeof validated === "string") {
      throw new ExtensionsError(400, validated);
    }

    editMcpServersFile(this.globalConfigPath, (servers, parsed) => {
      const target = { ...(servers ?? {}) };
      const clash = Object.keys(target).find(
        (other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
      );
      if (clash) {
        throw new ExtensionsError(409, `MCP server "${name}" conflicts with "${clash}".`);
      }
      target[name] = validated;
      parsed.mcpServers = target;
      return true;
    });

    return this.listServers();
  }

  private importRawJson(rawJson: string): McpServerItemRecord[] {
    let parsedInput: unknown;
    try {
      parsedInput = JSON.parse(stripBom(rawJson));
    } catch (err) {
      throw new ExtensionsError(
        400,
        `Invalid MCP JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!isRecord(parsedInput)) {
      throw new ExtensionsError(400, 'Expected a JSON object with an "mcpServers" map.');
    }

    const candidateMap = isRecord(parsedInput.mcpServers)
      ? parsedInput.mcpServers
      : parsedInput;
    const entries = Object.entries(candidateMap);
    if (entries.length === 0) {
      throw new ExtensionsError(400, "No MCP server entries found in JSON.");
    }

    const validatedEntries: Array<[string, McpServerConfig]> = [];
    for (const [name, value] of entries) {
      const validated = validateMcpServerConfig(name, value);
      if (typeof validated === "string") {
        throw new ExtensionsError(400, validated);
      }
      validatedEntries.push([name, validated]);
    }

    editMcpServersFile(this.globalConfigPath, (servers, parsed) => {
      const target = { ...(servers ?? {}) };
      for (const [name, cfg] of validatedEntries) {
        const clash = Object.keys(target).find(
          (other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
        );
        if (clash) {
          throw new ExtensionsError(409, `MCP server "${name}" conflicts with "${clash}".`);
        }
        target[name] = cfg;
      }
      parsed.mcpServers = target;
      return true;
    });

    return this.listServers();
  }

  patchServer(
    name: string,
    patch: PatchMcpServerInput,
    workspaceDir?: string,
    options: { projectTrusted?: boolean } = {},
  ): void {
    if (patch.exposure !== undefined && !MCP_EXPOSURE_SET.has(patch.exposure)) {
      throw new ExtensionsError(
        400,
        `Invalid exposure "${patch.exposure}": expected one of ${MCP_EXPOSURES.join(", ")}.`,
      );
    }
    if (patch.scope !== undefined && patch.scope !== "global" && patch.scope !== "project") {
      throw new ExtensionsError(
        400,
        `Invalid scope "${String(patch.scope)}": expected "global" or "project".`,
      );
    }

    const projectTrusted = options.projectTrusted === true;
    const projectConfig = this.projectConfigPath(workspaceDir);
    const requestedScope = patch.scope;

    if (requestedScope === "global") {
      const globalLoaded = this.loadConfig(undefined, { trustProject: false });
      const globalFound = globalLoaded.servers.find((s) => s.name === name);
      if (!globalFound) {
        throw new ExtensionsError(404, `Global MCP server "${name}" not found.`);
      }
      if (projectTrusted && projectConfig) {
        const mergedLoaded = this.loadConfig(workspaceDir, { trustProject: true });
        const mergedFound = mergedLoaded.servers.find((s) => s.name === name);
        if (mergedFound?.override) {
          this.updateConfigEntry(mergedFound.override, name, patch, { override: true });
          return;
        }
      }
      this.updateConfigEntry(this.globalConfigPath, name, patch, { override: false });
      return;
    }

    if (requestedScope === "project") {
      if (!projectConfig || !hasProjectServerEntry(projectConfig, name)) {
        throw new ExtensionsError(404, `Project MCP server "${name}" not found.`);
      }
      if (!projectTrusted) {
        throw new ExtensionsError(
          403,
          `Project MCP server "${name}" belongs to an untrusted workspace. Authorize this project's MCP configuration first.`,
        );
      }
      const loaded = this.loadConfig(workspaceDir, { trustProject: true });
      const found = loaded.servers.find(
        (s) => s.name === name && (s.scope === "project" || s.override !== undefined),
      );
      if (!found) {
        throw new ExtensionsError(404, `Project MCP server "${name}" not found.`);
      }
      const targetPath = found.override ?? found.source;
      this.updateConfigEntry(targetPath, name, patch, { override: found.override !== undefined });
      return;
    }

    if (projectTrusted) {
      const loaded = this.loadConfig(workspaceDir, { trustProject: true });
      const found = loaded.servers.find((s) => s.name === name);
      if (!found) {
        throw new ExtensionsError(404, `MCP server "${name}" not found.`);
      }
      const targetPath = found.override ?? found.source;
      this.updateConfigEntry(targetPath, name, patch, { override: found.override !== undefined });
      return;
    }

    // Untrusted workspace with unspecified scope: manage global server if present;
    // never let an untrusted project entry shadow or block global server updates.
    const globalLoaded = this.loadConfig(undefined, { trustProject: false });
    const globalFound = globalLoaded.servers.find((s) => s.name === name);
    if (globalFound) {
      this.updateConfigEntry(this.globalConfigPath, name, patch, { override: false });
      return;
    }
    if (projectConfig && hasProjectServerEntry(projectConfig, name)) {
      throw new ExtensionsError(
        403,
        `Project MCP server "${name}" belongs to an untrusted workspace. Authorize this project's MCP configuration first.`,
      );
    }
    throw new ExtensionsError(404, `MCP server "${name}" not found.`);
  }

  updateConfigEntry(
    filePath: string,
    name: string,
    patch: { enabled?: boolean; exposure?: McpExposure },
    options: { override?: boolean } = {},
  ): void {
    editMcpServersFile(filePath, (servers, parsed) => {
      const nextServers = { ...(servers ?? {}) };
      let server = nextServers[name];
      if (server === undefined && options.override) {
        server = {};
        nextServers[name] = server;
      }
      if (!isRecord(server)) {
        throw new ExtensionsError(404, `${filePath} does not define MCP server "${name}".`);
      }
      const keepDefaults = isMcpServerOverride(server);
      const updated: Record<string, unknown> = { ...server };
      if (patch.enabled !== undefined) {
        if (patch.enabled && !keepDefaults) {
          delete updated.enabled;
        } else {
          updated.enabled = patch.enabled;
        }
      }
      if (patch.exposure !== undefined) {
        if (patch.exposure === "codemode" && !keepDefaults) {
          delete updated.exposure;
        } else {
          updated.exposure = patch.exposure;
        }
      }
      nextServers[name] = updated;
      parsed.mcpServers = nextServers;
      return true;
    });
  }

  deleteServer(
    name: string,
    workspaceDir?: string,
    options: { projectTrusted?: boolean; scope?: "global" | "project" } = {},
  ): void {
    const projectTrusted = options.projectTrusted === true;
    const requestedScope = options.scope;
    const projectConfig = this.projectConfigPath(workspaceDir);

    const removeFromFile = (targetFile: string) => {
      let removed = false;
      editMcpServersFile(targetFile, (servers, parsed) => {
        if (!servers || !Object.prototype.hasOwnProperty.call(servers, name)) return false;
        const next = { ...servers };
        delete next[name];
        parsed.mcpServers = next;
        removed = true;
        return true;
      });
      if (!removed) {
        throw new ExtensionsError(404, `MCP server "${name}" not found in ${targetFile}.`);
      }
    };

    if (requestedScope === "global") {
      const globalLoaded = this.loadConfig(undefined, { trustProject: false });
      const globalFound = globalLoaded.servers.find((s) => s.name === name);
      if (!globalFound) {
        throw new ExtensionsError(404, `Global MCP server "${name}" not found.`);
      }
      removeFromFile(this.globalConfigPath);
      return;
    }

    if (requestedScope === "project") {
      if (!projectConfig || !hasProjectServerEntry(projectConfig, name)) {
        throw new ExtensionsError(404, `Project MCP server "${name}" not found.`);
      }
      if (!projectTrusted) {
        throw new ExtensionsError(
          403,
          `Project MCP server "${name}" belongs to an untrusted workspace. Authorize this project's MCP configuration first.`,
        );
      }
      removeFromFile(projectConfig);
      return;
    }

    if (projectTrusted) {
      const loaded = this.loadConfig(workspaceDir, { trustProject: true });
      const found = loaded.servers.find((s) => s.name === name);
      if (!found) {
        throw new ExtensionsError(404, `MCP server "${name}" not found.`);
      }
      removeFromFile(found.source);
      return;
    }

    // Untrusted workspace with unspecified scope: delete global server if present;
    // never let an untrusted project entry block global deletion or be deleted untrusted.
    const globalLoaded = this.loadConfig(undefined, { trustProject: false });
    const globalFound = globalLoaded.servers.find((s) => s.name === name);
    if (globalFound) {
      removeFromFile(this.globalConfigPath);
      return;
    }
    if (projectConfig && hasProjectServerEntry(projectConfig, name)) {
      throw new ExtensionsError(
        403,
        `Project MCP server "${name}" belongs to an untrusted workspace. Authorize this project's MCP configuration first.`,
      );
    }
    throw new ExtensionsError(404, `MCP server "${name}" not found.`);
  }
}

export function hasEnabledMcpServers(
  agentDir: string,
  cwd?: string,
  options: { trustProject?: boolean } = {},
): boolean {
  return new McpManager(agentDir).hasEnabledMcpServers(cwd, options);
}
