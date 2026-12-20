import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {
  ExtensionsStateResponse,
  PluginManifest,
} from "../src/lib/extensions-api";

type ResolveHook = (
  specifier: string,
  context: { parentURL?: string },
  nextResolve: (specifier: string, context: { parentURL?: string }) => unknown
) => unknown;

const moduleWithHooks = module as unknown as {
  registerHooks?: (hooks: { resolve: ResolveHook }) => void;
};

moduleWithHooks.registerHooks?.({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const candidate = path.resolve(parentDir, `${specifier}.ts`);
        if (fs.existsSync(candidate)) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
      throw err;
    }
  },
});

const extensionsMod = await import("../src/lib/extensions-api");

const {
  DEFAULT_EXTENSIONS_STATE,
  createLocalPlugin,
  createSubAgentTemplate,
  deleteLocalPlugin,
  deleteMcpServer,
  deleteSubAgentTemplate,
  deleteUserSkill,
  filterExtensionsByQuery,
  getSidebarPinCandidates,
  getSidebarPinnedPlugins,
  isPluginEnabled,
  parseContextSlashCommand,
  parseKeyValueLines,
  saveUserSkill,
  toggleExtensionSkill,
  updateExtensionPlugin,
  updateExtensionsPreferences,
  updateSubAgentTemplate,
} = extensionsMod;

function createSampleState(): ExtensionsStateResponse {
  const plugins: PluginManifest[] = [
    ...DEFAULT_EXTENSIONS_STATE.plugins,
    {
      id: "local-profiler",
      name: "数据画像",
      subtitle: "custom profiler",
      description: "自动生成列分布报告",
      version: "0.1.0",
      icon: "blocks",
      builtin: false,
      enabled: false,
      surfaces: ["sidebar-page"],
      supportsSidebarPin: true,
      showInSidebar: true,
    },
    {
      id: "local-notebook",
      name: "Notebook 导出",
      description: "将对话转换为 Jupyter Notebook",
      version: "0.2.0",
      icon: "blocks",
      builtin: false,
      enabled: true,
      surfaces: ["sidebar-page"],
      supportsSidebarPin: true,
      showInSidebar: false,
    },
  ];

  return {
    plugins,
    skills: [
      {
        name: "eda-workflow",
        description: "标准探索性数据分析流程",
        source: "pilab",
        filePath: "backend/src/skills/eda-workflow/SKILL.md",
        enabled: true,
        builtin: true,
      },
      {
        name: "finance-ratios",
        description: "财报比率分析规则",
        source: "pilab-user",
        filePath: "~/.pilab/skills/finance-ratios/SKILL.md",
        enabled: false,
        builtin: false,
      },
    ],
    subAgents: [
      {
        id: "agent-cleaner",
        name: "数据清洗专家",
        role: "cleaner",
        description: "负责缺失值、异常值与类型修复",
        systemPrompt: "Clean datasets safely.",
        defaultModel: { provider: "openai", model: "gpt-4.1-mini" },
        builtin: false,
        enabled: true,
      },
      {
        id: "agent-reviewer",
        name: "审稿质检员",
        role: "reviewer",
        description: "检查统计显著性与图表规范",
        systemPrompt: "Review reports rigorously.",
        defaultModel: null,
        builtin: false,
        enabled: false,
      },
    ],
    mcpServers: [
      {
        name: "postgres-analytics",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres"],
        envKeys: ["DATABASE_URL"],
        enabled: true,
        exposure: "deferred",
        scope: "global",
        source: "~/.pilab/agent/mcp.json",
        description: "只读分析数据库",
      },
      {
        name: "remote-docs",
        transport: "http",
        url: "https://mcp.example.com/docs",
        headersKeys: ["Authorization"],
        enabled: false,
        exposure: "direct",
        scope: "project",
        source: ".pi/mcp.json",
      },
    ],
    preferences: {
      sidebarExtensionsCollapsed: false,
    },
  };
}

