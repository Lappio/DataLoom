// Public entry points retained for CLI, TUI and embedders.
import { createPiLabAgent, type SessionOptions } from "./core/agent-factory.js";
export * from "./core/model-service.js";
export * from "./core/paths.js";
export * from "./core/resources.js";
export type { PiLabStreamEvent, SwarmStreamEvent } from "./events.js";
export type { SwarmSnapshot, SwarmSummary } from "./swarm/types.js";

export type CreateDataScienceSessionOptions = SessionOptions;
export type CreateInteractiveRuntimeOptions = SessionOptions;
export type DataScienceAgentHandle = Awaited<ReturnType<typeof createPiLabAgent>>;
export type InteractiveRuntimeHandle = DataScienceAgentHandle;

export function createDataScienceSession(options: CreateDataScienceSessionOptions) {
  return createPiLabAgent(options, false);
}

export function createDataScienceInteractiveRuntime(options: CreateInteractiveRuntimeOptions) {
  return createPiLabAgent(options, true);
}
