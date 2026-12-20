<div align="center">

<img src="./assets/banner.jpg" alt="DataLoom banner" width="100%" />

# DataLoom 0.4.1

**Autonomous Data Science Agent Workbench — Multi-Agent Swarm, Stateful Jupyter Kernels, Plug-and-Play Skills & Dual-Theme UI**

**English** · [简体中文](./README_ZH.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776ab.svg)](./runtime/pyproject.toml)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000.svg)](./frontend/package.json)
[![Pi SDK](https://img.shields.io/badge/Harness-Pi%20Coding%20Agent%20SDK-e07a5f.svg)](./backend/package.json)
[![Co-Created with Antigravity](https://img.shields.io/badge/Co--Created%20with-Antigravity-4285F4.svg)](#co-creation--credits)

*An end-to-end data science agent that autonomously handles data understanding, cleaning, EDA, leak-free modeling, error analysis, and illustrated Markdown report generation — usable via an instant `dataloom` TUI, a 3-column Next.js + Vercel AI Elements web workbench, or batch ablation CLI.*

</div>

---

## Why DataLoom?

Generic coding agents struggle with real data science workflows for three structural reasons:
1. **Stateless shell execution**: Re-running `python script.py` from scratch reloads datasets, loses intermediate DataFrames/models, and drops matplotlib figures.
2. **Context explosion & data leakage**: Dumping raw CSVs overflows context windows, and unguided models routinely `fit_transform` before splitting or forget previous experiments after context compaction.
3. **Hard-wired workspace coupling**: Tying session state to a fixed temp directory makes it painful to open local data folders interactively while still keeping ablation benchmarks isolated.

**DataLoom** solves these by separating the **Control Plane** (Node.js/TypeScript + Pi Coding Agent SDK) from the **Compute Plane** (Python `uv` + FastAPI + isolated stateful Jupyter Kernels), decoupling **`sessionId`** from **`workspaceDir`**, and packaging domain best practices as plug-and-play `SKILL.md` modules.

---

## Architecture

```mermaid
flowchart TB
    subgraph L1["1. Interaction Layer (TUI & Web UI)"]
        Web["Next.js 16 + shadcn/ui + Vercel AI Elements\n3-Column Dual-Theme Workbench"]
        TUI["Official Pi Interactive TUI (`dataloom`)\nDefault cwd = process.cwd()"]
        CLI["Batch & Ablation CLI (`--dir`, `--bare`)"]
    end

    subgraph L2["2. Control Plane (Node.js + TS + Pi SDK)"]
        Agent["core/agent-factory.ts: SDK-native model and session restore\nPi Native ~/.pilab/agent/{auth,settings,models}.json"]
        Metrics["metrics.ts: Per-run telemetry\nrun_metrics.json + trajectory.jsonl"]
        Server["server.ts: HTTP / SSE + Providers API"]
    end

    subgraph L3["3. Plug-and-Play Capabilities (Zero-Code Ablation)"]
        Tools["4 Built-in + 4 Custom Tools\nexecute_python · inspect_dataset\nupdate_plan · register_artifact"]
        Skills["4 Core SKILL.md Modules\neda · modeling · evaluation · reporting"]
    end

    subgraph L4["4. Compute Plane (Lazy-Start Python Runtime)"]
        Supervisor["runtime-supervisor.ts\nLazy spawn on 1st call · Auto cleanup on exit"]
        KM["kernel_manager.py + api_server.py\nSession-Isolated Stateful IPython Kernels"]
    end

    L1 <-->|"HTTP / SSE / Direct"| L2
    L2 --> L3
    Tools --> Supervisor
    Supervisor --> KM
```

### Core Abstraction: Orthogonal `sessionId` × `workspaceDir`

| Surface | `workspaceDir` Source | Experience |
| :--- | :--- | :--- |
| **Local TUI (`dataloom`)** | `process.cwd()` by default (`-w/--dir` or `--isolated` optional) | Run `dataloom` inside any dataset folder and analyze files in place |
| **Web Workbench (`server.ts`)** | `POST /api/sessions { workspaceDir }` or temp session fallback | Open any local folder like Antigravity, or drop a CSV into a quick temp chat |
| **Ablation CLI (`cli.ts`)** | Explicit `--dir evals/runs/group2_bare` / `group3_full` | Strict physical isolation across experimental groups |
| **Global State (`~/.pilab/`)** | Pi native `agent/auth.json`, `settings.json`, `models.json`, `runtime/` | Keeps your repository and data folders completely clutter-free |

---

## Web Workbench Preview (Dark & Light Themes)

<p align="center">
  <img src="./assets/ui-dark.png" alt="DataLoom Dark Mode Workbench" width="49%" />
  <img src="./assets/ui-light.png" alt="DataLoom Light Mode Workbench" width="49%" />
</p>

The previews show a customer churn analysis with simulated data.

- **Left Sidebar**: Indented session history under each project, a **New Chat** action, a local folder picker, and a theme toggle. Use **Settings → Providers** to configure OpenCode Go or DeepSeek.
- **Center Chat Pane**: Built on **Vercel AI Elements** (`<Conversation />`, `<Reasoning />`, `<Tool />`, `<CodeBlock />`, `<MessageResponse />`) with drag-and-drop CSV/Excel upload and `/swarm` multi-agent activation.
- **Right Resizable Multi-Mode Pane**: Switch seamlessly between **Swarm Collaboration** (Overview work groups, Roster matrix with per-worker model switching, Shared Board `@mention` steering, and live Worker reasoning/code inspection on isolated Jupyter Kernels), **Artifact Inspector** (5 live tabs — **Analysis Report**, **Plan Progress**, **Artifacts Gallery**, **Experiments & Telemetry KPIs**, and **Workspace Files**), and **Context Insights**.
- **Project Action Menu & Context Insights Reliability (`0.4.1`)**: Every sidebar project now offers an Antigravity-style three-dot (`⋮`) action menu (**New Chat**, **Project Settings** with custom display name, default mode, project-level system instructions, and notes, **Archive / Unarchive** with a collapsible archived-projects section, and safe **Remove Project** that clears session metadata while preserving local disk files). Deleting sessions or projects now completely purges associated Context Insights telemetry/metrics/transcripts, filters orphaned Web/Swarm runs, and prevents stale insight clicks from bouncing to empty chats.
- **Extensions Hub & Built-in Context Insights (`0.4.0`)**: Antigravity-style sidebar **Extensions** section (collapsible with `⋮` sidebar-pin toggles) opening a unified management hub for **Plugins**, **Skills (`SKILL.md`)**, **Custom Sub-Agents**, and Pi SDK native **MCP Servers** (`~/.pilab/agent/mcp.json`, strictly isolated from ablation experiments), paired with the first-class **`pilab-context`** plugin featuring cross-session 90-day activity heatmaps, provider-anchored 6-category composition bars, linked Token/Timing strips, system prompt diffs, manual compaction/pruning, and `/context` quick modal.

---

## Core Tools & Skills

### 4 Custom Tools (on top of Pi built-ins `read`, `write`, `edit`, `bash`)
- **`execute_python`**: Runs code in a persistent session Jupyter Kernel (`DataFrame`s and models stay in RAM); automatically captures both `plt.show()` (`display_data`) and `plt.savefig()` (disk diff) figures plus ANSI-stripped tracebacks.
- **`inspect_dataset`**: Safely profiles CSV/TSV/Excel/Parquet schema, shape, missing rates, basic stats, and head samples without blowing up context.
- **`update_plan`**: Writes private per-session `plan.md` & `plan.json` and streams live progress updates to the UI.
- **`register_artifact`**: Validates file existence & workspace bounds before registering figures, models, and reports in `artifacts.json`.

### 4 Domain `SKILL.md` Modules & Lightweight Memory
- **`eda`** ([SKILL.md](./backend/src/skills/eda/SKILL.md)): Mandatory `inspect_dataset` first, missingness/outlier/imbalance checks, standardized `figures/` naming & DPI.
- **`modeling`** ([SKILL.md](./backend/src/skills/modeling/SKILL.md)): Strict anti-leakage red lines (split before fitting, `ColumnTransformer + Pipeline`, `RANDOM_STATE=42`) + append-only cross-turn memory in `experiment_log.jsonl`.
- **`evaluation`** ([SKILL.md](./backend/src/skills/evaluation/SKILL.md)): Hold-out test metrics, confusion matrix / residual plots, permutation feature importance, and worst-error slice analysis.
- **`reporting`** ([SKILL.md](./backend/src/skills/reporting/SKILL.md)): Ground-truth 6-section Markdown report (`reports/analysis_report.md`) embedding registered figures.

---

## Quick Start

### Option 1: Send to Your AI Agent (Recommended)

Copy and paste this prompt directly to **Antigravity**, **Claude Code**, or **Codex**:

```text
Please install and set up DataLoom from https://github.com/Lappio/PiLab on my machine:
1. Clone the repo (or update it if it already exists), sync the Python runtime with `uv` (`runtime/`), install and build `backend/` and `frontend/`, and run the backend & runtime test suites to verify everything passes.
2. Preview any global CLI link (`npm install -g` / `dataloom`) or local configuration changes first and ask for my confirmation before modifying global PATH or config files.
3. Verify `dataloom --help` and confirm the backend `/api/health` endpoint responds cleanly.
```

### Option 2: Manual Install

**Prerequisites**: Python 3.11+ (`uv`), Node.js 20+ (`npm`).

```bash
# 1. Clone the repository
git clone https://github.com/Lappio/PiLab.git
cd PiLab

# 2. Set up Python scientific computing runtime (lazy-started automatically by backend)
uv --directory runtime sync

# 3. Install & build Node.js Pi Agent backend
npm --prefix backend install
npm --prefix backend run build

# 4. Install & build Next.js frontend
npm --prefix frontend install
npm --prefix frontend run build
```

#### Launch via Interactive TUI (`dataloom`)
```bash
# Optional: link `dataloom` globally
npm --prefix backend link

# Run inside ANY dataset folder (Python Kernel starts lazily on 1st tool call)
cd /path/to/your/dataset_folder
dataloom
```
Inside the TUI, run **`/login`** or **`/apikey`** to save your provider key (e.g., **OpenCode Go** or **DeepSeek**) directly into Pi's native `~/.pilab/agent/auth.json` & `settings.json` — immediately shared across TUI, Web, and CLI!

#### Launch via Web Workbench
```bash
dataloom web
```
On Windows, you can also run `.\dataloom.cmd web` from the repository root. The command starts the backend on port 3001 and serves the production build on port 3000. It builds missing outputs on first run. After updating source code, rerun the build commands above before restarting. Press Ctrl+C to stop both services.

Open `http://127.0.0.1:3000`, click the bottom-left **Settings** gear → **Providers** to configure **OpenCode Go** or **DeepSeek (API)**, then open a local folder or drop in a CSV file.

For a custom endpoint, enter the model's context window in tokens under **Settings → Providers**. Context Insights uses the selected model's window to calculate occupancy. It also corrects legacy 128K records for OpenCode Go's DeepSeek V4.1 Flash and V4 Pro using the model catalog.

#### Run Zero-Code Ablation Experiments (CLI)

Full is the default. Use `--no-skills` for Tools Only, `--no-tools` for Skills Only, or `--bare` for neither. For controlled comparisons, pass [a fixed manifest](./docs/01_architecture_overview.md#experiment) with `--experiment` and an empty output directory for each profile.

**Upgrading:** select saved sessions in the Web sidebar, or run `dataloom --session <id>` in the original workspace. A resumed session has its history and plan, but starts with fresh Python memory. Run archives live in `~/.pilab/metrics/<runId>/`.
```bash
# Group 2: Bare Pi ablation (disables all 4 custom tools & 4 skills)
npm --prefix backend run cli -- --dir evals/runs/group2_bare -d evals/data/train.csv --bare

# Group 3: Full DataLoom Agent (all tools, skills, plan.md & experiment_log.jsonl)
npm --prefix backend run cli -- --dir evals/runs/group3_full -d evals/data/train.csv
```

---

## Troubleshooting

- **Web UI shows `404 Route not found: GET /api/settings/providers`**: An older backend process is still listening on port `3001`. Stop that process, run `dataloom web`, and refresh the browser.
- **`No authenticated LLM provider configured`**: Open Web **Settings → Providers** or run `/login` / `/apikey` in `dataloom` TUI. Explicit overrides take precedence. Otherwise Pi restores the session model or selects an authenticated default.
- **Python packages missing in kernel**: Ensure `uv --directory runtime sync` succeeded so `runtime/.venv` contains `ipykernel`, `pandas`, `scikit-learn`, and `matplotlib`.

---

## Development, Testing & Project Structure

```bash
# Includes real Jupyter integration and local mock model tests
uv --directory runtime sync --locked
npm --prefix backend run build
npm --prefix backend test

# Python runtime unit tests (stateful kernel, dual chart capture, isolation, custom workspace_dir)
uv --directory runtime run --locked pytest -q
```

```text
DataLoom/
├── runtime/           # Python uv + FastAPI + StatefulKernelManager (MCP-ready)
├── backend/           # Node.js + TypeScript + Pi SDK (agent, 4 tools, 4 skills, TUI, CLI, SSE server)
├── frontend/          # Next.js 16 + shadcn/ui + Vercel AI Elements 3-column dual-theme UI
├── docs/              # Detailed architecture, Phase 1-4 design notes & presentation outline
├── assets/            # Hero banner & UI screenshots
└── workspace/         # Default temporary sessions root (ignored in git except .gitkeep)
```

Deep-dive technical documentation is available in [`docs/`](./docs/01_architecture_overview.md).

---

## Co-Creation & Credits

- **Co-Created with [Antigravity](https://github.com/antigravity-google-bot)** — architecture design, full-stack implementation, automated verification, and documentation.
- **[OpenAI Codex](https://github.com/openai/codex)** contributed the DataLoom rebrand, Context Insights fixes, production web launcher, and refreshed documentation.
- Built on top of [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent), [Vercel AI Elements](https://elements.ai-sdk.dev/), [shadcn/ui](https://ui.shadcn.com/), [FastAPI](https://fastapi.tiangolo.com/), and [Jupyter Client](https://jupyter-client.readthedocs.io/).

## License

Released under the [MIT License](./LICENSE).
