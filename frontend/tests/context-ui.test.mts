import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type {
  ContextBrowserItem,
  ContextCategoryBreakdown,
  ContextHeatmapCell,
  ContextInsightSessionCard,
  ContextLifecycleEvent,
} from "../src/lib/context-api";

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

const contextApi = await import("../src/lib/context-api");

const {
  CONTEXT_CATEGORY_ORDER,
  buildHeatmapWeeks,
  compactSessionContext,
  computeStripQuartiles,
  fetchContextInsights,
  fetchQuickContext,
  fetchSessionContext,
  filterBrowserItems,
  filterInsightSessions,
  filterLifecycleEvents,
  formatBytes,
  formatCostUsd,
  formatDurationMs,
  formatOccupancyPercent,
  formatOccupancyPillLabel,
  formatRatePercent,
  formatTokens,
  formatTokensExact,
  heatmapIntensityLevel,
  normalizeCompositionSlices,
  occupancyTone,
  occupancyToneClasses,
  pruneSessionContextEntry,
  resolveContextInsightSessionOpen,
} = contextApi;

describe("context-api formatters", () => {
  it("formats token counts across magnitudes and handles edge cases", () => {
    assert.equal(formatTokens(0), "0");
    assert.equal(formatTokens(842), "842");
    assert.equal(formatTokens(1500), "1.5k");
    assert.equal(formatTokens(2000), "2k");
    assert.equal(formatTokens(43_200), "43k");
    assert.equal(formatTokens(1_250_000), "1.25M");
    assert.equal(formatTokens(-18_400), "-18k");
    assert.equal(formatTokens(null), "—");
    assert.equal(formatTokens(undefined), "—");
    assert.equal(formatTokens(Number.NaN), "—");
    assert.equal(formatTokensExact(123456), "123,456");
    assert.equal(formatTokensExact(null), "—");
  });

  it("formats bytes, USD cost, duration, and percentages safely", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2.0 KB");
    assert.equal(formatBytes(1.5 * 1024 * 1024), "1.50 MB");
    assert.equal(formatBytes(-5), "—");

    assert.equal(formatCostUsd(0), "$0.00");
    assert.equal(formatCostUsd(0.0002), "<$0.001");
    assert.equal(formatCostUsd(0.0145), "$0.015");
    assert.equal(formatCostUsd(1.284), "$1.28");
    assert.equal(formatCostUsd(142.35), "$142.3");
    assert.equal(formatCostUsd(null), "$0.00");

    assert.equal(formatDurationMs(0), "0ms");
    assert.equal(formatDurationMs(245), "245ms");
    assert.equal(formatDurationMs(1840), "1.8s");
    assert.equal(formatDurationMs(42_000), "42s");
    assert.equal(formatDurationMs(135_000), "2m 15s");
    assert.equal(formatDurationMs(3_660_000), "1h 1m");
    assert.equal(formatDurationMs(undefined), "—");

    assert.equal(formatRatePercent(0.642, 0), "64%");
    assert.equal(formatRatePercent(0.642, 1), "64.2%");
    assert.equal(formatRatePercent(64.2, 1), "64.2%");
    assert.equal(formatRatePercent(null), "—");

    assert.equal(formatOccupancyPercent(0), "0%");
    assert.equal(formatOccupancyPercent(4.2), "4.2%");
    assert.equal(formatOccupancyPercent(34.6), "35%");
    assert.equal(formatOccupancyPercent(undefined), "—");
  });
});

describe("occupancy helpers", () => {
  it("maps occupancy percent to exact semantic tones (<70, 70-85, >=85)", () => {
    assert.equal(occupancyTone(0), "normal");
    assert.equal(occupancyTone(69.9), "normal");
    assert.equal(occupancyTone(70), "warning");
    assert.equal(occupancyTone(84.9), "warning");
    assert.equal(occupancyTone(85), "critical");
    assert.equal(occupancyTone(102), "critical");
    assert.equal(occupancyTone(null), "unknown");
    assert.equal(occupancyTone(Number.NaN), "unknown");

    assert.match(occupancyToneClasses("normal").bar, /emerald/);
    assert.match(occupancyToneClasses("warning").bar, /amber/);
    assert.match(occupancyToneClasses("critical").bar, /rose/);
  });

  it("formats compact header occupancy pill label", () => {
    assert.equal(
      formatOccupancyPillLabel({
        tokens: 43_000,
        contextWindow: 128_000,
        percent: 33.6,
        source: "provider_anchored",
      }),
      "34% · 43k/128k"
    );
    assert.equal(formatOccupancyPillLabel(null), "上下文");
    assert.equal(formatOccupancyPillLabel({
      tokens: 4_000,
      contextWindow: 0,
      percent: null,
      source: "estimated",
    }), "4k/未知");
  });
});

