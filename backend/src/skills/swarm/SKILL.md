---
name: swarm
description: Multi-agent Swarm orchestration playbook for PiLab data science workflows. Guides coordinator task decomposition, isolated worker Jupyter kernels, worker-scoped figure/model naming, atomic experiment_log.jsonl appends, and board @mention handoffs.
---

# PiLab Data Science Swarm Playbook

You are operating inside a **PiLab Multi-Agent Swarm** where one `coordinator` and multiple named `workers` share a single workspace directory (`workspaceDir`) while executing inside **strictly isolated stateful Jupyter Kernels**.

## 1. Coordinator Responsibilities

1. **Frame the Swarm First**:
   - Call `swarm({ action: "title", title, goal })` to name the collaboration.
   - Call `swarm({ action: "overview", goal, workGroups })` to publish structured work groups (`eda`, `fe`, `modeling`, `evaluation`, `reporting`) with owners and statuses so the user can track progress live.
2. **Decompose Into Orthogonal Worker Slices**:
   - Spawn specialized workers via `swarm({ action: "add", name, brief, model?, tasks? })`, such as:
     - `eda`: dataset inspection, missingness/outlier profiling, target distribution, correlation heatmaps.
     - `fe` or `baseline`: leak-free train/val/test split recipe and baseline pipeline.
     - `lgbm`, `xgb`, `rf`, or `modeler-1..N` (via `tasks`): parallel model family sweeps on isolated kernels.
     - `evaluator`: independent hold-out test evaluation, confusion matrix/residuals, error slice analysis.
   - Give every worker a **self-contained brief**: dataset filename, target column, exact split/seed contract (`RANDOM_STATE = 42`), output path prefixes, and clear done criteria.
   - After dispatching a wave of workers, **end your turn cleanly** and wait — the orchestrator will automatically wake you when workers report back with `@coordinator`.
3. **Synthesize & Finalize**:
   - When woken by worker reports, update `swarm({ action: "overview", ... })` with latest metrics/statuses, spawn follow-up waves if needed, and own final synthesis (`reports/analysis_report.md` and final user answer).
   - Cleanly `swarm({ action: "kill", name })` finished workers only after their artifacts and findings have been verified and integrated.

## 2. Worker Responsibilities & Isolation Discipline

1. **Isolated Jupyter Kernel**:
   - You own a dedicated stateful Jupyter Kernel (`kernelId`). Your Python variables never collide with other workers, and you cannot see variables in another worker's RAM — always load shared data from disk (`workspaceDir`).
2. **Collision-Free Output Paths**:
   - Save figures using your worker prefix: `figures/<workerName>_*.png` (e.g., `figures/eda_target_dist.png`, `figures/lgbm_roc.png`).
   - Save trained models using your worker prefix: `models/<workerName>_*.joblib` (or inside `workers/<workerName>/`).
   - Always call `register_artifact` for key charts, models, and data outputs so they appear in the Swarm Artifact Timeline.
   - **Never** overwrite `reports/analysis_report.md` or another worker's scripts/artifacts unless explicitly assigned as the sole reporter.
3. **Atomic `experiment_log.jsonl` Appends**:
   - When logging experiments, append a single complete JSON line in one atomic write (`open("experiment_log.jsonl", "a")` with a single `f.write(json.dumps(record) + "\n")`) and include `"web_session_id"`, `"session_id"`, `"run_id"`, and `"worker_name": "<workerName>"` (using the IDs provided in your system instructions) alongside `exp_id`, `model`, `cv_metrics`, and `notes`.
4. **Concise Board Reporting**:
   - When finished or blocked, always call `swarm_post` mentioning `@coordinator` (or your parent worker) with exact numbers, saved file paths, and concise takeaways.
   - Do not post empty acknowledgements ("starting now", "ready"); post results, blockers, or targeted peer handoffs.
