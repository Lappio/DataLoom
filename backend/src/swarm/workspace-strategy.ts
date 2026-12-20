import path from "node:path";
import { validateWorkerName } from "./mention-parser.js";
import type { SwarmWorkspaceMode } from "./types.js";

export interface ResolvedWorkerWorkspace {
  mode: SwarmWorkspaceMode;
  workspaceDir: string;
  outputSubdir: string;
  figurePrefix: string;
  modelPrefix: string;
}

/**
 * Resolves the workspace directory and output naming conventions for a Swarm worker.
 *
 * MVP supports `inherit` mode: workers zero-copy share the parent `workspaceDir`
 * while running inside completely isolated Jupyter Kernels and writing artifacts
 * under worker-scoped paths (`workers/<workerName>`, `figures/<workerName>_*.png`,
 * `models/<workerName>_*.joblib`).
 *
 * `share` and `branch` are cleanly reserved extension hooks for Phase 2 worktree /
 * directory-sandbox isolation.
 */
export function resolveWorkerWorkspace(
  parentWorkspaceDir: string,
  workerName: string,
  mode: SwarmWorkspaceMode = "inherit",
): ResolvedWorkerWorkspace {
  const validName = validateWorkerName(workerName);
  const resolvedParent = path.resolve(parentWorkspaceDir);

  if (mode === "inherit") {
    return {
      mode: "inherit",
      workspaceDir: resolvedParent,
      outputSubdir: path.posix.join("workers", validName),
      figurePrefix: `figures/${validName}_`,
      modelPrefix: `models/${validName}_`,
    };
  }

  if (mode === "share" || mode === "branch") {
    throw new Error(
      `Workspace isolation mode "${mode}" is reserved for a future release. Use workspace="inherit" (shared workspaceDir with isolated Jupyter Kernel and worker output namespace).`,
    );
  }

  throw new Error(`Unsupported Swarm workspace mode: "${String(mode)}".`);
}
