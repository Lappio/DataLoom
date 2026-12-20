import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SwarmOrchestrator, SwarmRoleContext } from "../swarm/orchestrator.js";

export const SWARM_TOOL_NAMES = ["swarm", "swarm_post", "swarm_read_board"] as const;

const WorkGroupSchema = Type.Object({
  id: Type.String({ description: "Short unique group ID (e.g., 'eda', 'fe', 'modeling', 'eval')." }),
  title: Type.String({ description: "Human-readable title for this work group." }),
  status: Type.Union([
    Type.Literal("pending"),
    Type.Literal("in_progress"),
    Type.Literal("completed"),
    Type.Literal("blocked"),
  ]),
  owners: Type.Array(Type.String(), {
    description: "Member names responsible for this group (e.g., ['eda'], ['lgbm', 'xgb']).",
  }),
  summary: Type.Optional(
    Type.String({ description: "Concise latest milestone finding or metric summary." }),
  ),
});

const SwarmToolParams = Type.Object({
  action: Type.Union([
    Type.Literal("title"),
    Type.Literal("overview"),
    Type.Literal("add"),
    Type.Literal("status"),
    Type.Literal("models"),
    Type.Literal("model"),
    Type.Literal("kill"),
  ]),
  title: Type.Optional(Type.String({ description: "Swarm title (for action='title')." })),
  goal: Type.Optional(
    Type.String({ description: "Swarm goal statement (for action='title' or 'overview')." }),
  ),
  workGroups: Type.Optional(
    Type.Array(WorkGroupSchema, {
      description: "Full list of work groups shown in the Swarm Overview panel (for action='overview').",
    }),
  ),
  name: Type.Optional(
    Type.String({
      description:
        "Worker name (for action='add', 'model', or 'kill'). Lowercase [a-z0-9][a-z0-9_-]{0,23}; cannot be 'all', 'coordinator', 'user', or 'system'.",
    }),
  ),
  brief: Type.Optional(
    Type.String({
      description:
        "Complete self-contained assignment for the spawned worker (for action='add'). Posted publicly on the board.",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Optional model identifier (e.g., 'provider/model' or 'modelId') for action='add' or action='model'.",
    }),
  ),
  provider: Type.Optional(
    Type.String({
      description: "Optional provider id (paired with model for action='model').",
    }),
  ),
  n: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 12,
      description: "Optional number of homogeneous worker copies (<name>-1..<name>-<n>) for action='add'.",
    }),
  ),
  tasks: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Optional per-worker task slices (<name>-1..<name>-<k>), each combined with brief for action='add'.",
    }),
  ),
  fork: Type.Optional(
    Type.String({
      description:
        "Optional existing member name (or 'coordinator') whose conversation history the new worker forks from.",
    }),
  ),
  workspace: Type.Optional(
    Type.Union([Type.Literal("inherit"), Type.Literal("share"), Type.Literal("branch")], {
      description:
        "Workspace strategy for action='add'. Defaults to 'inherit' (shared workspaceDir with isolated Jupyter Kernel).",
    }),
  ),
});

const SwarmPostParams = Type.Object({
  message: Type.String({
    description:
      "Message to post to the shared Swarm board. Include @<member> (e.g. @coordinator or @eda) or @all to wake recipients.",
  }),
  mentions: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional explicit recipient member names to wake in addition to @mentions in message.",
    }),
  ),
});

const SwarmReadBoardParams = Type.Object({
  since: Type.Optional(
    Type.Integer({
      minimum: 0,
      description: "Return messages with seq > since (oldest first). Omit to get the most recent messages.",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 200,
      description: "Maximum number of messages to return (default 30).",
    }),
  ),
});

