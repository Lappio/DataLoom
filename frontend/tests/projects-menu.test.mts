import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ProjectMetadata, SessionRecord } from "../src/lib/types";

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

const projectsMod = await import("../src/lib/projects-api");

const {
  applyProjectDisplayNamesToSessions,
  fetchProjects,
  partitionSidebarProjects,
  pickFallbackSessionAfterProjectAction,
  removeProject,
  updateProject,
} = projectsMod;

function makeSession(overrides: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    title: "分析对话",
    workspaceDir: "/work/alpha",
    workspaceName: "alpha",
    mode: "full",
    updatedAt: "10:00",
    messages: [],
    plan: null,
    artifacts: [],
    experiments: [],
    metrics: null,
    reportMarkdown: null,
    agentFiles: [],
    ...overrides,
  };
}

function makeProject(
  overrides: Partial<ProjectMetadata> & { workspaceDir: string }
): ProjectMetadata {
  const base = overrides.workspaceDir.split("/").pop() || overrides.workspaceDir;
  return {
    key: overrides.workspaceDir,
    name: overrides.displayName || base,
    displayName: "",
    instructions: "",
    notes: "",
    defaultMode: "full",
    archived: false,
    ...overrides,
  };
}

describe("partitionSidebarProjects & display name sync", () => {
  it("separates active projects, archived projects, and temporary sessions with custom aliases", () => {
    const sessions: SessionRecord[] = [
      makeSession({ id: "s1", workspaceDir: "/work/alpha", workspaceName: "alpha" }),
      makeSession({ id: "s2", workspaceDir: "/work/beta", workspaceName: "beta" }),
      makeSession({ id: "s3", workspaceDir: "/tmp/s3", workspaceName: "临时会话", temporary: true }),
      makeSession({ id: "s4", workspaceDir: "/work/alpha", workspaceName: "alpha" }),
    ];
    const projects: ProjectMetadata[] = [
      makeProject({
        workspaceDir: "/work/alpha",
        displayName: "风控建模",
        instructions: "Use 5-fold CV",
        defaultMode: "tools-only",
        archived: false,
      }),
      makeProject({
        workspaceDir: "/work/beta",
        displayName: "历史归档项目",
        archived: true,
        archivedAt: "2026-12-20T12:00:00.000Z",
      }),
      makeProject({
        workspaceDir: "/work/gamma-empty",
        displayName: "空白保留项目",
        archived: false,
      }),
    ];

    const res = partitionSidebarProjects(sessions, projects);
    assert.equal(res.activeProjectCount, 2);
    assert.equal(res.archivedProjectCount, 1);

    // Active groups: real active projects first, temporary sessions last
    assert.deepEqual(
      res.activeGroups.map((g) => ({ key: g.key, name: g.name, count: g.items.length })),
      [
        { key: "/work/alpha", name: "风控建模", count: 2 },
        { key: "/work/gamma-empty", name: "空白保留项目", count: 0 },
        { key: "", name: "临时会话", count: 1 },
      ]
    );
    assert.equal(res.activeGroups[0].defaultName, "alpha");
    assert.equal(res.activeGroups[0].instructions, "Use 5-fold CV");
    assert.equal(res.activeGroups[0].defaultMode, "tools-only");

    // Archived groups
    assert.deepEqual(
      res.archivedGroups.map((g) => ({ key: g.key, name: g.name, archived: g.archived, count: g.items.length })),
      [{ key: "/work/beta", name: "历史归档项目", archived: true, count: 1 }]
    );
  });

  it("applies custom display names to project sessions without modifying temporary sessions", () => {
    const sessions: SessionRecord[] = [
      makeSession({ id: "s1", workspaceDir: "/work/alpha", workspaceName: "alpha" }),
      makeSession({ id: "s2", workspaceDir: "/tmp/s2", workspaceName: "临时会话", temporary: true }),
    ];
    const projects: ProjectMetadata[] = [
      makeProject({ workspaceDir: "/work/alpha", displayName: "自定义别名" }),
    ];

    const updated = applyProjectDisplayNamesToSessions(sessions, projects);
    assert.equal(updated[0].workspaceName, "自定义别名");
    assert.equal(updated[1].workspaceName, "临时会话");

    // Returns same array reference when already in sync
    const unchanged = applyProjectDisplayNamesToSessions(updated, projects);
    assert.equal(unchanged, updated);
  });
});

describe("pickFallbackSessionAfterProjectAction", () => {
  it("keeps current session when another project is archived or removed", () => {
    const sessions = [
      makeSession({ id: "s1", workspaceDir: "/work/alpha" }),
      makeSession({ id: "s2", workspaceDir: "/work/beta" }),
    ];
    const res = pickFallbackSessionAfterProjectAction({
      sessions,
      activeSessionId: "s1",
      affectedProjectKey: "/work/beta",
      projects: [],
    });
    assert.deepEqual(res, { shouldSwitch: false, nextSessionId: "s1" });
  });

  it("switches to next non-archived session and skips already archived or deleting sessions", () => {
    const sessions = [
      makeSession({ id: "s1", workspaceDir: "/work/alpha" }),
      makeSession({ id: "s2", workspaceDir: "/work/old-archived" }),
      makeSession({ id: "s3", workspaceDir: "/work/deleting", deletion: "pending" }),
      makeSession({ id: "s4", workspaceDir: "/work/beta" }),
    ];
    const projects = [
      makeProject({ workspaceDir: "/work/old-archived", archived: true }),
    ];
    const res = pickFallbackSessionAfterProjectAction({
      sessions,
      activeSessionId: "s1",
      affectedProjectKey: "/work/alpha",
      projects,
    });
    assert.deepEqual(res, { shouldSwitch: true, nextSessionId: "s4" });
  });

  it("falls back to null when no non-archived sessions remain", () => {
    const sessions = [
      makeSession({ id: "s1", workspaceDir: "/work/alpha" }),
      makeSession({ id: "s2", workspaceDir: "/work/archived" }),
    ];
    const projects = [
      makeProject({ workspaceDir: "/work/archived", archived: true }),
    ];
    const res = pickFallbackSessionAfterProjectAction({
      sessions,
      activeSessionId: "s1",
      affectedProjectKey: "/work/alpha",
      projects,
    });
    assert.deepEqual(res, { shouldSwitch: true, nextSessionId: null });
  });
});

