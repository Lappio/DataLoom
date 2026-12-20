import type { IncomingMessage, ServerResponse } from "node:http";
import type { PiLabConfig } from "../config.js";
import { McpManager } from "./mcp-manager.js";
import { PluginRegistry } from "./registry.js";
import { SkillsManager } from "./skills-manager.js";
import {
  type CreatePluginInput,
  type CreateSubAgentInput,
  ExtensionsError,
  type ExtensionsHubPayload,
  type PatchMcpServerInput,
  type UpdatePluginInput,
  type UpdateSubAgentInput,
  type UpsertMcpServerInput,
  type UpsertSkillInput,
} from "./types.js";

export interface ExtensionsRouteDeps {
  config: PiLabConfig;
  agentDir: string;
  sendJson: (res: ServerResponse, statusCode: number, data: unknown) => void;
  readJsonBody: <T>(req: IncomingMessage) => Promise<T>;
  onExtensionsMutated?: () => Promise<void> | void;
}

export function buildExtensionsHubPayload(
  config: PiLabConfig,
  agentDir: string,
  workspaceDir?: string,
): ExtensionsHubPayload {
  const registry = new PluginRegistry(config.pilabHomeDir);
  const skillsManager = new SkillsManager(config, registry);
  const mcpManager = new McpManager(agentDir);
  const projectTrusted = registry.isMcpProjectTrusted(workspaceDir);
  const projectMcp = mcpManager.getProjectMcpStatus(workspaceDir, projectTrusted);

  return {
    plugins: registry.listPlugins(),
    skills: skillsManager.listSkills(),
    subAgents: registry.listSubAgents(),
    mcpServers: mcpManager.listServers(workspaceDir, {
      projectTrusted,
      includeUntrustedProject: true,
    }),
    projectMcp,
    preferences: registry.getPreferences(),
  };
}

