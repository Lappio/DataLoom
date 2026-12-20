import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DataScienceAgentHandle, PiLabStreamEvent } from "../src/agent.js";
import { loadConfig } from "../src/config.js";
import { createBackendServer } from "../src/server.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeHandleControls {
  handle: DataScienceAgentHandle;
  setModelCalls: Array<{ provider: string; model: string; forceRefresh?: boolean }>;
  runPromptCalls: string[];
  disposeCount: () => number;
  setHandlers: (handlers: {
    setModel?: (
      provider: string,
      model: string,
      opts?: { forceRefresh?: boolean },
    ) => Promise<{ provider: string; model: string }>;
    runPrompt?: (prompt: string) => Promise<void>;
  }) => void;
}

function makeFakeHandle(
  sessionId: string,
  workspaceDir: string,
  pilabHomeDir: string,
  onEvent?: (ev: PiLabStreamEvent) => void,
): FakeHandleControls {
  fs.mkdirSync(workspaceDir, { recursive: true });
  let resolvedModel: { provider: string; model: string } | null = {
    provider: "openai",
    model: "gpt-4o-mini",
  };
  let disposed = 0;
  const setModelCalls: Array<{ provider: string; model: string; forceRefresh?: boolean }> = [];
  const runPromptCalls: string[] = [];
  let customSetModel:
    | ((
        provider: string,
        model: string,
        opts?: { forceRefresh?: boolean },
      ) => Promise<{ provider: string; model: string }>)
    | undefined;
  let customRunPrompt: ((prompt: string) => Promise<void>) | undefined;

  const config = loadConfig({ pilabHomeDir, workspaceRoot: workspaceDir });
  const handle = {
    sessionId,
    sessionWorkspace: workspaceDir,
    metricsDir: workspaceDir,
    planDir: workspaceDir,
    config,
    activeTools: [],
    activeSkills: [],
    hasConfiguredAuth: true,
    get resolvedModel() {
      return resolvedModel;
    },
    async setModel(provider: string, model: string, opts?: { forceRefresh?: boolean }) {
      setModelCalls.push({ provider, model, forceRefresh: opts?.forceRefresh });
      if (customSetModel) {
        const next = await customSetModel(provider, model, opts);
        resolvedModel = next;
        return next;
      }
      resolvedModel = { provider, model };
      return resolvedModel;
    },
    async runPrompt(prompt: string) {
      runPromptCalls.push(prompt);
      if (customRunPrompt) {
        await customRunPrompt(prompt);
      }
      onEvent?.({ type: "done", finalText: `ok:${prompt}`, metrics: {} as never });
      return { finalText: `ok:${prompt}`, metrics: {} as never };
    },
    async abort() {},
    async cleanup() {
      disposed += 1;
    },
    async dispose() {
      disposed += 1;
    },
  } as unknown as DataScienceAgentHandle;

  return {
    handle,
    setModelCalls,
    runPromptCalls,
    disposeCount: () => disposed,
    setHandlers(handlers) {
      customSetModel = handlers.setModel;
      customRunPrompt = handlers.runPrompt;
    },
  };
}

async function startMockedServer(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-concurrency-"));
  const home = path.join(root, "home");
  const created = new Map<string, FakeHandleControls[]>();

  const backend = createBackendServer(
    {
      pilabHomeDir: home,
      workspaceRoot: root,
    },
    {
      createSession: async (opts) => {
        const ws = opts.workspaceDir ?? path.join(root, opts.sessionId);
        const ctrl = makeFakeHandle(opts.sessionId, ws, home, opts.onEvent);
        const list = created.get(opts.sessionId) ?? [];
        list.push(ctrl);
        created.set(opts.sessionId, list);
        return ctrl.handle;
      },
    },
  );

  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const base = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;

  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const authHeaders = { "X-PiLab-Token": backend.authToken };
  const jsonAuthHeaders = { "content-type": "application/json", "X-PiLab-Token": backend.authToken };
  const authedFetch = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("X-PiLab-Token")) headers.set("X-PiLab-Token", backend.authToken);
    return fetch(url, { ...init, headers });
  };

  return { base, root, created, authHeaders, jsonAuthHeaders, authedFetch };
}

