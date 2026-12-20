import fs from "node:fs";
import path from "node:path";
import { createDataScienceSession } from "./agent.js";
import { readExperiment, stageExperiment } from "./core/experiment.js";
import { profile } from "./metrics.js";
import { loadConfig, validateSessionId } from "./config.js";
import { loadArtifacts } from "./tools/register_artifact.js";

export interface CliOptions {
  dataset?: string;
  experiment?: string;
  goal: string;
  sessionId: string;
  dir?: string;
  bare: boolean;
  noTools: boolean;
  noSkills: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  help: boolean;
}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    goal: "Perform a complete end-to-end data science workflow: EDA, data cleaning, baseline & improved modeling with experiment logging, test evaluation with error analysis, and a final Markdown report with embedded charts.",
    sessionId: `cli_${Date.now()}`,
    bare: false,
    noTools: false,
    noSkills: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--dir":
      case "--cwd":
      case "-w":
        opts.dir = next;
        i++;
        break;
      case "--experiment":
        if (!next || next.startsWith("-")) throw new Error("--experiment requires a JSON manifest");
        opts.experiment = next;
        i++;
        break;
      case "--dataset":
      case "-d":
        opts.dataset = next;
        i++;
        break;
      case "--goal":
      case "-g":
      case "--prompt":
      case "-p":
        opts.goal = next;
        i++;
        break;
      case "--session":
      case "-s":
        opts.sessionId = next;
        i++;
        break;
      case "--bare":
        opts.bare = true;
        break;
      case "--no-tools":
        opts.noTools = true;
        break;
      case "--no-skills":
        opts.noSkills = true;
        break;
      case "--provider":
        opts.provider = next;
        i++;
        break;
      case "--model":
        opts.model = next;
        i++;
        break;
      case "--base-url":
        opts.baseUrl = next;
        i++;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        break;
    }
  }
  return opts;
}

function printUsage(): void {
  console.log(`
DataLoom Data Science Agent CLI (Batch / Ablation Experiment Runner)

Usage:
  npm --prefix backend run cli -- --dataset <path/to/data.csv> [options]

Options:
  --dir, -w <path>        Explicit workspace directory (e.g., evals/runs/group2_bare)
  -d, --dataset <path>    Path to input CSV/Excel file (referenced directly if inside --dir, else copied)
  -g, --goal <text>       Analysis / modeling objective prompt
  -s, --session <id>      Custom session_id (default: cli_<timestamp>)
  --bare                  Ablation Group 2 mode: disable all 4 custom tools & 4 skills
  --no-tools              Disable custom tools only
  --no-skills             Disable domain SKILL.md files only
  --provider <name>       Override PILAB_PROVIDER
  --model <id>            Override PILAB_MODEL
  --base-url <url>        Override PILAB_BASE_URL (OpenAI-compatible endpoint)
  -h, --help              Show this help message
`);
}

