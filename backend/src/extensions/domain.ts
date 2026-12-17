import type { ExtensionFactory, Skill } from "@earendil-works/pi-coding-agent";
import type { SessionContext } from "../core/session-context.js";
import type { PiLabStreamEvent } from "../events.js";
import { buildCustomTools } from "../tools/index.js";

export function domainExtensions(ctx: SessionContext, skills: Skill[], emit: (event: PiLabStreamEvent) => void) {
  const config = ctx.config;
  const tools = buildCustomTools({
    sessionId: ctx.sessionId,
    sessionWorkspace: ctx.cwd,
    runtimeClient: ctx.client,
    get kernelId() {
      return ctx.kernelId;
    },
    get planDir() {
      return ctx.planDir;
    },
    get runId() {
      return ctx.tracker.runId;
    },
    enableCustomTools: config.enableCustomTools,
    enabledTools: config.enabledTools,
    onPlanUpdate: (plan) => emit({ type: "plan_update", plan }),
    onArtifactRegistered: (artifact, artifacts) => emit({ type: "artifact_registered", artifact, artifacts }),
  });
  const activeTools = ["read", "write", "edit", "bash", ...tools.map((t) => t.name)];
  const dataScience: ExtensionFactory = (pi) => {
    for (const tool of tools) pi.registerTool(tool);
  };
  const lifecycle: ExtensionFactory = (pi) => {
    pi.on("session_tree", async () => ctx.branch());
    pi.on("session_shutdown", async (event) => {
      if (event.reason !== "reload") await ctx.close();
    });
  };
  const telemetry: ExtensionFactory = (pi) => {
    pi.on("tool_execution_start", (event) => ctx.tracker.handleEvent(event));
    pi.on("tool_execution_end", (event) => ctx.tracker.handleEvent(event));
    pi.on("agent_settled", () => {
      ctx.save(true);
    });
  };
  const policy: ExtensionFactory = (pi) => {
    pi.on("before_agent_start", (event) => {
      ctx.startPrompt();
      if (!tools.length && !skills.length) return;
      const guidance = [
        "You are PiLab, a data science agent. Only use enabled capabilities.",
        "Active tools: " + pi.getActiveTools().join(", "),
        skills.length && "Follow relevant skills: " + skills.map((s) => s.name).join(", "),
        skills.length && "Split data before fitting. Use a pipeline and fix random_state=42.",
        "Append experiment_log.jsonl records in one write with session_id=" +
          ctx.sessionId +
          " and run_id=" +
          ctx.tracker.runId +
          ". Use run-specific output names; never overwrite other runs.",
        pi.getActiveTools().includes("execute_python") &&
          !ctx.client.generation(ctx.kernelId) &&
          "Fresh kernel. No previous Python variables are available. Rebuild from workspace files.",
      ].filter(Boolean);
      return { systemPrompt: [event.systemPrompt, ...guidance].join("\n") };
    });
  };
  return { activeTools, factories: [dataScience, lifecycle, telemetry, policy] };
}
