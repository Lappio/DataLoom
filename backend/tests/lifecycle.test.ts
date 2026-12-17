import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  createDataScienceInteractiveRuntime,
  createDataScienceSession,
  type DataScienceAgentHandle,
} from "../src/agent.js";
import { loadConfig } from "../src/config.js";
import { PiLabApplication } from "../src/core/application.js";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-lifecycle-"));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    try {
      for (const close of cleanup) await close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  return {
    cleanup,
    workspaceDir: path.join(root, "shared"),
    configOverrides: {
      pilabHomeDir: path.join(root, "home"),
      workspaceRoot: path.join(root, "workspace"),
      provider: "local",
      model: "mock",
      baseUrl: "http://127.0.0.1:9999/v1",
      runtimeUrl: "http://127.0.0.1:0",
    },
  };
}

async function tool(handle: DataScienceAgentHandle, name: string, args: object, signal?: AbortSignal) {
  const def = handle.session.getToolDefinition(name);
  assert.ok(def);
  return def.execute("test", args, signal, undefined, {} as never);
}

test("four capability profiles survive SDK reload without duplicate tools", async (t) => {
  const opts = fixture(t);
  for (const enableCustomTools of [false, true])
    for (const enableSkills of [false, true]) {
      const handle = await createDataScienceSession({
        ...opts,
        sessionId: "test_" + enableCustomTools + enableSkills,
        configOverrides: { ...opts.configOverrides, enableCustomTools, enableSkills },
      });
      try {
        const before = handle.activeTools;
        await handle.session.reload();
        assert.deepEqual(handle.activeTools, before);
        assert.equal(before.length, enableCustomTools ? 8 : 4);
        assert.equal(handle.activeSkills.length, enableSkills ? 4 : 0);
        assert.equal(handle.session.systemPrompt.includes("inspect_dataset"), enableCustomTools);
        assert.equal(handle.runtimeClient.isManagedRuntimeRunning, false);
      } finally {
        await handle.dispose();
      }
    }
});

test("native TUI new / resume / tree / fork rebuild session-scoped tools and plans", async (t) => {
  const opts = fixture(t);
  const h = await createDataScienceInteractiveRuntime({ ...opts, sessionId: "initial" });
  opts.cleanup.push(() => h.dispose());
  await h.session.bindExtensions({});
  h.runtime.setRebindSession((session) => session.bindExtensions({}));
  const first = h.kernelId;
  const plan = h.planDir;
  const original = h.session.sessionFile!;
  const user = h.session.sessionManager.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
  await tool(h, "update_plan", { goal: "A", steps: [{ id: "x", title: "read", status: "pending" }] });
  await h.runtime.newSession();
  assert.notEqual(h.sessionId, "initial");
  assert.notEqual(h.kernelId, first);
  assert.notEqual(h.planDir, plan);
  await h.runtime.switchSession(original);
  assert.equal(h.sessionId, "initial");
  assert.notEqual(h.kernelId, first);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.planDir, "plan.json"), "utf8")).goal, "A");
  const resumed = h.kernelId;
  h.session.sessionManager.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
  await h.session.navigateTree(user);
  assert.notEqual(h.kernelId, resumed);
  assert.notEqual(h.planDir, plan);
  await h.runtime.fork(user);
  assert.notEqual(h.sessionId, "initial");
  assert.equal(h.sessionId, h.metricsTracker.snapshot().sessionId);
});

test("shared application: interrupt A, close A, B keeps its kernel", { timeout: 120000 }, async (t) => {
  const opts = fixture(t);
  const application = new PiLabApplication(loadConfig(opts.configOverrides));
  const open = (sessionId: string) => createDataScienceSession({ ...opts, sessionId, application });
  const a = await open("A"),
    b = await open("B");
  opts.cleanup.push(async () => {
    await a.dispose();
    await b.dispose();
    await application.close();
  });
  const run = (h: typeof a, code: string, signal?: AbortSignal) => tool(h, "execute_python", { code }, signal);
  const [first, second] = await Promise.all([run(a, "x=1"), run(b, "x=2")]);
  assert.equal(first.details.session_id, a.kernelId);
  assert.ok(fs.existsSync(path.join(opts.configOverrides.pilabHomeDir, "runtime", a.kernelId)));
  assert.notEqual(first.details.generation, second.details.generation);
  const controller = new AbortController();
  const marker = path.join(opts.workspaceDir, "started");
  const running = run(a, 'import time; open("started","w").close(); time.sleep(20); x=5', controller.signal);
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await delay(50);
  assert.ok(fs.existsSync(marker));
  controller.abort();
  await assert.rejects(running, { name: "AbortError" });
  assert.equal((await run(a, "print(x)")).details.stdout.trim(), "1");
  await a.dispose();
  assert.equal((await application.client.health()).active_sessions, 1);
  assert.equal((await run(b, "print(x)")).details.stdout.trim(), "2");
  await b.dispose();
  assert.equal((await application.client.health()).active_sessions, 0);
});

test("0.1 history resumes with its own plan, without adopting the plan for a new session", async (t) => {
  const opts = fixture(t);
  const dir = path.join(opts.configOverrides.pilabHomeDir, "agent", "sessions", "old");
  fs.mkdirSync(opts.workspaceDir, { recursive: true });
  const prior = SessionManager.create(opts.workspaceDir, dir);
  prior.appendMessage({ role: "user", content: "legacy", timestamp: Date.now() });
  fs.writeFileSync(path.join(opts.workspaceDir, "plan.json"), '{"goal":"old"}');
  fs.writeFileSync(path.join(opts.workspaceDir, "run_metrics.json"), '{"sessionId":"old"}');
  const handle = await createDataScienceSession({ ...opts, sessionId: "old" });
  opts.cleanup.push(() => handle.dispose());
  assert.equal(handle.sessionId, prior.getSessionId());
  assert.equal(JSON.parse(fs.readFileSync(path.join(handle.planDir, "plan.json"), "utf8")).goal, "old");
  const fresh = await createDataScienceSession({ ...opts, sessionId: "fresh" });
  opts.cleanup.push(() => fresh.dispose());
  assert.equal(fs.existsSync(path.join(fresh.planDir, "plan.json")), false);
});
