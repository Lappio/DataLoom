import fs from "node:fs";
import path from "node:path";
import type { DataScienceAgentHandle } from "../../agent.js";
import { stateDirectory } from "../../core/session-context.js";
import type { WebSessions } from "../../core/web-sessions.js";
import type { RunMetricsSnapshot } from "../../metrics.js";
import { hasPersistedSwarm, swarmDirectory } from "../../swarm/store.js";
import type { SwarmSnapshot } from "../../swarm/types.js";
import { analyzeSessionContext, findPiSessionFile } from "./analyzer.js";
import {
  isWebOwnedOrOrphanedMetric,
  purgeDeletedSessionFiles,
  type PurgeSessionDataOptions,
  type PurgeSessionDataResult,
} from "./session-cleanup.js";
import { ledgerPathForStateDir } from "./telemetry-extension.js";
import {
  contextOccupancyPercent,
  createEmptyCategoryMap,
  historicalContextWindow,
  round2,
  round4,
  type ContextModelCatalog,
} from "./token-estimator.js";
import {
  CONTEXT_CATEGORY_LABELS,
  CONTEXT_CATEGORY_ORDER,
  type ContextCategoryBreakdown,
  type ContextCategoryKey,
  type ContextDailyBucket,
  type ContextDailyTrendPoint,
  type ContextHeatmapCell,
  type ContextInsightSessionCard,
  type ContextInsightsDashboard,
} from "./types.js";

export interface GlobalInsightsOptions {
  pilabHomeDir: string;
  history: WebSessions;
  days?: number;
  date?: string | null;
  workspaceDir?: string | null;
  now?: Date;
  getActiveSessionHandle?: (sessionId: string) => DataScienceAgentHandle | null | undefined;
  getSwarmSnapshot?: (sessionId: string) => SwarmSnapshot | null | undefined;
  hasSessionSwarm?: (sessionId: string) => boolean;
  modelCatalog?: ContextModelCatalog;
}

interface CachedSessionInsight {
  signature: string;
  card: ContextInsightSessionCard;
  categoryTokens: Record<ContextCategoryKey, number>;
  categoryBytes: Record<ContextCategoryKey, number>;
  categoryItems: Record<ContextCategoryKey, number>;
  cacheWriteTokens: number;
  dailyBuckets: Record<string, ContextDailyBucket>;
}

function toUtcDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

