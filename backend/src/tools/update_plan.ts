import fs from "node:fs";
import path from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type PlanStepStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface PlanStep {
  id: string;
  title: string;
  status: PlanStepStatus;
  note?: string;
}

export interface PlanDocument {
  goal: string;
  updated_at: string;
  progress_pct: number;
  completed_count: number;
  total_count: number;
  steps: PlanStep[];
}

export interface UpdatePlanToolContext {
  sessionWorkspace: string;
  onPlanUpdate?: (plan: PlanDocument) => void;
}

const PlanStepSchema = Type.Object({
  id: Type.String({ description: "Short unique step identifier, e.g., 'step_1' or 'eda'." }),
  title: Type.String({ description: "Concise description of the step." }),
  status: Type.Union([
    Type.Literal("pending"),
    Type.Literal("in_progress"),
    Type.Literal("completed"),
    Type.Literal("blocked"),
  ]),
  note: Type.Optional(Type.String({ description: "Optional brief outcome or blocker note." })),
});

const UpdatePlanParams = Type.Object({
  goal: Type.String({ description: "Overall data science objective for this session." }),
  steps: Type.Array(PlanStepSchema, {
    minItems: 1,
    description: "Ordered list of workflow steps representing the full current plan.",
  }),
});

const STATUS_BADGE: Record<PlanStepStatus, string> = {
  completed: "[x]",
  in_progress: "[-]",
  pending: "[ ]",
  blocked: "[!]",
};

export function renderPlanMarkdown(plan: PlanDocument): string {
  const lines: string[] = [
    `# Data Science Execution Plan`,
    "",
    `- **Goal**: ${plan.goal}`,
    `- **Progress**: ${plan.completed_count}/${plan.total_count} (${plan.progress_pct}%)`,
    `- **Updated At**: ${plan.updated_at}`,
    "",
    "## Steps",
  ];
  for (const step of plan.steps) {
    const badge = STATUS_BADGE[step.status];
    const noteSuffix = step.note ? ` — _${step.note}_` : "";
    lines.push(`- ${badge} **${step.id}**: ${step.title} \`(${step.status})\`${noteSuffix}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function createUpdatePlanTool(toolCtx: UpdatePlanToolContext) {
  return defineTool({
    name: "update_plan",
    label: "Update Plan",
    description:
      "Create or update plan.md (and structured plan.json) in private session storage to track multi-step workflow progress and drive the UI progress bar.",
    promptSnippet:
      "Create or update plan.md with ordered workflow steps and completion status to track progress.",
    promptGuidelines: [
      "Start every multi-step analysis by calling update_plan to lay out clear stages (EDA, Preprocessing, Modeling, Evaluation, Reporting), and update step statuses as you finish each stage.",
    ],
    parameters: UpdatePlanParams,
    async execute(_toolCallId, params) {
      fs.mkdirSync(toolCtx.sessionWorkspace, { recursive: true });

      const completedCount = params.steps.filter((s) => s.status === "completed").length;
      const totalCount = params.steps.length;
      const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

      const plan: PlanDocument = {
        goal: params.goal,
        updated_at: new Date().toISOString(),
        progress_pct: progressPct,
        completed_count: completedCount,
        total_count: totalCount,
        steps: params.steps.map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status,
          ...(s.note ? { note: s.note } : {}),
        })),
      };

      const mdPath = path.join(toolCtx.sessionWorkspace, "plan.md");
      const jsonPath = path.join(toolCtx.sessionWorkspace, "plan.json");
      const markdown = renderPlanMarkdown(plan);

      fs.writeFileSync(mdPath, markdown, "utf-8");
      fs.writeFileSync(jsonPath, JSON.stringify(plan, null, 2), "utf-8");
      toolCtx.onPlanUpdate?.(plan);

      return {
        content: [
          {
            type: "text",
            text: `Updated plan.md (${completedCount}/${totalCount} completed, ${progressPct}%).\n\n${markdown}`,
          },
        ],
        details: plan,
      };
    },
  });
}