test("POST /api/sessions/:id/chat rejects concurrent chat with 409 during async setModel", async (t) => {
  const { base, created, authedFetch } = await startMockedServer(t);
  const createRes = await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-toctou" }),
  });
  assert.equal(createRes.status, 200);
  const ctrl = created.get("s-toctou")![0];

  const enteredSetModel = deferred<void>();
  const releaseSetModel = deferred<void>();
  ctrl.setHandlers({
    setModel: async (provider, model) => {
      enteredSetModel.resolve();
      await releaseSetModel.promise;
      return { provider, model };
    },
  });

  const chat1Promise = authedFetch(`${base}/api/sessions/s-toctou/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "first", provider: "openai", model: "gpt-4o" }),
  });

  await enteredSetModel.promise;

  // Concurrent request while chat1 is still awaiting setModel MUST get 409
  const chat2Res = await authedFetch(`${base}/api/sessions/s-toctou/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "second" }),
  });
  assert.equal(chat2Res.status, 409);

  releaseSetModel.resolve();
  const chat1Res = await chat1Promise;
  assert.equal(chat1Res.status, 200);
  const sseBody = await chat1Res.text();
  assert.match(sseBody, /ok:first/);
  assert.deepEqual(ctrl.runPromptCalls, ["first"]);
});

test("POST /api/sessions/:id/chat returns 500 JSON and releases busy when setModel fails", async (t) => {
  const { base, created, authedFetch } = await startMockedServer(t);
  await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-err" }),
  });
  const ctrl = created.get("s-err")![0];

  ctrl.setHandlers({
    setModel: async () => {
      throw new Error("invalid model choice");
    },
  });

  const failRes = await authedFetch(`${base}/api/sessions/s-err/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "boom", provider: "openai", model: "missing-model" }),
  });
  assert.equal(failRes.status, 500);
  assert.match(failRes.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await failRes.json(), { error: "invalid model choice" });

  // Verify entry.busy was cleanly released
  ctrl.setHandlers({});
  const nextRes = await authedFetch(`${base}/api/sessions/s-err/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "recovered" }),
  });
  assert.equal(nextRes.status, 200);
  assert.match(await nextRes.text(), /ok:recovered/);
});

test("chat ends SSE before flushPendingModel while holding busy until flush completes", async (t) => {
  const { base, created, authedFetch } = await startMockedServer(t);
  await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-flush" }),
  });
  const ctrl = created.get("s-flush")![0];

  const enteredRunPrompt = deferred<void>();
  const releaseRunPrompt = deferred<void>();
  const enteredFlushSetModel = deferred<void>();
  const releaseFlushSetModel = deferred<void>();

  ctrl.setHandlers({
    runPrompt: async () => {
      enteredRunPrompt.resolve();
      await releaseRunPrompt.promise;
    },
    setModel: async (provider, model) => {
      enteredFlushSetModel.resolve();
      await releaseFlushSetModel.promise;
      return { provider, model };
    },
  });

  const chat1Promise = authedFetch(`${base}/api/sessions/s-flush/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "turn1" }),
  });
  await enteredRunPrompt.promise;

  // Trigger syncSessionsToModel while session is busy -> queues pendingModel
  const settingsRes = await authedFetch(`${base}/api/settings/providers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      providerId: "openai",
      apiKey: "sk-test-1234",
      modelId: "gpt-4o",
      setAsDefault: true,
    }),
  });
  assert.equal(settingsRes.status, 200);

  // Release runPrompt: SSE stream MUST finish BEFORE flushPendingModel resolves
  releaseRunPrompt.resolve();
  const chat1Res = await chat1Promise;
  assert.equal(chat1Res.status, 200);
  const sseText = await chat1Res.text();
  assert.match(sseText, /ok:turn1/);

  // Confirm flushPendingModel is currently running and STILL holds entry.busy
  await enteredFlushSetModel.promise;
  const concurrentDuringFlush = await authedFetch(`${base}/api/sessions/s-flush/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "during-flush" }),
  });
  assert.equal(concurrentDuringFlush.status, 409);

  // Release flushPendingModel -> busy becomes false and next chat succeeds
  ctrl.setHandlers({});
  releaseFlushSetModel.resolve();
  await new Promise((r) => setTimeout(r, 25));

  const afterFlush = await authedFetch(`${base}/api/sessions/s-flush/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "after-flush" }),
  });
  assert.equal(afterFlush.status, 200);
  assert.match(await afterFlush.text(), /ok:after-flush/);
});

