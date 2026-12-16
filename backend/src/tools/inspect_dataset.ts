import fs from "node:fs";
import path from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { resolveSafeWorkspacePath } from "../config.js";
import { PythonRuntimeClient } from "../runtime-client.js";

export interface InspectDatasetToolContext {
  sessionId: string;
  sessionWorkspace: string;
  runtimeClient: PythonRuntimeClient;
}

const InspectDatasetParams = Type.Object({
  file_path: Type.String({
    description: "Workspace-relative path to a CSV, TSV, Excel (.xlsx/.xls), or Parquet file.",
  }),
  sheet_name: Type.Optional(
    Type.String({
      description: "Optional Excel sheet name (defaults to the first sheet).",
    }),
  ),
  sample_rows: Type.Optional(
    Type.Integer({
      description: "Number of head sample rows to display (default: 5, max: 20).",
      minimum: 1,
      maximum: 20,
    }),
  ),
});

export interface DatasetSummary {
  file_path: string;
  file_size_bytes: number;
  rows: number;
  columns: number;
  duplicate_rows: number;
  column_profiles: Array<{
    name: string;
    dtype: string;
    missing_count: number;
    missing_pct: number;
    nunique: number;
    sample_values: unknown[];
    numeric_stats?: {
      mean: number | null;
      std: number | null;
      min: number | null;
      max: number | null;
    };
  }>;
  head_samples: Record<string, unknown>[];
}

function buildInspectionPythonCode(
  relativePosixPath: string,
  sheetName: string | undefined,
  sampleRows: number,
): string {
  const pathLit = JSON.stringify(relativePosixPath);
  const sheetLit = sheetName ? JSON.stringify(sheetName) : "None";
  return `
import json as _pilab_json
import os as _pilab_os
import pandas as _pilab_pd
import numpy as _pilab_np

_pilab_path = ${pathLit}
_pilab_sheet = ${sheetLit}
_pilab_sample_rows = ${sampleRows}

def _pilab_safe_val(v):
    if v is None or (isinstance(v, float) and _pilab_np.isnan(v)):
        return None
    if isinstance(v, (_pilab_np.integer,)):
        return int(v)
    if isinstance(v, (_pilab_np.floating,)):
        return round(float(v), 6)
    if isinstance(v, (_pilab_np.bool_,)):
        return bool(v)
    s = str(v)
    return s if len(s) <= 80 else s[:77] + "..."

try:
    _pilab_ext = _pilab_os.path.splitext(_pilab_path)[1].lower()
    if _pilab_ext in (".xlsx", ".xls"):
        _pilab_df = _pilab_pd.read_excel(_pilab_path, sheet_name=0 if _pilab_sheet is None else _pilab_sheet)
    elif _pilab_ext == ".parquet":
        _pilab_df = _pilab_pd.read_parquet(_pilab_path)
    elif _pilab_ext == ".tsv":
        _pilab_df = _pilab_pd.read_csv(_pilab_path, sep="\\t")
    else:
        _pilab_df = None
        for _pilab_enc in ("utf-8", "utf-8-sig", "gbk", "latin1"):
            try:
                _pilab_df = _pilab_pd.read_csv(_pilab_path, encoding=_pilab_enc)
                break
            except UnicodeDecodeError:
                continue
        if _pilab_df is None:
            raise ValueError("Unable to decode CSV file with utf-8/gbk/latin1")

    _pilab_rows, _pilab_cols = _pilab_df.shape
    _pilab_profiles = []
    for _pilab_col in _pilab_df.columns:
        _pilab_s = _pilab_df[_pilab_col]
        _pilab_miss = int(_pilab_s.isna().sum())
        _pilab_miss_pct = round((_pilab_miss / _pilab_rows * 100.0), 2) if _pilab_rows > 0 else 0.0
        _pilab_non_null = _pilab_s.dropna()
        _pilab_entry = {
            "name": str(_pilab_col),
            "dtype": str(_pilab_s.dtype),
            "missing_count": _pilab_miss,
            "missing_pct": _pilab_miss_pct,
            "nunique": int(_pilab_s.nunique(dropna=True)),
            "sample_values": [_pilab_safe_val(x) for x in _pilab_non_null.head(3).tolist()],
        }
        if _pilab_pd.api.types.is_numeric_dtype(_pilab_s) and not _pilab_pd.api.types.is_bool_dtype(_pilab_s):
            _pilab_entry["numeric_stats"] = {
                "mean": _pilab_safe_val(_pilab_non_null.mean()) if len(_pilab_non_null) else None,
                "std": _pilab_safe_val(_pilab_non_null.std()) if len(_pilab_non_null) > 1 else None,
                "min": _pilab_safe_val(_pilab_non_null.min()) if len(_pilab_non_null) else None,
                "max": _pilab_safe_val(_pilab_non_null.max()) if len(_pilab_non_null) else None,
            }
        _pilab_profiles.append(_pilab_entry)

    _pilab_head = [
        {str(k): _pilab_safe_val(v) for k, v in row.items()}
        for row in _pilab_df.head(_pilab_sample_rows).to_dict(orient="records")
    ]
    _pilab_summary = {
        "file_path": _pilab_path,
        "file_size_bytes": _pilab_os.path.getsize(_pilab_path),
        "rows": int(_pilab_rows),
        "columns": int(_pilab_cols),
        "duplicate_rows": int(_pilab_df.duplicated().sum()),
        "column_profiles": _pilab_profiles,
        "head_samples": _pilab_head,
    }
    print("__PILAB_INSPECT_JSON__" + _pilab_json.dumps(_pilab_summary, ensure_ascii=False))
finally:
    for _pilab_k in list(globals().keys()):
        if _pilab_k.startswith("_pilab_"):
            del globals()[_pilab_k]
`;
}

