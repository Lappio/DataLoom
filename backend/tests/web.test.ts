import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { annotateSessionExperiments } from "../src/core/experiment.js";
import { parseWebPrompt, WebSessions } from "../src/core/web-sessions.js";
import { createBackendServer } from "../src/server.js";

test("web titles strip upload prompts, commands and markdown without splitting graphemes", () => {
  const prefix = "Uploaded dataset file(s) in workspace: sample.csv.\n\n";
  assert.equal(parseWebPrompt(prefix + "请先概览数据集并制定完整数据科学分析计划。").title, "分析 sample.csv");
  const prompt = parseWebPrompt(prefix + "/swarm **对比模型**。输出报告\n要求如下");
  assert.equal(prompt.title, "对比模型");
  assert.deepEqual(prompt.attachments, ["sample.csv"]);
  assert.ok(!prompt.content.includes("workspace:"));
  assert.equal(parseWebPrompt("样".repeat(24) + "🧪测试").title, "样".repeat(24) + "🧪…");
});

test("parseWebPrompt only falls back to 多智能体协作 for /swarm and handles empty/punctuation/multi-line inputs", () => {
  assert.equal(parseWebPrompt("###").title, "新数据科学对话");
  assert.equal(parseWebPrompt("???").title, "新数据科学对话");
  assert.equal(parseWebPrompt("！？。").title, "新数据科学对话");
  assert.equal(parseWebPrompt("***").title, "新数据科学对话");
  assert.equal(parseWebPrompt("---").title, "新数据科学对话");
  assert.equal(parseWebPrompt("   ").title, "新数据科学对话");
  assert.equal(parseWebPrompt("").title, "新数据科学对话");
  assert.equal(parseWebPrompt("###\n???").title, "新数据科学对话");

  assert.equal(parseWebPrompt("###\n预测房价分布。输出报告").title, "预测房价分布");
  assert.equal(parseWebPrompt("???\n对比线性与树模型").title, "对比线性与树模型");

  assert.equal(parseWebPrompt("/swarm").title, "多智能体协作");
  assert.equal(parseWebPrompt("  /SWARM   ").title, "多智能体协作");
  assert.equal(parseWebPrompt("/swarm ###").title, "多智能体协作");
  assert.equal(parseWebPrompt("/swarm ???").title, "多智能体协作");
  assert.equal(parseWebPrompt("/swarm\n###\n???").title, "多智能体协作");
  assert.equal(parseWebPrompt("/swarm\n###\n对比 Huber 与 Ridge 回归").title, "对比 Huber 与 Ridge 回归");
  assert.equal(parseWebPrompt("/swarm-helper 分析数据").title, "/swarm-helper 分析数据");
});

test("annotateSessionExperiments attributes Swarm worker entries without overwriting other sessions", () => {
  const rows = [
    { exp_id: "coord_explicit", web_session_id: "web_1", session_id: "native_1", model: "RidgeBaseline", cv_metrics: { mae: 20.9 } },
    { exp_id: "worker_explicit", web_session_id: "web_1", session_id: "web_1__huber", worker_name: "huber", model: "HuberRegressor", cv_metrics: { mae: 3.02 } },
    { exp_id: "worker_legacy_sid", session_id: "web_1__huber", worker_name: "huber", model: "HuberLegacy", cv_metrics: { mae: 3.05 } },
    { exp_id: "worker_legacy_run", run_id: "run_worker_1", worker_name: "huber", model: "HuberRunOnly", cv_metrics: { mae: 3.1 } },
    { exp_id: "other_explicit", web_session_id: "web_2", session_id: "web_1__huber", model: "OtherOwned", cv_metrics: { mae: 1.0 } },
    { exp_id: "other_sid", session_id: "web_2__rf", model: "OtherWorker", cv_metrics: { mae: 2.0 } },
    { exp_id: "untagged", model: "Untagged", cv_metrics: { mae: 0.5 } },
  ];

  const annotated = annotateSessionExperiments(rows, {
    webSessionId: "web_1",
    nativeId: "native_1",
    swarmMemberSessionIds: ["web_1__huber"],
    swarmWorkerRunIds: ["run_worker_1"],
  }) as Array<Record<string, unknown>>;

  assert.equal(annotated[0].web_session_id, "web_1");
  assert.equal(annotated[1].web_session_id, "web_1");
  assert.equal(annotated[2].web_session_id, "web_1");
  assert.equal(annotated[3].web_session_id, "web_1");
  assert.equal(annotated[4].web_session_id, "web_2");
  assert.equal(annotated[5].web_session_id, undefined);
  assert.equal(annotated[6].web_session_id, undefined);
});