function addUtcDays(baseDateKey: string, deltaDays: number): string {
  const [y, m, d] = baseDateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function safeMtimeMs(filePath: string | null | undefined): number {
  if (!filePath) return 0;
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function computeHeatmapLevel(tokens: number, sessions: number, maxTokens: number): 0 | 1 | 2 | 3 | 4 {
  if (tokens <= 0 && sessions <= 0) return 0;
  if (maxTokens <= 0) return 1;
  const ratio = tokens / maxTokens;
  if (ratio <= 0.15) return 1;
  if (ratio <= 0.4) return 2;
  if (ratio <= 0.72) return 3;
  return 4;
}

export class InsightsAggregator {
  private readonly cache = new Map<string, CachedSessionInsight>();
  private readonly maxCacheEntries: number;

  constructor(maxCacheEntries = 500) {
    this.maxCacheEntries = maxCacheEntries;
  }

  clearCache(): void {
    this.cache.clear();
  }

  invalidateSession(sessionId: string): void {
    this.cache.delete(sessionId);
  }

  invalidateSessions(sessionIds: Iterable<string>): void {
    for (const id of sessionIds) {
      this.cache.delete(id);
    }
  }

  private setCache(key: string, value: CachedSessionInsight): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, value);
  }

  private summarizeWebSession(
    pilabHomeDir: string,
    history: WebSessions,
    record: ReturnType<WebSessions["list"]>[number],
    liveHandle: DataScienceAgentHandle | null,
    swarmSnapshot: SwarmSnapshot | null,
    hasSwarm: boolean,
    modelCatalog: ContextModelCatalog | undefined,
  ): CachedSessionInsight {
    const stateDir = stateDirectory(pilabHomeDir, record.nativeId);
    const located = findPiSessionFile(
      pilabHomeDir,
      record.sessionId,
      record.nativeId,
      record.workspaceDir,
    );
    const ledgerFile = ledgerPathForStateDir(stateDir);
    const metricsFile = path.join(stateDir, "run_metrics.json");
    const swarmFile = path.join(swarmDirectory(pilabHomeDir, record.sessionId), "swarm.json");

    const signature = [
      record.updatedAt,
      record.title ?? "",
      safeMtimeMs(located?.file),
      safeMtimeMs(ledgerFile),
      safeMtimeMs(metricsFile),
      safeMtimeMs(swarmFile),
      safeMtimeMs(path.join(pilabHomeDir, "agent", "models.json")),
      hasSwarm ? "1" : "0",
    ].join("|");

    if (!liveHandle) {
      const cached = this.cache.get(record.sessionId);
      if (cached && cached.signature === signature) {
        return cached;
      }
    }

    const snap = analyzeSessionContext({
      pilabHomeDir,
      sessionId: record.sessionId,
      workspaceDir: record.workspaceDir,
      metricsDir: stateDir,
      history,
      liveHandle,
      swarmSnapshot,
      modelCatalog,
    });

    const categoryTokens = {
      system: 0,
      tools: 0,
      injected: 0,
      user: 0,
      assistant: 0,
      tool_results: 0,
    };
    const categoryBytes = {
      system: 0,
      tools: 0,
      injected: 0,
      user: 0,
      assistant: 0,
      tool_results: 0,
    };
    const categoryItems = {
      system: 0,
      tools: 0,
      injected: 0,
      user: 0,
      assistant: 0,
      tool_results: 0,
    };
    for (const item of snap.composition) {
      categoryTokens[item.category] = item.tokens;
      categoryBytes[item.category] = item.bytes;
      categoryItems[item.category] = item.itemCount;
    }

    const updatedAt = snap.updatedAt || record.updatedAt;
    const modelStr =
      snap.model.provider !== "unknown" && snap.model.modelId !== "unknown"
        ? `${snap.model.provider}/${snap.model.modelId}`
        : snap.model.modelId !== "unknown"
          ? snap.model.modelId
          : "unknown";

    const fallbackDate = toUtcDateKey(updatedAt);
    const dailyBuckets: Record<string, ContextDailyBucket> =
      snap.dailyBuckets && Object.keys(snap.dailyBuckets).length > 0
        ? snap.dailyBuckets
        : {
            [fallbackDate]: {
              date: fallbackDate,
              tokens: snap.totals.totalTokens,
              inputTokens: snap.totals.inputTokens,
              outputTokens: snap.totals.outputTokens,
              cacheReadTokens: snap.totals.cacheReadTokens,
              cacheWriteTokens: snap.totals.cacheWriteTokens,
              estimatedCostUsd: snap.totals.estimatedCostUsd,
              toolCalls: snap.totals.toolCalls,
            },
          };
    const activeDates = Object.keys(dailyBuckets).sort();

    const card: ContextInsightSessionCard = {
      sessionId: record.sessionId,
      nativeId: record.nativeId,
      title: record.title || snap.title || record.sessionId,
      workspaceName: record.workspaceDir ? path.basename(record.workspaceDir) : record.sessionId,
      workspaceDir: record.workspaceDir,
      updatedAt,
      date: fallbackDate,
      activeDates,
      model: modelStr,
      mode: record.mode,
      totalTokens: snap.totals.totalTokens,
      inputTokens: snap.totals.inputTokens,
      outputTokens: snap.totals.outputTokens,
      cacheReadTokens: snap.totals.cacheReadTokens,
      cacheHitRate: snap.totals.cacheHitRate,
      estimatedCostUsd: snap.totals.estimatedCostUsd,
      toolCalls: snap.totals.toolCalls,
      occupancyPercent: snap.occupancy.percent,
      occupancyTokens: snap.occupancy.tokens,
      contextWindow: snap.occupancy.contextWindow,
      compactionCount: snap.totals.compactionCount,
      hasSwarm: hasSwarm || snap.fleet.active,
      source: "web",
    };

    const result: CachedSessionInsight = {
      signature,
      card,
      categoryTokens,
      categoryBytes,
      categoryItems,
      cacheWriteTokens: snap.totals.cacheWriteTokens,
      dailyBuckets,
    };
    if (!liveHandle) {
      this.setCache(record.sessionId, result);
    }
    return result;
  }

  private collectArchivedCliMetrics(
    pilabHomeDir: string,
    knownSessionIds: Set<string>,
    modelCatalog: ContextModelCatalog | undefined,
  ): CachedSessionInsight[] {
    const metricsRoot = path.join(pilabHomeDir, "metrics");
    if (!fs.existsSync(metricsRoot)) return [];

    const bySession = new Map<string, RunMetricsSnapshot[]>();
    try {
      for (const ent of fs.readdirSync(metricsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const file = path.join(metricsRoot, ent.name, "run_metrics.json");
        const m = readJsonIfExists<RunMetricsSnapshot>(file);
        if (!m || !m.sessionId) continue;
        // Skip active Web sessions, their Swarm workers, and any orphaned/deleted Web sessions
        if (isWebOwnedOrOrphanedMetric(pilabHomeDir, m, knownSessionIds)) continue;
        const list = bySession.get(m.sessionId) ?? [];
        list.push(m);
        bySession.set(m.sessionId, list);
      }
    } catch {
      return [];
    }

    const extra: CachedSessionInsight[] = [];
    for (const [sessionId, runs] of bySession.entries()) {
      runs.sort((a, b) => (a.startedAt || "").localeCompare(b.startedAt || ""));
      const latest = runs.at(-1)!;
      const inputTokens = runs.reduce((s, r) => s + (r.tokens?.input ?? 0), 0);
      const outputTokens = runs.reduce((s, r) => s + (r.tokens?.output ?? 0), 0);
      const cacheReadTokens = runs.reduce((s, r) => s + (r.tokens?.cacheRead ?? 0), 0);
      const cacheWriteTokens = runs.reduce((s, r) => s + (r.tokens?.cacheWrite ?? 0), 0);
      const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
      const estimatedCostUsd = round4(runs.reduce((s, r) => s + (r.estimatedCostUsd ?? 0), 0));
      const toolCalls = runs.reduce((s, r) => s + (r.totalToolCalls ?? 0), 0);
      const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
      const cacheHitRate = promptTokens > 0 ? round4(cacheReadTokens / promptTokens) : 0;

      const updatedAt = latest.finishedAt || latest.startedAt || new Date().toISOString();
      const workspaceDir = latest.workspaceId || "";
      const sessionContext = findPiSessionFile(pilabHomeDir, sessionId, sessionId, workspaceDir)
        ? analyzeSessionContext({ pilabHomeDir, sessionId, workspaceDir, modelCatalog })
        : null;
      const modelStr = sessionContext && sessionContext.model.modelId !== "unknown"
        ? `${sessionContext.model.provider}/${sessionContext.model.modelId}`
        : latest.model || "unknown";
      const slash = modelStr.indexOf("/");
      const provider = slash >= 0 ? modelStr.slice(0, slash) : undefined;
      const modelId = modelStr.slice(slash + 1);
      const contextWindow = sessionContext?.occupancy.contextWindow
        ?? historicalContextWindow(modelCatalog, provider, modelId, latest.contextUsage?.contextWindow);
      const occupancyTokens = sessionContext?.occupancy.tokens ?? latest.contextUsage?.tokens ?? null;
      const occupancyPercent = contextOccupancyPercent(occupancyTokens, contextWindow);

      const dailyBuckets: Record<string, ContextDailyBucket> = {};
      for (const run of runs) {
        const runDate = toUtcDateKey(run.finishedAt || run.startedAt || updatedAt);
        const rIn = run.tokens?.input ?? 0;
        const rOut = run.tokens?.output ?? 0;
        const rCr = run.tokens?.cacheRead ?? 0;
        const rCw = run.tokens?.cacheWrite ?? 0;
        const rCost = run.estimatedCostUsd ?? 0;
        const rTools = run.totalToolCalls ?? 0;
        const existing = dailyBuckets[runDate] ?? {
          date: runDate,
          tokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          estimatedCostUsd: 0,
          toolCalls: 0,
        };
        existing.inputTokens += rIn;
        existing.outputTokens += rOut;
        existing.cacheReadTokens += rCr;
        existing.cacheWriteTokens += rCw;
        existing.tokens += rIn + rOut + rCr + rCw;
        existing.estimatedCostUsd = round4(existing.estimatedCostUsd + rCost);
        existing.toolCalls += rTools;
        dailyBuckets[runDate] = existing;
      }
      const activeDates = Object.keys(dailyBuckets).sort();

      const card: ContextInsightSessionCard = {
        sessionId,
        nativeId: sessionId,
        title: sessionId,
        workspaceName: workspaceDir ? path.basename(workspaceDir) : sessionId,
        workspaceDir,
        updatedAt,
        date: toUtcDateKey(updatedAt),
        activeDates,
        model: modelStr,
        mode: latest.mode || "full",
        totalTokens,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheHitRate,
        estimatedCostUsd,
        toolCalls,
        occupancyPercent,
        occupancyTokens,
        contextWindow,
        compactionCount: 0,
        hasSwarm: false,
        source: "cli",
      };

      extra.push({
        signature: `cli|${sessionId}|${updatedAt}|${totalTokens}`,
        card,
        categoryTokens: Object.fromEntries(
          CONTEXT_CATEGORY_ORDER.map((category) => [
            category,
            sessionContext?.composition.find((slice) => slice.category === category)?.tokens ?? 0,
          ]),
        ) as Record<ContextCategoryKey, number>,
        categoryBytes: { system: 0, tools: 0, injected: 0, user: 0, assistant: 0, tool_results: 0 },
        categoryItems: { system: 0, tools: 0, injected: 0, user: 0, assistant: 0, tool_results: 0 },
        cacheWriteTokens,
        dailyBuckets,
      });
    }

    return extra;
  }

  buildDashboard(options: GlobalInsightsOptions): ContextInsightsDashboard {
    const { pilabHomeDir, history } = options;
    const rangeDays = Math.max(1, Math.min(365, Math.round(options.days ?? 90)));
    const selectedDate =
      options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date.trim())
        ? options.date.trim()
        : null;
    const workspaceFilter = options.workspaceDir?.trim()
      ? path.resolve(options.workspaceDir.trim())
      : null;

    const now = options.now ?? new Date();
    const todayKey = toUtcDateKey(now);
    const rangeStartKey = addUtcDays(todayKey, -(rangeDays - 1));
    const heatmapDays = Math.max(90, rangeDays);
    const heatmapStartKey = addUtcDays(todayKey, -(heatmapDays - 1));

    const webRecords = history.list();
    const knownSessionIds = new Set<string>();
    for (const rec of webRecords) {
      knownSessionIds.add(rec.sessionId);
      knownSessionIds.add(rec.nativeId);
    }
    // Prune stale cache entries for any Web sessions that no longer exist on disk
    for (const cachedKey of Array.from(this.cache.keys())) {
      if (!knownSessionIds.has(cachedKey)) {
        this.cache.delete(cachedKey);
      }
    }

    const allInsights: CachedSessionInsight[] = [];

    for (const rec of webRecords) {
      const liveHandle = options.getActiveSessionHandle?.(rec.sessionId) ?? null;
      const swarmSnapshot = options.getSwarmSnapshot?.(rec.sessionId) ?? null;
      const hasSwarm =
        options.hasSessionSwarm?.(rec.sessionId) ??
        Boolean(swarmSnapshot) ??
        hasPersistedSwarm(pilabHomeDir, rec.sessionId);
      allInsights.push(
        this.summarizeWebSession(pilabHomeDir, history, rec, liveHandle, swarmSnapshot, hasSwarm, options.modelCatalog),
      );
    }

    const cliExtra = this.collectArchivedCliMetrics(pilabHomeDir, knownSessionIds, options.modelCatalog);
    for (const item of cliExtra) {
      allInsights.push(item);
    }

    const workspaceScoped = workspaceFilter
      ? allInsights.filter((item) => {
          if (!item.card.workspaceDir) return false;
          try {
            return path.resolve(item.card.workspaceDir) === workspaceFilter;
          } catch {
            return item.card.workspaceDir === workspaceFilter;
          }
        })
      : allInsights;

    // Build daily buckets across heatmap window
    const dailyMap = new Map<
      string,
      {
        sessions: number;
        tokens: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        estimatedCostUsd: number;
        toolCalls: number;
      }
    >();

    for (const item of workspaceScoped) {
      const bucketEntries = Object.entries(item.dailyBuckets);
      if (bucketEntries.length === 0) {
        const dateKey = item.card.date;
        let bucket = dailyMap.get(dateKey);
        if (!bucket) {
          bucket = {
            sessions: 0,
            tokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            estimatedCostUsd: 0,
            toolCalls: 0,
          };
          dailyMap.set(dateKey, bucket);
        }
        bucket.sessions += 1;
        bucket.tokens += item.card.totalTokens;
        bucket.inputTokens += item.card.inputTokens;
        bucket.outputTokens += item.card.outputTokens;
        bucket.cacheReadTokens += item.card.cacheReadTokens;
        bucket.estimatedCostUsd += item.card.estimatedCostUsd;
        bucket.toolCalls += item.card.toolCalls;
        continue;
      }

      for (const [dateKey, day] of bucketEntries) {
        let bucket = dailyMap.get(dateKey);
        if (!bucket) {
          bucket = {
            sessions: 0,
            tokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            estimatedCostUsd: 0,
            toolCalls: 0,
          };
          dailyMap.set(dateKey, bucket);
        }
        bucket.sessions += 1;
        bucket.tokens += day.tokens;
        bucket.inputTokens += day.inputTokens;
        bucket.outputTokens += day.outputTokens;
        bucket.cacheReadTokens += day.cacheReadTokens;
        bucket.estimatedCostUsd += day.estimatedCostUsd;
        bucket.toolCalls += day.toolCalls;
      }
    }

    // Heatmap cells (heatmapDays ending today)
    const rawHeatmapDays: Array<{
      date: string;
      sessions: number;
      tokens: number;
      estimatedCostUsd: number;
    }> = [];
    let maxHeatmapTokens = 0;
    for (let i = 0; i < heatmapDays; i++) {
      const dateKey = addUtcDays(heatmapStartKey, i);
      const b = dailyMap.get(dateKey);
      const tokens = b?.tokens ?? 0;
      if (tokens > maxHeatmapTokens) maxHeatmapTokens = tokens;
      rawHeatmapDays.push({
        date: dateKey,
        sessions: b?.sessions ?? 0,
        tokens,
        estimatedCostUsd: round4(b?.estimatedCostUsd ?? 0),
      });
    }
    const heatmap: ContextHeatmapCell[] = rawHeatmapDays.map((cell) => ({
      ...cell,
      level: computeHeatmapLevel(cell.tokens, cell.sessions, maxHeatmapTokens),
    }));

    // Daily trend over rangeDays ending today
    const dailyTrend: ContextDailyTrendPoint[] = [];
    for (let i = 0; i < rangeDays; i++) {
      const dateKey = addUtcDays(rangeStartKey, i);
      const b = dailyMap.get(dateKey);
      dailyTrend.push({
        date: dateKey,
        sessions: b?.sessions ?? 0,
        tokens: b?.tokens ?? 0,
        inputTokens: b?.inputTokens ?? 0,
        outputTokens: b?.outputTokens ?? 0,
        cacheReadTokens: b?.cacheReadTokens ?? 0,
        estimatedCostUsd: round4(b?.estimatedCostUsd ?? 0),
        toolCalls: b?.toolCalls ?? 0,
      });
    }

    // Filter sessions by selectedDate or rangeDays using per-turn dailyBuckets
    const scopedEntries: Array<{
      item: CachedSessionInsight;
      scopedTotals: {
        totalTokens: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        estimatedCostUsd: number;
        toolCalls: number;
        displayDate: string;
      };
    }> = [];

    for (const item of workspaceScoped) {
      const bucketEntries = Object.entries(item.dailyBuckets);
      if (selectedDate) {
        const day = item.dailyBuckets[selectedDate];
        if (day) {
          scopedEntries.push({
            item,
            scopedTotals: {
              totalTokens: day.tokens,
              inputTokens: day.inputTokens,
              outputTokens: day.outputTokens,
              cacheReadTokens: day.cacheReadTokens,
              cacheWriteTokens: day.cacheWriteTokens,
              estimatedCostUsd: day.estimatedCostUsd,
              toolCalls: day.toolCalls,
              displayDate: selectedDate,
            },
          });
        } else if (bucketEntries.length === 0 && item.card.date === selectedDate) {
          scopedEntries.push({
            item,
            scopedTotals: {
              totalTokens: item.card.totalTokens,
              inputTokens: item.card.inputTokens,
              outputTokens: item.card.outputTokens,
              cacheReadTokens: item.card.cacheReadTokens,
              cacheWriteTokens: item.cacheWriteTokens,
              estimatedCostUsd: item.card.estimatedCostUsd,
              toolCalls: item.card.toolCalls,
              displayDate: selectedDate,
            },
          });
        }
        continue;
      }

      if (bucketEntries.length > 0) {
        const matchingDays = bucketEntries.filter(
          ([d]) => d >= rangeStartKey && d <= todayKey,
        );
        if (matchingDays.length > 0) {
          let sumTokens = 0;
          let sumIn = 0;
          let sumOut = 0;
          let sumCr = 0;
          let sumCw = 0;
          let sumCost = 0;
          let sumTools = 0;
          let latestMatchDate = item.card.date;
          for (const [d, day] of matchingDays) {
            sumTokens += day.tokens;
            sumIn += day.inputTokens;
            sumOut += day.outputTokens;
            sumCr += day.cacheReadTokens;
            sumCw += day.cacheWriteTokens;
            sumCost += day.estimatedCostUsd;
            sumTools += day.toolCalls;
            if (d > latestMatchDate) latestMatchDate = d;
          }
          scopedEntries.push({
            item,
            scopedTotals: {
              totalTokens: sumTokens,
              inputTokens: sumIn,
              outputTokens: sumOut,
              cacheReadTokens: sumCr,
              cacheWriteTokens: sumCw,
              estimatedCostUsd: round4(sumCost),
              toolCalls: sumTools,
              displayDate: latestMatchDate,
            },
          });
        }
      } else if (item.card.date >= rangeStartKey && item.card.date <= todayKey) {
        scopedEntries.push({
          item,
          scopedTotals: {
            totalTokens: item.card.totalTokens,
            inputTokens: item.card.inputTokens,
            outputTokens: item.card.outputTokens,
            cacheReadTokens: item.card.cacheReadTokens,
            cacheWriteTokens: item.cacheWriteTokens,
            estimatedCostUsd: item.card.estimatedCostUsd,
            toolCalls: item.card.toolCalls,
            displayDate: item.card.date,
          },
        });
      }
    }

    // Aggregate KPIs & 6-category composition
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let totalToolCalls = 0;
    let occupancySum = 0;
    let knownOccupancies = 0;

    const aggRaw = createEmptyCategoryMap();
    for (const { item, scopedTotals } of scopedEntries) {
      inputTokens += scopedTotals.inputTokens;
      outputTokens += scopedTotals.outputTokens;
      cacheReadTokens += scopedTotals.cacheReadTokens;
      cacheWriteTokens += scopedTotals.cacheWriteTokens;
      totalTokens += scopedTotals.totalTokens;
      estimatedCostUsd += scopedTotals.estimatedCostUsd;
      totalToolCalls += scopedTotals.toolCalls;
      if (item.card.occupancyPercent !== null) {
        occupancySum += item.card.occupancyPercent;
        knownOccupancies++;
      }

      for (const cat of CONTEXT_CATEGORY_ORDER) {
        aggRaw[cat].tokens += item.categoryTokens[cat] ?? 0;
        aggRaw[cat].bytes += item.categoryBytes[cat] ?? 0;
        aggRaw[cat].itemCount += item.categoryItems[cat] ?? 0;
      }
    }

    const aggCatTotal = CONTEXT_CATEGORY_ORDER.reduce((s, cat) => s + aggRaw[cat].tokens, 0);
    const aggregateComposition: ContextCategoryBreakdown[] = CONTEXT_CATEGORY_ORDER.map(
      (category) => {
        const tokens = aggRaw[category].tokens;
        const ratio = aggCatTotal > 0 ? round4(tokens / aggCatTotal) : 0;
        return {
          category,
          label: CONTEXT_CATEGORY_LABELS[category],
          tokens,
          bytes: aggRaw[category].bytes,
          ratio,
          windowRatio: ratio,
          itemCount: aggRaw[category].itemCount,
        };
      },
    );

    const promptTotal = inputTokens + cacheReadTokens + cacheWriteTokens;
    const cacheHitRate = promptTotal > 0 ? round4(cacheReadTokens / promptTotal) : 0;
    const avgOccupancyPercent =
      knownOccupancies > 0 ? round2(occupancySum / knownOccupancies) : null;

    const sessions = scopedEntries
      .map(({ item, scopedTotals }) => {
        const cardPromptTotal =
          scopedTotals.inputTokens + scopedTotals.cacheReadTokens + scopedTotals.cacheWriteTokens;
        return {
          ...item.card,
          date: scopedTotals.displayDate,
          totalTokens: scopedTotals.totalTokens,
          inputTokens: scopedTotals.inputTokens,
          outputTokens: scopedTotals.outputTokens,
          cacheReadTokens: scopedTotals.cacheReadTokens,
          cacheHitRate:
            cardPromptTotal > 0 ? round4(scopedTotals.cacheReadTokens / cardPromptTotal) : 0,
          estimatedCostUsd: round4(scopedTotals.estimatedCostUsd),
          toolCalls: scopedTotals.toolCalls,
        };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      generatedAt: now.toISOString(),
      rangeDays,
      selectedDate,
      kpis: {
        totalSessions: workspaceScoped.length,
        activeSessionsInRange: scopedEntries.length,
        totalTokens,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cacheHitRate,
        estimatedCostUsd: round4(estimatedCostUsd),
        totalToolCalls,
        avgOccupancyPercent,
      },
      dailyTrend,
      heatmap,
      aggregateComposition,
      sessions,
    };
  }
}

const aggregatorsByHome = new Map<string, InsightsAggregator>();

export function getInsightsAggregator(pilabHomeDir: string): InsightsAggregator {
  let agg = aggregatorsByHome.get(pilabHomeDir);
  if (!agg) {
    agg = new InsightsAggregator();
    aggregatorsByHome.set(pilabHomeDir, agg);
  }
  return agg;
}

export function buildGlobalContextInsights(options: GlobalInsightsOptions): ContextInsightsDashboard {
  return getInsightsAggregator(options.pilabHomeDir).buildDashboard(options);
}

export function purgeSessionInsightsData(options: PurgeSessionDataOptions): PurgeSessionDataResult {
  const result = purgeDeletedSessionFiles(options);
  const agg = aggregatorsByHome.get(options.pilabHomeDir);
  if (agg) {
    agg.invalidateSession(options.sessionId);
    if (options.nativeId) agg.invalidateSession(options.nativeId);
    agg.invalidateSessions(result.purgedSessionIds);
  }
  return result;
}
