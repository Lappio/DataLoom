import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type KernelExecutionResult, PythonRuntimeClient } from "../runtime-client.js";

export interface ExecutePythonToolContext {
  sessionId: string;
  sessionWorkspace?: string;
  runtimeClient: PythonRuntimeClient;
}

const ExecutePythonParams = Type.Object({
  code: Type.String({
    description:
      "Python code to execute in the persistent session Jupyter kernel. Variables, DataFrames, and models persist across calls.",
  }),
  timeout: Type.Optional(
    Type.Number({
      description: "Execution timeout in seconds (default: 60, max: 600).",
      minimum: 1,
      maximum: 600,
    }),
  ),
});

export function formatExecutionResultForLLM(res: KernelExecutionResult): string {
  const sections: string[] = [];
  sections.push(
    `[Kernel Status: ${res.status} | Execution #${res.execution_count ?? "?"} | ${res.duration_ms}ms]`,
  );

  if (res.stdout.trim()) {
    sections.push(`--- stdout ---\n${res.stdout.trimEnd()}`);
  }
  if (res.result !== null && res.result.trim()) {
    sections.push(`--- result ---\n${res.result.trimEnd()}`);
  }
  if (res.stderr.trim()) {
    sections.push(`--- stderr ---\n${res.stderr.trimEnd()}`);
  }
  if (res.error) {
    const tb = res.error.traceback.length > 0 ? res.error.traceback.join("\n") : `${res.error.ename}: ${res.error.evalue}`;
    sections.push(`--- error (${res.error.ename}) ---\n${tb}`);
  }
  if (res.images.length > 0) {
    const imgLines = res.images.map(
      (img) => `- ${img.relative_path} (${img.source}, ${img.size_bytes} bytes)`,
    );
    sections.push(
      `--- captured_images (${res.images.length}) ---\n${imgLines.join("\n")}\nTip: Call register_artifact for important charts so they appear in the UI and final report.`,
    );
  }

  if (sections.length === 1) {
    sections.push("(No stdout or return value)");
  }
  return sections.join("\n\n");
}

export function createExecutePythonTool(toolCtx: ExecutePythonToolContext) {
  return defineTool({
    name: "execute_python",
    label: "Execute Python",
    description:
      "Run Python code in this session's persistent stateful Jupyter kernel. Variables, pandas DataFrames, preprocessing pipelines, and trained models remain in memory across calls. Automatically captures stdout, clean error tracebacks, and matplotlib charts.",
    promptSnippet:
      "Execute stateful Python code in an isolated Jupyter kernel (keeps DataFrames & models in memory, captures charts).",
    promptGuidelines: [
      "Prefer execute_python over bash for all data analysis, plotting, and modeling so DataFrames and trained models persist in memory.",
      "Always save plots under figures/ with dpi=120 and bbox_inches='tight', then call register_artifact on key figures.",
    ],
    parameters: ExecutePythonParams,
    async execute(_toolCallId, params, signal) {
      const timeout = params.timeout ?? 60;
      const res = await toolCtx.runtimeClient.execute(
        toolCtx.sessionId,
        params.code,
        timeout,
        signal,
        toolCtx.sessionWorkspace,
      );
      return {
        content: [{ type: "text", text: formatExecutionResultForLLM(res) }],
        details: res,
      };
    },
  });
}