function isInsideDir(parentDir: string, childPath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  validateSessionId(opts.sessionId);
  const experiment = opts.experiment ? readExperiment(opts.experiment) : undefined;
  if (experiment && (opts.dataset || opts.provider || opts.model ||
      process.argv.some(arg => ["--goal", "-g", "--prompt", "-p"].includes(arg)))) {
    throw new Error("Set dataset, provider, model and goal in the experiment manifest only.");
  }
  const enableCustomTools = !opts.bare && !opts.noTools;
  const enableSkills = !opts.bare && !opts.noSkills;
  const configOverrides = {
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
    ...(experiment && {
      provider: experiment.provider, model: experiment.model, thinkingLevel: experiment.thinkingLevel,
      enabledTools: [], enabledSkills: ["eda", "modeling", "evaluation", "reporting"],
    }),
    enableCustomTools, enableSkills,
  };
  const config = loadConfig(configOverrides);

  const targetWorkspaceDir = opts.dir ? path.resolve(opts.dir) :
    experiment ? path.join(config.workspaceRoot, opts.sessionId) : undefined;
  const effectiveWorkspace =
    targetWorkspaceDir ?? path.join(config.workspaceRoot, opts.sessionId);
  fs.mkdirSync(effectiveWorkspace, { recursive: true });

  let datasetRelPath: string | undefined;
  if (opts.dataset) {
    const srcPath = path.resolve(opts.dataset);
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      console.error(`[ERROR] Dataset file not found: ${srcPath}`);
      process.exit(1);
    }
    if (isInsideDir(effectiveWorkspace, srcPath)) {
      datasetRelPath = path.relative(effectiveWorkspace, srcPath).split(path.sep).join("/");
      console.log(`[Dataset] Using in-place file: ${datasetRelPath}`);
    } else {
      const baseName = path.basename(srcPath);
      const dstPath = path.join(effectiveWorkspace, baseName);
      fs.copyFileSync(srcPath, dstPath);
      datasetRelPath = baseName;
      console.log(`[Dataset] Copied ${srcPath} -> ${dstPath}`);
    }
  }

  const handle = await createDataScienceSession({
    sessionId: opts.sessionId,
    workspaceDir: targetWorkspaceDir,
    configOverrides,
    inMemorySession: Boolean(experiment),
    experiment,
    onEvent(event) {
      switch (event.type) {
        case "session_ready":
          console.log(
            `[Ready] Tools: [${event.activeTools.join(", ")}] | Skills: [${event.activeSkills.join(", ") || "none"}]\n`,
          );
          break;
        case "text_delta":
          process.stdout.write(event.delta);
          break;
        case "thinking_delta":
          process.stderr.write(event.delta);
          break;
        case "tool_start":
          console.log(`\n\n>>> [Tool Start] ${event.toolName}`);
          break;
        case "tool_end":
          console.log(
            `<<< [Tool End] ${event.toolName} (${event.isError ? "ERROR" : "OK"})`,
          );
          break;
        case "plan_update":
          console.log(
            `[Plan] ${event.plan.completed_count}/${event.plan.total_count} (${event.plan.progress_pct}%)`,
          );
          break;
        case "artifact_registered":
          console.log(
            `[Artifact] [${event.artifact.kind}] ${event.artifact.title} -> ${event.artifact.path}`,
          );
          break;
        default:
          break;
      }
    },
  });

  if (!handle.hasConfiguredAuth || !handle.resolvedModel) {
    await handle.dispose();
    console.error(
      `[ERROR] No authenticated LLM provider found in ~/.pilab/agent/auth.json or environment.\n` +
        `Run \`dataloom\` and use /login or /apikey, or configure providers in the web UI Settings.`,
    );
    process.exit(1);
  }

  console.log(
    `[DataLoom] Session=${opts.sessionId} | Workspace=${effectiveWorkspace} | Mode=${profile(enableCustomTools, enableSkills).toUpperCase()} | Model=${handle.resolvedModel.provider}/${handle.resolvedModel.model} (${handle.resolutionSource})`,
  );

  const userPrompt = datasetRelPath
    ? `Dataset file in workspace: "${datasetRelPath}".\n\nTask Goal:\n${opts.goal}`
    : opts.goal;

  try {
    const prompt = experiment ? stageExperiment(experiment, effectiveWorkspace) : userPrompt;
    const { metrics } = await handle.runPrompt(prompt);
    const artifacts = loadArtifacts(handle.sessionWorkspace);

    console.log("\n\n================ DataLoom Run Summary ================");
    console.log(`Session Workspace : ${handle.sessionWorkspace}`);
    console.log(`Run archive       : ${handle.metricsTracker.archiveDir}`);
    console.log(`Mode              : ${metrics.mode}`);
    console.log(`Duration          : ${(metrics.durationMs / 1000).toFixed(2)}s`);
    console.log(`Total Tool Calls  : ${metrics.totalToolCalls} (${JSON.stringify(metrics.toolCallsByName)})`);
    console.log(
      `Code Executions   : ${metrics.codeExecutions.succeeded}/${metrics.codeExecutions.total} succeeded ` +
        `(rate=${((metrics.codeExecutions.successRate ?? 0) * 100).toFixed(1)}%, self-corrections=${metrics.codeExecutions.selfCorrectionCount})`,
    );
    console.log(
      `Tokens            : input=${metrics.tokens.input}, output=${metrics.tokens.output}, total=${metrics.tokens.total} (est. $${metrics.estimatedCostUsd.toFixed(5)})`,
    );
    console.log(`Registered Output : ${artifacts.length} artifacts`);
    for (const art of artifacts) {
      console.log(`  - [${art.kind}] ${art.path} (${art.title})`);
    }
    console.log("===================================================\n");
  } finally {
    await handle.dispose();
  }
}

const isEntryPoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isEntryPoint) {
  main().catch((err) => {
    console.error("\n[FATAL]", err);
    process.exit(1);
  });
}
