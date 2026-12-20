import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { createPiLabAgent } from "../src/core/agent-factory.js";
import { discoverSkills } from "../src/core/resources.js";
import { hasEnabledMcpServers, McpManager, validateMcpServerConfig } from "../src/plugins/mcp-manager.js";
import { PluginRegistry } from "../src/plugins/registry.js";
import { SkillsManager } from "../src/plugins/skills-manager.js";
import { ExtensionsError, type ExtensionsHubPayload } from "../src/plugins/types.js";
import { createBackendServer } from "../src/server.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function listen(server: http.Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("PluginRegistry persists built-in overrides, sidebar preferences, local plugins, and sub-agents", (t) => {
  const homeDir = makeTempDir("pilab-ext-reg-");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const registry = new PluginRegistry(homeDir);
  const initial = registry.listPlugins();
  assert.equal(initial.length, 2);

  const ctxPlugin = initial.find((p) => p.id === "pilab-context");
  const swarmPlugin = initial.find((p) => p.id === "pilab-swarm");
  assert.ok(ctxPlugin);
  assert.ok(swarmPlugin);
  assert.equal(ctxPlugin.name, "上下文洞察");
  assert.equal(ctxPlugin.subtitle, "dsh-context");
  assert.equal(ctxPlugin.supportsSidebarPin, true);
  assert.equal(ctxPlugin.showInSidebar, true);
  assert.equal(ctxPlugin.icon, "context-insights");
  assert.deepEqual(ctxPlugin.surfaces, [
    "sidebar-page",
    "right-pane",
    "slash-command",
    "backend-extension",
  ]);
  assert.equal(swarmPlugin.name, "蜂群协作");
  assert.equal(swarmPlugin.supportsSidebarPin, false);
  assert.equal(swarmPlugin.showInSidebar, false);

  // Preferences persistence
  assert.equal(registry.getPreferences().sidebarExtensionsCollapsed, false);
  registry.updatePreferences({ sidebarExtensionsCollapsed: true });
  assert.equal(new PluginRegistry(homeDir).getPreferences().sidebarExtensionsCollapsed, true);

  // Plugin overrides persistence + non-pinnable guard
  registry.updatePlugin("pilab-context", { showInSidebar: false, enabled: false });
  registry.updatePlugin("pilab-swarm", { showInSidebar: true });

  const reloaded = new PluginRegistry(homeDir);
  assert.equal(reloaded.getPlugin("pilab-context")?.showInSidebar, false);
  assert.equal(reloaded.getPlugin("pilab-context")?.enabled, false);
  assert.equal(reloaded.isPluginEnabled("pilab-context"), false);
  assert.equal(reloaded.getPlugin("pilab-swarm")?.showInSidebar, false);

  // Built-in plugin cannot be deleted
  assert.throws(
    () => reloaded.deletePlugin("pilab-context"),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 400,
  );

  // Create, scan, conflict-check, and delete custom plugin
  const created = reloaded.createPlugin({
    id: "custom-viz",
    name: "Custom Visualizer",
    description: "Interactive diagnostic visualizer",
    supportsSidebarPin: true,
    icon: "sparkles",
  });
  assert.equal(created.id, "custom-viz");
  assert.equal(created.builtin, false);
  assert.equal(created.supportsSidebarPin, true);
  assert.equal(created.showInSidebar, false);
  assert.ok(created.sourcePath && fs.existsSync(path.join(created.sourcePath, "plugin.json")));

  assert.throws(
    () => reloaded.createPlugin({ id: "custom-viz", name: "Duplicate" }),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 409,
  );

  reloaded.updatePlugin("custom-viz", { showInSidebar: true });
  assert.equal(new PluginRegistry(homeDir).getPlugin("custom-viz")?.showInSidebar, true);

  reloaded.deletePlugin("custom-viz");
  assert.equal(new PluginRegistry(homeDir).getPlugin("custom-viz"), undefined);

  // Sub-agent templates CRUD + builtin protection
  const initialAgents = reloaded.listSubAgents();
  assert.ok(initialAgents.length >= 3);
  const customAgent = reloaded.createSubAgent({
    id: "feature-hunter",
    name: "Feature Hunter",
    role: "fe",
    description: "Generates candidate features",
    systemPrompt: "Design domain features carefully.",
    defaultModel: { provider: "openai", model: "gpt-4o" },
  });
  assert.equal(customAgent.id, "feature-hunter");
  assert.equal(customAgent.builtin, false);
  assert.deepEqual(customAgent.defaultModel, { provider: "openai", model: "gpt-4o" });

  const patchedAgent = reloaded.updateSubAgent("feature-hunter", {
    enabled: false,
    description: "Paused feature generator",
  });
  assert.equal(patchedAgent.enabled, false);
  assert.equal(patchedAgent.description, "Paused feature generator");

  assert.throws(
    () => reloaded.deleteSubAgent("ds-eda"),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 400,
  );
  reloaded.deleteSubAgent("feature-hunter");
  assert.equal(
    new PluginRegistry(homeDir).listSubAgents().find((a) => a.id === "feature-hunter"),
    undefined,
  );
});

