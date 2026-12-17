import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  createDataScienceInteractiveRuntime,
  createDataScienceSession,
  createNativeModelRuntime,
  discoverSkills,
  resolveModelAndRuntime,
} from "../src/agent.js";
import { parseCliArgs } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { SessionMetricsTracker } from "../src/metrics.js";
import { PythonRuntimeClient } from "../src/runtime-client.js";
import { buildCustomTools } from "../src/tools/index.js";
import { createRegisterArtifactTool, loadArtifacts } from "../src/tools/register_artifact.js";
import { createUpdatePlanTool } from "../src/tools/update_plan.js";
import { saveProviderCredentialNative } from "../src/tui-auth-extension.js";
import { parseTuiArgs } from "../src/tui.js";

test("discoverSkills loads all 4 domain SKILL.md files and respects ablation switches", () => {
  const fullCfg = loadConfig({ enableSkills: true, enabledSkills: [] });
  const fullSkills = discoverSkills(fullCfg);
  const names = fullSkills.map((s) => s.name).sort();
  assert.deepEqual(names, ["eda", "evaluation", "modeling", "reporting"]);

  const filteredCfg = loadConfig({ enableSkills: true, enabledSkills: ["eda", "modeling"] });
  assert.deepEqual(
    discoverSkills(filteredCfg)
      .map((s) => s.name)
      .sort(),
    ["eda", "modeling"],
  );

  const bareCfg = loadConfig({ enableSkills: false });
  assert.deepEqual(discoverSkills(bareCfg), []);
});

