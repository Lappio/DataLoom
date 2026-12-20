import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionFactory, Skill } from "@earendil-works/pi-coding-agent";
import type { SessionContext } from "../core/session-context.js";
import type { PiLabStreamEvent } from "../events.js";
import type { SwarmRoleContext } from "../swarm/orchestrator.js";
import { buildCustomTools } from "../tools/index.js";
import { buildSwarmTools, SWARM_TOOL_NAMES } from "../tools/swarm.js";

function loadSwarmPlaybookText(skillsDir: string): string | null {
  try {
    const file = path.join(skillsDir, "swarm", "SKILL.md");
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf-8");
    return raw.replace(/^---[\s\S]*?---\s*/, "").trim();
  } catch {
    return null;
  }
}

function buildSwarmRoleGuidance(
  role: SwarmRoleContext,
  ctx: SessionContext,
  skillsDir: string,
  includePlaybook: boolean,
): string[] {
  const lines: string[] = [];
  if (role.role === "coordinator") {
    lines.push(
      "[Swarm Mode Active — Role: coordinator]",
      "You are the Coordinator of a DataLoom Multi-Agent Swarm.",
      "Use `swarm` (`title`, `overview`, `add`, `status`, `models`, `model`, `kill`), `swarm_post`, and `swarm_read_board` to orchestrate named workers.",
      "Start by setting the Swarm title and workGroups overview, then spawn orthogonal workers (e.g., `eda`, `fe`, `lgbm`, `evaluator`) with self-contained briefs and distinct output prefixes (`figures/<worker>_*.png`).",
      "After spawning workers, finish your turn cleanly; the orchestrator will automatically wake you when workers report back with `@coordinator`.",
    );
  } else {
    const parent = role.parentName || "coordinator";
    const ownerWebSessionId = ctx.webSessionId ?? role.orchestrator.sessionId;
    lines.push(
      `[Swarm Mode Active — Role: worker (@${role.memberName})]`,
      `You are Swarm worker "@${role.memberName}" (spawned by @${parent}).`,
      `You share workspaceDir with the Swarm and own an isolated stateful Jupyter Kernel (${role.memberName}).`,
      `Write figures with prefix "figures/${role.memberName}_*.png" and models with prefix "models/${role.memberName}_*.joblib" (or under "${role.outputSubdir || `workers/${role.memberName}`}"), and register key outputs with register_artifact.`,
      `Append experiment_log.jsonl records atomically in one write including "web_session_id": "${ownerWebSessionId}", "session_id": "${ctx.sessionId}", "run_id": "${ctx.tracker.runId}", and "worker_name": "${role.memberName}". Never overwrite reports/analysis_report.md unless explicitly assigned.`,
      `When finished or blocked, report back concisely via swarm_post mentioning @${parent}.`,
    );
  }
  if (includePlaybook) {
    const playbook = loadSwarmPlaybookText(skillsDir);
    if (playbook) {
      lines.push(playbook);
    }
  }
  return lines;
}

export function domainExtensions(
  ctx: SessionContext,
  skills: Skill[],
  emit: (event: PiLabStreamEvent) => void,
  options: { swarmRole?: SwarmRoleContext; allowDynamicSwarm?: boolean } = {},
) {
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

  let currentSwarmRole: SwarmRoleContext | undefined = options.swarmRole;
  let swarmRegistered = false;
  let capturedPi: ExtensionAPI | null = null;
  const hasSwarmSkillLoaded = skills.some((s) => s.name.toLowerCase() === "swarm");

  const registerSwarmTools = (pi: ExtensionAPI) => {
    if (swarmRegistered) return;
    const swarmTools = buildSwarmTools(() => currentSwarmRole);
    for (const tool of swarmTools) {
      pi.registerTool(tool);
    }
    swarmRegistered = true;
  };

  const baseActiveTools = ["read", "write", "edit", "bash", ...tools.map((t) => t.name)];
  // Include Swarm tool names in the SDK allowlist only when Swarm is active or dynamically
  // activatable (never in ablation experiments). While unregistered, Pi SDK drops them from
  // `_toolRegistry` and `activeTools`, so normal sessions never see or declare Swarm tools.
  const activeTools =
    currentSwarmRole || options.allowDynamicSwarm
      ? [...baseActiveTools, ...SWARM_TOOL_NAMES]
      : baseActiveTools;

  const dataScience: ExtensionFactory = (pi) => {
    capturedPi = pi;
    for (const tool of tools) pi.registerTool(tool);
    if (currentSwarmRole) {
      registerSwarmTools(pi);
    }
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
      if (!tools.length && !skills.length && !currentSwarmRole) return;
      const ownerWebSessionId = ctx.webSessionId ?? currentSwarmRole?.orchestrator.sessionId;
      const guidance = [
        "You are DataLoom, a data science agent. Only use enabled capabilities.",
        "Active tools: " + pi.getActiveTools().join(", "),
        skills.length && "Follow relevant skills: " + skills.map((s) => s.name).join(", "),
        skills.length && "Split data before fitting. Use a pipeline and fix random_state=42.",
        "Append experiment_log.jsonl records in one write with " +
          (ownerWebSessionId ? `web_session_id=${ownerWebSessionId}, ` : "") +
          "session_id=" +
          ctx.sessionId +
          " and run_id=" +
          ctx.tracker.runId +
          ". Use run-specific output names; never overwrite other runs.",
        pi.getActiveTools().includes("execute_python") &&
          !ctx.client.generation(ctx.kernelId) &&
          "Fresh kernel. No previous Python variables are available. Rebuild from workspace files.",
        ...(currentSwarmRole
          ? buildSwarmRoleGuidance(currentSwarmRole, ctx, config.skillsDir, !hasSwarmSkillLoaded)
          : []),
      ].filter(Boolean);
      return { systemPrompt: [event.systemPrompt, ...guidance].join("\n") };
    });
  };

  const enableSwarm = (role: SwarmRoleContext): void => {
    currentSwarmRole = role;
    if (capturedPi) {
      if (!swarmRegistered) {
        registerSwarmTools(capturedPi);
      }
      const active = new Set(capturedPi.getActiveTools());
      for (const name of SWARM_TOOL_NAMES) active.add(name);
      capturedPi.setActiveTools(Array.from(active));
    }
  };

  return { activeTools, factories: [dataScience, lifecycle, telemetry, policy], enableSwarm };
}
