/**
 * Cross-language integration verification for Phase 2 (Node.js Pi Tools <-> Python FastAPI Kernel).
 *
 * Automatically starts the Phase 1 Python runtime on a dedicated local port, creates a sample CSV,
 * and exercises all 4 custom tools end-to-end:
 *   1. update_plan -> plan.md & plan.json
 *   2. inspect_dataset -> schema, missingness, head rows
 *   3. execute_python -> EDA plot + leak-free sklearn Pipeline + experiment_log.jsonl
 *   4. register_artifact -> artifacts.json & final report
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PythonRuntimeClient } from "./src/runtime-client.js";
import { createExecutePythonTool } from "./src/tools/execute_python.js";
import { createInspectDatasetTool } from "./src/tools/inspect_dataset.js";
import { createRegisterArtifactTool, loadArtifacts } from "./src/tools/register_artifact.js";
import { createUpdatePlanTool } from "./src/tools/update_plan.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const RUNTIME_DIR = path.join(REPO_ROOT, "runtime");
const PYTHON_EXE = path.join(RUNTIME_DIR, ".venv", "Scripts", "python.exe");
const PORT = 18766;
const RUNTIME_URL = `http://127.0.0.1:${PORT}`;

async function waitForHealth(client: PythonRuntimeClient, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const h = await client.health();
      if (h.status === "ok") return;
    } catch {
      // Wait for uvicorn startup
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Timed out waiting for Phase 1 Python Runtime to start.");
}

async function main(): Promise<void> {
  const sessionId = "phase2_e2e_demo";
  const sessionWorkspace = path.join(REPO_ROOT, "workspace", sessionId);
  fs.mkdirSync(path.join(sessionWorkspace, "figures"), { recursive: true });
  fs.mkdirSync(path.join(sessionWorkspace, "models"), { recursive: true });
  fs.mkdirSync(path.join(sessionWorkspace, "reports"), { recursive: true });

  // Generate a small synthetic binary classification CSV
  const csvRows = [
    "customer_id,tenure_months,monthly_spend,support_tickets,plan_type,churn",
    "C001,2,85.5,4,Basic,1",
    "C002,36,45.0,0,Standard,0",
    "C003,1,92.0,5,Basic,1",
    "C004,24,50.0,1,Pro,0",
    "C005,4,,3,Basic,1",
    "C006,48,40.0,0,Pro,0",
    "C007,3,88.0,4,Basic,1",
    "C008,30,52.5,1,Standard,0",
    "C009,6,79.0,3,Basic,1",
    "C010,40,48.0,0,Pro,0",
    "C011,2,95.0,5,Basic,1",
    "C012,18,55.0,1,Standard,0",
  ];
  fs.writeFileSync(path.join(sessionWorkspace, "churn_sample.csv"), csvRows.join("\n"), "utf-8");

  const proc = spawn(
    PYTHON_EXE,
    ["-m", "uvicorn", "api_server:app", "--host", "127.0.0.1", "--port", String(PORT)],
    { cwd: RUNTIME_DIR, stdio: "pipe" },
  );

  const client = new PythonRuntimeClient(RUNTIME_URL);
  try {
    await waitForHealth(client);
    console.log(`[1/5] Connected to Python Runtime at ${RUNTIME_URL}`);

    const updatePlanTool = createUpdatePlanTool({ sessionWorkspace });
    const inspectTool = createInspectDatasetTool({ sessionId, sessionWorkspace, runtimeClient: client });
    const execTool = createExecutePythonTool({ sessionId, runtimeClient: client });
    const registerTool = createRegisterArtifactTool({ sessionWorkspace });

    // Step 1: update_plan
    await updatePlanTool.execute(
      "call_plan_1",
      {
        goal: "Analyze customer churn and train a baseline classifier",
        steps: [
          { id: "eda", title: "Inspect dataset & plot target distribution", status: "in_progress" },
          { id: "modeling", title: "Train leak-free Pipeline & log experiment", status: "pending" },
          { id: "reporting", title: "Generate final Markdown report", status: "pending" },
        ],
      },
      undefined,
      undefined,
      {} as never,
    );
    console.log("[2/5] update_plan OK -> wrote plan.md & plan.json");

    // Step 2: inspect_dataset
    const inspectRes = await inspectTool.execute(
      "call_inspect",
      { file_path: "churn_sample.csv", sample_rows: 3 },
      undefined,
      undefined,
      {} as never,
    );
    const summary = inspectRes.details as { rows: number; columns: number };
    console.log(`[3/5] inspect_dataset OK -> ${summary.rows} rows x ${summary.columns} cols`);

    // Step 3: execute_python (EDA chart + leak-free Pipeline + experiment_log.jsonl)
    const pyCode = `
import json, joblib
import pandas as pd
import matplotlib.pyplot as plt
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

df = pd.read_csv("churn_sample.csv")
plt.figure(figsize=(4, 3))
df["churn"].value_counts().plot(kind="bar", color=["#4C72B0", "#DD8452"])
plt.title("Churn Class Distribution")
plt.xlabel("Churn")
plt.ylabel("Count")
plt.savefig("figures/01_churn_dist.png", dpi=120, bbox_inches="tight")
plt.close()

X = df.drop(columns=["customer_id", "churn"])
y = df["churn"]
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.33, random_state=42, stratify=y)

num_cols = ["tenure_months", "monthly_spend", "support_tickets"]
cat_cols = ["plan_type"]
pre = ColumnTransformer([
    ("num", Pipeline([("imp", SimpleImputer(strategy="median")), ("sc", StandardScaler())]), num_cols),
    ("cat", Pipeline([("imp", SimpleImputer(strategy="most_frequent")), ("ohe", OneHotEncoder(handle_unknown="ignore"))]), cat_cols),
])
pipe = Pipeline([("pre", pre), ("clf", LogisticRegression(random_state=42))])
pipe.fit(X_train, y_train)
preds = pipe.predict(X_test)
acc = round(float(accuracy_score(y_test, preds)), 4)
f1 = round(float(f1_score(y_test, preds)), 4)

joblib.dump(pipe, "models/baseline_lr.joblib")
with open("experiment_log.jsonl", "a", encoding="utf-8") as f:
    f.write(json.dumps({"exp_id": "exp_001", "model": "LogisticRegression", "test_acc": acc, "test_f1": f1}) + "\\n")
print(f"Baseline Pipeline OK: acc={acc}, f1={f1}")
`;
    const execRes = await execTool.execute("call_py", { code: pyCode }, undefined, undefined, {} as never);
    const execDetails = execRes.details as { status: string; stdout: string; images: unknown[] };
    if (execDetails.status !== "ok") {
      throw new Error(`execute_python failed: ${execRes.content[0].type === "text" ? execRes.content[0].text : ""}`);
    }
    console.log(`[4/5] execute_python OK -> ${execDetails.stdout.trim()} (captured ${execDetails.images.length} figure)`);

    // Step 4: register_artifact + final report
    await registerTool.execute(
      "call_art_1",
      {
        path: "figures/01_churn_dist.png",
        kind: "figure",
        title: "Churn Class Distribution",
        description: "Balanced 6 vs 6 synthetic churn dataset.",
      },
      undefined,
      undefined,
      {} as never,
    );
    await registerTool.execute(
      "call_art_2",
      {
        path: "models/baseline_lr.joblib",
        kind: "model",
        title: "Baseline Logistic Regression Pipeline",
        description: "Leak-free ColumnTransformer + LogisticRegression serialized with joblib.",
      },
      undefined,
      undefined,
      {} as never,
    );
    fs.writeFileSync(
      path.join(sessionWorkspace, "reports", "analysis_report.md"),
      `# Churn Analysis Report\n\n![Churn Distribution](../figures/01_churn_dist.png)\n\n- ${execDetails.stdout.trim()}\n`,
      "utf-8",
    );
    await registerTool.execute(
      "call_art_3",
      {
        path: "reports/analysis_report.md",
        kind: "report",
        title: "Final Churn Analysis Report",
        description: "End-to-end Phase 2 integration test report.",
      },
      undefined,
      undefined,
      {} as never,
    );

    const artifacts = loadArtifacts(sessionWorkspace);
    console.log(`[5/5] register_artifact OK -> ${artifacts.length} artifacts persisted in artifacts.json`);
    console.log("\nALL PHASE 2 CROSS-LANGUAGE TOOL CHECKS PASSED!");
  } finally {
    try {
      await client.shutdownSession(sessionId);
    } catch {
      // ignore cleanup error
    }
    proc.kill();
  }
}

main().catch((err) => {
  console.error("[VERIFY FAILED]", err);
  process.exit(1);
});
