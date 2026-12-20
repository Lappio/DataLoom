import assert from "node:assert/strict";
import test from "node:test";
import type { SessionRecord } from "../src/lib/types";
const { groupSessions, workspaceKey, sessionExperiments, compareExperiments } =
  await import(new URL("../src/lib/workbench.ts", import.meta.url).href) as typeof import("../src/lib/workbench");

test("project identity uses full Windows paths and keeps temporary sessions separate", () => {
  assert.equal(workspaceKey("D:\\Data\\Demo\\"), workspaceKey("d:/data/demo"));
  assert.notEqual(workspaceKey("/data/Demo"), workspaceKey("/data/demo"));
  const groups = groupSessions(["D:/A/demo", "D:/B/demo", "d:/a/Demo/", "temp/a", "temp/b"]
    .map((workspaceDir, index) => ({ workspaceDir, workspaceName: "demo", temporary: index > 2 } as SessionRecord)));
  assert.deepEqual(groups.map(([key, group]) => [key, group.items.length]), [["d:/a/demo", 2], ["d:/b/demo", 1], ["", 2]]);
});

test("shared workspaces keep unrelated and untagged records out of the current session", () => {
  const session = { id: "web", nativeId: "native", metrics: { runId: "r" },
    experiments: [{ session_id: "web" }, { session_id: "native" }, { run_id: "r" }, {}, { session_id: "other", run_id: "r" }]
  } as SessionRecord;
  assert.deepEqual(sessionExperiments(session), session.experiments.slice(0, 3));
});

test("Swarm worker experiments under the same Web session are included in 本对话 while preserving legacy compatibility", () => {
  const coordBaseline = {
    exp_id: "exp_coord_001",
    web_session_id: "web_sess_1",
    session_id: "native_coord_1",
    run_id: "run_coord_1",
    model: "RidgeBaseline",
    cv_metrics: { mae: 20.9 },
  };
  const workerHuber = {
    exp_id: "exp_worker_002",
    web_session_id: "web_sess_1",
    session_id: "web_sess_1__huber",
    run_id: "run_worker_huber",
    worker_name: "huber",
    model: "HuberRegressor",
    cv_metrics: { mae: 3.02 },
  };
  const otherWebWorker = {
    exp_id: "exp_other_003",
    web_session_id: "web_sess_2",
    session_id: "web_sess_2__lgbm",
    run_id: "run_coord_1",
    worker_name: "lgbm",
    model: "LightGBM",
    cv_metrics: { mae: 1.5 },
  };
  const legacyNative = {
    exp_id: "exp_legacy_004",
    session_id: "native_coord_1",
    model: "LassoLegacy",
    cv_metrics: { mae: 12.4 },
  };
  const legacyRunOnly = {
    exp_id: "exp_legacy_005",
    run_id: "run_coord_1",
    model: "RunOnlyLegacy",
    cv_metrics: { mae: 15.0 },
  };
  const untagged = {
    exp_id: "exp_untagged_006",
    model: "Untagged",
    cv_metrics: { mae: 0.5 },
  };

  const session = {
    id: "web_sess_1",
    nativeId: "native_coord_1",
    metrics: { sessionId: "native_coord_1", runId: "run_coord_1" },
    experiments: [coordBaseline, workerHuber, otherWebWorker, legacyNative, legacyRunOnly, untagged],
  } as unknown as SessionRecord;

  const own = sessionExperiments(session);
  assert.deepEqual(own, [coordBaseline, workerHuber, legacyNative, legacyRunOnly]);
  const comparison = compareExperiments(own, "mae");
  assert.equal(comparison.best?.exp_id, "exp_worker_002");
  assert.equal(comparison.best?.model, "HuberRegressor");
  assert.equal(comparison.best?.cv_metrics?.mae, 3.02);
});

test("model choice uses only valid CV scores, with direction and unknown metric handling", () => {
  const rows = [
    { exp_id: "a", model: "A", cv_metrics: { f1: 0.7, rmse: 0.2, custom: 1 }, test_metrics: { f1: 0.99 } },
    { exp_id: "b", model: "B", cv_metrics: { f1: 0.8, rmse: 0.5, custom: 2 }, test_metrics: { f1: 0.4 } },
    { exp_id: "c", model: "C", test_metrics: { f1: 1 } },
  ];
  assert.equal(compareExperiments(rows, "f1").best?.model, "B");
  assert.equal(compareExperiments(rows, "rmse").best?.model, "A");
  assert.equal(compareExperiments(rows, "custom").best, undefined);
  assert.equal(compareExperiments([]).best, undefined);
});