async function listen(server: http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

test("SSE, private plans and native Web history survive backend restart", { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-web-"));
  const workspaceDir = path.join(root, "workspace");
  let calls = 0;
  const model = http.createServer(async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk;
    const { messages } = JSON.parse(input);
    const plan = { goal: "EDA", steps: [{ id: "eda", title: "inspect", status: "pending" }] };
    const useTool = calls++ === 0;
    const delta = useTool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "plan1",
              type: "function",
              function: { name: "update_plan", arguments: JSON.stringify(plan) },
            },
          ],
        }
      : {
          role: "assistant",
          content: "report " + messages.filter((m: { role: string }) => m.role === "user").length,
        };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: useTool ? "tool_calls" : "stop" },
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "local",
            object: "chat.completion.chunk",
            created: 1,
            model: "mock",
            choices: [{ index: 0, ...choice }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  });
  const config = {
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl: (await listen(model)) + "/v1",
  };
  let backend = createBackendServer(config);
  let base = await listen(backend.server);
  async function shutdown() {
    backend.server.close();
    await backend.shutdownAll();
  }
  t.after(async () => {
    await shutdown();
    model.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const post = (url: string, data: object) =>
    fetch(base + "/api/sessions" + url, {
      method: "POST",
      headers: { "content-type": "application/json", "X-PiLab-Token": backend.authToken },
      body: JSON.stringify(data),
    });
  const state = async (id: string) =>
    (
      await fetch(base + "/api/sessions/" + id + "/state?history=1", {
        headers: { "X-PiLab-Token": backend.authToken },
      })
    ).json() as any;
  const result = await (await post("/A/chat", { prompt: "start", workspaceDir })).text();
  assert.match(result, /event: session_title/);
  assert.match(result, /event: plan_update/);
  assert.match(result, /report 1/);
  const a = await state("A");
  assert.equal(a.plan.goal, "EDA");
  assert.equal(a.metrics.totalToolCalls, 1);
  assert.equal(a.metrics.toolCallsByName.update_plan, 1);
  assert.ok(!fs.existsSync(path.join(workspaceDir, "plan.json")));
  await post("", { sessionId: "B", workspaceDir, enableCustomTools: false });
  assert.equal((await state("B")).plan, null);
  await shutdown();
  backend = createBackendServer(config);
  base = await listen(backend.server);
  const saved = await state("A");
  assert.equal(saved.messages[0].content, "start");
  assert.equal(saved.messages.at(-1).content, "report 1");
  assert.deepEqual(saved.messages.at(-1).toolSummary, { total: 1, failed: 0 });
  assert.equal(saved.messages.at(-1).toolCalls, undefined);
  assert.equal(saved.metrics.runId, a.metrics.runId);
  const resumed = await (await post("/A/chat", { prompt: "resume" })).text();
  assert.match(resumed, /report 2/);
  assert.match(resumed, /"title":"start"/);
  const next = await state("A");
  assert.notEqual(next.metrics.runId, a.metrics.runId);
  assert.notEqual(next.metrics.kernelId, a.metrics.kernelId);
  assert.equal(next.metrics.totalToolCalls, 0);
  assert.equal(next.plan.goal, "EDA");
  assert.ok(fs.existsSync(path.join(config.pilabHomeDir, "metrics", a.metrics.runId, "trajectory.jsonl")));
});

