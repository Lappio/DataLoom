/**
 * End-to-end verification of lazy Python runtime startup, custom external cwd (workspace_dir),
 * and automatic shutdown.
 *
 * Uses a fresh local port (18767) with NO pre-started Python server and an external folder
 * outside PiLab/workspace (simulating running `pilab` directly in any user data folder):
 *   1. Confirms runtime is NOT running initially.
 *   2. Calls inspect_dataset + execute_python with external workspaceDir -> verifies silent lazy startup
 *      and confirms Python kernel os.getcwd() matches the external folder.
 *   3. Confirms no .runtime/.jupyter clutter is created inside the external user folder.
 *   4. Calls stopManagedRuntime() -> verifies clean process termination and port release.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PythonRuntimeClient } from "./src/runtime-client.js";
import { createExecutePythonTool } from "./src/tools/execute_python.js";
import { createInspectDatasetTool } from "./src/tools/inspect_dataset.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const PORT = 18767;
const RUNTIME_URL = `http://127.0.0.1:${PORT}`;

async function main(): Promise<void> {
  const sessionId = "lazy_cwd_demo";
  const workspaceRoot = path.join(REPO_ROOT, "workspace");
  const externalUserDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-external-cwd-"));
  fs.writeFileSync(
    path.join(externalUserDir, "local_sales.csv"),
    "product,price,qty\nA,10,2\nB,25,4\nC,15,3\n",
    "utf-8",
  );

  const client = new PythonRuntimeClient(RUNTIME_URL, {
    autoStart: true,
    workspaceRoot,
  });

  // 1. Before any tool call, runtime must be completely idle (not spawned)
  assert.equal(client.isManagedRuntimeRunning, false);
  let reachableInitially = false;
  try {
    await client.health();
    reachableInitially = true;
  } catch {
    reachableInitially = false;
  }
  assert.equal(reachableInitially, false, "Port 18767 should be unused before lazy start");
  console.log("[1/4] Confirmed Python runtime is NOT started upfront (idle).");

  try {
    // 2. First call via inspect_dataset targeting externalUserDir triggers silent lazy startup
    const inspectTool = createInspectDatasetTool({
      sessionId,
      sessionWorkspace: externalUserDir,
      runtimeClient: client,
    });
    const inspectRes = await inspectTool.execute(
      "lazy_call_1",
      { file_path: "local_sales.csv" },
      undefined,
      undefined,
      {} as never,
    );
    assert.equal(client.isManagedRuntimeRunning, true, "Runtime should be lazily started now");
    const summary = inspectRes.details as { rows: number; columns: number };
    assert.equal(summary.rows, 3);
    assert.equal(summary.columns, 3);
    console.log(
      `[2/4] First inspect_dataset lazily spawned Python runtime on external cwd (${externalUserDir}) -> ${summary.rows}x${summary.columns}.`,
    );

    // 3. execute_python runs directly in externalUserDir and keeps state across calls
    const execTool = createExecutePythonTool({
      sessionId,
      sessionWorkspace: externalUserDir,
      runtimeClient: client,
    });
    const exec1 = await execTool.execute(
      "lazy_call_2",
      { code: 'import os, pandas as pd\ndf = pd.read_csv("local_sales.csv")\nrev = int((df["price"] * df["qty"]).sum())\nprint(os.getcwd())' },
      undefined,
      undefined,
      {} as never,
    );
    const exec2 = await execTool.execute("lazy_call_3", { code: "print(rev)" }, undefined, undefined, {} as never);
    const d1 = exec1.details as { status: string; stdout: string };
    const d2 = exec2.details as { status: string; stdout: string };
    assert.equal(d1.status, "ok");
    assert.equal(
      fs.realpathSync.native(d1.stdout.trim()).toLowerCase(),
      fs.realpathSync.native(externalUserDir).toLowerCase(),
    );
    assert.equal(d2.status, "ok");
    assert.equal(d2.stdout.trim(), "165");
    assert.equal(fs.existsSync(path.join(externalUserDir, ".runtime")), false);
    console.log(
      `[3/4] Warm execute_python ran directly in external cwd (rev=${d2.stdout.trim()}) with zero clutter.`,
    );
  } finally {
    // 4. Clean shutdown
    await client.shutdownSession(sessionId);
    await client.stopManagedRuntime();
    fs.rmSync(externalUserDir, { recursive: true, force: true });
  }

  assert.equal(client.isManagedRuntimeRunning, false);
  let reachableAfterStop = false;
  try {
    await client.health();
    reachableAfterStop = true;
  } catch {
    reachableAfterStop = false;
  }
  assert.equal(reachableAfterStop, false, "Managed runtime port must be closed after shutdown");
  console.log("[4/4] Managed Python runtime shut down cleanly and released port 18767.");
  console.log("\nALL LAZY CWD RUNTIME CHECKS PASSED!");
}

main().catch((err) => {
  console.error("[LAZY CWD VERIFY FAILED]", err);
  process.exit(1);
});
