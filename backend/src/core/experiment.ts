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
