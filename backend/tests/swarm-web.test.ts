import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBackendServer } from "../src/server.js";
import type { SwarmStreamEvent } from "../src/swarm/types.js";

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

async function openSwarmSseCollector(url: string) {
  const controller = new AbortController();
  const events: SwarmStreamEvent[] = [];
  const resp = await fetch(url, { signal: controller.signal });
  assert.equal(resp.status, 200);
  const reader = resp.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const dataLines = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length > 0) {
            try {
              events.push(JSON.parse(dataLines.join("\n")) as SwarmStreamEvent);
            } catch {
              // ignore non-JSON
            }
          }
        }
      }
    } catch {
      // Aborted on close
    }
  })();

  const waitFor = async (
    predicate: (list: SwarmStreamEvent[]) => boolean,
    timeoutMs = 15000,
  ) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(events)) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      `Timed out waiting for Swarm SSE condition. Received types: ${events.map((e) => e.type).join(", ")}`,
    );
  };

  return {
    events,
    waitFor,
    async close() {
      controller.abort();
      await pump.catch(() => undefined);
    },
  };
}

test("Swarm HTTP routes, /swarm activation, persistent SSE, human board post, and lifecycle cleanup", { timeout: 45000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-swarm-web-"));
  const workspaceDir = path.join(root, "ws");
  fs.mkdirSync(workspaceDir, { recursive: true });

  let coordInitCalls = 0;
  let edaCalls = 0;

  const mockLlm = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    const sysText = JSON.stringify(parsed.messages[0]?.content ?? "");
    const lastText = JSON.stringify(parsed.messages.at(-1)?.content ?? "");

    if (sysText.includes("Role: worker (@eda)")) {
      edaCalls += 1;
      if (edaCalls === 1) {
        // Delay slightly so /chat finishes BEFORE worker reports back -> verifies persistent SSE!
        await new Promise((resolve) => setTimeout(resolve, 120));
        sendSseDelta(
          res,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "eda_msg_1",
                type: "function",
                function: {
                  name: "swarm_post",
                  arguments: JSON.stringify({
                    message: "@coordinator EDA summary: 1000 rows, clean target.",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
        return;
      }
      if (lastText.includes("Add correlation heatmap") && parsed.messages.at(-1)?.role !== "tool") {
        sendSseDelta(
          res,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "eda_msg_2",
                type: "function",
                function: {
                  name: "swarm_post",
                  arguments: JSON.stringify({
                    message: "@coordinator Correlation heatmap completed.",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
        return;
      }
      sendSseDelta(res, { role: "assistant", content: "EDA done." }, "stop");
      return;
    }

    // Coordinator autonomous wakeup
    if (lastText.includes("[Swarm Board Update for @coordinator]")) {
      const reply = lastText.includes("Correlation heatmap")
        ? "Coordinator received heatmap update."
        : "Coordinator synthesized EDA: 1000 rows, clean target.";
      sendSseDelta(res, { role: "assistant", content: reply }, "stop");
      return;
    }

    // Initial coordinator turn triggered by /swarm
    if (coordInitCalls === 0) {
      coordInitCalls += 1;
      sendSseDelta(
        res,
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "c_t",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "title",
                  title: "Web Swarm Demo",
                  goal: "Explore dataset",
                }),
              },
            },
            {
              index: 1,
              id: "c_a",
              type: "function",
              function: {
                name: "swarm",
                arguments: JSON.stringify({
                  action: "add",
                  name: "eda",
                  brief: "Profile dataset rows and target.",
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
      return;
    }

    sendSseDelta(res, { role: "assistant", content: "Spawned @eda." }, "stop");
  });

  const config = {
    pilabHomeDir: path.join(root, "home"),
    workspaceRoot: root,
    provider: "local",
    model: "mock",
    baseUrl: (await listen(mockLlm)) + "/v1",
  };
  let backend = createBackendServer(config);
  let base = await listen(backend.server);
  let sseCollector: Awaited<ReturnType<typeof openSwarmSseCollector>> | undefined;

  async function shutdownBackend() {
    await sseCollector?.close();
    sseCollector = undefined;
    backend.server.close();
    await backend.shutdownAll();
  }

  t.after(async () => {
    await shutdownBackend();
    mockLlm.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. Before Swarm exists: GET /swarm returns inactive, /state has hasSwarm=false
  const beforeSwarm = (await (await fetch(`${base}/api/sessions/S1/swarm`)).json()) as any;
  assert.deepEqual(beforeSwarm, { active: false, snapshot: null });
  const beforeState = (await (await fetch(`${base}/api/sessions/S1/state`)).json()) as any;
  assert.equal(beforeState.hasSwarm, false);

  // 2. Connect persistent SSE stream BEFORE /chat triggers /swarm
  sseCollector = await openSwarmSseCollector(`${base}/api/sessions/S1/swarm/events`);

  // 3. Activate Swarm via /swarm slash command on POST /chat
  const chatRes = await fetch(`${base}/api/sessions/S1/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "/swarm Explore dataset with EDA",
      workspaceDir,
    }),
  });
  assert.equal(chatRes.status, 200);
  const chatSseText = await chatRes.text();
  assert.match(chatSseText, /event: swarm_activated/);
  assert.match(chatSseText, /Spawned @eda\./);

  // 4. Initial /chat SSE is closed, yet persistent /swarm/events continues receiving worker + coordinator wakeup!
  await sseCollector.waitFor((list) =>
    list.some(
      (e) =>
        e.type === "swarm_coordinator_turn" &&
        e.phase === "end" &&
        e.finalText?.includes("1000 rows"),
    ),
  );
  assert.ok(sseCollector.events.some((e) => e.type === "swarm_snapshot"));
  assert.ok(sseCollector.events.some((e) => e.type === "swarm_worker_event" && e.workerName === "eda"));
  assert.ok(sseCollector.events.some((e) => e.type === "swarm_board_message"));

  // 5. Check GET /state & GET /swarm
  const stateJson = (await (await fetch(`${base}/api/sessions/S1/state`)).json()) as any;
  assert.equal(stateJson.hasSwarm, true);
  assert.equal(stateJson.swarmSummary.title, "Web Swarm Demo");
  assert.equal(stateJson.swarmSummary.totalMembers, 2);

  const swarmJson = (await (await fetch(`${base}/api/sessions/S1/swarm`)).json()) as any;
  assert.equal(swarmJson.active, true);
  assert.equal(swarmJson.snapshot.title, "Web Swarm Demo");

  // 6. Human-in-the-loop POST /swarm/board with targetMember wakes @eda -> wakes @coordinator
  const boardRes = await fetch(`${base}/api/sessions/S1/swarm/board`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: "Add correlation heatmap",
      targetMember: "eda",
    }),
  });
  assert.equal(boardRes.status, 200);
  const boardBody = (await boardRes.json()) as any;
  assert.deepEqual(boardBody.awakened, ["eda"]);
  assert.match(boardBody.message.content, /@eda/);

  await sseCollector.waitFor((list) =>
    list.some(
      (e) =>
        e.type === "swarm_coordinator_turn" &&
        e.phase === "end" &&
        e.finalText?.includes("heatmap update"),
    ),
  );

  // 7. Model switch, abort, kill, and stop endpoints
  const modelRes = await fetch(`${base}/api/sessions/S1/swarm/workers/eda/model`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "local", model: "mock" }),
  });
  assert.equal(modelRes.status, 200);
  assert.deepEqual(((await modelRes.json()) as any).member.model, {
    provider: "local",
    model: "mock",
  });

  const abortRes = await fetch(`${base}/api/sessions/S1/swarm/workers/eda/abort`, {
    method: "POST",
  });
  assert.equal(abortRes.status, 200);
  assert.deepEqual(await abortRes.json(), { aborted: false });

  const killRes = await fetch(`${base}/api/sessions/S1/swarm/workers/eda`, {
    method: "DELETE",
  });
  assert.equal(killRes.status, 200);
  const killBody = (await killRes.json()) as any;
  assert.equal(killBody.killed, true);
  assert.equal(killBody.member.state, "killed");

  const stopRes = await fetch(`${base}/api/sessions/S1/swarm/stop`, { method: "POST" });
  assert.equal(stopRes.status, 200);
  assert.deepEqual(await stopRes.json(), { stopped: true });

  // 8. Restart server: persisted Swarm reloads with coordinator stopped & eda killed
  await shutdownBackend();
  backend = createBackendServer(config);
  base = await listen(backend.server);

  const afterRestartState = (await (await fetch(`${base}/api/sessions/S1/state`)).json()) as any;
  assert.equal(afterRestartState.hasSwarm, true);
  const afterRestartSwarm = (await (await fetch(`${base}/api/sessions/S1/swarm`)).json()) as any;
  assert.equal(afterRestartSwarm.active, true);
  assert.equal(
    afterRestartSwarm.snapshot.members.find((m: any) => m.name === "coordinator").state,
    "stopped",
  );
  assert.equal(
    afterRestartSwarm.snapshot.members.find((m: any) => m.name === "eda").state,
    "killed",
  );

  // 9. DELETE /api/sessions/S1 disposes and removes persisted Swarm
  const delRes = await fetch(`${base}/api/sessions/S1`, { method: "DELETE" });
  assert.equal(delRes.status, 200);
  const afterDeleteSwarm = (await (await fetch(`${base}/api/sessions/S1/swarm`)).json()) as any;
  assert.deepEqual(afterDeleteSwarm, { active: false, snapshot: null });
});