function formatSummaryForLLM(summary: DatasetSummary): string {
  const lines: string[] = [];
  const sizeKb = (summary.file_size_bytes / 1024).toFixed(1);
  lines.push(`# Dataset Overview: ${summary.file_path}`);
  lines.push(
    `- Shape: **${summary.rows} rows × ${summary.columns} columns** (${sizeKb} KB) | Exact duplicate rows: ${summary.duplicate_rows}`,
  );
  lines.push("");
  lines.push("## Column Schema & Missingness");
  lines.push("| Column | Dtype | Missing | Missing % | NUnique | Summary / Samples |");
  lines.push("| :--- | :--- | ---: | ---: | ---: | :--- |");
  for (const col of summary.column_profiles) {
    const extra = col.numeric_stats
      ? `min=${col.numeric_stats.min}, max=${col.numeric_stats.max}, mean=${col.numeric_stats.mean}`
      : `samples=${JSON.stringify(col.sample_values)}`;
    lines.push(
      `| ${col.name} | ${col.dtype} | ${col.missing_count} | ${col.missing_pct}% | ${col.nunique} | ${extra} |`,
    );
  }
  lines.push("");
  lines.push(`## First ${summary.head_samples.length} Rows`);
  lines.push("```json");
  lines.push(JSON.stringify(summary.head_samples, null, 2));
  lines.push("```");
  return lines.join("\n");
}

export function createInspectDatasetTool(toolCtx: InspectDatasetToolContext) {
  return defineTool({
    name: "inspect_dataset",
    label: "Inspect Dataset",
    description:
      "Safely inspect a CSV, TSV, Excel, or Parquet dataset in the session workspace and return row/column counts, column dtypes, missing rates, basic statistics, and the first 5 sample rows without overflowing the context window.",
    promptSnippet:
      "Safely inspect CSV/Excel schema, shape, missingness, and first 5 rows without blowing up context.",
    promptGuidelines: [
      "ALWAYS call inspect_dataset before reading or processing any tabular dataset file; never dump raw CSV files directly with read.",
    ],
    parameters: InspectDatasetParams,
    async execute(_toolCallId, params, signal) {
      const absPath = resolveSafeWorkspacePath(toolCtx.sessionWorkspace, params.file_path);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
        throw new Error(`Dataset file not found in session workspace: ${params.file_path}`);
      }

      const relPosix = path.relative(toolCtx.sessionWorkspace, absPath).split(path.sep).join("/");
      const sampleRows = params.sample_rows ?? 5;
      const code = buildInspectionPythonCode(relPosix, params.sheet_name, sampleRows);
      const res = await toolCtx.runtimeClient.execute(
        toolCtx.sessionId,
        code,
        60,
        signal,
        toolCtx.sessionWorkspace,
      );

      if (res.status !== "ok") {
        const errMsg = res.error
          ? `${res.error.ename}: ${res.error.evalue}`
          : res.stderr || "Unknown inspection error";
        throw new Error(`Failed to inspect dataset "${relPosix}": ${errMsg}`);
      }

      const marker = "__PILAB_INSPECT_JSON__";
      const markerIdx = res.stdout.indexOf(marker);
      if (markerIdx === -1) {
        throw new Error(`Dataset inspection returned unexpected output: ${res.stdout}`);
      }

      const jsonStr = res.stdout.slice(markerIdx + marker.length).trim();
      const summary = JSON.parse(jsonStr) as DatasetSummary;
      return {
        content: [{ type: "text", text: formatSummaryForLLM(summary) }],
        details: summary,
      };
    },
  });
}