test("SkillsManager CRUD and discoverSkills ablation isolation", (t) => {
  const homeDir = makeTempDir("pilab-ext-skills-");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const cfg = loadConfig({ pilabHomeDir: homeDir });
  const registry = new PluginRegistry(homeDir);
  const manager = new SkillsManager(cfg, registry);

  const initialSkills = manager.listSkills();
  assert.ok(initialSkills.some((s) => s.name === "eda" && s.builtin && s.enabled));

  // Create user skill and read it back
  const created = manager.upsertUserSkill({
    name: "Time Series Check",
    description: "Check stationarity and temporal leakage before forecasting.",
    content: "# Time Series Check\nAlways split chronologically.",
  });
  assert.equal(created.name, "time-series-check");
  assert.equal(created.builtin, false);
  assert.equal(created.source, "pilab-user");
  assert.ok(created.content?.includes("Always split chronologically."));
  assert.ok(fs.existsSync(path.join(homeDir, "skills", "time-series-check", "SKILL.md")));

  // Normal discovery includes both built-in and user skill
  const normalBefore = discoverSkills(cfg, false).map((s) => s.name);
  assert.ok(normalBefore.includes("eda"));
  assert.ok(normalBefore.includes("time-series-check"));

  // Disable built-in "eda" and user "time-series-check"
  manager.setSkillEnabled("eda", false);
  manager.setSkillEnabled("time-series-check", false);

  const normalAfter = discoverSkills(cfg, false).map((s) => s.name);
  assert.ok(!normalAfter.includes("eda"));
  assert.ok(!normalAfter.includes("time-series-check"));

  // Ablation / experiment mode (builtinsOnly = true) ignores disabledSkills AND excludes user skills!
  const ablationSkills = discoverSkills(cfg, true).map((s) => s.name);
  assert.ok(ablationSkills.includes("eda"), "ablation mode must retain disabled built-in skills");
  assert.ok(!ablationSkills.includes("time-series-check"), "ablation mode must exclude user skills");

  // Cannot overwrite or delete built-in skills
  assert.throws(
    () =>
      manager.upsertUserSkill({
        name: "eda",
        description: "Attempt to overwrite builtin",
        content: "nope",
      }),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 400,
  );
  assert.throws(
    () => manager.deleteUserSkill("eda"),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 400,
  );

  // Delete user skill cleanly
  manager.deleteUserSkill("time-series-check");
  assert.ok(!manager.listSkills().some((s) => s.name === "time-series-check"));
  assert.ok(!fs.existsSync(path.join(homeDir, "skills", "time-series-check")));
});