describe("composition & strip math helpers", () => {
  it("normalizes partial/empty composition slices into canonical 6-category order", () => {
    const partial: ContextCategoryBreakdown[] = [
      {
        category: "tool_results",
        label: "Tool Results",
        tokens: 3000,
        bytes: 9000,
        ratio: 0.75,
        windowRatio: 0.03,
        itemCount: 4,
      },
      {
        category: "system",
        label: "System Prompt",
        tokens: 1000,
        bytes: 3000,
        ratio: 0.25,
        windowRatio: 0.01,
        itemCount: 1,
      },
    ];

    const normalized = normalizeCompositionSlices(partial);
    assert.equal(normalized.length, 6);
    assert.deepEqual(
      normalized.map((s) => s.category),
      [...CONTEXT_CATEGORY_ORDER]
    );
    assert.equal(normalized[0].tokens, 1000);
    assert.equal(normalized[5].tokens, 3000);
    assert.equal(normalized[1].tokens, 0);

    const empty = normalizeCompositionSlices([]);
    assert.equal(empty.length, 6);
    assert.equal(
      empty.every((s) => s.tokens === 0 && s.ratio === 0),
      true
    );
  });

  it("computes strip quartiles cleanly including zero and invalid inputs", () => {
    assert.deepEqual(computeStripQuartiles(1000), [0, 250, 500, 750, 1000]);
    assert.deepEqual(computeStripQuartiles(0), [0, 0, 0, 0, 0]);
    assert.deepEqual(computeStripQuartiles(-10), [0, 0, 0, 0, 0]);
  });
});

describe("heatmap helpers", () => {
  it("computes intensity levels 0..4 accurately", () => {
    assert.equal(heatmapIntensityLevel(0, 10_000), 0);
    assert.equal(heatmapIntensityLevel(500, 0), 0);
    assert.equal(heatmapIntensityLevel(1000, 10_000), 1);
    assert.equal(heatmapIntensityLevel(3000, 10_000), 2);
    assert.equal(heatmapIntensityLevel(6000, 10_000), 3);
    assert.equal(heatmapIntensityLevel(9000, 10_000), 4);
  });

  it("groups heatmap cells into padded Sunday-Saturday week columns with month labels", () => {
    // 2026-03-31 is a Tuesday (UTC day = 2), 2026-04-01 is Wednesday (UTC day = 3)
    const cells: ContextHeatmapCell[] = [
      { date: "2026-04-02", sessions: 2, tokens: 20_000, estimatedCostUsd: 0.04, level: 2 },
      { date: "2026-03-31", sessions: 1, tokens: 5000, estimatedCostUsd: 0.01, level: 1 },
      { date: "2026-04-01", sessions: 3, tokens: 45_000, estimatedCostUsd: 0.09, level: 4 },
    ];

    const weeks = buildHeatmapWeeks(cells);
    assert.equal(weeks.length, 1);
    assert.equal(weeks[0].monthLabel, "3月");
    assert.equal(weeks[0].days.length, 7);
    assert.equal(weeks[0].days[0], null); // Sun pad
    assert.equal(weeks[0].days[1], null); // Mon pad
    assert.equal(weeks[0].days[2]?.date, "2026-03-31");
    assert.equal(weeks[0].days[3]?.date, "2026-04-01");
    assert.equal(weeks[0].days[4]?.date, "2026-04-02");
    assert.equal(weeks[0].days[5], null);
    assert.equal(weeks[0].days[6], null);

    assert.deepEqual(buildHeatmapWeeks([]), []);
  });
});