export function buildSwarmTools(
  getRole: () => SwarmRoleContext | undefined,
): ToolDefinition<any, any, any>[] {
  const requireContext = (): { orchestrator: SwarmOrchestrator; role: SwarmRoleContext } => {
    const role = getRole();
    if (!role) {
      throw new Error("Swarm mode is not active for this session.");
    }
    return { orchestrator: role.orchestrator, role };
  };

  const swarmTool = defineTool<typeof SwarmToolParams, Record<string, unknown>>({
    name: "swarm",
    label: "Swarm Control",
    description:
      "Manage the DataLoom multi-agent Swarm: set title/overview (coordinator only), spawn workers (add), check roster status, list available models, switch a waiting member's model, or permanently kill a worker.",
    promptSnippet:
      "Coordinate Swarm members: title, overview, add workers (single, n copies, or sharded tasks), status, models, model switch, and kill.",
    promptGuidelines: [
      "As coordinator, set the Swarm title and workGroups overview before spawning workers so the user can track progress live.",
      "Give each worker a self-contained brief with clear file naming prefixes (e.g., figures/<worker>_*.png) and instruct it to report back with swarm_post mentioning @coordinator.",
    ],
    parameters: SwarmToolParams,
    async execute(_toolCallId, params) {
      const { orchestrator, role } = requireContext();

      switch (params.action) {
        case "title": {
          if (!params.title?.trim()) {
            throw new Error("action='title' requires a non-empty 'title'.");
          }
          const snap = orchestrator.setTitle(role.memberName, params.title, params.goal);
          return {
            content: [
              {
                type: "text",
                text: `Swarm title set to "${snap.title}"${snap.goal ? ` (goal: ${snap.goal})` : ""}.`,
              },
            ],
            details: { title: snap.title, goal: snap.goal },
          };
        }

        case "overview": {
          if (!params.workGroups) {
            throw new Error("action='overview' requires 'workGroups'.");
          }
          const snap = orchestrator.updateOverview(
            role.memberName,
            params.goal,
            params.workGroups,
          );
          return {
            content: [
              {
                type: "text",
                text: `Updated Swarm overview (${snap.workGroups.length} work group(s)).`,
              },
            ],
            details: { goal: snap.goal, workGroups: snap.workGroups },
          };
        }

        case "add": {
          if (!params.name?.trim()) {
            throw new Error("action='add' requires 'name'.");
          }
          if (!params.brief?.trim()) {
            throw new Error("action='add' requires 'brief'.");
          }
          const result = await orchestrator.addWorker(role.memberName, {
            name: params.name,
            brief: params.brief,
            model: params.model,
            n: params.n,
            tasks: params.tasks,
            fork: params.fork,
            workspace: params.workspace,
          });
          const lines = result.workers.map(
            (w) =>
              `- @${w.name} (kernel=${w.kernelId}, model=${w.model ? `${w.model.provider}/${w.model.model}` : "default"}, state=${w.state})`,
          );
          return {
            content: [
              {
                type: "text",
                text: `Spawned ${result.workers.length} worker(s) and posted brief(s) to board:\n${lines.join("\n")}`,
              },
            ],
            details: result,
          };
        }

        case "status": {
          const status = orchestrator.getStatus();
          const rows = status.members.map(
            (m) =>
              `- ${m.name} [${m.role}] state=${m.state} model=${m.model ? `${m.model.provider}/${m.model.model}` : "default"} kernel=${m.kernelId} unread=${m.unreadCount}${m.currentActivity ? ` activity="${m.currentActivity}"` : ""}`,
          );
          return {
            content: [
              {
                type: "text",
                text: `Swarm "${status.title}"${status.pausedReason ? ` [PAUSED: ${status.pausedReason}]` : ""}\n${rows.join("\n")}`,
              },
            ],
            details: status,
          };
        }

        case "models": {
          const models = await orchestrator.listModels();
          const text =
            models.length > 0
              ? models.map((m) => `- ${m.provider}/${m.model} (${m.name})`).join("\n")
              : "No configured authenticated models found.";
          return {
            content: [{ type: "text", text }],
            details: { models },
          };
        }

        case "model": {
          const targetName = params.name?.trim() || role.memberName;
          const rawModel = params.model?.trim();
          if (!rawModel) {
            throw new Error("action='model' requires 'model' (e.g. 'provider/model' or model id with 'provider').");
          }
          let provider = params.provider?.trim();
          let modelId = rawModel;
          if (!provider && rawModel.includes("/")) {
            const idx = rawModel.indexOf("/");
            provider = rawModel.slice(0, idx).trim();
            modelId = rawModel.slice(idx + 1).trim();
          }
          if (!provider) {
            const models = await orchestrator.listModels();
            const match = models.find((m) => m.model === modelId);
            provider = match?.provider ?? orchestrator.getMember(targetName)?.model?.provider;
          }
          if (!provider) {
            throw new Error("Could not infer provider for action='model'. Pass 'provider' or 'provider/model'.");
          }
          const updated = await orchestrator.switchModel(
            role.memberName,
            targetName,
            provider,
            modelId,
          );
          return {
            content: [
              {
                type: "text",
                text: `Switched @${updated.name} to ${updated.model?.provider}/${updated.model?.model}.`,
              },
            ],
            details: { member: updated },
          };
        }

        case "kill": {
          if (!params.name?.trim()) {
            throw new Error("action='kill' requires 'name'.");
          }
          const killed = await orchestrator.killWorker(role.memberName, params.name.trim());
          return {
            content: [
              {
                type: "text",
                text: `Killed worker @${killed.name} and released kernel ${killed.kernelId}.`,
              },
            ],
            details: { member: killed },
          };
        }
      }
    },
  });

  const swarmPostTool = defineTool({
    name: "swarm_post",
    label: "Swarm Post",
    description:
      "Post a message to the shared Swarm message board. Include @<name> (such as @coordinator or @eda) or @all to wake sleeping recipients.",
    promptSnippet:
      "Post a concise report, handoff, or question to the shared Swarm board with @mentions to wake recipients.",
    promptGuidelines: [
      "Always include @<target> (e.g., @coordinator) when someone needs to act on your message.",
      "Keep board posts concise with concrete metrics, artifact paths, and actionable conclusions.",
    ],
    parameters: SwarmPostParams,
    async execute(_toolCallId, params) {
      const { orchestrator, role } = requireContext();
      const result = orchestrator.postToBoard(
        role.memberName,
        params.message,
        "message",
        params.mentions,
      );
      return {
        content: [
          {
            type: "text",
            text: `Posted board message #${result.message.seq}${result.awakened.length ? ` (awakened: ${result.awakened.map((a) => "@" + a).join(", ")})` : ""}.`,
          },
        ],
        details: result,
      };
    },
  });

  const swarmReadBoardTool = defineTool({
    name: "swarm_read_board",
    label: "Swarm Read Board",
    description:
      "Read messages from the shared Swarm message board, oldest first when 'since' is set or most recent otherwise.",
    promptSnippet: "Inspect recent or unread messages on the shared Swarm board.",
    parameters: SwarmReadBoardParams,
    async execute(_toolCallId, params) {
      const { orchestrator } = requireContext();
      const messages = orchestrator.readBoard({
        since: params.since,
        limit: params.limit,
      });
      const text =
        messages.length === 0
          ? "No board messages found."
          : messages
              .map(
                (m) =>
                  `#${m.seq} [${m.kind}] ${m.from}${m.mentions.length ? ` -> ${m.mentions.map((t) => "@" + t).join(" ")}` : ""}: ${m.content}`,
              )
              .join("\n");
      return {
        content: [{ type: "text", text }],
        details: { messages },
      };
    },
  });

  return [swarmTool, swarmPostTool, swarmReadBoardTool];
}