test("CLI manifest fixes inputs and budget across all four real SDK requests", { timeout: 30000 }, async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-cli-"));
  const requests: { messages: { content: string }[]; tools: { function: { name: string } }[] }[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      'data: {"id":"mock","model":"mock","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  t.after(() => {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const url = await listen(server);
  for (const name of ["train", "test"]) fs.writeFileSync(path.join(root, name + ".csv"), "label\n" + name);
  const spec = {
    provider: "local",
    model: "mock",
    thinkingLevel: "off",
    goal: "compare",
    train: "train.csv",
    test: "test.csv",
    budgetSeconds: 20,
  };
  const file = path.join(root, "experiment.json");
  fs.writeFileSync(file, JSON.stringify(spec));
  for (const [mode, flags] of Object.entries({
    full: [],
    bare: ["--bare"],
    "tools-only": ["--no-skills"],
    "skills-only": ["--no-tools"],
  })) {
    const cwd = path.join(root, mode);
    await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "--experiment", file, "--dir", cwd, "--base-url", url + "/v1", ...flags],
      {
        env: { ...process.env, PILAB_HOME: path.join(root, "home") },
      },
    );
    const metrics = JSON.parse(fs.readFileSync(path.join(cwd, "run_metrics.json"), "utf8"));
    assert.equal(metrics.mode, mode);
    assert.equal(metrics.thinkingLevel, "off");
    assert.equal(metrics.model, "local/mock");
    const archive = path.join(root, "home", "metrics", metrics.runId);
    assert.equal(JSON.parse(fs.readFileSync(path.join(archive, "experiment.json"), "utf8")).budgetSeconds, 20);
    const request = requests.at(-1)!;
    const system = JSON.stringify(request.messages[0].content);
    assert.equal(
      request.tools.some((tool) => tool.function.name === "execute_python"),
      metrics.enableCustomTools,
    );
    assert.equal(system.includes("inspect_dataset"), metrics.enableCustomTools);
    assert.equal(system.includes("SKILL.md"), metrics.enableSkills);
    assert.equal(fs.readFileSync(path.join(cwd, "test.csv"), "utf8"), "label\ntest");
  }
  assert.equal(requests.length, 4);
});

for (const abortFirst of [true, false]) {
  const action = abortFirst ? "Web Abort then DELETE" : "Web DELETE without a prior Abort";
  test(`${action} stops running Python and releases the kernel`, { timeout: 60000 }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-abort-"));
    const model = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* drain request */
      }
      const code = 'import time; open("running", "w").close(); time.sleep(30); open("late", "w").close()';
      const delta = {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "wait1",
            type: "function",
            function: { name: "execute_python", arguments: JSON.stringify({ code }) },
          },
        ],
      };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        "data: " +
          JSON.stringify({
            id: "test",
            model: "mock",
            choices: [{ index: 0, delta, finish_reason: "tool_calls" }],
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
    const backend = createBackendServer({
      pilabHomeDir: path.join(root, "home"),
      workspaceRoot: root,
      runtimeUrl: "http://127.0.0.1:0",
      provider: "local",
      model: "mock",
      baseUrl: (await listen(model)) + "/v1",
    });
    const base = await listen(backend.server);
    t.after(async () => {
      backend.server.close();
      await backend.shutdownAll();
      model.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const authHeaders = { "X-PiLab-Token": backend.authToken };
    const url = base + "/api/sessions/test";
    const chat = fetch(url + "/chat", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "wait" }),
    }).then((resp) => resp.text());
    const marker = path.join(root, "test", "running");
    for (let i = 0; i < 300 && !fs.existsSync(marker); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(fs.existsSync(marker));
    const start = Date.now();
    if (abortFirst) {
      const response = await fetch(url + "/abort", { method: "POST", headers: authHeaders });
      assert.deepEqual(await response.json(), { aborted: true });
      await chat;
    }
    const deletion = await fetch(url, { method: "DELETE", headers: authHeaders });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await deletion.json(), { sessionId: "test", disposed: true });
    await chat;
    assert.ok(Date.now() - start < 10000);
    assert.ok(!fs.existsSync(path.join(root, "test", "late")));
    const health = (await (await fetch(base + "/api/health")).json()) as { runtime: { active_sessions: number } };
    assert.equal(health.runtime.active_sessions, 0);
    assert.deepEqual(await (await fetch(base + "/api/sessions", { headers: authHeaders })).json(), { sessions: [] });
    assert.deepEqual(await (await fetch(base + "/api/sessions?history=1", { headers: authHeaders })).json(), { sessions: [] });
  });
}

async function startWebServer(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-delete-"));
  const home = path.join(root, "home");
  const backend = createBackendServer({
    pilabHomeDir: home,
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl: "http://127.0.0.1:9999/v1",
  });
  const sessions = (await listen(backend.server)) + "/api/sessions";
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const authedFetch = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("X-PiLab-Token")) headers.set("X-PiLab-Token", backend.authToken);
    return fetch(url, { ...init, headers });
  };
  return { root, home, server: backend.server, sessions, authedFetch };
}