describe("session, browser, and lifecycle filters", () => {
  const sampleSessions: ContextInsightSessionCard[] = [
    {
      sessionId: "s-1",
      nativeId: "n-1",
      title: "Churn XGBoost Analysis",
      workspaceName: "telco-churn",
      workspaceDir: "/ws/telco-churn",
      updatedAt: "2026-04-02T10:00:00Z",
      date: "2026-04-02",
      model: "claude-sonnet-4-5",
      mode: "full",
      totalTokens: 54_000,
      inputTokens: 40_000,
      outputTokens: 14_000,
      cacheReadTokens: 15_000,
      cacheHitRate: 0.375,
      estimatedCostUsd: 0.22,
      toolCalls: 9,
      occupancyPercent: 42,
      occupancyTokens: 54_000,
      contextWindow: 128_000,
      compactionCount: 0,
      hasSwarm: false,
    },
    {
      sessionId: "s-2",
      nativeId: "n-2",
      title: "Housing Regression Swarm",
      workspaceName: "housing",
      workspaceDir: "/ws/housing",
      updatedAt: "2026-04-01T15:00:00Z",
      date: "2026-04-01",
      model: "gpt-4o",
      mode: "full",
      totalTokens: 112_000,
      inputTokens: 90_000,
      outputTokens: 22_000,
      cacheReadTokens: 60_000,
      cacheHitRate: 0.66,
      estimatedCostUsd: 0.85,
      toolCalls: 24,
      occupancyPercent: 88,
      occupancyTokens: 112_000,
      contextWindow: 128_000,
      compactionCount: 2,
      hasSwarm: true,
    },
  ];

  it("filters sessions by selectedDate, query, and sort order", () => {
    const byDate = filterInsightSessions(sampleSessions, {
      selectedDate: "2026-04-01",
    });
    assert.equal(byDate.length, 1);
    assert.equal(byDate[0].sessionId, "s-2");

    const byQuery = filterInsightSessions(sampleSessions, {
      query: "xgboost",
    });
    assert.equal(byQuery.length, 1);
    assert.equal(byQuery[0].sessionId, "s-1");

    const byTokens = filterInsightSessions(sampleSessions, {
      sortBy: "tokens",
    });
    assert.equal(byTokens[0].sessionId, "s-2");

    const byRecent = filterInsightSessions(sampleSessions, {
      sortBy: "recent",
    });
    assert.equal(byRecent[0].sessionId, "s-1");
  });

  it("filters browser items and lifecycle events", () => {
    const items: ContextBrowserItem[] = [
      {
        entryId: "e1",
        category: "user",
        role: "user",
        label: "User Prompt",
        timestamp: "2026-04-02T10:00:00Z",
        estimatedTokens: 120,
        bytes: 400,
        preview: "Run EDA on sales.csv",
        fullContent: "Run EDA on sales.csv with summary stats",
        prunable: true,
        isPruned: false,
      },
      {
        entryId: "e2",
        category: "tool_results",
        role: "toolResult",
        label: "run_python result",
        toolName: "run_python",
        timestamp: "2026-04-02T10:01:00Z",
        estimatedTokens: 4200,
        bytes: 16_000,
        preview: "Shape: (10000, 42)",
        fullContent: "Full dataframe output...",
        prunable: true,
        isPruned: true,
      },
    ];

    assert.equal(
      filterBrowserItems(items, { category: "tool_results" }).length,
      1
    );
    assert.equal(filterBrowserItems(items, { hidePruned: true }).length, 1);
    assert.equal(filterBrowserItems(items, { query: "run_python" }).length, 1);

    const events: ContextLifecycleEvent[] = [
      {
        id: "ev1",
        type: "compaction",
        timestamp: "2026-04-02T10:05:00Z",
        label: "Manual Compaction",
        summary: "Compressed older turns",
        tokenDelta: -25_000,
      },
      {
        id: "ev2",
        type: "prune",
        timestamp: "2026-04-02T10:06:00Z",
        label: "Pruned tool output",
        summary: "Removed entry e2",
        tokenDelta: -4200,
      },
    ];

    assert.equal(filterLifecycleEvents(events, "all").length, 2);
    assert.equal(filterLifecycleEvents(events, "compaction").length, 1);
    assert.equal(filterLifecycleEvents(events, "model_switch").length, 0);
  });
});

