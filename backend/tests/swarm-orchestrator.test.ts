import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDataScienceSession } from "../src/agent.js";
import { loadConfig, SESSION_ID_REGEX } from "../src/config.js";
import { PiLabApplication } from "../src/core/application.js";
import {
  isValidWorkerName,
  parseMentions,
  resolveMentionTargets,
  validateWorkerName,
} from "../src/swarm/mention-parser.js";
import {
  deriveWorkerSessionId,
  SwarmOrchestrator,
} from "../src/swarm/orchestrator.js";
import type { SwarmMemberRecord, SwarmStreamEvent } from "../src/swarm/types.js";
import { resolveWorkerWorkspace } from "../src/swarm/workspace-strategy.js";

async function listen(server: http.Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function sendSseDelta(
  res: http.ServerResponse,
  delta: Record<string, unknown>,
  finishReason: "stop" | "tool_calls",
) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: finishReason },
  ]) {
    res.write(
      `data: ${JSON.stringify({
        id: "mock",
        object: "chat.completion.chunk",
        created: 1,
        model: "mock",
        choices: [{ index: 0, ...choice }],
      })}\n\n`,
    );
  }
  res.end("data: [DONE]\n\n");
}

test("mention parser, worker naming, workspace strategy, and worker session IDs", () => {
  assert.equal(isValidWorkerName("eda"), true);
  assert.equal(isValidWorkerName("modeler-1"), true);
  assert.equal(isValidWorkerName("xgb_v2"), true);
  assert.equal(isValidWorkerName("all"), false);
  assert.equal(isValidWorkerName("coordinator"), false);
  assert.equal(isValidWorkerName("coordinator-1"), false);
  assert.equal(isValidWorkerName("user"), false);
  assert.equal(isValidWorkerName("system"), false);
  assert.equal(isValidWorkerName("UpperCase"), false);
  assert.equal(isValidWorkerName("-bad"), false);
  assert.equal(isValidWorkerName("a".repeat(25)), false);
  assert.throws(() => validateWorkerName("coordinator"));

  const text = [
    "Hey @eda, please check this and ping @coordinator when ready.",
    "Ignore emails like alice@example.com and foo.bar@lgbm!",
    "Ignore inline `@ghost` and fenced:",
    "```python",
    "@dataclass",
    "# @hidden_worker",
    "```",
    "Also ~~~\n@tilde_worker\n~~~ and broadcast @all!",
  ].join("\n");
  assert.deepEqual(parseMentions(text), ["eda", "coordinator", "all"]);

  const fakeMembers: SwarmMemberRecord[] = [
    {
      name: "coordinator",
      role: "coordinator",
      state: "waiting",
      parentName: null,
      workspaceMode: "inherit",
      workspaceDir: "/tmp",
      outputSubdir: "",
      kernelId: "s1",
      model: null,
      lastReadSeq: 0,
      createdAt: "",
      updatedAt: "",
      stats: { turns: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    },
    {
      name: "eda",
      role: "worker",
      state: "waiting",
      parentName: "coordinator",
      workspaceMode: "inherit",
      workspaceDir: "/tmp",
      outputSubdir: "workers/eda",
      kernelId: "s1__eda",
      model: null,
      lastReadSeq: 0,
      createdAt: "",
      updatedAt: "",
      stats: { turns: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    },
    {
      name: "dead",
      role: "worker",
      state: "killed",
      parentName: "coordinator",
      workspaceMode: "inherit",
      workspaceDir: "/tmp",
      outputSubdir: "workers/dead",
      kernelId: "s1__dead",
      model: null,
      lastReadSeq: 0,
      createdAt: "",
      updatedAt: "",
      stats: { turns: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
    },
  ];
  assert.deepEqual(resolveMentionTargets(["all"], fakeMembers, "coordinator"), ["eda"]);
  assert.deepEqual(resolveMentionTargets(["eda", "dead", "unknown"], fakeMembers, "coordinator"), [
    "eda",
  ]);

  const ws = resolveWorkerWorkspace("/tmp/my_proj", "eda", "inherit");
  assert.equal(ws.mode, "inherit");
  assert.equal(ws.outputSubdir, "workers/eda");
  assert.equal(ws.figurePrefix, "figures/eda_");
  assert.throws(() => resolveWorkerWorkspace("/tmp/my_proj", "eda", "share"));
  assert.throws(() => resolveWorkerWorkspace("/tmp/my_proj", "eda", "branch"));

  assert.equal(deriveWorkerSessionId("sess_123", "eda"), "sess_123__eda");
  const longId = deriveWorkerSessionId("s".repeat(58), "modeler-worker-1");
  assert.ok(longId.length <= 64);
  assert.match(longId, SESSION_ID_REGEX);
  assert.ok(!/[-_]$/.test(longId));
});

test("normal sessions hide Swarm tools & skills until enableSwarmRuntime is called", { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-swarm-zero-"));
  const requests: Array<{
    messages: Array<{ role: string; content: unknown }>;
    tools?: Array<{ function: { name: string } }>;
  }> = [];

  const mockLlm = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    requests.push(parsed);
    const userCount = parsed.messages.filter((m: { role: string }) => m.role === "user").length;
    sendSseDelta(res, { role: "assistant", content: `reply-${userCount}` }, "stop");
  });

  const baseUrl = (await listen(mockLlm)) + "/v1";
  const cfg = loadConfig({
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl,
  });
  const app = new PiLabApplication(cfg);
  const handle = await createDataScienceSession({
    sessionId: "normal_then_swarm",
    workspaceDir: path.join(root, "ws"),
    application: app,
    configOverrides: cfg,
  });
  let orch: SwarmOrchestrator | undefined;

  t.after(async () => {
    await orch?.dispose();
    await handle.dispose();
    await app.close();
    mockLlm.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. Before Swarm: zero Swarm tools, zero Swarm skill
  assert.ok(!handle.activeTools.includes("swarm"));
  assert.ok(!handle.activeTools.includes("swarm_post"));
  assert.ok(!handle.activeTools.includes("swarm_read_board"));
  assert.deepEqual(handle.activeSkills.slice().sort(), [
    "eda",
    "evaluation",
    "modeling",
    "reporting",
  ]);

  const r1 = await handle.runPrompt("hello normal");
  assert.equal(r1.finalText, "reply-1");
  const req1Tools = (requests[0].tools ?? []).map((tool) => tool.function.name);
  assert.ok(!req1Tools.includes("swarm"));
  assert.ok(!JSON.stringify(requests[0].messages[0]).includes("[Swarm Mode Active"));

  // 2. Dynamically enable Swarm mid-conversation without losing history
  orch = new SwarmOrchestrator({
    sessionId: "normal_then_swarm",
    workspaceDir: handle.sessionWorkspace,
    config: cfg,
    application: app,
  });
  orch.activate("Dynamic Swarm");
  handle.enableSwarmRuntime(orch);

  assert.ok(handle.activeTools.includes("swarm"));
  assert.ok(handle.activeTools.includes("swarm_post"));
  assert.ok(handle.activeTools.includes("swarm_read_board"));

  const r2 = await handle.runPrompt("now coordinate workers");
  assert.equal(r2.finalText, "reply-2");
  const req2Tools = (requests[1].tools ?? []).map((tool) => tool.function.name);
  assert.ok(req2Tools.includes("swarm"));
  assert.ok(req2Tools.includes("swarm_post"));
  assert.ok(req2Tools.includes("swarm_read_board"));
  assert.ok(JSON.stringify(requests[1].messages[0]).includes("[Swarm Mode Active"));
});

test("SwarmOrchestrator runs parallel workers, records timeline, wakes coordinator, persists & revives", { timeout: 45000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-swarm-e2e-"));
  const workspaceDir = path.join(root, "ws");
  fs.mkdirSync(path.join(workspaceDir, "figures"), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, "figures", "eda_dist.png"), "fake-png");

  let coordToolStep = 0;
  let edaCalls = 0;
  let lgbmCalls = 0;

  const mockLlm = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const sysText = JSON.stringify(parsed.messages[0]?.content ?? "");
    const lastMsg = parsed.messages.at(-1);

    if (sysText.includes("Role: worker (@eda)")) {
      edaCalls += 1;
      if (edaCalls === 1) {
        sendSseDelta(
          res,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "eda_art",
                type: "function",
                function: {
                  name: "register_artifact",
                  arguments: JSON.stringify({
                    path: "figures/eda_dist.png",
                    kind: "figure",
                    title: "Target Distribution",
                    description: "Histogram of target classes",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
        return;
      }
      if (edaCalls === 2) {
        sendSseDelta(
          res,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "eda_post",
                type: "function",
                function: {
                  name: "swarm_post",
                  arguments: JSON.stringify({
                    message: "@coordinator EDA complete: 0% missing, figure at figures/eda_dist.png",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
        return;
      }
      sendSseDelta(res, { role: "assistant", content: `EDA turn done (${edaCalls})` }, "stop");
      return;
    }

    if (sysText.includes("Role: worker (@lgbm)")) {
      lgbmCalls += 1;
      if (lgbmCalls === 1) {
        sendSseDelta(
          res,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "lgbm_post",
                type: "function",
                function: {
                  name: "swarm_post",
                  arguments: JSON.stringify({
                    message: "@coordinator LightGBM baseline CV AUC=0.892",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
        return;
      }
      sendSseDelta(res, { role: "assistant", content: "LGBM turn done" }, "stop");
      return;
    }

    // Coordinator turns
    const lastText = JSON.stringify(lastMsg?.content ?? "");
    if (lastText.includes("[Swarm Board Update for @coordinator]")) {
      sendSseDelta(
        res,
        { role: "assistant", content: "Final synthesis: EDA clean & LightGBM AUC=0.892." },
        "stop",
      );
      return;
    }

    if (coordToolStep === 0) {
      coordToolStep += 1;
      sendSseDelta(
        res,
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "c_title",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "title",
                  title: "Titanic Parallel Analysis",
                  goal: "Run EDA and LightGBM in parallel",
                }),
              },
            },
            {
              index: 1,
              id: "c_overview",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "overview",
                  goal: "Run EDA and LightGBM in parallel",
                  workGroups: [
                    { id: "eda", title: "Data Exploration", status: "in_progress", owners: ["eda"] },
                    { id: "model", title: "Baseline Modeling", status: "in_progress", owners: ["lgbm"] },
                  ],
                }),
              },
            },
            {
              index: 2,
              id: "c_add_eda",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "add",
                  name: "eda",
                  brief: "Explore dataset and register target distribution figure.",
                }),
              },
            },
            {
              index: 3,
              id: "c_add_lgbm",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "add",
                  name: "lgbm",
                  brief: "Build LightGBM baseline and report CV AUC.",
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
      return;
    }

    sendSseDelta(
      res,
      { role: "assistant", content: "Dispatched @eda and @lgbm in parallel." },
      "stop",
    );
  });

  const baseUrl = (await listen(mockLlm)) + "/v1";
  const cfg = loadConfig({
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl,
  });
  const app = new PiLabApplication(cfg);
  const events: SwarmStreamEvent[] = [];

  const orch = new SwarmOrchestrator({
    sessionId: "e2e_swarm",
    workspaceDir,
    config: cfg,
    application: app,
  });
  orch.subscribe((ev) => events.push(ev));

  const coordHandle = await createDataScienceSession({
    sessionId: "e2e_swarm",
    workspaceDir,
    application: app,
    configOverrides: cfg,
  });
  let coordBusy = false;
  let orch2: SwarmOrchestrator | undefined;

  t.after(async () => {
    await orch2?.dispose();
    await orch.dispose();
    await coordHandle.dispose();
    await app.close();
    mockLlm.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  coordHandle.enableSwarmRuntime(orch);
  orch.bindCoordinator({
    getModel: () => coordHandle.resolvedModel,
    getKernelId: () => coordHandle.kernelId,
    getSessionFile: () => coordHandle.session.sessionManager.getSessionFile(),
    setModel: (p, m) => coordHandle.setModel(p, m),
    abort: () => coordHandle.abort(),
    isBusy: () => coordBusy,
    runAutonomousTurn: async (prompt, onEvent) => {
      coordBusy = true;
      const unsub = coordHandle.session.subscribe(() => {});
      void unsub;
      try {
        const res = await coordHandle.runPrompt(prompt);
        onEvent({ type: "done", finalText: res.finalText, metrics: res.metrics });
        return res;
      } finally {
        coordBusy = false;
      }
    },
  });
  orch.activate();

  // Run initial coordinator turn
  orch.onUserMessageStarted();
  coordBusy = true;
  const turn1 = await coordHandle.runPrompt("Run parallel EDA and LightGBM");
  coordBusy = false;
  orch.onUserMessageFinished(turn1.metrics);

  await orch.waitForIdle(20000);

  const snap = orch.getSnapshot();
  assert.equal(snap.title, "Titanic Parallel Analysis");
  assert.equal(snap.workGroups.length, 2);
  const eda = snap.members.find((m) => m.name === "eda");
  const lgbm = snap.members.find((m) => m.name === "lgbm");
  assert.ok(eda && lgbm);
  assert.equal(eda.kernelId, "e2e_swarm__eda");
  assert.equal(lgbm.kernelId, "e2e_swarm__lgbm");
  assert.notEqual(eda.kernelId, lgbm.kernelId);
  assert.equal(eda.workspaceDir, workspaceDir);
  assert.equal(lgbm.workspaceDir, workspaceDir);
  assert.equal(eda.state, "waiting");
  assert.equal(lgbm.state, "waiting");

  // Timeline captured worker's registered figure
  assert.ok(snap.timeline.some((item) => item.workerName === "eda" && item.path === "figures/eda_dist.png"));

  // Coordinator was autonomously woken and streamed final synthesis
  const coordEnds = events.filter(
    (e): e is Extract<SwarmStreamEvent, { type: "swarm_coordinator_turn" }> =>
      e.type === "swarm_coordinator_turn" && e.phase === "end",
  );
  assert.ok(coordEnds.length >= 1);
  assert.ok(coordEnds.some((e) => e.finalText?.includes("AUC=0.892")));

  // Worker transcripts persisted & present in snapshot
  assert.ok((snap.workerMessages.eda?.length ?? 0) >= 2);
  assert.ok((snap.workerMessages.lgbm?.length ?? 0) >= 2);

  // Kill permission check: lgbm cannot kill eda; coordinator can kill lgbm
  await assert.rejects(() => orch.killWorker("lgbm", "eda"), /can only kill helper/);
  const killedLgbm = await orch.killWorker("coordinator", "lgbm");
  assert.equal(killedLgbm.state, "killed");

  // Simulate backend restart: dispose first orchestrator, reload from disk
  await orch.dispose();
  orch2 = new SwarmOrchestrator({
    sessionId: "e2e_swarm",
    workspaceDir,
    config: cfg,
    application: app,
  });
  const reloaded = orch2.getSnapshot();
  assert.equal(reloaded.title, "Titanic Parallel Analysis");
  assert.equal(reloaded.members.find((m) => m.name === "eda")?.state, "stopped");
  assert.equal(reloaded.members.find((m) => m.name === "lgbm")?.state, "killed");
  assert.ok((reloaded.workerMessages.eda?.length ?? 0) >= 2);

  // Revive stopped worker via @mention
  const revivePost = orch2.postToBoard("user", "@eda please confirm revival");
  assert.deepEqual(revivePost.awakened, ["eda"]);
  await orch2.waitForIdle(15000);
  const afterRevive = orch2.getSnapshot();
  const revivedEda = afterRevive.members.find((m) => m.name === "eda")!;
  assert.equal(revivedEda.state, "waiting");
  assert.equal(revivedEda.stats.turns, 2);
});

test("SwarmOrchestrator enforces switchModel state check and maxAutonomousTurns loop guard", { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-swarm-guard-"));
  const workspaceDir = path.join(root, "ws");
  fs.mkdirSync(workspaceDir, { recursive: true });

  const mockLlm = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const sysText = JSON.stringify(parsed.messages[0]?.content ?? "");
    const target = sysText.includes("Role: worker (@ping)") ? "@pong" : "@ping";
    const lastRole = parsed.messages.at(-1)?.role;
    if (lastRole !== "tool") {
      sendSseDelta(
        res,
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `tc_${Date.now()}_${Math.random()}`,
              type: "function",
              function: {
                name: "swarm_post",
                arguments: JSON.stringify({ message: `${target} bounce` }),
              },
            },
          ],
        },
        "tool_calls",
      );
      return;
    }
    sendSseDelta(res, { role: "assistant", content: "bounced" }, "stop");
  });

  const baseUrl = (await listen(mockLlm)) + "/v1";
  const cfg = loadConfig({
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl,
  });
  const app = new PiLabApplication(cfg);
  const orch = new SwarmOrchestrator({
    sessionId: "guard_test",
    workspaceDir,
    config: cfg,
    application: app,
    maxAutonomousTurns: 3,
  });

  t.after(async () => {
    await orch.dispose();
    await app.close();
    mockLlm.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  orch.activate("Loop Guard Test");
  // Add pong silently first without waking ping
  await orch.addWorker("coordinator", { name: "pong", brief: "Wait for ping" });
  await orch.waitForIdle(10000);

  // Switch model while waiting -> succeeds (using same mock provider/model)
  const switched = await orch.switchModel("coordinator", "pong", "local", "mock");
  assert.deepEqual(switched.model, { provider: "local", model: "mock" });

  // Now spawn ping which bounces to @pong -> @ping -> hits maxAutonomousTurns=3
  await orch.addWorker("coordinator", { name: "ping", brief: "Start ping pong with @pong" });
  await orch.waitForIdle(15000);

  const pausedSnap = orch.getSnapshot();
  assert.ok(pausedSnap.pausedReason, "Expected pausedReason once maxAutonomousTurns is reached");
  assert.match(pausedSnap.pausedReason!, /Autonomous turn limit \(3\) reached/);

  // User message resets the loop guard
  orch.resetAutonomousGuard();
  assert.equal(orch.getSnapshot().pausedReason, undefined);
});
