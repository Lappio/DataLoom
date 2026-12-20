import fs from "node:fs";
import path from "node:path";
import type { ThinkingLevelOption } from "../config.js";

/** A manifest fixes the inputs across profiles. Only the profile and output directory vary. */
export interface Experiment {
  provider: string;
  model: string;
  thinkingLevel: ThinkingLevelOption;
  train: string;
  test: string;
  goal: string;
  budgetSeconds: number;
}

export function readExperiment(filename: string): Experiment {
  const { provider, model, thinkingLevel, goal, train, test, budgetSeconds } = JSON.parse(
    fs.readFileSync(filename, "utf8"),
  );
  if (
    ![provider, model, goal, train, test].every((v) => typeof v === "string" && v.trim()) ||
    !["off", "minimal", "low", "medium", "high"].includes(thinkingLevel) ||
    !Number.isInteger(budgetSeconds) ||
    budgetSeconds < 1 ||
    budgetSeconds > 86400
  ) {
    throw new Error("Expected provider, model, thinkingLevel, goal, train, test, budgetSeconds (1–86400).");
  }
  const input = (name: string) => {
    const file = fs.realpathSync(path.resolve(path.dirname(filename), name));
    if (!fs.statSync(file).isFile() || !/\.(csv|tsv|xlsx?|parquet)$/i.test(file))
      throw new Error("Expected tabular train/test files");
    return file;
  };
  const result = { provider, model, thinkingLevel, goal, train: input(train), test: input(test), budgetSeconds };
  if (result.train === result.test) throw new Error("Train and test must be distinct files.");
  return result;
}

export function stageExperiment(spec: Experiment, cwd: string) {
  if (fs.readdirSync(cwd).length) throw new Error("Use an empty workspace for each experiment.");
  const stage = (key: "train" | "test") => {
    const name = key + path.extname(spec[key]);
    fs.copyFileSync(spec[key], path.join(cwd, name), fs.constants.COPYFILE_EXCL);
    return name;
  };
  return (
    "Train only on " +
    stage("train") +
    "; use " +
    stage("test") +
    " only for final evaluation. Seed: 42.\n\n" +
    spec.goal
  );
}

export interface SessionExperimentOwnership {
  webSessionId: string;
  nativeId?: string;
  swarmMemberSessionIds?: Iterable<string>;
  swarmWorkerRunIds?: Iterable<string>;
}

/**
 * Attributes experiment_log.jsonl entries belonging to the current Web session
 * (including its Swarm workers) with `web_session_id`, without mutating entries
 * already tagged with another `web_session_id` or belonging to unrelated sessions.
 */
export function annotateSessionExperiments(
  entries: unknown[],
  ownership: SessionExperimentOwnership,
): unknown[] {
  const ownerId = ownership.webSessionId.trim();
  if (!ownerId) return entries;
  const ownedSessionIds = new Set(
    [ownerId, ownership.nativeId, ...(ownership.swarmMemberSessionIds ?? [])]
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim()),
  );
  const ownedWorkerRunIds = new Set(
    [...(ownership.swarmWorkerRunIds ?? [])]
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim()),
  );

  return entries.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    const record = entry as Record<string, unknown>;
    const existingWebSessionId =
      typeof record.web_session_id === "string" ? record.web_session_id.trim() : "";
    if (existingWebSessionId) return entry;

    const sessionId = typeof record.session_id === "string" ? record.session_id.trim() : "";
    if (sessionId) {
      return ownedSessionIds.has(sessionId) ? { ...record, web_session_id: ownerId } : entry;
    }

    const runId = typeof record.run_id === "string" ? record.run_id.trim() : "";
    if (runId && ownedWorkerRunIds.has(runId)) {
      return { ...record, web_session_id: ownerId };
    }
    return entry;
  });
}