export async function handleExtensionsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: ExtensionsRouteDeps,
): Promise<boolean> {
  const pathname = url.pathname;
  if (pathname !== "/api/extensions" && !pathname.startsWith("/api/extensions/")) {
    return false;
  }

  const workspaceDir = url.searchParams.get("workspaceDir") ?? undefined;
  const registry = new PluginRegistry(deps.config.pilabHomeDir);
  const skillsManager = new SkillsManager(deps.config, registry);
  const mcpManager = new McpManager(deps.agentDir);

  const sendPayload = (statusCode = 200) => {
    deps.sendJson(res, statusCode, buildExtensionsHubPayload(deps.config, deps.agentDir, workspaceDir));
  };

  try {
    // GET /api/extensions
    if (req.method === "GET" && pathname === "/api/extensions") {
      sendPayload(200);
      return true;
    }

    // PATCH /api/extensions/preferences
    if (req.method === "PATCH" && pathname === "/api/extensions/preferences") {
      const body = await deps.readJsonBody<{ sidebarExtensionsCollapsed?: boolean }>(req);
      if (typeof body.sidebarExtensionsCollapsed !== "boolean") {
        throw new ExtensionsError(400, "Missing boolean 'sidebarExtensionsCollapsed'.");
      }
      registry.updatePreferences({
        sidebarExtensionsCollapsed: body.sidebarExtensionsCollapsed,
      });
      sendPayload(200);
      return true;
    }

    // POST /api/extensions/plugins
    if (req.method === "POST" && pathname === "/api/extensions/plugins") {
      const body = await deps.readJsonBody<CreatePluginInput>(req);
      registry.createPlugin(body);
      sendPayload(201);
      return true;
    }

    // PATCH/DELETE /api/extensions/plugins/:id
    const pluginMatch = pathname.match(/^\/api\/extensions\/plugins\/([^/]+)$/);
    if (pluginMatch) {
      const id = decodeURIComponent(pluginMatch[1]);
      if (req.method === "PATCH") {
        const body = await deps.readJsonBody<UpdatePluginInput>(req);
        const before = registry.getPlugin(id);
        const after = registry.updatePlugin(id, body);
        // Only invalidate idle sessions when runtime-affecting `enabled` actually changed;
        // pure UI preferences like `showInSidebar` must never close active kernels/sessions.
        if (before && before.enabled !== after.enabled) {
          await deps.onExtensionsMutated?.();
        }
        sendPayload(200);
        return true;
      }
      if (req.method === "DELETE") {
        const before = registry.getPlugin(id);
        registry.deletePlugin(id);
        if (before?.enabled) {
          await deps.onExtensionsMutated?.();
        }
        sendPayload(200);
        return true;
      }
    }

    // POST /api/extensions/skills
    if (req.method === "POST" && pathname === "/api/extensions/skills") {
      const body = await deps.readJsonBody<UpsertSkillInput>(req);
      skillsManager.upsertUserSkill(body);
      await deps.onExtensionsMutated?.();
      sendPayload(200);
      return true;
    }

    // GET/PATCH/DELETE /api/extensions/skills/:name
    const skillMatch = pathname.match(/^\/api\/extensions\/skills\/([^/]+)$/);
    if (skillMatch) {
      const name = decodeURIComponent(skillMatch[1]);
      if (req.method === "GET") {
        const skill = skillsManager.getSkill(name);
        deps.sendJson(res, 200, { skill });
        return true;
      }
      if (req.method === "PATCH") {
        const body = await deps.readJsonBody<{ enabled?: boolean }>(req);
        if (typeof body.enabled !== "boolean") {
          throw new ExtensionsError(400, "Missing boolean 'enabled'.");
        }
        skillsManager.setSkillEnabled(name, body.enabled);
        await deps.onExtensionsMutated?.();
        sendPayload(200);
        return true;
      }
      if (req.method === "DELETE") {
        skillsManager.deleteUserSkill(name);
        await deps.onExtensionsMutated?.();
        sendPayload(200);
        return true;
      }
    }

    // POST /api/extensions/subagents
    if (req.method === "POST" && pathname === "/api/extensions/subagents") {
      const body = await deps.readJsonBody<CreateSubAgentInput>(req);
      registry.createSubAgent(body);
      sendPayload(201);
      return true;
    }

    // PATCH/DELETE /api/extensions/subagents/:id
    const subAgentMatch = pathname.match(/^\/api\/extensions\/subagents\/([^/]+)$/);
    if (subAgentMatch) {
      const id = decodeURIComponent(subAgentMatch[1]);
      if (req.method === "PATCH") {
        const body = await deps.readJsonBody<UpdateSubAgentInput>(req);
        registry.updateSubAgent(id, body);
        sendPayload(200);
        return true;
      }
      if (req.method === "DELETE") {
        registry.deleteSubAgent(id);
        sendPayload(200);
        return true;
      }
    }

    // POST /api/extensions/mcp/trust — explicitly authorize or revoke project-level .pi/mcp.json
    if (req.method === "POST" && pathname === "/api/extensions/mcp/trust") {
      const body = await deps.readJsonBody<{ workspaceDir?: string; trusted?: boolean }>(req);
      const targetDir = body.workspaceDir?.trim() || workspaceDir?.trim();
      if (!targetDir) {
        throw new ExtensionsError(400, "Missing 'workspaceDir' for MCP project trust.");
      }
      if (typeof body.trusted !== "boolean") {
        throw new ExtensionsError(400, "Missing boolean 'trusted'.");
      }
      registry.setMcpProjectTrusted(targetDir, body.trusted);
      await deps.onExtensionsMutated?.();
      deps.sendJson(res, 200, buildExtensionsHubPayload(deps.config, deps.agentDir, targetDir));
      return true;
    }

    // POST /api/extensions/mcp
    if (req.method === "POST" && pathname === "/api/extensions/mcp") {
      const body = await deps.readJsonBody<UpsertMcpServerInput>(req);
      mcpManager.upsertServers(body);
      await deps.onExtensionsMutated?.();
      sendPayload(200);
      return true;
    }

    // PATCH/DELETE /api/extensions/mcp/:name
    const mcpMatch = pathname.match(/^\/api\/extensions\/mcp\/([^/]+)$/);
    if (mcpMatch) {
      const name = decodeURIComponent(mcpMatch[1]);
      const projectTrusted = registry.isMcpProjectTrusted(workspaceDir);
      if (req.method === "PATCH") {
        const body = await deps.readJsonBody<PatchMcpServerInput>(req);
        mcpManager.patchServer(name, body, workspaceDir, { projectTrusted });
        await deps.onExtensionsMutated?.();
        sendPayload(200);
        return true;
      }
      if (req.method === "DELETE") {
        const rawScope = url.searchParams.get("scope") ?? undefined;
        let scope: "global" | "project" | undefined;
        if (rawScope !== undefined && rawScope !== "") {
          if (rawScope !== "global" && rawScope !== "project") {
            throw new ExtensionsError(400, `Invalid scope "${rawScope}": expected "global" or "project".`);
          }
          scope = rawScope;
        }
        mcpManager.deleteServer(name, workspaceDir, { projectTrusted, scope });
        await deps.onExtensionsMutated?.();
        sendPayload(200);
        return true;
      }
    }

    deps.sendJson(res, 404, { error: `Extensions route not found: ${req.method} ${pathname}` });
    return true;
  } catch (err) {
    if (err instanceof ExtensionsError) {
      deps.sendJson(res, err.statusCode, { error: err.message });
      return true;
    }
    throw err;
  }
}
