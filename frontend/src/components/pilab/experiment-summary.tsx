"use client";

import type { Dispatch, SetStateAction } from "react";
import { ChevronRight, Trophy } from "lucide-react";
import type { SessionRecord } from "@/lib/types";
import { compareExperiments, sessionExperiments } from "@/lib/workbench";
import { cn } from "@/lib/utils";

function format(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("zh-CN", { maximumSignificantDigits: 6 }) : "—";
}

function Scores({ label, values }: { label: string; values?: Record<string, number> }) {
  if (!values || !Object.keys(values).length) return null;
  return <div className="flex flex-wrap gap-x-3 gap-y-1">
    <span className="text-muted-foreground">{label}</span>
    {Object.entries(values).map(([k, v]) => <span key={k}>{k} <b className="font-mono">{format(v)}</b></span>)}
  </div>;
}

export interface ExperimentFilter {
  workspace: boolean;
  metric?: string;
}

export function ExperimentSummary({ session, compact = false, filter, setFilter }: {
  session: SessionRecord;
  compact?: boolean;
  filter: ExperimentFilter;
  setFilter: Dispatch<SetStateAction<ExperimentFilter>>;
}) {
  const { workspace, metric } = filter;
  const own = sessionExperiments(session);
  const rows = workspace ? session.experiments : own;
  const ownRows = new Set(own);
  const { metrics, selected, best, lower, scored } = compareExperiments(rows, metric);
  return (
    <section className="space-y-3 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">模型实验</h3>
        <div className="flex rounded-lg bg-secondary p-0.5">
          {[false, true].map(all => (
            <button key={String(all)} type="button" aria-pressed={workspace === all}
              className={cn("rounded-md px-2 py-1 text-[11px]", workspace === all ? "bg-background shadow-xs" : "text-muted-foreground")}
              onClick={() => setFilter({ ...filter, workspace: all })}>
              {all ? `工作区 ${session.experiments.length}` : `本对话 ${own.length}`}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-5 text-center leading-relaxed text-muted-foreground">
          {session.experiments.length ? "本对话暂无匹配记录。可切换到工作区查看其他对话及未标明来源的实验。" :
            session.id && !session.localDraft ? "暂无实验记录。完成建模并写入实验日志后，可在这里对比结果。" : "选择对话后可查看模型实验。"}
        </div>
      ) : (
        <>
          {metrics.length > 0 && <label className="flex items-center justify-between gap-3 text-muted-foreground">
            对比指标 · 交叉验证
            <select className="max-w-[55%] rounded-md border bg-background px-2 py-1 text-foreground"
              value={selected} onChange={e => setFilter({ ...filter, metric: e.target.value })}>
              {metrics.map(key => <option key={key}>{key}</option>)}
            </select>
          </label>}
          {best ? (
            <div className="rounded-xl border border-brand/25 bg-brand/5 p-3.5">
              <div className="flex items-center gap-1.5 text-brand">
                <Trophy className="size-3.5" />{scored > 1 ? "当前最优" : "当前结果"} · {selected} 越{lower ? "低" : "高"}越好
              </div>
              <div className="mt-2 flex flex-wrap items-baseline justify-between gap-1.5">
                <span className="text-sm font-semibold">{best.model} · {best.exp_id}</span>
                <span className="font-mono text-lg font-semibold">{format(best.cv_metrics?.[selected])}</span>
              </div>
              <Scores label="测试集" values={best.test_metrics} />
            </div>
          ) : <p className="text-muted-foreground">缺少可排序的交叉验证指标，暂不推荐最佳模型。</p>}
          {workspace && <p className="text-muted-foreground">包含其他对话和未标明来源的记录。仅在任务、数据和划分一致时比较分数。</p>}
          {!compact && <div className="divide-y rounded-xl border bg-card/50">
            {rows.map((row, i) => (
              <details key={i} className="group/row px-3 py-2.5">
                <summary className="flex cursor-pointer list-none items-center gap-2">
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground group-open/row:rotate-90" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{row.model || "未命名模型"}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {row.exp_id} {row.worker_name} {workspace && (ownRows.has(row) ? "· 本对话" : row.session_id ? "· 其他对话" : "· 来源未标明")}
                    </div>
                  </div>
                  {selected && <span className={cn("font-mono", best === row && "text-brand")}>{format(row.cv_metrics?.[selected])}</span>}
                </summary>
                <div className="mt-3 space-y-2 leading-relaxed">
                  <Scores label="交叉验证" values={row.cv_metrics} />
                  <Scores label="测试集" values={row.test_metrics} />
                  {row.features && <p>特征　{String(row.features)}</p>}
                  {row.preprocessing && <p>预处理　{String(row.preprocessing)}</p>}
                  {row.params && <p>参数　{JSON.stringify(row.params)}</p>}
                  {row.notes && <p>{String(row.notes)}</p>}
                  {row.issues && <p className="text-amber-600 dark:text-amber-400">{String(row.issues)}</p>}
                  {row.timestamp && <p className="text-muted-foreground">{row.timestamp}</p>}
                </div>
              </details>
            ))}
          </div>}
        </>
      )}
    </section>
  );
}

export function RunStats({ session }: { session: SessionRecord }) {
  const m = session.metrics;
  if (!m) return null;
  const execution = m.codeExecutions;
  const entries = [
    ["耗时", format(m.durationMs / 1000) + " 秒"],
    ["工具调用", format(m.totalToolCalls) + " 次"],
    ["Token", format(m.tokens.total)],
    ["估算费用", "$" + format(m.estimatedCostUsd)],
    ["代码执行成功", execution.total ? `${execution.succeeded} / ${execution.total}` : "未执行"],
    ["失败后重试成功", format(execution.selfCorrectionCount) + " 次"],
  ];
  return <details className="group/stats rounded-xl border bg-card/50 p-3.5 text-xs">
    <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
      <ChevronRight className="size-3.5 text-muted-foreground group-open/stats:rotate-90" />
      最近运行统计 · Token 与费用
    </summary>
    <dl className="mt-3 space-y-2">
      {entries.map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-2">
        <dt className="text-muted-foreground">{label}</dt><dd className="font-mono">{value}</dd>
      </div>)}
    </dl>
  </details>;
}