test("McpManager validates, redacts secrets, supports project overrides, rawJson import, and CRUD", (t) => {
  const root = makeTempDir("pilab-ext-mcp-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const agentDir = path.join(root, "agent");
  const workspaceDir = path.join(root, "project");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, ".pi"), { recursive: true });

  // Schema validator checks
  assert.equal(typeof validateMcpServerConfig("bad name!", { command: "node" }), "string");
  assert.equal(typeof validateMcpServerConfig("legacy", { type: "sse", url: "https://a.test" }), "string");
  assert.equal(typeof validateMcpServerConfig("badurl", { url: "ftp://example.com" }), "string");
  assert.equal(typeof validateMcpServerConfig("badexp", { command: "node", exposure: "invalid" }), "string");
  assert.equal(typeof validateMcpServerConfig("empty", {}), "string");

  const manager = new McpManager(agentDir);
  assert.equal(hasEnabledMcpServers(agentDir, workspaceDir), false);

  // Add stdio server with secret env
  manager.upsertServers({
    name: "local-fs",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    env: { SECRET_TOKEN: "super-secret-value", WORKSPACE_MODE: "ro" },
    exposure: "direct",
    description: "Local filesystem tools",
  });

  // Add HTTP server via rawJson bulk import with Authorization header
  manager.upsertServers({
    rawJson: JSON.stringify({
      mcpServers: {
        docs_api: {
          url: "https://docs.example.com/mcp",
          headers: { Authorization: "Bearer top-secret-token" },
          exposure: "deferred",
        },
      },
    }),
  });

  assert.equal(hasEnabledMcpServers(agentDir, workspaceDir), true);
  const exposures = manager.getEnabledExposures(workspaceDir);
  assert.equal(exposures.hasEnabled, true);
  assert.equal(exposures.needsToolSearch, true);

  // Ensure secrets are NOT exposed in listServers output
  const listed = manager.listServers(workspaceDir);
  assert.equal(listed.length, 2);
  const serialized = JSON.stringify(listed);
  assert.ok(!serialized.includes("super-secret-value"));
  assert.ok(!serialized.includes("top-secret-token"));

  const fsServer = listed.find((s) => s.name === "local-fs");
  const docsServer = listed.find((s) => s.name === "docs_api");
  assert.deepEqual(fsServer?.envKeys, ["SECRET_TOKEN", "WORKSPACE_MODE"]);
  assert.equal(fsServer?.exposure, "direct");
  assert.deepEqual(docsServer?.headersKeys, ["Authorization"]);
  assert.equal(docsServer?.transport, "http");

  // Namespace clash protection (docs-api clashes with docs_api)
  assert.throws(
    () =>
      manager.upsertServers({
        name: "docs-api",
        transport: "http",
        url: "https://other.example.com/mcp",
      }),
    (err: unknown) => err instanceof ExtensionsError && err.statusCode === 409,
  );

  // Project-level override in <workspace>/.pi/mcp.json is ignored until project is explicitly trusted
  fs.writeFileSync(
    path.join(workspaceDir, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { "local-fs": { enabled: false } } }, null, 2),
    "utf-8",
  );
  assert.equal(manager.listServers(workspaceDir).find((s) => s.name === "local-fs")?.enabled, true);
  assert.equal(
    manager.listServers(workspaceDir, { projectTrusted: true }).find((s) => s.name === "local-fs")?.enabled,
    false,
  );
  assert.equal(manager.listServers().find((s) => s.name === "local-fs")?.enabled, true);

  // Patch & delete global server
  manager.patchServer("docs_api", { enabled: false, exposure: "hidden" });
  const patchedDocs = manager.listServers().find((s) => s.name === "docs_api");
  assert.equal(patchedDocs?.enabled, false);
  assert.equal(patchedDocs?.exposure, "hidden");

  manager.deleteServer("docs_api");
  assert.equal(manager.listServers().find((s) => s.name === "docs_api"), undefined);
});