for (const failOpen of [true, false]) {
  test(`DELETE during a ${failOpen ? "failed" : "successful"} open owns cleanup and blocks new prompts`, {
    timeout: 15000,
  }, async (t) => {
    const { root, home, server, sessions, authedFetch } = await startWebServer(t);
    const url = sessions + "/example";
    const workspaceDir = path.join(root, "custom");
    // Bind a workspace independently of the saved Web record so both must be cleared.
    await authedFetch(url + "/state?workspaceDir=" + encodeURIComponent(workspaceDir));
    fs.writeFileSync(path.join(home, "state", "web", "example.json"), JSON.stringify({
      sessionId: "example", nativeId: "example", workspaceDir, mode: "full",
      enableCustomTools: true, enableSkills: true, updatedAt: new Date().toISOString(),
    }));
    const forget = t.mock.method(WebSessions.prototype, "forget");

    // Pause the SDK's legacy session lookup until both DELETEs reach the server.
    fs.mkdirSync(path.join(home, "agent", "sessions", "example"), { recursive: true });
    let entered!: () => void;
    let release!: () => void;
    const opening = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    t.mock.method(SessionManager, "list", async () => {
      entered();
      await gate;
      if (failOpen) throw new Error("session lookup failed");
      return [];
    });
    const chat = () => authedFetch(url + "/chat", {
      method: "POST", body: JSON.stringify({ prompt: "wait" }), signal: AbortSignal.timeout(10000),
    });
    const original = chat();
    const deletions: Promise<Response>[] = [];
    try {
      await opening;
      for (let i = 0; i < 2; i++) {
        const received = once(server, "request");
        deletions.push(authedFetch(url, { method: "DELETE" }));
        await received;
      }
      assert.equal((await chat()).status, 409);
      const create = await authedFetch(sessions, {
        method: "POST", body: JSON.stringify({ sessionId: "example" }), signal: AbortSignal.timeout(5000),
      });
      assert.equal(create.status, 409);
    } finally {
      release();
    }

    const response = await original;
    assert.equal(response.status, failOpen ? 500 : 409);
    if (failOpen) assert.match(await response.text(), /session lookup failed/);
    for (const deletion of await Promise.all(deletions)) {
      assert.equal(deletion.status, 200);
      assert.deepEqual(await deletion.json(), { sessionId: "example", disposed: !failOpen });
    }
    assert.equal(forget.mock.callCount(), 1);
    assert.deepEqual(await (await authedFetch(sessions)).json(), { sessions: [] });
    assert.deepEqual(await (await authedFetch(sessions + "?history=1")).json(), { sessions: [] });
    const state = await (await authedFetch(url + "/state")).json() as { workspaceDir: string };
    assert.equal(state.workspaceDir, path.join(root, "example"));
    const repeat = await authedFetch(url, { method: "DELETE" });
    assert.deepEqual(await repeat.json(), { sessionId: "example", disposed: false });
  });
}

test("DELETE reports a history removal failure and allows retry", async (t) => {
  const { sessions, authedFetch } = await startWebServer(t);
  const create = await authedFetch(sessions, { method: "POST", body: JSON.stringify({ sessionId: "retry" }) });
  assert.equal(create.status, 200);
  t.mock.method(WebSessions.prototype, "forget", () => { throw new Error("cannot remove history"); }, { times: 1 });
  const remove = () => authedFetch(sessions + "/retry", { method: "DELETE" });
  const failed = await remove();
  assert.equal(failed.status, 500);
  assert.match(await failed.text(), /cannot remove history/);
  const saved = await (await authedFetch(sessions + "?history=1")).json() as { sessions: { sessionId: string }[] };
  assert.deepEqual(saved.sessions.map((item) => item.sessionId), ["retry"]);
  assert.equal((await remove()).status, 200);
  assert.deepEqual(await (await authedFetch(sessions + "?history=1")).json(), { sessions: [] });
});