test("syncSessionsToModel failure does not dispose a session that became busy or was replaced", async (t) => {
  const { base, created, authedFetch } = await startMockedServer(t);
  await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-busy-race" }),
  });
  await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-replaced-race" }),
  });

  const busyCtrl = created.get("s-busy-race")![0];
  const replacedCtrl = created.get("s-replaced-race")![0];

  const syncEnteredBusy = deferred<void>();
  const syncFailBusy = deferred<void>();
  const runPromptEntered = deferred<void>();
  const runPromptRelease = deferred<void>();

  busyCtrl.setHandlers({
    setModel: async () => {
      syncEnteredBusy.resolve();
      await syncFailBusy.promise;
      throw new Error("cannot switch while busy");
    },
    runPrompt: async () => {
      runPromptEntered.resolve();
      await runPromptRelease.promise;
    },
  });

  const syncEnteredReplaced = deferred<void>();
  const syncFailReplaced = deferred<void>();
  replacedCtrl.setHandlers({
    setModel: async () => {
      syncEnteredReplaced.resolve();
      await syncFailReplaced.promise;
      throw new Error("stale session switch failed");
    },
  });

  // Start POST /api/settings/providers which iterates sessions in order (s-busy-race then s-replaced-race)
  const settingsPromise = authedFetch(`${base}/api/settings/providers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      providerId: "openai",
      apiKey: "sk-test-5678",
      modelId: "gpt-4o",
      setAsDefault: true,
    }),
  });

  // 1) s-busy-race enters syncSessionsToModel's setModel; before it fails, a chat makes it busy
  await syncEnteredBusy.promise;
  const activeChatPromise = authedFetch(`${base}/api/sessions/s-busy-race/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "active-chat", provider: "openai", model: "gpt-4o-mini" }),
  });
  await runPromptEntered.promise;
  // Now fail syncSessionsToModel's setModel -> MUST NOT dispose or delete s-busy-race!
  syncFailBusy.resolve();

  // 2) s-replaced-race enters syncSessionsToModel's setModel; delete & recreate s-replaced-race before it fails
  await syncEnteredReplaced.promise;
  const delRes = await authedFetch(`${base}/api/sessions/s-replaced-race`, { method: "DELETE" });
  assert.equal(delRes.status, 200);
  const disposedByDelete = replacedCtrl.disposeCount();
  assert.equal(disposedByDelete, 1);

  const recreateRes = await authedFetch(`${base}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s-replaced-race" }),
  });
  assert.equal(recreateRes.status, 200);
  const replacementCtrl = created.get("s-replaced-race")![1];

  // Now fail old replacedCtrl's setModel -> MUST NOT dispose old handle again or delete replacement session!
  syncFailReplaced.resolve();

  const settingsRes = await settingsPromise;
  assert.equal(settingsRes.status, 200);

  runPromptRelease.resolve();
  const activeChatRes = await activeChatPromise;
  assert.equal(activeChatRes.status, 200);
  assert.match(await activeChatRes.text(), /ok:active-chat/);

  // Verify neither s-busy-race nor the replacement s-replaced-race was disposed or removed
  assert.equal(busyCtrl.disposeCount(), 0);
  assert.equal(replacedCtrl.disposeCount(), 1);
  assert.equal(replacementCtrl.disposeCount(), 0);

  const listRes = await authedFetch(`${base}/api/sessions`);
  const listed = (await listRes.json()) as { sessions: Array<{ sessionId: string }> };
  const activeIds = listed.sessions.map((s) => s.sessionId).sort();
  assert.deepEqual(activeIds, ["s-busy-race", "s-replaced-race"]);
});
