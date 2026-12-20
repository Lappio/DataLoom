import fs from "node:fs";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { validateSessionId } from "../../config.js";
import { stateDirectory } from "../../core/session-context.js";
import type { RunMetricsSnapshot } from "../../metrics.js";
import type { PersistedSwarmMetadata } from "../../swarm/store.js";

const WEB_SESSION_ID_PREFIX_RE = /^(?:web|sess)_/i;

function safeValidateSessionId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return validateSessionId(trimmed);
  } catch {
    return null;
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

function readFirstJsonLine<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead <= 0) return null;
    const chunk = buf.toString("utf-8", 0, bytesRead);
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      return JSON.parse(trimmed) as T;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

function readBindingWebSessionId(pilabHomeDir: string, sessionId: string): string | null {
  const validId = safeValidateSessionId(sessionId);
  if (!validId) return null;
  const dir = stateDirectory(pilabHomeDir, validId);
  const binding = readJsonIfExists<{ webSessionId?: unknown }>(path.join(dir, "binding.json"));
  if (typeof binding?.webSessionId === "string" && binding.webSessionId.trim()) {
    return binding.webSessionId.trim();
  }
  const metrics = readJsonIfExists<{ webSessionId?: unknown }>(path.join(dir, "run_metrics.json"));
  if (typeof metrics?.webSessionId === "string" && metrics.webSessionId.trim()) {
    return metrics.webSessionId.trim();
  }
  return null;
}

/**
 * Returns true if `sessionId` belongs to a deleted (orphaned) Web session
 * whose `state/web/<id>.json` record no longer exists in `knownWebSessionIds`.
 * Legitimate CLI sessions (no `webSessionId` binding and no `web_`/`sess_` prefix)
 * return false.
 */
export function isOrphanedWebSession(
  pilabHomeDir: string,
  sessionId: string,
  knownWebSessionIds?: ReadonlySet<string>,
): boolean {
  const trimmed = sessionId.trim();
  if (!trimmed) return false;
  if (knownWebSessionIds?.has(trimmed)) return false;

  const boundWebId = readBindingWebSessionId(pilabHomeDir, trimmed);
  if (boundWebId) {
    return !knownWebSessionIds?.has(boundWebId);
  }

  if (WEB_SESSION_ID_PREFIX_RE.test(trimmed)) {
    return true;
  }

  const sep = trimmed.indexOf("__");
  if (sep > 0) {
    const parentId = trimmed.slice(0, sep);
    if (!knownWebSessionIds?.has(parentId)) {
      if (WEB_SESSION_ID_PREFIX_RE.test(parentId)) return true;
      if (readBindingWebSessionId(pilabHomeDir, parentId)) return true;
    }
  }

  return false;
}

/**
 * Returns true when an archived `run_metrics.json` record under `~/.pilab/metrics/`
 * is owned by an active OR deleted Web session (including its Swarm workers) and
 * therefore MUST NOT be surfaced as an archived CLI session in Context Insights.
 */
export function isWebOwnedOrOrphanedMetric(
  pilabHomeDir: string,
  metric: RunMetricsSnapshot,
  knownWebSessionIds: ReadonlySet<string>,
): boolean {
  if (knownWebSessionIds.has(metric.sessionId)) return true;
  if (typeof metric.webSessionId === "string" && metric.webSessionId.trim().length > 0) {
    // Any run with `webSessionId` came from a Web session (or its Swarm worker).
    // Active ones are summarized via WebSessions; absent ones were deleted.
    return true;
  }
  if (isOrphanedWebSession(pilabHomeDir, metric.sessionId, knownWebSessionIds)) {
    return true;
  }
  const sep = metric.sessionId.indexOf("__");
  if (sep > 0 && knownWebSessionIds.has(metric.sessionId.slice(0, sep))) {
    return true;
  }
  return false;
}

export interface PurgeSessionDataOptions {
  pilabHomeDir: string;
  sessionId: string;
  nativeId?: string;
  workspaceDir?: string;
  extraSessionIds?: Iterable<string>;
  extraRunIds?: Iterable<string>;
}

export interface PurgeSessionDataResult {
  purgedSessionIds: string[];
  removedStateDirs: string[];
  removedMetricDirs: string[];
  removedSessionFiles: string[];
}

function readPiSessionHeaderId(filePath: string): string | null {
  const header = readFirstJsonLine<{ type?: unknown; id?: unknown }>(filePath);
  if (header && header.type === "session" && typeof header.id === "string" && header.id.trim()) {
    return header.id.trim();
  }
  return null;
}

function matchesPiTranscriptFilename(filename: string, sessionIds: ReadonlySet<string>): string | null {
  if (!filename.endsWith(".jsonl")) return null;
  for (const sid of sessionIds) {
    if (filename === `${sid}.jsonl` || filename.endsWith(`_${sid}.jsonl`)) {
      return sid;
    }
  }
  return null;
}