describe("projects-api HTTP client contracts", () => {
  it("calls GET, PATCH, and DELETE /api/projects with expected payloads and query params", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (method === "GET") {
        return new Response(
          JSON.stringify({
            projects: [makeProject({ workspaceDir: "/work/alpha", displayName: "Alpha" })],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (method === "PATCH") {
        const parsed = JSON.parse(body || "{}");
        const proj = makeProject({
          workspaceDir: parsed.workspaceDir,
          displayName: parsed.displayName ?? "",
          archived: Boolean(parsed.archived),
        });
        return new Response(
          JSON.stringify({ project: proj, projects: [proj] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (method === "DELETE") {
        return new Response(
          JSON.stringify({
            removed: true,
            key: "/work/alpha",
            workspaceDir: "/work/alpha",
            deletedSessionIds: ["s1"],
            projects: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const list = await fetchProjects();
      assert.equal(list.length, 1);
      assert.equal(list[0].displayName, "Alpha");

      const updated = await updateProject({
        workspaceDir: "/work/alpha",
        displayName: "Renamed",
        archived: true,
      });
      assert.equal(updated.project.displayName, "Renamed");
      assert.equal(updated.project.archived, true);

      const removed = await removeProject("/work/alpha");
      assert.equal(removed.removed, true);
      assert.deepEqual(removed.deletedSessionIds, ["s1"]);

      assert.equal(calls.length, 3);
      assert.ok(calls[0].url.endsWith("/api/projects"));
      assert.equal(calls[0].method, "GET");
      assert.ok(calls[1].url.endsWith("/api/projects"));
      assert.equal(calls[1].method, "PATCH");
      assert.ok(calls[2].url.includes("/api/projects?workspaceDir=%2Fwork%2Falpha"));
      assert.equal(calls[2].method, "DELETE");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Project three-dot menu & dialog UI contracts", () => {
  const sidebarPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/components/pilab/session-sidebar.tsx"
  );
  const dialogPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/components/pilab/project-settings-dialog.tsx"
  );
  const shellPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/components/pilab/workspace-shell.tsx"
  );

  it("SessionSidebar exposes three-dot trigger, all 4 menu actions, archived section, and safe remove confirmation", () => {
    const src = fs.readFileSync(sidebarPath, "utf8");
    assert.ok(src.includes('data-testid="project-menu-trigger"'), "Missing project three-dot trigger");
    assert.ok(src.includes('data-testid="project-menu-card"'), "Missing project popover menu card");
    assert.ok(src.includes('data-testid="project-menu-chat"'), "Missing 聊天 action");
    assert.ok(src.includes('data-testid="project-menu-settings"'), "Missing 项目设置 action");
    assert.ok(src.includes('data-testid="project-menu-archive"'), "Missing 归档/取消归档 action");
    assert.ok(src.includes('data-testid="project-menu-remove"'), "Missing 移除项目 action");
    assert.ok(src.includes("onClick={(e) => e.stopPropagation()}"), "Three-dot trigger must stopPropagation");
    assert.ok(src.includes('data-testid="sidebar-archived-section"'), "Missing collapsible archived projects section");
    assert.ok(src.includes('data-testid="remove-project-dialog"'), "Missing remove project confirmation dialog");
    assert.ok(
      src.includes("不会删除本地磁盘上的任何项目文件"),
      "Remove confirmation must clearly state local disk files are preserved"
    );
  });

  it("ProjectSettingsDialog renders path, display name, default mode, instructions, and notes fields", () => {
    const src = fs.readFileSync(dialogPath, "utf8");
    assert.ok(src.includes('data-testid="project-settings-dialog"'));
    assert.ok(src.includes('data-testid="project-settings-path"'));
    assert.ok(src.includes('data-testid="project-settings-name-input"'));
    assert.ok(src.includes('data-testid="project-settings-instructions-input"'));
    assert.ok(src.includes('data-testid="project-settings-notes-input"'));
    assert.ok(src.includes('data-testid="project-settings-save-btn"'));
  });

  it("WorkspaceShell switches to chat view on project chat and handles archive/remove fallback cleanly", () => {
    const src = fs.readFileSync(shellPath, "utf8");
    assert.ok(src.includes("handleNewProjectChat"));
    assert.ok(src.includes("handleSaveProjectSettings"));
    assert.ok(src.includes("handleToggleArchiveProject"));
    assert.ok(src.includes("handleRemoveProject"));
    assert.ok(src.includes("pickFallbackSessionAfterProjectAction"));
    assert.ok(src.includes("applyProjectDisplayNamesToSessions"));
  });
});
