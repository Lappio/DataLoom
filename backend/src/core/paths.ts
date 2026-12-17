import path from "node:path";
import fs from "node:fs";
import type { PiLabConfig } from "../config.js";

export interface ResolvedSessionPaths {
  sessionWorkspace: string;
  metricsDir: string;
  agentDir: string;
  sessionHistoryDir: string;
  isCustomWorkspace: boolean;
}

/**
 * Decouples sessionId (kernel memory, conversation history, metrics ID) from workspaceDir (file I/O & Python cwd).
 * Global Pi native auth.json, settings.json, models.json live in ~/.pilab/agent so the repo stays clean.
 */
export function resolveSessionPaths(
  config: PiLabConfig,
  sessionId: string,
  options: {
    workspaceDir?: string;
    metricsDir?: string;
    archiveMetricsInHome?: boolean;
  } = {},
): ResolvedSessionPaths {
  const agentDir = path.join(config.pilabHomeDir, "agent");
  const sessionHistoryDir = path.join(agentDir, "sessions");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(sessionHistoryDir, { recursive: true });

  const isCustomWorkspace = Boolean(options.workspaceDir && options.workspaceDir.trim());
  let sessionWorkspace: string;
  if (isCustomWorkspace) {
    sessionWorkspace = path.resolve(options.workspaceDir!);
    fs.mkdirSync(sessionWorkspace, { recursive: true });
  } else {
    sessionWorkspace = path.join(config.workspaceRoot, sessionId);
    fs.mkdirSync(sessionWorkspace, { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "figures"), { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "models"), { recursive: true });
    fs.mkdirSync(path.join(sessionWorkspace, "reports"), { recursive: true });
  }

  let metricsDir: string;
  if (options.metricsDir && options.metricsDir.trim()) {
    metricsDir = path.resolve(options.metricsDir);
  } else if (options.archiveMetricsInHome && isCustomWorkspace) {
    metricsDir = path.join(config.pilabHomeDir, "metrics", sessionId);
  } else {
    metricsDir = sessionWorkspace;
  }
  fs.mkdirSync(metricsDir, { recursive: true });

  return {
    sessionWorkspace,
    metricsDir,
    agentDir,
    sessionHistoryDir,
    isCustomWorkspace,
  };
}

/** Called only for a matching native history in the old per-session directory. */
export function importLegacyState(cwd: string, id: string, stateDir: string, workspaceRoot: string) {
  const metrics = path.join(cwd, "run_metrics.json");
  if (cwd !== path.join(workspaceRoot, id)) {
    // A shared workspace alone does not establish ownership of the old plan.
    if (!fs.existsSync(metrics)) return;
    try {
      if (JSON.parse(fs.readFileSync(metrics, "utf8")).sessionId !== id) return;
    } catch {
      return;
    }
  }
  for (const name of ["plan.json", "plan.md", "run_metrics.json"]) {
    const file = path.join(cwd, name);
    const target = path.join(stateDir, name);
    if (fs.existsSync(file) && !fs.existsSync(target)) fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  }
}