/**
 * Thoroughly removes all internal DataLoom telemetry, state, archived metrics,
 * and Pi JSONL transcript files belonging to a deleted session (and any Swarm
 * worker runs owned by it). Never touches files in the user's project workspace.
 */
export function purgeDeletedSessionFiles(options: PurgeSessionDataOptions): PurgeSessionDataResult {
  const { pilabHomeDir, workspaceDir } = options;
  const primaryId = safeValidateSessionId(options.sessionId);
  if (!primaryId) {
    return {
      purgedSessionIds: [],
      removedStateDirs: [],
      removedMetricDirs: [],
      removedSessionFiles: [],
    };
  }

  const sessionIdsToPurge = new Set<string>([primaryId]);
  const validatedNativeId = safeValidateSessionId(options.nativeId);
  if (validatedNativeId) sessionIdsToPurge.add(validatedNativeId);
  for (const extra of options.extraSessionIds ?? []) {
    const valid = safeValidateSessionId(extra);
    if (valid) sessionIdsToPurge.add(valid);
  }

  const runIdsToPurge = new Set<string>();
  for (const runId of options.extraRunIds ?? []) {
    if (typeof runId === "string" && runId.trim()) {
      runIdsToPurge.add(runId.trim());
    }
  }

  const removedStateDirs: string[] = [];
  const removedMetricDirs: string[] = [];
  const removedSessionFiles: string[] = [];

  // 1. Discover any state/sessions/* directories owned by this session (including Swarm workers)
  const stateSessionsRoot = path.join(pilabHomeDir, "state", "sessions");
  const stateDirsToRemove = new Set<string>();

  if (fs.existsSync(stateSessionsRoot)) {
    try {
      for (const ent of fs.readdirSync(stateSessionsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const dirPath = path.join(stateSessionsRoot, ent.name);
        const binding = readJsonIfExists<{
          sessionId?: unknown;
          webSessionId?: unknown;
          runId?: unknown;
        }>(path.join(dirPath, "binding.json"));
        const metrics = readJsonIfExists<{
          sessionId?: unknown;
          webSessionId?: unknown;
          runId?: unknown;
        }>(path.join(dirPath, "run_metrics.json"));

        const bindingWebId = typeof binding?.webSessionId === "string" ? binding.webSessionId.trim() : "";
        const metricsWebId = typeof metrics?.webSessionId === "string" ? metrics.webSessionId.trim() : "";
        const bindingSid = typeof binding?.sessionId === "string" ? binding.sessionId.trim() : "";
        const metricsSid = typeof metrics?.sessionId === "string" ? metrics.sessionId.trim() : "";

        const owned =
          sessionIdsToPurge.has(ent.name) ||
          (bindingWebId && sessionIdsToPurge.has(bindingWebId)) ||
          (metricsWebId && sessionIdsToPurge.has(metricsWebId)) ||
          (bindingSid && sessionIdsToPurge.has(bindingSid)) ||
          (metricsSid && sessionIdsToPurge.has(metricsSid));

        if (!owned) continue;

        stateDirsToRemove.add(dirPath);
        const validEntId = safeValidateSessionId(ent.name);
        if (validEntId) sessionIdsToPurge.add(validEntId);
        const validBindingSid = safeValidateSessionId(bindingSid);
        if (validBindingSid) sessionIdsToPurge.add(validBindingSid);
        const validMetricsSid = safeValidateSessionId(metricsSid);
        if (validMetricsSid) sessionIdsToPurge.add(validMetricsSid);

        if (typeof binding?.runId === "string" && binding.runId.trim()) {
          runIdsToPurge.add(binding.runId.trim());
        }
        if (typeof metrics?.runId === "string" && metrics.runId.trim()) {
          runIdsToPurge.add(metrics.runId.trim());
        }

        // Also inspect persisted swarm metadata if still present
        const swarmMeta = readJsonIfExists<PersistedSwarmMetadata>(
          path.join(dirPath, "swarm", "swarm.json"),
        );
        if (swarmMeta?.members) {
          for (const member of swarmMeta.members) {
            const validKernelId = safeValidateSessionId(member.kernelId);
            if (validKernelId) sessionIdsToPurge.add(validKernelId);
            if (member.role === "worker") {
              const workerMetrics = readJsonIfExists<{ runId?: unknown }>(
                path.join(dirPath, "swarm", "workers", member.name, "run_metrics.json"),
              );
              if (typeof workerMetrics?.runId === "string" && workerMetrics.runId.trim()) {
                runIdsToPurge.add(workerMetrics.runId.trim());
              }
            }
          }
        }
      }
    } catch {
      // Best-effort scan
    }
  }

  for (const sid of sessionIdsToPurge) {
    const dirPath = stateDirectory(pilabHomeDir, sid);
    if (fs.existsSync(dirPath)) {
      stateDirsToRemove.add(dirPath);
    }
  }

  for (const dirPath of stateDirsToRemove) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      removedStateDirs.push(dirPath);
    } catch {
      // Ignore individual cleanup error
    }
  }

  // 2. Remove archived metrics runs under ~/.pilab/metrics/* belonging to this session or its Swarm workers
  const metricsRoot = path.join(pilabHomeDir, "metrics");
  if (fs.existsSync(metricsRoot)) {
    try {
      for (const ent of fs.readdirSync(metricsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const dirPath = path.join(metricsRoot, ent.name);
        let owned = runIdsToPurge.has(ent.name) || sessionIdsToPurge.has(ent.name);

        if (!owned) {
          const metrics = readJsonIfExists<RunMetricsSnapshot>(path.join(dirPath, "run_metrics.json"));
          if (metrics) {
            if (
              sessionIdsToPurge.has(metrics.sessionId) ||
              (metrics.webSessionId && sessionIdsToPurge.has(metrics.webSessionId)) ||
              (metrics.runId && runIdsToPurge.has(metrics.runId))
            ) {
              owned = true;
            }
          }
        }

        if (!owned) {
          const firstTraj = readFirstJsonLine<{ sessionId?: unknown; runId?: unknown }>(
            path.join(dirPath, "trajectory.jsonl"),
          );
          if (firstTraj) {
            if (
              (typeof firstTraj.sessionId === "string" && sessionIdsToPurge.has(firstTraj.sessionId)) ||
              (typeof firstTraj.runId === "string" && runIdsToPurge.has(firstTraj.runId))
            ) {
              owned = true;
            }
          }
        }

        if (owned) {
          try {
            fs.rmSync(dirPath, { recursive: true, force: true });
            removedMetricDirs.push(dirPath);
          } catch {
            // Ignore individual cleanup error
          }
        }
      }
    } catch {
      // Best-effort scan
    }
  }

  // 3. Remove Pi SDK JSONL transcripts & legacy per-session directories under ~/.pilab/agent/sessions/
  const sessionsDir = path.join(pilabHomeDir, "agent", "sessions");
  if (fs.existsSync(sessionsDir)) {
    const filesToRemove = new Set<string>();
    const dirsToRemove = new Set<string>();

    if (workspaceDir) {
      for (const sid of sessionIdsToPurge) {
        try {
          const foundDirect = SessionManager.findById(workspaceDir, sid, sessionsDir);
          if (foundDirect && fs.existsSync(foundDirect)) filesToRemove.add(foundDirect);
        } catch {
          // Ignore lookup error
        }
        try {
          const foundLegacy = SessionManager.findById(workspaceDir, sid, path.join(sessionsDir, sid));
          if (foundLegacy && fs.existsSync(foundLegacy)) filesToRemove.add(foundLegacy);
        } catch {
          // Ignore lookup error
        }
      }
    }

    const dirsToScan: string[] = [sessionsDir];
    try {
      for (const ent of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const subDir = path.join(sessionsDir, ent.name);
        if (sessionIdsToPurge.has(ent.name) && !ent.name.startsWith("--")) {
          dirsToRemove.add(subDir);
        } else {
          dirsToScan.push(subDir);
        }
      }
    } catch {
      // Ignore scan error
    }

    for (const dir of dirsToScan) {
      try {
        for (const name of fs.readdirSync(dir)) {
          const matchedSid = matchesPiTranscriptFilename(name, sessionIdsToPurge);
          if (!matchedSid) continue;
          const filePath = path.join(dir, name);
          const headerId = readPiSessionHeaderId(filePath);
          if (headerId) {
            if (sessionIdsToPurge.has(headerId)) {
              filesToRemove.add(filePath);
            }
          } else if (
            name === `${matchedSid}.jsonl` ||
            /^\d{4}-\d{2}-\d{2}T[^_]*_/.test(name)
          ) {
            filesToRemove.add(filePath);
          }
        }
      } catch {
        // Ignore unreadable dir
      }
    }

    for (const filePath of filesToRemove) {
      try {
        fs.rmSync(filePath, { force: true });
        removedSessionFiles.push(filePath);
      } catch {
        // Ignore removal error
      }
    }
    for (const dirPath of dirsToRemove) {
      try {
        fs.rmSync(dirPath, { recursive: true, force: true });
        removedSessionFiles.push(dirPath);
      } catch {
        // Ignore removal error
      }
    }
  }

  return {
    purgedSessionIds: Array.from(sessionIdsToPurge),
    removedStateDirs,
    removedMetricDirs,
    removedSessionFiles,
  };
}