describe("extensions sidebar filtering and helpers", () => {
  it("lists only enabled pinnable plugins as sidebar menu candidates and only checked ones as pinned", () => {
    const state = createSampleState();
    const candidates = getSidebarPinCandidates(state.plugins);
    const pinned = getSidebarPinnedPlugins(state.plugins);

    assert.deepEqual(
      candidates.map((p) => p.id),
      ["pilab-context", "local-notebook"]
    );
    assert.deepEqual(
      pinned.map((p) => p.id),
      ["pilab-context"]
    );
  });

  it("checks whether a specific plugin is enabled", () => {
    const state = createSampleState();
    assert.equal(isPluginEnabled(state.plugins, "pilab-context"), true);
    assert.equal(isPluginEnabled(state.plugins, "local-profiler"), false);
    assert.equal(isPluginEnabled(state.plugins, "non-existent"), false);
  });

  it("filters all four extension sections by search query and enabled-only mode", () => {
    const state = createSampleState();

    const enabledOnly = filterExtensionsByQuery(state, "", "enabled");
    assert.deepEqual(
      enabledOnly.plugins.map((p) => p.id),
      ["pilab-context", "pilab-swarm", "local-notebook"]
    );
    assert.deepEqual(
      enabledOnly.skills.map((s) => s.name),
      ["eda-workflow"]
    );
    assert.deepEqual(
      enabledOnly.subAgents.map((a) => a.id),
      ["agent-cleaner"]
    );
    assert.deepEqual(
      enabledOnly.mcpServers.map((m) => m.name),
      ["postgres-analytics"]
    );

    const byKeyword = filterExtensionsByQuery(state, "postgres", "all");
    assert.equal(byKeyword.plugins.length, 0);
    assert.equal(byKeyword.skills.length, 0);
    assert.equal(byKeyword.subAgents.length, 0);
    assert.deepEqual(
      byKeyword.mcpServers.map((m) => m.name),
      ["postgres-analytics"]
    );

    const byChineseKeyword = filterExtensionsByQuery(state, "清洗", "enabled");
    assert.deepEqual(
      byChineseKeyword.subAgents.map((a) => a.id),
      ["agent-cleaner"]
    );
  });

  it("parses /context slash command variants cleanly without matching unrelated prompts", () => {
    assert.deepEqual(parseContextSlashCommand("/context"), {
      isContextCommand: true,
      args: "",
    });
    assert.deepEqual(parseContextSlashCommand("  /CONTEXT   overview "), {
      isContextCommand: true,
      args: "overview",
    });
    assert.deepEqual(parseContextSlashCommand("/context-extra"), {
      isContextCommand: false,
      args: "",
    });
    assert.deepEqual(parseContextSlashCommand("/swarm analyze sales.csv"), {
      isContextCommand: false,
      args: "",
    });
    assert.deepEqual(parseContextSlashCommand("explain /context please"), {
      isContextCommand: false,
      args: "",
    });
  });

  it("parses KEY=VALUE lines for MCP env and headers while ignoring comments and blank lines", () => {
    const parsed = parseKeyValueLines(`
      # comment
      API_KEY=secret=123
      EMPTY_LINE_BELOW=

      Authorization = Bearer token-xyz
      invalid_line_without_equals
    `);
    assert.deepEqual(parsed, {
      API_KEY: "secret=123",
      EMPTY_LINE_BELOW: "",
      Authorization: "Bearer token-xyz",
    });
  });
});

describe("extensions-api workspaceDir & MCP delete scope contracts (H-2 & H-9)", () => {
  it("forwards workspaceDir query param on all non-MCP mutations so project MCP state is preserved", async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    const sampleState = createSampleState();

    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify(sampleState), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const ws = "/tmp/my project";
    try {
      await updateExtensionsPreferences({ sidebarExtensionsCollapsed: true }, ws);
      await updateExtensionPlugin("pilab-context", { showInSidebar: false }, ws);
      await createLocalPlugin({ id: "p1", name: "P1", description: "d" }, ws);
      await deleteLocalPlugin("p1", ws);
      await saveUserSkill({ name: "s1", description: "d", content: "body" }, ws);
      await toggleExtensionSkill("s1", false, ws);
      await deleteUserSkill("s1", ws);
      await createSubAgentTemplate(
        { name: "A", role: "r", description: "d", systemPrompt: "p" },
        ws
      );
      await updateSubAgentTemplate("a1", { enabled: false }, ws);
      await deleteSubAgentTemplate("a1", ws);

      assert.equal(requestedUrls.length, 10);
      for (const rawUrl of requestedUrls) {
        const parsed = new URL(rawUrl);
        assert.equal(
          parsed.searchParams.get("workspaceDir"),
          ws,
          `Expected workspaceDir on ${rawUrl}`
        );
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("forwards scope and workspaceDir query params on deleteMcpServer", async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    const sampleState = createSampleState();

    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify(sampleState), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await deleteMcpServer("shared-mcp", "/tmp/proj", "global");
      await deleteMcpServer("shared-mcp", "/tmp/proj", "project");
      await deleteMcpServer("global-only", undefined, "global");

      const u0 = new URL(requestedUrls[0]);
      assert.equal(u0.pathname, "/api/extensions/mcp/shared-mcp");
      assert.equal(u0.searchParams.get("workspaceDir"), "/tmp/proj");
      assert.equal(u0.searchParams.get("scope"), "global");

      const u1 = new URL(requestedUrls[1]);
      assert.equal(u1.searchParams.get("workspaceDir"), "/tmp/proj");
      assert.equal(u1.searchParams.get("scope"), "project");

      const u2 = new URL(requestedUrls[2]);
      assert.equal(u2.searchParams.get("workspaceDir"), null);
      assert.equal(u2.searchParams.get("scope"), "global");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