test("DELETE /api/sessions/:id thoroughly purges Context Insights telemetry, metrics archives, transcripts, and cache without touching project files", { timeout: 30000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-del-ctx-"));
  const home = path.join(root, "home");
  const projectDir = path.join(root, "project_alpha");
  fs.mkdirSync(projectDir, { recursive: true });
  const datasetPath = path.join(projectDir, "sales.csv");
  fs.writeFileSync(datasetPath, "month,sales\n1,100\n", "utf-8");

  const model = http.createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* drain */
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      "data: " +
        JSON.stringify({
          id: "chat_1",
          object: "chat.completion.chunk",
          created: 1,
          model: "mock",
          choices: [{ index: 0, delta: { role: "assistant", content: "Analysis done." }, finish_reason: null }],
        }) +
        "\n\n",
    );
    res.write(
      "data: " +
        JSON.stringify({
          id: "chat_1",
          object: "chat.completion.chunk",
          created: 1,
          model: "mock",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 1200, completion_tokens: 150, total_tokens: 1350 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });

  const backend = createBackendServer({
    pilabHomeDir: home,
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl: (await listen(model)) + "/v1",
  });
  const base = await listen(backend.server);
  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    model.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const headers = { "Content-Type": "application/json", "X-PiLab-Token": backend.authToken };

  // Run two Web sessions in the same project workspace
  const chat1 = await fetch(`${base}/api/sessions/web_del_1/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Analyze sales.csv", workspaceDir: projectDir }),
  });
  assert.equal(chat1.status, 200);
  await chat1.text();

  const chat2 = await fetch(`${base}/api/sessions/web_keep_2/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Forecast Q2 sales", workspaceDir: projectDir }),
  });
  assert.equal(chat2.status, 200);
  await chat2.text();

  // Warm Context Insights dashboard & verify both sessions appear
  const beforeInsights = (await (
    await fetch(`${base}/api/context/insights?days=30`, { headers })
  ).json()) as { kpis: { totalSessions: number }; sessions: Array<{ sessionId: string }> };
  assert.equal(beforeInsights.kpis.totalSessions, 2);
  assert.deepEqual(
    beforeInsights.sessions.map((s) => s.sessionId).sort(),
    ["web_del_1", "web_keep_2"],
  );

  // Confirm web_del_1 created state/sessions/web_del_1 (with context_ledger.jsonl) and metrics archive
  const delStateDir = path.join(home, "state", "sessions", "web_del_1");
  assert.equal(fs.existsSync(delStateDir), true);

  // Delete web_del_1
  const delRes = await fetch(`${base}/api/sessions/web_del_1`, {
    method: "DELETE",
    headers,
  });
  assert.equal(delRes.status, 200);

  // Verify ALL disk artifacts of web_del_1 are gone
  assert.equal(fs.existsSync(path.join(home, "state", "web", "web_del_1.json")), false);
  assert.equal(fs.existsSync(delStateDir), false);
  const metricsRoot = path.join(home, "metrics");
  if (fs.existsSync(metricsRoot)) {
    for (const ent of fs.readdirSync(metricsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const runMetricsPath = path.join(metricsRoot, ent.name, "run_metrics.json");
      if (fs.existsSync(runMetricsPath)) {
        const parsed = JSON.parse(fs.readFileSync(runMetricsPath, "utf-8")) as {
          sessionId?: string;
          webSessionId?: string;
        };
        assert.notEqual(parsed.sessionId, "web_del_1");
        assert.notEqual(parsed.webSessionId, "web_del_1");
      }
    }
  }

  // Project workspace file & sibling session MUST remain intact
  assert.equal(fs.existsSync(datasetPath), true);
  assert.equal(fs.existsSync(path.join(home, "state", "web", "web_keep_2.json")), true);

  // Context Insights must ONLY contain web_keep_2 (no ghost record from metrics/ or cache)
  const afterInsights = (await (
    await fetch(`${base}/api/context/insights?days=30`, { headers })
  ).json()) as { kpis: { totalSessions: number }; sessions: Array<{ sessionId: string }> };
  assert.equal(afterInsights.kpis.totalSessions, 1);
  assert.deepEqual(
    afterInsights.sessions.map((s) => s.sessionId),
    ["web_keep_2"],
  );

  // Direct context endpoints for the deleted session must return 404
  assert.equal((await fetch(`${base}/api/sessions/web_del_1/context`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/sessions/web_del_1/context/quick`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/sessions/web_keep_2/context`, { headers })).status, 200);
});
