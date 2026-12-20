import type { ExperimentEntry, SessionRecord } from "./types";

export function workspaceKey(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^(?:[A-Za-z]:|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function groupSessions(sessions: SessionRecord[]) {
  const groups = new Map<string, { name: string; workspaceDir: string; items: SessionRecord[] }>();
  for (const item of sessions) {
    const key = item.temporary ? "" : workspaceKey(item.workspaceDir);
    const group = groups.get(key) ?? { name: item.workspaceName, workspaceDir: item.workspaceDir, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.entries()).sort(([a], [b]) => Number(!a) - Number(!b));
}

export function sessionExperiments(session: SessionRecord) {
  const ids = new Set([session.id, session.nativeId, session.metrics?.sessionId].filter(Boolean));
  return session.experiments.filter(exp => {
    const webSessionId = typeof exp.web_session_id === "string" ? exp.web_session_id.trim() : "";
    if (webSessionId) return webSessionId === session.id;
    return exp.session_id ? ids.has(exp.session_id) : Boolean(exp.run_id && exp.run_id === session.metrics?.runId);
  });
}

// Only rank validation scores with a known direction. Test data stays out of selection.
export function compareExperiments(rows: ExperimentEntry[], metric?: string) {
  const keys = new Set(rows.flatMap(row => Object.keys(row.cv_metrics ?? {})));
  const metrics = [...keys].filter(key => rows.some(row => Number.isFinite(row.cv_metrics?.[key])));
  const selected = metric && metrics.includes(metric) ? metric : metrics[0];
  const name = selected?.toLowerCase().replace(/^(?:cv_|mean_)/, "");
  const lower = /^(rmse|mse|mae|mape|rmsle|log_?loss|loss|error)$/.test(name);
  const higher = /^(f1(?:_score|_macro|_micro|_weighted)?|accuracy|acc|auc|roc_auc|r2|precision|recall|balanced_accuracy|average_precision)$/.test(name);
  const scored = rows.filter(row => Number.isFinite(row.cv_metrics?.[selected]));
  const score = (row: ExperimentEntry) => row.cv_metrics![selected];
  const best = (!lower && !higher) || !scored.length ? undefined :
    scored.reduce((a, b) => (lower ? score(b) < score(a) : score(b) > score(a)) ? b : a);
  return { metrics, selected, best, lower, scored: scored.length };
}