test("HTTP /api/extensions endpoints handle full lifecycle and return refreshed payload", async (t) => {
  const root = makeTempDir("pilab-ext-http-");
  const { server, authToken, shutdownAll } = createBackendServer({
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: path.join(root, "workspace"),
  });
  const baseUrl = await listen(server);
  const authHeader = { "X-PiLab-Token": authToken };
  const jsonHeaders = { "Content-Type": "application/json", "X-PiLab-Token": authToken };
  t.after(async () => {
    await shutdownAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. GET /api/extensions
  const resGet = await fetch(`${baseUrl}/api/extensions`, { headers: authHeader });
  assert.equal(resGet.status, 200);
  const initial = (await resGet.json()) as ExtensionsHubPayload;
  assert.equal(initial.preferences.sidebarExtensionsCollapsed, false);
  assert.ok(initial.plugins.some((p) => p.id === "pilab-context"));
  assert.ok(initial.skills.some((s) => s.name === "eda"));

  // 2. PATCH /api/extensions/preferences
  const resPref = await fetch(`${baseUrl}/api/extensions/preferences`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ sidebarExtensionsCollapsed: true }),
  });
  assert.equal(resPref.status, 200);
  const afterPref = (await resPref.json()) as ExtensionsHubPayload;
  assert.equal(afterPref.preferences.sidebarExtensionsCollapsed, true);

  // 3. POST / PATCH / DELETE /api/extensions/plugins
  const resCreatePlugin = await fetch(`${baseUrl}/api/extensions/plugins`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      id: "demo-plugin",
      name: "Demo Plugin",
      description: "Test local plugin",
      supportsSidebarPin: true,
    }),
  });
  assert.equal(resCreatePlugin.status, 201);
  const afterCreatePlugin = (await resCreatePlugin.json()) as ExtensionsHubPayload;
  assert.ok(afterCreatePlugin.plugins.some((p) => p.id === "demo-plugin"));

  const resPatchPlugin = await fetch(`${baseUrl}/api/extensions/plugins/demo-plugin`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ showInSidebar: true }),
  });
  assert.equal(resPatchPlugin.status, 200);
  const afterPatchPlugin = (await resPatchPlugin.json()) as ExtensionsHubPayload;
  assert.equal(afterPatchPlugin.plugins.find((p) => p.id === "demo-plugin")?.showInSidebar, true);

  const resDeleteBuiltin = await fetch(`${baseUrl}/api/extensions/plugins/pilab-context`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(resDeleteBuiltin.status, 400);

  const resDeletePlugin = await fetch(`${baseUrl}/api/extensions/plugins/demo-plugin`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(resDeletePlugin.status, 200);
  const afterDeletePlugin = (await resDeletePlugin.json()) as ExtensionsHubPayload;
  assert.ok(!afterDeletePlugin.plugins.some((p) => p.id === "demo-plugin"));

  // 4. Skills CRUD + GET detail
  const resCreateSkill = await fetch(`${baseUrl}/api/extensions/skills`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      name: "sql-audit",
      description: "Audit SQL joins for fan-out duplicates.",
      content: "# SQL Audit\nVerify row counts before and after every join.",
    }),
  });
  assert.equal(resCreateSkill.status, 200);
  const afterCreateSkill = (await resCreateSkill.json()) as ExtensionsHubPayload;
  assert.ok(afterCreateSkill.skills.some((s) => s.name === "sql-audit" && s.enabled));

  const resSkillDetail = await fetch(`${baseUrl}/api/extensions/skills/sql-audit`, {
    headers: authHeader,
  });
  assert.equal(resSkillDetail.status, 200);
  const detailJson = (await resSkillDetail.json()) as { skill: { name: string; content?: string } };
  assert.equal(detailJson.skill.name, "sql-audit");
  assert.ok(detailJson.skill.content?.includes("Verify row counts"));

  const resToggleSkill = await fetch(`${baseUrl}/api/extensions/skills/sql-audit`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(resToggleSkill.status, 200);
  const afterToggleSkill = (await resToggleSkill.json()) as ExtensionsHubPayload;
  assert.equal(afterToggleSkill.skills.find((s) => s.name === "sql-audit")?.enabled, false);

  const resDeleteSkill = await fetch(`${baseUrl}/api/extensions/skills/sql-audit`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(resDeleteSkill.status, 200);
  const afterDeleteSkill = (await resDeleteSkill.json()) as ExtensionsHubPayload;
  assert.ok(!afterDeleteSkill.skills.some((s) => s.name === "sql-audit"));

  // 5. Sub-agents CRUD
  const resCreateAgent = await fetch(`${baseUrl}/api/extensions/subagents`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      id: "sql-analyst",
      name: "SQL Analyst",
      role: "sql",
      description: "Writes analytical SQL queries",
      systemPrompt: "Use CTEs and verify counts.",
    }),
  });
  assert.equal(resCreateAgent.status, 201);
  const afterCreateAgent = (await resCreateAgent.json()) as ExtensionsHubPayload;
  assert.ok(afterCreateAgent.subAgents.some((a) => a.id === "sql-analyst"));

  const resPatchAgent = await fetch(`${baseUrl}/api/extensions/subagents/sql-analyst`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(resPatchAgent.status, 200);
  const afterPatchAgent = (await resPatchAgent.json()) as ExtensionsHubPayload;
  assert.equal(afterPatchAgent.subAgents.find((a) => a.id === "sql-analyst")?.enabled, false);

  const resDeleteAgent = await fetch(`${baseUrl}/api/extensions/subagents/sql-analyst`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(resDeleteAgent.status, 200);
  const afterDeleteAgent = (await resDeleteAgent.json()) as ExtensionsHubPayload;
  assert.ok(!afterDeleteAgent.subAgents.some((a) => a.id === "sql-analyst"));

  // 6. MCP CRUD
  const resAddMcp = await fetch(`${baseUrl}/api/extensions/mcp`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      name: "sqlite",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sqlite"],
      env: { DB_PASSWORD: "hidden-password" },
      exposure: "codemode",
    }),
  });
  assert.equal(resAddMcp.status, 200);
  const afterAddMcp = (await resAddMcp.json()) as ExtensionsHubPayload;
  const sqlite = afterAddMcp.mcpServers.find((m) => m.name === "sqlite");
  assert.ok(sqlite);
  assert.deepEqual(sqlite.envKeys, ["DB_PASSWORD"]);
  assert.ok(!JSON.stringify(afterAddMcp).includes("hidden-password"));

  const resPatchMcp = await fetch(`${baseUrl}/api/extensions/mcp/sqlite`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ enabled: false, exposure: "direct" }),
  });
  assert.equal(resPatchMcp.status, 200);
  const afterPatchMcp = (await resPatchMcp.json()) as ExtensionsHubPayload;
  assert.equal(afterPatchMcp.mcpServers.find((m) => m.name === "sqlite")?.enabled, false);
  assert.equal(afterPatchMcp.mcpServers.find((m) => m.name === "sqlite")?.exposure, "direct");

  const resDeleteMcp = await fetch(`${baseUrl}/api/extensions/mcp/sqlite`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(resDeleteMcp.status, 200);
  const afterDeleteMcp = (await resDeleteMcp.json()) as ExtensionsHubPayload;
  assert.equal(afterDeleteMcp.mcpServers.length, 0);

  // 7. Context Insights routes are mounted on server
  const resContext = await fetch(`${baseUrl}/api/context/insights?days=30`, {
    headers: authHeader,
  });
  assert.equal(resContext.status, 200);
  const insightsJson = (await resContext.json()) as {
    rangeDays: number;
    heatmap: unknown[];
    sessions: unknown[];
  };
  assert.equal(insightsJson.rangeDays, 30);
  assert.ok(Array.isArray(insightsJson.heatmap));
  assert.ok(Array.isArray(insightsJson.sessions));
});