describe("context-api HTTP requests", () => {
  it("calls expected backend endpoints and handles 404 on quick context", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.includes("/context/quick") && url.includes("missing-session")) {
        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await fetchContextInsights({ days: 30, date: "2026-04-01" });
      await fetchSessionContext("sess-1", { workspaceDir: "/ws/demo" });
      const missing = await fetchQuickContext("missing-session");
      assert.equal(missing, null);

      await compactSessionContext("sess-1", {
        customInstructions: "keep metrics",
        workspaceDir: "/ws/demo",
      });
      await pruneSessionContextEntry("sess-1", {
        entryId: "entry-9",
        workspaceDir: "/ws/demo",
      });

      assert.match(
        calls[0].url,
        /\/api\/context\/insights\?days=30&date=2026-04-01$/
      );
      assert.match(
        calls[1].url,
        /\/api\/sessions\/sess-1\/context\?workspaceDir=%2Fws%2Fdemo$/
      );
      assert.equal(calls[3].method, "POST");
      assert.match(calls[3].url, /\/api\/sessions\/sess-1\/context\/compact$/);
      assert.deepEqual(JSON.parse(calls[3].body ?? "{}"), {
        customInstructions: "keep metrics",
        workspaceDir: "/ws/demo",
      });
      assert.equal(calls[4].method, "POST");
      assert.match(calls[4].url, /\/api\/sessions\/sess-1\/context\/prune$/);
      assert.deepEqual(JSON.parse(calls[4].body ?? "{}"), {
        entryId: "entry-9",
        replacementText: null,
        workspaceDir: "/ws/demo",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("context UI regression checks (H-7 & H-8)", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const contextDir = path.resolve(testDir, "../src/components/pilab/context");

  it("H-7: ContextInsightsPage does not pass cumulative kpis.totalTokens to CompositionDonutRing", () => {
    const insightsSrc = fs.readFileSync(
      path.join(contextDir, "context-insights-page.tsx"),
      "utf-8"
    );
    const donutMatch = insightsSrc.match(/<CompositionDonutRing[\s\S]*?\/>/);
    assert.ok(donutMatch, "Expected CompositionDonutRing usage in context-insights-page.tsx");
    assert.doesNotMatch(
      donutMatch[0],
      /totalTokens\s*=\s*\{[^}]*kpis\??\.totalTokens/,
      "CompositionDonutRing must fall back to aggregateComposition sumTokens rather than cumulative kpis.totalTokens"
    );
  });

  it("H-8: ContextQuickModal gates rendered data by sessionId, resets modal state on scope change, and derives loading independently of stale error", () => {
    const modalSrc = fs.readFileSync(
      path.join(contextDir, "context-quick-modal.tsx"),
      "utf-8"
    );
    const modalStart = modalSrc.indexOf("export function ContextQuickModal");
    assert.ok(modalStart >= 0, "Expected ContextQuickModal export");
    const modalBody = modalSrc.slice(modalStart);

    // Must gate snapshot data by matching sessionId
    assert.match(
      modalBody,
      /const\s+effectiveQuick\s*=\s*sessionId\s*&&\s*quick\?\.sessionId\s*===\s*sessionId\s*\?\s*quick\s*:\s*null/,
      "ContextQuickModal must gate quick snapshot with quick?.sessionId === sessionId"
    );

    // Must not reference raw `quick.` or `quick?.` outside the effectiveQuick gate
    const withoutGate = modalBody.replace(
      /const\s+effectiveQuick\s*=\s*sessionId\s*&&\s*quick\?\.sessionId\s*===\s*sessionId\s*\?\s*quick\s*:\s*null;/,
      ""
    );
    assert.doesNotMatch(
      withoutGate,
      /\bquick\??\./,
      "ContextQuickModal should use effectiveQuick rather than raw quick"
    );
    assert.doesNotMatch(
      withoutGate,
      /!quick\b|\?\s*quick\b|&&\s*quick\b/,
      "ContextQuickModal conditionals should check effectiveQuick rather than raw quick"
    );

    // Must reset transient UI state when !open or sessionId changes
    assert.match(modalBody, /setShowInstructions\(false\)/);
    assert.match(modalBody, /setCustomInstructions\(""\)/);
    assert.match(modalBody, /setCompactFeedback\(null\)/);
    assert.match(modalBody, /setError\(null\)/);

    // Loading derivation must not depend on error === null
    const loadingBlock = modalBody.match(/const\s+loading\s*=[\s\S]*?;/);
    assert.ok(loadingBlock, "Expected loading derivation in ContextQuickModal");
    assert.doesNotMatch(
      loadingBlock[0],
      /error\s*===\s*null/,
      "loading state must be derived independently of stale error"
    );
  });
});

describe("Issue 1: deleted session resilience in Context Insights navigation & UI", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const pilabDir = path.resolve(testDir, "../src/components/pilab");
  const contextDir = path.resolve(pilabDir, "context");

  it("resolveContextInsightSessionOpen returns deleted when backend no longer has the session (even if stale locally)", async () => {
    let calls = 0;
    const res = await resolveContextInsightSessionOpen({
      sessionId: "web_deleted_1",
      cardSource: "web",
      localSessions: [{ id: "web_deleted_1" }],
      listSavedSessions: async () => {
        calls++;
        return [
          {
            sessionId: "web_alive_2",
            workspaceDir: "/ws/demo",
            mode: "full",
            updatedAt: "2026-12-20T10:00:00Z",
          },
        ];
      },
    });
    assert.equal(calls, 1);
    assert.deepEqual(res, { kind: "deleted", sessionId: "web_deleted_1" });
  });

  it("resolveContextInsightSessionOpen short-circuits pending deletions and CLI records without opening chat", async () => {
    let calls = 0;
    const listSavedSessions = async () => {
      calls++;
      return [];
    };

    const pendingRes = await resolveContextInsightSessionOpen({
      sessionId: "web_pending",
      localSessions: [{ id: "web_pending", deletion: "pending" }],
      listSavedSessions,
    });
    assert.deepEqual(pendingRes, { kind: "deleted", sessionId: "web_pending" });

    const cliRes = await resolveContextInsightSessionOpen({
      sessionId: "cli_run_1",
      cardSource: "cli",
      localSessions: [],
      listSavedSessions,
    });
    assert.deepEqual(cliRes, { kind: "cli", sessionId: "cli_run_1" });
    assert.equal(calls, 0);
  });

  it("resolveContextInsightSessionOpen opens verified sessions and handles network errors without bouncing", async () => {
    const matched = {
      sessionId: "web_valid_1",
      workspaceDir: "/ws/demo",
      mode: "full",
      updatedAt: "2026-12-20T10:00:00Z",
      title: "Valid Session",
    };
    const okRes = await resolveContextInsightSessionOpen({
      sessionId: "web_valid_1",
      localSessions: [],
      listSavedSessions: async () => [matched],
    });
    assert.equal(okRes.kind, "open");
    assert.deepEqual(okRes.matched, matched);

    const errRes = await resolveContextInsightSessionOpen({
      sessionId: "web_offline_1",
      localSessions: [],
      listSavedSessions: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(errRes.kind, "error");
    assert.ok(errRes.message.length > 0);
  });

  it("workspace-shell never bounces to chat on missing Context Insights session and refreshes Context Insights on delete", () => {
    const shellSrc = fs.readFileSync(path.join(pilabDir, "workspace-shell.tsx"), "utf-8");

    const openStart = shellSrc.indexOf("const handleOpenSessionContext = useCallback(");
    assert.ok(openStart >= 0, "Expected handleOpenSessionContext in workspace-shell.tsx");
    const openEnd = shellSrc.indexOf("const handleOpenGeneratedFile", openStart);
    assert.ok(openEnd > openStart);
    const openBody = shellSrc.slice(openStart, openEnd);

    assert.match(openBody, /resolveContextInsightSessionOpen/);
    assert.doesNotMatch(
      openBody,
      /setMainView\(\{\s*kind:\s*["']chat["']\s*\}\)/,
      "handleOpenSessionContext must never silently jump to chat view when session is missing"
    );
    assert.match(openBody, /resolved\.kind === "deleted"/);
    assert.match(openBody, /setContextRefreshNonce/);

    const delStart = shellSrc.indexOf("const handleDeleteSession = useCallback(");
    assert.ok(delStart >= 0, "Expected handleDeleteSession in workspace-shell.tsx");
    const delEnd = shellSrc.indexOf("const retryPendingFile", delStart);
    assert.ok(delEnd > delStart);
    const delBody = shellSrc.slice(delStart, delEnd);

    assert.match(
      delBody,
      /setContextRefreshNonce\(\(n\) => n \+ 1\)/,
      "handleDeleteSession must refresh Context Insights state after deletion"
    );
    assert.match(
      delBody,
      /setContextQuickModalOpen\(false\)/,
      "handleDeleteSession must close the quick context modal when deleting the active session"
    );
  });

  it("ContextInsightsPage handles deleted session feedback and ContextSessionPanel gates stale snapshots by sessionId", () => {
    const insightsSrc = fs.readFileSync(
      path.join(contextDir, "context-insights-page.tsx"),
      "utf-8"
    );
    assert.match(insightsSrc, /result\.reason === "deleted"/);
    assert.match(insightsSrc, /void loadInsights\(\)/);

    const panelSrc = fs.readFileSync(
      path.join(contextDir, "context-session-panel.tsx"),
      "utf-8"
    );
    assert.match(
      panelSrc,
      /sessionId && rawSnapshot\?\.sessionId === sessionId \? rawSnapshot : null/,
      "ContextSessionPanel must gate rendered snapshot by active sessionId"
    );
  });
});