test("buildCustomTools returns 4 tools in full mode and 0 tools in bare ablation mode", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-tools-"));
  const client = new PythonRuntimeClient("http://127.0.0.1:8000");

  try {
    const fullTools = buildCustomTools({
      sessionId: "test_full",
      sessionWorkspace: tmpDir,
      runtimeClient: client,
      enableCustomTools: true,
    });
    assert.deepEqual(
      fullTools.map((t) => t.name),
      ["execute_python", "inspect_dataset", "update_plan", "register_artifact"],
    );

    const bareTools = buildCustomTools({
      sessionId: "test_bare",
      sessionWorkspace: tmpDir,
      runtimeClient: client,
      enableCustomTools: false,
    });
    assert.equal(bareTools.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("update_plan writes plan.md and plan.json and fires callback", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-plan-"));
  let callbackCount = 0;

  try {
    const tool = createUpdatePlanTool({
      sessionWorkspace: tmpDir,
      onPlanUpdate: () => {
        callbackCount += 1;
      },
    });

    const result = await tool.execute(
      "call_1",
      {
        goal: "Predict customer churn",
        steps: [
          { id: "eda", title: "Inspect dataset & distributions", status: "completed", note: "No nulls" },
          { id: "modeling", title: "Train baseline and RF models", status: "in_progress" },
          { id: "reporting", title: "Write Markdown report", status: "pending" },
        ],
      },
      undefined,
      undefined,
      {} as never,
    );

    assert.equal(callbackCount, 1);
    assert.equal(fs.existsSync(path.join(tmpDir, "plan.md")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "plan.json")), true);

    const md = fs.readFileSync(path.join(tmpDir, "plan.md"), "utf-8");
    assert.match(md, /1\/3 \(33%\)/);
    assert.match(md, /- \[x\] \*\*eda\*\*/);
    assert.match(md, /- \[-\] \*\*modeling\*\*/);
    assert.equal((result.details as { progress_pct: number }).progress_pct, 33);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("register_artifact validates existence, blocks traversal, and persists artifacts.json", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-art-"));
  fs.mkdirSync(path.join(tmpDir, "figures"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "figures", "01_target.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  try {
    const tool = createRegisterArtifactTool({ sessionWorkspace: tmpDir });

    // Non-existent file must fail
    await assert.rejects(
      tool.execute(
        "c1",
        {
          path: "figures/ghost.png",
          kind: "figure",
          title: "Ghost",
          description: "Does not exist",
        },
        undefined,
        undefined,
        {} as never,
      ),
      /does not exist/i,
    );

    // Path traversal must fail
    await assert.rejects(
      tool.execute(
        "c2",
        {
          path: "../outside.txt",
          kind: "other",
          title: "Escape",
          description: "Traversal attempt",
        },
        undefined,
        undefined,
        {} as never,
      ),
      /escapes session workspace/i,
    );

    // Valid artifact succeeds and persists
    await tool.execute(
      "c3",
      {
        path: "figures/01_target.png",
        kind: "figure",
        title: "Target Distribution",
        description: "Class ratio is 70/30.",
        metrics: { positive_rate: 0.3 },
      },
      undefined,
      undefined,
      {} as never,
    );

    const artifacts = loadArtifacts(tmpDir);
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].id, "art_001");
    assert.equal(artifacts[0].path, "figures/01_target.png");
    assert.equal(artifacts[0].size_bytes, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("createDataScienceSession cleanly switches between Full mode and Bare ablation mode", async () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-agent-ws-"));
  try {
    const fullHandle = await createDataScienceSession({
      sessionId: "sess_full_test",
      inMemorySession: true,
      configOverrides: {
        pilabHomeDir: path.join(tmpWorkspace, "home"),
        workspaceRoot: tmpWorkspace,
        provider: "mock-provider",
        model: "mock-model",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "test-key",
        enableCustomTools: true,
        enableSkills: true,
      },
    });
    assert.equal(fullHandle.activeTools.length, 8);
    assert.ok(fullHandle.activeTools.includes("execute_python"));
    assert.ok(fullHandle.activeTools.includes("inspect_dataset"));
    assert.ok(fullHandle.activeTools.includes("update_plan"));
    assert.ok(fullHandle.activeTools.includes("register_artifact"));
    assert.deepEqual(fullHandle.activeSkills.slice().sort(), ["eda", "evaluation", "modeling", "reporting"]);
    await fullHandle.dispose();

    const bareHandle = await createDataScienceSession({
      sessionId: "sess_bare_test",
      inMemorySession: true,
      configOverrides: {
        pilabHomeDir: path.join(tmpWorkspace, "home"),
        workspaceRoot: tmpWorkspace,
        provider: "mock-provider",
        model: "mock-model",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "test-key",
        enableCustomTools: false,
        enableSkills: false,
      },
    });
    assert.deepEqual(bareHandle.activeTools, ["read", "write", "edit", "bash"]);
    assert.deepEqual(bareHandle.activeSkills, []);
    await bareHandle.dispose();
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  }
});

test("SessionMetricsTracker computes code success rate and self-corrections accurately", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-metrics-"));
  try {
    const tracker = new SessionMetricsTracker({
      sessionId: "sess_m1",
      sessionWorkspace: tmpDir,
      enableCustomTools: true,
      enableSkills: true,
      activeTools: ["read", "write", "edit", "bash", "execute_python"],
      activeSkills: ["eda"],
    });

    // 1st execute_python fails
    tracker.handleEvent({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "execute_python",
      args: { code: "print(undefined_var)" },
    } as never);
    tracker.handleEvent({
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "execute_python",
      isError: false,
      result: {
        content: [{ type: "text", text: "NameError" }],
        details: { status: "error" },
      },
    } as never);

    // 2nd execute_python succeeds -> counts as 1 self-correction
    tracker.handleEvent({
      type: "tool_execution_start",
      toolCallId: "t2",
      toolName: "execute_python",
      args: { code: "x = 1; print(x)" },
    } as never);
    tracker.handleEvent({
      type: "tool_execution_end",
      toolCallId: "t2",
      toolName: "execute_python",
      isError: false,
      result: {
        content: [{ type: "text", text: "1" }],
        details: { status: "ok" },
      },
    } as never);

    const saved = tracker.save(undefined, true);
    assert.equal(saved.totalToolCalls, 2);
    assert.equal(saved.codeExecutions.total, 2);
    assert.equal(saved.codeExecutions.succeeded, 1);
    assert.equal(saved.codeExecutions.failed, 1);
    assert.equal(saved.codeExecutions.successRate, 0.5);
    assert.equal(saved.codeExecutions.firstTrySuccessRate, 0);
    assert.equal(saved.codeExecutions.selfCorrectionCount, 1);
    assert.equal(fs.existsSync(path.join(tmpDir, "run_metrics.json")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "trajectory.jsonl")), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("createDataScienceInteractiveRuntime stays lazy (no Python spawn on init) and persists run_metrics.json", async () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-tui-ws-"));
  try {
    const handle = await createDataScienceInteractiveRuntime({
      sessionId: "tui_unit_test",
      configOverrides: {
        pilabHomeDir: path.join(tmpWorkspace, "home"),
        workspaceRoot: tmpWorkspace,
        runtimeUrl: "http://127.0.0.1:18799",
        provider: "mock-provider",
        model: "mock-model",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "test-key",
        enableCustomTools: true,
        enableSkills: true,
      },
    });

    // Python runtime must NOT be started before first execute_python / inspect_dataset call
    assert.equal(handle.runtimeClient.isManagedRuntimeRunning, false);
    assert.equal(handle.activeTools.length, 8);
    assert.equal(handle.activeSkills.length, 4);
    assert.equal(fs.existsSync(path.join(handle.sessionWorkspace, "run_metrics.json")), true);

    const finalMetrics = await handle.cleanup();
    assert.equal(finalMetrics.sessionId, "tui_unit_test");
    assert.equal(finalMetrics.mode, "full");
    assert.ok(finalMetrics.finishedAt);
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  }
});

test("parseTuiArgs parses dataset, goal, cwd, isolated, bare mode, and positional prompts", () => {
  const parsed = parseTuiArgs([
    "-w",
    "D:/data_folder",
    "--isolated",
    "-d",
    "data/churn.csv",
    "--bare",
    "-s",
    "exp_group2",
    "Analyze",
    "churn",
  ]);
  assert.equal(parsed.cwd, "D:/data_folder");
  assert.equal(parsed.isolated, true);
  assert.equal(parsed.dataset, "data/churn.csv");
  assert.equal(parsed.bare, true);
  assert.equal(parsed.sessionId, "exp_group2");
  assert.equal(parsed.goal, "Analyze churn");
});

test("createDataScienceInteractiveRuntime supports direct custom cwd without cluttering user folder", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-cwd-root-"));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-home-"));
  const userProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-user-dir-"));
  try {
    const handle = await createDataScienceInteractiveRuntime({
      sessionId: "tui_cwd_test",
      workspaceDir: userProjectDir,
      configOverrides: {
        workspaceRoot: tmpRoot,
        pilabHomeDir: tmpHome,
        runtimeUrl: "http://127.0.0.1:18799",
        provider: "mock-provider",
        model: "mock-model",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "test-key",
      },
    });

    assert.equal(handle.sessionWorkspace, path.resolve(userProjectDir));
    // User folder must stay clean (no pre-created empty figures/models/reports or run_metrics.json)
    assert.equal(fs.existsSync(path.join(userProjectDir, "figures")), false);
    assert.equal(fs.existsSync(path.join(userProjectDir, "run_metrics.json")), false);
    // Global agent state and TUI metrics live under ~/.pilab (tmpHome)
    assert.equal(handle.agentDir, path.join(path.resolve(tmpHome), "agent"));
    assert.equal(handle.metricsDir, path.join(path.resolve(tmpHome), "metrics", "tui_cwd_test"));
    assert.equal(fs.existsSync(path.join(handle.metricsDir, "run_metrics.json")), true);

    await handle.cleanup();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(userProjectDir, { recursive: true, force: true });
  }
});

test("zero-config TUI runtime registers /apikey, resolves 4-level model chain, and persists natively to auth/settings/models.json", async () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-zerocfg-ws-"));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-zerocfg-home-"));
  const savedEnvKeys = [
    "PILAB_PROVIDER",
    "PILAB_MODEL",
    "PILAB_API_KEY",
    "PILAB_BASE_URL",
    "DEEPSEEK_API_KEY",
    "OPENCODE_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
  ];
  const backup: Record<string, string | undefined> = {};
  for (const k of savedEnvKeys) {
    backup[k] = process.env[k];
    delete process.env[k];
  }

  try {
    // Level 4: No credentials anywhere -> model must be undefined (never a fake hardcoded default)
    const handle = await createDataScienceInteractiveRuntime({
      sessionId: "tui_zero_cfg",
      configOverrides: {
        workspaceRoot: tmpWorkspace,
        pilabHomeDir: tmpHome,
        runtimeUrl: "http://127.0.0.1:18799",
        provider: undefined,
        model: undefined,
        apiKey: undefined,
        baseUrl: undefined,
      },
    });

    assert.equal(handle.hasConfiguredAuth, false);
    assert.equal(handle.resolvedModel, null);
    assert.equal(handle.resolutionSource, "none");
    const exts = handle.runtime.services.resourceLoader.getExtensions().extensions;
    assert.equal(
      exts.some((ext) => ext.commands.has("apikey")),
      true,
      "/apikey slash command must be registered in TUI",
    );
    await handle.cleanup();

    const agentDir = path.join(tmpHome, "agent");
    const settingsManager = SettingsManager.create(tmpWorkspace, agentDir);

    // Level 3: Login opencode-go into auth.json (no settings.json default yet) -> auto-discovered via getAvailable()
    const rt1 = await createNativeModelRuntime(agentDir);
    await rt1.login("opencode-go", "api_key", { prompt: async () => "dummy-opencode-test-key" });
    assert.equal(fs.existsSync(path.join(agentDir, "auth.json")), true);

    const cfgNone = loadConfig({
      workspaceRoot: tmpWorkspace,
      pilabHomeDir: tmpHome,
      provider: undefined,
      model: undefined,
      apiKey: undefined,
      baseUrl: undefined,
    });
    const resLevel3 = await resolveModelAndRuntime(cfgNone, agentDir, settingsManager);
    assert.equal(resLevel3.hasConfiguredAuth, true);
    assert.equal(resLevel3.resolutionSource, "available");
    assert.equal(resLevel3.model?.provider, "opencode-go");

    // Level 2: Save deepseek via Pi native helper -> persists auth.json + settings.json default
    const savedDeepseek = await saveProviderCredentialNative(
      resLevel3.modelRuntime,
      settingsManager,
      agentDir,
      {
        providerId: "deepseek",
        apiKey: "dummy-deepseek-test-key",
        setAsDefault: true,
      },
    );
    assert.equal(savedDeepseek.provider, "deepseek");
    assert.equal(fs.existsSync(path.join(agentDir, "settings.json")), true);

    const freshSettings = SettingsManager.create(tmpWorkspace, agentDir);
    const resLevel2 = await resolveModelAndRuntime(cfgNone, agentDir, freshSettings);
    assert.equal(resLevel2.hasConfiguredAuth, true);
    assert.equal(resLevel2.resolutionSource, "settings");
    assert.equal(resLevel2.model?.provider, "deepseek");
    assert.equal(resLevel2.model?.id, savedDeepseek.id);

    // Level 1: Explicit override wins over settings.json
    const cfgExplicit = loadConfig({
      workspaceRoot: tmpWorkspace,
      pilabHomeDir: tmpHome,
      provider: "opencode-go",
      model: undefined,
      apiKey: undefined,
      baseUrl: undefined,
    });
    const resLevel1 = await resolveModelAndRuntime(cfgExplicit, agentDir, freshSettings);
    assert.equal(resLevel1.hasConfiguredAuth, true);
    assert.equal(resLevel1.resolutionSource, "explicit");
    assert.equal(resLevel1.model?.provider, "opencode-go");

    // Custom OpenAI-compatible provider writes natively to models.json
    const customModel = await saveProviderCredentialNative(
      resLevel1.modelRuntime,
      freshSettings,
      agentDir,
      {
        providerId: "custom-openai",
        baseUrl: "https://api.example.com/v1",
        modelId: "demo-custom-v1",
        apiKey: "dummy-custom-test-key",
        setAsDefault: false,
      },
    );
    assert.equal(customModel.id, "demo-custom-v1");
    assert.equal(fs.existsSync(path.join(agentDir, "models.json")), true);
  } finally {
    for (const k of savedEnvKeys) {
      if (backup[k] !== undefined) process.env[k] = backup[k];
      else delete process.env[k];
    }
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("createDataScienceSession decouples sessionId from workspaceDir (for CLI --dir and Web local folder)", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-decouple-root-"));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-decouple-home-"));
  const evalRunDir = path.join(tmpRoot, "evals", "runs", "group2_bare");

  try {
    const cliOpts = parseCliArgs(["--dir", "evals/runs/group2_bare", "-d", "train.csv", "--bare"]);
    assert.equal(cliOpts.dir, "evals/runs/group2_bare");
    assert.equal(cliOpts.dataset, "train.csv");
    assert.equal(cliOpts.bare, true);

    const handle = await createDataScienceSession({
      sessionId: "ablation_g2",
      workspaceDir: evalRunDir,
      inMemorySession: true,
      configOverrides: {
        workspaceRoot: tmpRoot,
        pilabHomeDir: tmpHome,
        provider: "mock-provider",
        model: "mock-model",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "test-key",
        enableCustomTools: false,
        enableSkills: false,
      },
    });

    assert.equal(handle.sessionWorkspace, path.resolve(evalRunDir));
    assert.equal(handle.metricsDir, path.resolve(evalRunDir));
    assert.deepEqual(handle.activeTools, ["read", "write", "edit", "bash"]);
    assert.deepEqual(handle.activeSkills, []);
    await handle.dispose();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("compiled dist/config.js resolves backend/src/skills and loads all 4 skills", async () => {
  const distConfigPath = path.resolve(process.cwd(), "dist", "config.js");
  const distAgentPath = path.resolve(process.cwd(), "dist", "agent.js");
  if (!fs.existsSync(distConfigPath) || !fs.existsSync(distAgentPath)) {
    return;
  }
  const { pathToFileURL } = await import("node:url");
  const distConfigMod = await import(pathToFileURL(distConfigPath).href);
  const distAgentMod = await import(pathToFileURL(distAgentPath).href);
  const cfg = distConfigMod.loadConfig({ enableSkills: true, enabledSkills: [] });
  const skills = distAgentMod.discoverSkills(cfg) as Array<{ name: string }>;
  assert.deepEqual(
    skills.map((s) => s.name).sort(),
    ["eda", "evaluation", "modeling", "reporting"],
  );
});
