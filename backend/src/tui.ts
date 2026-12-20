import fs from "node:fs";
import path from "node:path";
import { initTheme, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { createDataScienceInteractiveRuntime } from "./agent.js";
import { profile } from "./metrics.js";
import { loadConfig, validateSessionId } from "./config.js";

interface TuiCliOptions {
  dataset?: string;
  goal?: string;
  sessionId: string;
  cwd?: string;
  isolated: boolean;
  bare: boolean;
  noTools: boolean;
  noSkills: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  verbose: boolean;
  help: boolean;
}

function defaultSessionId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "_",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  return "tui_" + stamp + "_" + process.pid;
}

export function parseTuiArgs(argv: string[]): TuiCliOptions {
  const opts: TuiCliOptions = {
    sessionId: defaultSessionId(),
    isolated: false,
    bare: false,
    noTools: false,
    noSkills: false,
    verbose: false,
    help: false,
  };

  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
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
      case "--cwd":
      case "--dir":
      case "-w":
        opts.cwd = next;
        i++;
        break;
      case "--isolated":
        opts.isolated = true;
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
      case "--verbose":
        opts.verbose = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        if (!arg.startsWith("-")) {
          positional.push(arg);
        }
        break;
    }
  }

  if (!opts.goal && positional.length > 0) {
    opts.goal = positional.join(" ");
  }

  return opts;
}

function printUsage(): void {
  console.log(`
DataLoom — Official Pi Interactive TUI for Data Science Agent

Usage:
  dataloom [options] [initial prompt]
  dataloom web            Start the local web workbench

Options:
  -w, --cwd <dir>         Target working directory (default: current directory process.cwd())
  --isolated              Use workspace/<session_id> instead of current directory
  -d, --dataset <path>    Focus on a CSV/Excel file (referenced directly if inside cwd, else copied)
  -g, --goal <text>       Optional initial prompt to send automatically on TUI startup
  -s, --session <id>      Custom session_id (default: tui_YYYYMMDD_HHMMSS_PID)
  --bare                  Ablation Group 2 mode: disable all 4 custom tools & 4 skills
  --no-tools              Disable custom tools only
  --no-skills             Disable domain SKILL.md files only
  --provider <name>       Override PILAB_PROVIDER
  --model <id>            Override PILAB_MODEL
  --base-url <url>        Override PILAB_BASE_URL (OpenAI-compatible endpoint)
  --verbose               Show verbose Pi startup details
  -h, --help              Show this help message

Notes:
  - Default workspace is your current directory (just like Codex / Antigravity):
    cd into any data folder and run dataloom to inspect and analyze files directly.
  - No manual .env editing required: type /apikey (or /login) right inside the TUI.
  - Python Jupyter Kernel runtime starts lazily on first execute_python / inspect_dataset
    and shuts down automatically on exit.
  - Metrics (run_metrics.json) and tool trajectories (trajectory.jsonl) are recorded automatically.
`);
}

function isInsideDir(parentDir: string, childPath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function runTui(argv: string[] = process.argv.slice(2)): Promise<void> {
  const opts = parseTuiArgs(argv);
  if (opts.help) {
    printUsage();
    return;
  }

  validateSessionId(opts.sessionId);
  const enableCustomTools = !opts.bare && !opts.noTools;
  const enableSkills = !opts.bare && !opts.noSkills;
  const overrides = {
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
    enableCustomTools,
    enableSkills,
  };
  const config = loadConfig(overrides);

  // Default to current directory (Codex / Antigravity style), unless --isolated is requested
  const targetWorkspaceDir = opts.isolated
    ? undefined
    : path.resolve(opts.cwd ?? process.cwd());
  const effectiveWorkspace =
    targetWorkspaceDir ?? path.join(config.workspaceRoot, opts.sessionId);

  let datasetFilename: string | undefined;
  if (opts.dataset) {
    const srcPath = path.resolve(opts.dataset);
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      console.error(`[DataLoom] Dataset file not found: ${srcPath}`);
      process.exit(1);
    }

    if (isInsideDir(effectiveWorkspace, srcPath)) {
      // Already inside active workspace: reference directly without duplicating
      datasetFilename = path.relative(effectiveWorkspace, srcPath).split(path.sep).join("/");
    } else {
      fs.mkdirSync(effectiveWorkspace, { recursive: true });
      datasetFilename = path.basename(srcPath);
      fs.copyFileSync(srcPath, path.join(effectiveWorkspace, datasetFilename));
    }
  }

  const handle = await createDataScienceInteractiveRuntime({
    sessionId: opts.sessionId,
    workspaceDir: targetWorkspaceDir,
    configOverrides: overrides,
    datasetFilename,
  });

  const { runtime } = handle;
  initTheme(runtime.services.settingsManager.getTheme(), true);

  // Only auto-send initialMessage if auth is already configured; otherwise let user run /apikey first
  const initialMessage =
    handle.hasConfiguredAuth && opts.goal
      ? datasetFilename
        ? `Target dataset file: "${datasetFilename}".\n\n${opts.goal}`
        : opts.goal
      : undefined;

  const modeTag = profile(enableCustomTools, enableSkills).toUpperCase();

  const startupDiagnostics = [
    ...runtime.takeUnreportedDiagnostics(),
    {
      type: "info" as const,
      message: `DataLoom [${modeTag}] | cwd=${handle.sessionWorkspace} | tools=${handle.activeTools.length} | skills=[${handle.activeSkills.join(",") || "none"}] | python=lazy`,
    },
    ...(datasetFilename
      ? [{ type: "info" as const, message: `Target dataset: ${datasetFilename}` }]
      : []),
    ...(!handle.hasConfiguredAuth
      ? [
          {
            type: "warning" as const,
            message:
              "未检测到 API Key — 直接输入 /apikey 在 TUI 内导入并热生效（或输入 /login 登录账号）。",
          },
        ]
      : []),
  ];

  const interactiveMode = new InteractiveMode(runtime, {
    startupDiagnostics,
    modelFallbackMessage: runtime.session.model ? undefined : runtime.modelFallbackMessage,
    initialMessage,
    verbose: opts.verbose,
  });

  try {
    await interactiveMode.run();
  } finally {
    const metrics = await handle.cleanup();
    console.log(
      `\n[DataLoom] Session "${handle.sessionId}" closed.\n` +
        `  Workspace  : ${handle.sessionWorkspace}\n` +
        `  Metrics    : ${path.join(handle.metricsDir, "run_metrics.json")}\n` +
        `  Trajectory : ${path.join(handle.metricsDir, "trajectory.jsonl")}\n` +
        `  Tool Calls : ${metrics.totalToolCalls} | Tokens: ${metrics.tokens.total} | Duration: ${(metrics.durationMs / 1000).toFixed(1)}s`,
    );
  }
}

const isEntryPoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isEntryPoint) {
  runTui().catch((err) => {
    console.error("[DataLoom TUI Fatal]", err);
    process.exit(1);
  });
}