test("agent-factory loads MCP extension in normal sessions and isolates ablation experiments", async (t) => {
  const root = makeTempDir("pilab-ext-factory-");
  const homeDir = path.join(root, "home");
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(homeDir, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // Configure a disabled-safe or dummy codemode MCP server in ~/.pilab/agent/mcp.json
  const mcpManager = new McpManager(agentDir);
  mcpManager.upsertServers({
    name: "dummy_mcp",
    transport: "http",
    url: "http://127.0.0.1:9/mcp",
    exposure: "codemode",
  });

  // 1. Normal session should register codemode extension when enabled codemode MCP server exists
  const normalAgent = await createPiLabAgent(
    {
      sessionId: "ext_normal_1",
      workspaceDir,
      inMemorySession: true,
      configOverrides: {
        pilabHomeDir: homeDir,
        workspaceRoot: workspaceDir,
        enableCustomTools: false,
        enableSkills: false,
      },
    },
    false,
  );
  try {
    assert.ok(
      normalAgent.activeTools.includes("codemode"),
      `Expected normal session with codemode MCP server to activate codemode, got: ${normalAgent.activeTools.join(", ")}`,
    );
  } finally {
    await normalAgent.dispose();
  }

  // 2. Experiment (ablation) session must NOT activate codemode or MCP tools
  const expAgent = await createPiLabAgent(
    {
      sessionId: "ext_ablation_1",
      workspaceDir,
      inMemorySession: true,
      configOverrides: {
        pilabHomeDir: homeDir,
        workspaceRoot: workspaceDir,
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "test-key",
        thinkingLevel: "off",
        enableCustomTools: false,
        enableSkills: false,
      },
      experiment: {
        provider: "openai",
        model: "gpt-4o-mini",
        thinkingLevel: "off",
        budgetSeconds: 60,
        enableCustomTools: false,
        enableSkills: false,
      },
    },
    false,
  );
  try {
    assert.ok(
      !expAgent.activeTools.includes("codemode"),
      `Ablation experiment must stay isolated from user MCP/codemode, got: ${expAgent.activeTools.join(", ")}`,
    );
  } finally {
    await expAgent.dispose();
  }
});
