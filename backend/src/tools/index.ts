import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { PythonRuntimeClient } from "../runtime-client.js";
import { createExecutePythonTool } from "./execute_python.js";
import { createInspectDatasetTool } from "./inspect_dataset.js";
import { type ArtifactRecord, createRegisterArtifactTool } from "./register_artifact.js";
import { createUpdatePlanTool, type PlanDocument } from "./update_plan.js";

export interface CustomToolsFactoryOptions {
  sessionId: string;
  planDir?: string;
  runId?: string;
  kernelId?: string;
  sessionWorkspace: string;
  runtimeClient: PythonRuntimeClient;
  enableCustomTools: boolean;
  enabledTools?: string[];
  onPlanUpdate?: (plan: PlanDocument) => void;
  onArtifactRegistered?: (artifact: ArtifactRecord, allArtifacts: ArtifactRecord[]) => void;
}

export const ALL_CUSTOM_TOOL_NAMES = [
  "execute_python",
  "inspect_dataset",
  "update_plan",
  "register_artifact",
] as const;

export function buildCustomTools(options: CustomToolsFactoryOptions): ToolDefinition<any, any, any>[] {
  if (!options.enableCustomTools) {
    return [];
  }

  const allTools: ToolDefinition<any, any, any>[] = [
    createExecutePythonTool({
      get sessionId() {
        return options.kernelId ?? options.sessionId;
      },
      sessionWorkspace: options.sessionWorkspace,
      runtimeClient: options.runtimeClient,
    }),
    createInspectDatasetTool({
      get sessionId() {
        return options.kernelId ?? options.sessionId;
      },
      sessionWorkspace: options.sessionWorkspace,
      runtimeClient: options.runtimeClient,
    }),
    createUpdatePlanTool({
      get sessionWorkspace() {
        return options.planDir ?? options.sessionWorkspace;
      },
      onPlanUpdate: options.onPlanUpdate,
    }),
    createRegisterArtifactTool({
      sessionWorkspace: options.sessionWorkspace,
      sessionId: options.sessionId,
      get runId() {
        return options.runId;
      },
      onArtifactRegistered: options.onArtifactRegistered,
    }),
  ];

  if (!options.enabledTools || options.enabledTools.length === 0) {
    return allTools;
  }

  const whitelist = new Set(options.enabledTools.map((name) => name.trim().toLowerCase()));
  return allTools.filter((tool) => whitelist.has(tool.name.toLowerCase()));
}
