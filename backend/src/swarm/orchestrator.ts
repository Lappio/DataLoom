import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  loadConfig,
  SESSION_ID_REGEX,
  validateSessionId,
  type PiLabConfig,
} from "../config.js";
import type { DataScienceAgentHandle } from "../agent.js";
import type { PiLabApplication } from "../core/application.js";
import { createPiLabAgent, type SessionOptions } from "../core/agent-factory.js";
import { createNativeModelRuntime } from "../core/model-service.js";
import type { PiLabStreamEvent } from "../events.js";
import type { ArtifactRecord } from "../tools/register_artifact.js";
import {
  parseMentions,
  resolveMentionTargets,
  validateWorkerName,
} from "./mention-parser.js";
import {
  buildSnapshotFromLoaded,
  summarizeSwarm,
  SwarmStore,
  type PersistedSwarmMetadata,
} from "./store.js";
import type {
  SwarmBoardMessage,
  SwarmBoardMessageKind,
  SwarmMemberRecord,
  SwarmModelRef,
  SwarmSnapshot,
  SwarmStreamEvent,
  SwarmSummary,
  SwarmTimelineItem,
  SwarmTimelineItemKind,
  SwarmWorkGroup,
  SwarmWorkGroupStatus,
  SwarmWorkerMessage,
  SwarmWorkspaceMode,
} from "./types.js";
import { resolveWorkerWorkspace } from "./workspace-strategy.js";

export interface SwarmRoleContext {
  orchestrator: SwarmOrchestrator;
  memberName: string;
  role: "coordinator" | "worker";
  parentName?: string | null;
  outputSubdir?: string;
}

export interface CoordinatorAdapter {
  getModel(): SwarmModelRef | null;
  getKernelId(): string;
  getSessionFile(): string | undefined;
  setModel(provider: string, model: string): Promise<SwarmModelRef>;
  abort(): Promise<void>;
  isBusy(): boolean;
  runAutonomousTurn(
    prompt: string,
    onEvent: (event: PiLabStreamEvent) => void,
  ): Promise<{ finalText: string; metrics?: { totalToolCalls?: number; tokens?: { total?: number }; estimatedCostUsd?: number } }>;
}

export interface AddWorkerParams {
  name: string;
  brief: string;
  model?: string;
  n?: number;
  tasks?: string[];
  fork?: string;
  workspace?: SwarmWorkspaceMode;
}

export interface UpdateWorkGroupInput {
  id: string;
  title: string;
  status: SwarmWorkGroupStatus;
  owners: string[];
  summary?: string;
}

export interface SwarmOrchestratorOptions {
  sessionId: string;
  workspaceDir: string;
  config: PiLabConfig;
  application: PiLabApplication;
  maxConcurrentWorkers?: number;
  maxAutonomousTurns?: number;
  createWorkerAgent?: (options: SessionOptions) => Promise<DataScienceAgentHandle>;
}

export interface AvailableSwarmModel {
  provider: string;
  model: string;
  name: string;
}

export function deriveWorkerSessionId(parentSessionId: string, workerName: string): string {
  const raw = `${parentSessionId}__${workerName}`;
  if (raw.length <= 64 && SESSION_ID_REGEX.test(raw) && !/[-_]$/.test(raw)) {
    return raw;
  }
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  const cleanWorker = workerName.replace(/[^A-Za-z0-9_-]/g, "").replace(/[-_]+$/g, "") || "w";
  const cleanParent =
    parentSessionId
      .replace(/[^A-Za-z0-9_-]/g, "")
      .replace(/^[^A-Za-z0-9]+/, "") || "s";
  const workerPart = cleanWorker.slice(0, 20);
  const maxParent = Math.max(1, 64 - 1 - hash.length - 1 - workerPart.length);
  const candidate = `${cleanParent.slice(0, maxParent)}_${hash}_${workerPart}`.replace(
    /[-_]+$/g,
    "0",
  );
  return validateSessionId(candidate);
}

function mapArtifactKindToTimelineKind(kind: ArtifactRecord["kind"]): SwarmTimelineItemKind {
  if (kind === "figure" || kind === "report" || kind === "model" || kind === "data") {
    return kind;
  }
  return "data";
}

interface WorkerRuntimeSlot {
  handle: DataScienceAgentHandle | null;
  opening?: Promise<DataScienceAgentHandle>;
  running: boolean;
  pendingWake: boolean;
  abortedThisTurn: boolean;
  activeMessages?: {
    turnId: string;
    user: SwarmWorkerMessage;
    assistant: SwarmWorkerMessage;
  };
}

export class SwarmOrchestrator {
  readonly sessionId: string;
  readonly workspaceDir: string;
  readonly config: PiLabConfig;
  readonly application: PiLabApplication;
  readonly store: SwarmStore;
  readonly maxConcurrentWorkers: number;
  readonly maxAutonomousTurns: number;

  private readonly createWorkerAgent: (options: SessionOptions) => Promise<DataScienceAgentHandle>;
  private readonly listeners = new Set<(event: SwarmStreamEvent) => void>();

  private swarmId: string;
  private active = false;
  private title = "Swarm Collaboration";
  private goal = "";
  private pausedReason?: string;
  private workGroups: SwarmWorkGroup[] = [];
  private members = new Map<string, SwarmMemberRecord>();
  private board: SwarmBoardMessage[] = [];
  private timeline: SwarmTimelineItem[] = [];
  private workerHistory = new Map<string, SwarmWorkerMessage[]>();
  private workerSlots = new Map<string, WorkerRuntimeSlot>();
  private nextSeq = 1;
  private updatedAt = new Date().toISOString();

  private coordinatorAdapter: CoordinatorAdapter | null = null;
  private coordinatorRunningAutonomous = false;
  private coordinatorPendingWake = false;
  private userTurnActive = false;

  private runningWorkerCount = 0;
  private semaphoreQueue: Array<{
    workerName: string;
    resolve: (acquired: boolean) => void;
  }> = [];

  private autonomousTurnCount = 0;
  private autonomousGuardEpoch = 0;
  private stopRequested = false;
  private disposed = false;

  constructor(options: SwarmOrchestratorOptions) {
    this.sessionId = validateSessionId(options.sessionId);
    this.workspaceDir = path.resolve(options.workspaceDir);
    this.config = options.config;
    this.application = options.application;
    this.store = new SwarmStore(this.config.pilabHomeDir, this.sessionId);
    this.maxConcurrentWorkers = options.maxConcurrentWorkers ?? 4;
    this.maxAutonomousTurns = options.maxAutonomousTurns ?? 24;
    this.createWorkerAgent =
      options.createWorkerAgent ?? ((opts) => createPiLabAgent(opts, false));
    this.swarmId = `swarm_${this.sessionId}`;

    const loaded = this.store.loadOrNull();
    if (loaded) {
      this.hydrateFromLoaded(loaded);
    }
  }

  private hydrateFromLoaded(loaded: ReturnType<SwarmStore["loadOrNull"]>): void {
    if (!loaded) return;
    this.swarmId = loaded.metadata.swarmId;
    this.active = loaded.metadata.active;
    this.title = loaded.metadata.title;
    this.goal = loaded.metadata.goal;
    this.pausedReason = loaded.metadata.pausedReason;
    this.workGroups = loaded.metadata.workGroups;
    this.members = new Map(loaded.metadata.members.map((m) => [m.name, { ...m }]));
    this.board = [...loaded.board];
    this.timeline = [...loaded.timeline];
    this.nextSeq = loaded.metadata.nextSeq;
    this.updatedAt = loaded.metadata.updatedAt;
    this.workerHistory = new Map(
      Object.entries(loaded.workerMessages).map(([name, msgs]) => [name, [...msgs]]),
    );
  }

  get isActive(): boolean {
    return this.active;
  }

  getSummary(): SwarmSummary {
    return summarizeSwarm(this.title, Array.from(this.members.values()));
  }

  getMemberSessionIds(): string[] {
    return Array.from(this.members.values())
      .map((m) => m.kernelId)
      .filter((id) => Boolean(id && id.trim()));
  }

  getWorkerRunIds(): string[] {
    const runIds = new Set<string>();
    for (const slot of this.workerSlots.values()) {
      const activeRunId = slot.handle?.metricsTracker?.runId;
      if (activeRunId) runIds.add(activeRunId);
    }
    for (const member of this.members.values()) {
      if (member.role !== "worker") continue;
      const metricsPath = path.join(this.store.workersRootDir, member.name, "run_metrics.json");
      if (!fs.existsSync(metricsPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(metricsPath, "utf-8")) as { runId?: unknown };
        if (typeof parsed.runId === "string" && parsed.runId.trim()) {
          runIds.add(parsed.runId.trim());
        }
      } catch {
        // Ignore unreadable worker metrics
      }
    }
    return Array.from(runIds);
  }

  subscribe(listener: (event: SwarmStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: SwarmStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures
      }
    }
  }

  private persistMetadata(): void {
    this.updatedAt = new Date().toISOString();
    const metadata: PersistedSwarmMetadata = {
      swarmId: this.swarmId,
      sessionId: this.sessionId,
      active: this.active,
      title: this.title,
      goal: this.goal,
      ...(this.pausedReason ? { pausedReason: this.pausedReason } : {}),
      workGroups: this.workGroups,
      members: Array.from(this.members.values()),
      nextSeq: this.nextSeq,
      updatedAt: this.updatedAt,
    };
    this.store.saveMetadata(metadata);
  }

  private emitUpdated(): void {
    this.emit({
      type: "swarm_updated",
      title: this.title,
      goal: this.goal,
      workGroups: this.workGroups,
      active: this.active,
      ...(this.pausedReason ? { pausedReason: this.pausedReason } : {}),
      updatedAt: this.updatedAt,
    });
  }

  private emitMemberStatus(member: SwarmMemberRecord): void {
    this.emit({
      type: "swarm_member_status",
      member: { ...member, stats: { ...member.stats } },
    });
  }

  bindCoordinator(adapter: CoordinatorAdapter): void {
    this.coordinatorAdapter = adapter;
    const existing = this.members.get("coordinator");
    if (existing) {
      const now = new Date().toISOString();
      existing.model = adapter.getModel() ?? existing.model;
      existing.kernelId = adapter.getKernelId() || existing.kernelId;
      existing.updatedAt = now;
      this.persistMetadata();
      this.emitMemberStatus(existing);
    }
  }

  activate(title?: string, goal?: string): SwarmSnapshot {
    const now = new Date().toISOString();
    this.active = true;
    this.stopRequested = false;
    if (title?.trim()) this.title = title.trim();
    if (goal !== undefined && goal.trim()) this.goal = goal.trim();

    let coordinator = this.members.get("coordinator");
    if (!coordinator) {
      coordinator = {
        name: "coordinator",
        role: "coordinator",
        state: "waiting",
        parentName: null,
        workspaceMode: "inherit",
        workspaceDir: this.workspaceDir,
        outputSubdir: "",
        kernelId: this.coordinatorAdapter?.getKernelId() ?? this.sessionId,
        model: this.coordinatorAdapter?.getModel() ?? null,
        lastReadSeq: this.nextSeq - 1,
        createdAt: now,
        updatedAt: now,
        stats: { turns: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
      };
      this.members.set("coordinator", coordinator);
    } else {
      if (this.coordinatorAdapter) {
        coordinator.model = this.coordinatorAdapter.getModel() ?? coordinator.model;
        coordinator.kernelId = this.coordinatorAdapter.getKernelId() || coordinator.kernelId;
      }
      if (coordinator.state === "stopped") {
        coordinator.state = "waiting";
      }
      coordinator.updatedAt = now;
    }

    this.persistMetadata();
    this.emitUpdated();
    this.emitMemberStatus(coordinator);
    return this.getSnapshot();
  }

  resetAutonomousGuard(): void {
    this.autonomousTurnCount = 0;
    this.autonomousGuardEpoch += 1;
    this.stopRequested = false;
    if (this.pausedReason) {
      this.pausedReason = undefined;
      this.persistMetadata();
      this.emitUpdated();
    }
  }

  onUserMessageStarted(): void {
    this.resetAutonomousGuard();
    this.userTurnActive = true;
    const coord = this.members.get("coordinator");
    if (coord) {
      coord.state = "working";
      coord.currentActivity = "Responding to user";
      coord.lastError = undefined;
      coord.lastReadSeq = Math.max(coord.lastReadSeq, this.nextSeq - 1);
      coord.updatedAt = new Date().toISOString();
      if (this.coordinatorAdapter) {
        coord.model = this.coordinatorAdapter.getModel() ?? coord.model;
        coord.kernelId = this.coordinatorAdapter.getKernelId() || coord.kernelId;
      }
      this.persistMetadata();
      this.emitMemberStatus(coord);
    }
  }

  onUserMessageFinished(metrics?: {
    totalToolCalls?: number;
    tokens?: { total?: number };
    estimatedCostUsd?: number;
  }): void {
    this.userTurnActive = false;
    const coord = this.members.get("coordinator");
    if (coord) {
      coord.state = "waiting";
      coord.currentActivity = undefined;
      coord.stats.turns += 1;
      if (metrics) {
        coord.stats.toolCalls += metrics.totalToolCalls ?? 0;
        coord.stats.tokens += metrics.tokens?.total ?? 0;
        coord.stats.costUsd += metrics.estimatedCostUsd ?? 0;
      }
      if (this.coordinatorAdapter) {
        coord.model = this.coordinatorAdapter.getModel() ?? coord.model;
      }
      coord.updatedAt = new Date().toISOString();
      this.persistMetadata();
      this.emitMemberStatus(coord);
    }
    this.maybeWakeCoordinatorAfterActivity();
  }

  setTitle(requester: string, title: string, goal?: string): SwarmSnapshot {
    if (requester !== "coordinator" && requester !== "user") {
      throw new Error("Only the coordinator can update the Swarm title.");
    }
    const trimmed = title.trim();
    if (!trimmed) throw new Error("Swarm title cannot be empty.");
    this.title = trimmed;
    if (goal !== undefined) {
      this.goal = goal.trim();
    }
    this.persistMetadata();
    this.emitUpdated();
    return this.getSnapshot();
  }

  updateOverview(
    requester: string,
    goal: string | undefined,
    workGroups: UpdateWorkGroupInput[],
  ): SwarmSnapshot {
    if (requester !== "coordinator" && requester !== "user") {
      throw new Error("Only the coordinator can update the Swarm overview.");
    }
    const now = new Date().toISOString();
    if (goal !== undefined) {
      this.goal = goal.trim();
    }
    this.workGroups = workGroups.map((wg) => ({
      id: wg.id.trim(),
      title: wg.title.trim(),
      status: wg.status,
      owners: wg.owners.map((o) => o.trim().replace(/^@/, "")).filter(Boolean),
      ...(wg.summary?.trim() ? { summary: wg.summary.trim() } : {}),
      updatedAt: now,
    }));
    this.persistMetadata();
    this.emitUpdated();
    return this.getSnapshot();
  }

  async listModels(): Promise<AvailableSwarmModel[]> {
    const agentDir = path.join(this.config.pilabHomeDir, "agent");
    const runtime = await createNativeModelRuntime(agentDir);
    const available = await runtime.getAvailable();
    const results: AvailableSwarmModel[] = [];
    const seen = new Set<string>();

    const add = (provider: string, model: string, name?: string) => {
      const key = `${provider}/${model}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push({ provider, model, name: name || model });
    };

    if (this.config.baseUrl && this.config.model) {
      add(this.config.provider || "custom-openai", this.config.model, this.config.model);
    }

    const coordModel = this.coordinatorAdapter?.getModel() ?? this.members.get("coordinator")?.model;
    if (coordModel) {
      add(coordModel.provider, coordModel.model, coordModel.model);
    }

    for (const m of available) {
      add(m.provider, m.id, m.name || m.id);
    }
    return results;
  }

  private async resolveModelSpec(
    spec: string | undefined,
    fallback: SwarmModelRef | null,
  ): Promise<SwarmModelRef | null> {
    if (!spec?.trim()) return fallback;
    const trimmed = spec.trim();
    if (trimmed.includes("/")) {
      const slashIdx = trimmed.indexOf("/");
      const provider = trimmed.slice(0, slashIdx).trim();
      const model = trimmed.slice(slashIdx + 1).trim();
      if (!provider || !model) {
        throw new Error(`Invalid model specification "${spec}". Use "provider/model" or a model id.`);
      }
      return { provider, model };
    }
    const models = await this.listModels();
    const matched = models.find(
      (m) => m.model === trimmed || m.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (matched) {
      return { provider: matched.provider, model: matched.model };
    }
    if (fallback) {
      return { provider: fallback.provider, model: trimmed };
    }
    throw new Error(`Model "${spec}" was not found among available models.`);
  }

  async addWorker(
    requester: string,
    params: AddWorkerParams,
  ): Promise<{ workers: SwarmMemberRecord[]; messages: SwarmBoardMessage[] }> {
    if (!this.active) {
      this.activate();
    }
    const requesterRecord = this.members.get(requester);
    if (!requesterRecord && requester !== "user") {
      throw new Error(`Unknown requester "${requester}".`);
    }
    if (requesterRecord?.state === "killed") {
      throw new Error(`Killed member "${requester}" cannot spawn workers.`);
    }

    const baseName = validateWorkerName(params.name);
    const brief = params.brief.trim();
    if (!brief) {
      throw new Error("Worker brief cannot be empty.");
    }

    const tasks = params.tasks?.map((t) => t.trim()).filter(Boolean);
    const count = tasks && tasks.length > 0 ? tasks.length : params.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 12) {
      throw new Error("Worker count (n or tasks.length) must be an integer between 1 and 12.");
    }

    const specs: Array<{ name: string; brief: string }> = [];
    if (tasks && tasks.length > 0) {
      for (let i = 0; i < tasks.length; i++) {
        const shardedName = validateWorkerName(`${baseName}-${i + 1}`);
        specs.push({
          name: shardedName,
          brief: `${brief}\n\nAssigned task slice (${i + 1}/${tasks.length}):\n${tasks[i]}`,
        });
      }
    } else if (count > 1) {
      for (let i = 0; i < count; i++) {
        const copyName = validateWorkerName(`${baseName}-${i + 1}`);
        specs.push({ name: copyName, brief });
      }
    } else {
      specs.push({ name: baseName, brief });
    }

    for (const spec of specs) {
      if (this.members.has(spec.name)) {
        throw new Error(`Swarm member "${spec.name}" already exists.`);
      }
    }

    const mode: SwarmWorkspaceMode = params.workspace ?? "inherit";
    const fallbackModel =
      requesterRecord?.model ??
      this.coordinatorAdapter?.getModel() ??
      this.members.get("coordinator")?.model ??
      null;
    const resolvedModel = await this.resolveModelSpec(params.model, fallbackModel);

    // Optional fork source session file
    let forkSourceFile: string | undefined;
    if (params.fork?.trim()) {
      const forkFromName = params.fork.trim().replace(/^@/, "");
      if (forkFromName === "coordinator") {
        forkSourceFile = this.coordinatorAdapter?.getSessionFile();
      } else {
        const slot = this.workerSlots.get(forkFromName);
        forkSourceFile = slot?.handle?.session.sessionManager.getSessionFile();
        if (!forkSourceFile) {
          const sourceMember = this.members.get(forkFromName);
          if (sourceMember) {
            const sourceDir = this.store.workerDir(forkFromName);
            forkSourceFile = SessionManager.findById(
              sourceMember.workspaceDir,
              sourceMember.kernelId,
              sourceDir,
            );
          }
        }
      }
    }

    const createdWorkers: SwarmMemberRecord[] = [];
    const createdMessages: SwarmBoardMessage[] = [];
    const now = new Date().toISOString();

    for (const spec of specs) {
      const resolvedWs = resolveWorkerWorkspace(this.workspaceDir, spec.name, mode);
      const workerSessionId = deriveWorkerSessionId(this.sessionId, spec.name);
      const workerDir = this.store.workerDir(spec.name);

      if (forkSourceFile && fs.existsSync(forkSourceFile)) {
        try {
          SessionManager.forkFrom(forkSourceFile, resolvedWs.workspaceDir, workerDir, {
            id: workerSessionId,
          });
        } catch {
          // If source session isn't persisted yet (e.g. in-memory), proceed fresh gracefully
        }
      }

      const member: SwarmMemberRecord = {
        name: spec.name,
        role: "worker",
        state: "waiting",
        parentName: requester === "user" ? "coordinator" : requester,
        workspaceMode: resolvedWs.mode,
        workspaceDir: resolvedWs.workspaceDir,
        outputSubdir: resolvedWs.outputSubdir,
        kernelId: workerSessionId,
        model: resolvedModel ? { ...resolvedModel } : null,
        lastReadSeq: this.nextSeq - 1,
        createdAt: now,
        updatedAt: now,
        stats: { turns: 0, toolCalls: 0, tokens: 0, costUsd: 0 },
      };

      this.members.set(spec.name, member);
      this.workerHistory.set(spec.name, []);
      this.persistMetadata();
      this.emitMemberStatus(member);
      createdWorkers.push(member);

      const postResult = this.postToBoard(
        requester,
        `@${spec.name} ${spec.brief}`,
        "brief",
      );
      createdMessages.push(postResult.message);
    }

    return { workers: createdWorkers, messages: createdMessages };
  }

  postToBoard(
    from: string,
    content: string,
    kind: SwarmBoardMessageKind = "message",
    explicitMentions?: string[],
  ): { message: SwarmBoardMessage; awakened: string[] } {
    if (!this.active) {
      this.activate();
    }
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error("Board message content cannot be empty.");
    }

    if (from === "user") {
      this.resetAutonomousGuard();
    }

    const parsedMentions = parseMentions(trimmed);
    const combinedMentions = Array.from(
      new Set([
        ...parsedMentions,
        ...(explicitMentions ?? []).map((m) => m.trim().replace(/^@/, "").toLowerCase()).filter(Boolean),
      ]),
    );
    const targets = resolveMentionTargets(combinedMentions, this.members.values(), from);

    const message: SwarmBoardMessage = {
      seq: this.nextSeq++,
      id: `msg_${randomUUID().slice(0, 12)}`,
      from,
      mentions: targets,
      content: trimmed,
      kind,
      createdAt: new Date().toISOString(),
    };

    this.board.push(message);
    this.store.appendBoardMessage(message);
    this.persistMetadata();
    this.emit({ type: "swarm_board_message", message });

    const awakened: string[] = [];
    if (!this.disposed && !this.stopRequested) {
      for (const target of targets) {
        if (target === "coordinator") {
          awakened.push("coordinator");
          this.scheduleCoordinatorTurn();
        } else {
          const member = this.members.get(target);
          if (member && member.state !== "killed") {
            awakened.push(target);
            this.scheduleWorkerTurn(target);
          }
        }
      }
    }

    return { message, awakened };
  }

  readBoard(options: { since?: number; limit?: number } = {}): SwarmBoardMessage[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 30));
    if (options.since !== undefined) {
      return this.board.filter((m) => m.seq > options.since!).slice(0, limit);
    }
    return this.board.slice(-limit);
  }

  getMember(name: string): SwarmMemberRecord | undefined {
    return this.members.get(name);
  }

  getStatus(): {
    title: string;
    goal: string;
    active: boolean;
    pausedReason?: string;
    members: Array<SwarmMemberRecord & { unreadCount: number }>;
  } {
    const members = Array.from(this.members.values()).map((member) => {
      const unreadCount = this.board.filter(
        (m) => m.seq > member.lastReadSeq && m.from !== member.name,
      ).length;
      return { ...member, unreadCount };
    });
    return {
      title: this.title,
      goal: this.goal,
      active: this.active,
      ...(this.pausedReason ? { pausedReason: this.pausedReason } : {}),
      members,
    };
  }

  getWorkerTranscript(workerName: string): SwarmWorkerMessage[] {
    const persisted = this.workerHistory.get(workerName) ?? [];
    const slot = this.workerSlots.get(workerName);
    if (slot?.activeMessages) {
      return [
        ...persisted,
        { ...slot.activeMessages.user },
        {
          ...slot.activeMessages.assistant,
          toolCalls: slot.activeMessages.assistant.toolCalls?.map((tc) => ({ ...tc })),
        },
      ];
    }
    return persisted.map((m) => ({
      ...m,
      toolCalls: m.toolCalls?.map((tc) => ({ ...tc })),
    }));
  }

  getSnapshot(): SwarmSnapshot {
    const workerMessages: Record<string, SwarmWorkerMessage[]> = {};
    for (const member of this.members.values()) {
      if (member.role === "worker") {
        workerMessages[member.name] = this.getWorkerTranscript(member.name);
      }
    }
    return {
      swarmId: this.swarmId,
      sessionId: this.sessionId,
      active: this.active,
      title: this.title,
      goal: this.goal,
      ...(this.pausedReason ? { pausedReason: this.pausedReason } : {}),
      workGroups: this.workGroups.map((wg) => ({ ...wg, owners: [...wg.owners] })),
      members: Array.from(this.members.values()).map((m) => ({
        ...m,
        stats: { ...m.stats },
      })),
      board: [...this.board],
      timeline: [...this.timeline],
      workerMessages,
      updatedAt: this.updatedAt,
    };
  }

  recordArtifact(memberName: string, artifact: ArtifactRecord): void {
    const item: SwarmTimelineItem = {
      id: `tl_${randomUUID().slice(0, 10)}`,
      workerName: memberName,
      kind: mapArtifactKindToTimelineKind(artifact.kind),
      path: artifact.path,
      title: artifact.title,
      ...(artifact.description ? { description: artifact.description } : {}),
      createdAt: artifact.created_at || new Date().toISOString(),
    };
    this.timeline.push(item);
    this.store.appendTimelineItem(item);
    this.emit({ type: "swarm_timeline_item", item });
  }

  async switchModel(
    requester: string,
    targetName: string,
    provider: string,
    model: string,
  ): Promise<SwarmMemberRecord> {
    const member = this.members.get(targetName);
    if (!member) {
      throw new Error(`Swarm member "${targetName}" not found.`);
    }
    if (member.state === "killed") {
      throw new Error(`Cannot switch model for killed member "${targetName}".`);
    }
    if (member.state === "working") {
      throw new Error(
        `Cannot switch model while "${targetName}" is working. Wait until it is waiting or abort it first.`,
      );
    }

    if (
      requester !== "coordinator" &&
      requester !== "user" &&
      requester !== targetName &&
      member.parentName !== requester
    ) {
      throw new Error(
        `Member "${requester}" is not allowed to switch model for "${targetName}".`,
      );
    }

    const cleanProvider = provider.trim();
    const cleanModel = model.trim();
    if (!cleanProvider || !cleanModel) {
      throw new Error("Both provider and model must be specified.");
    }

    let resolved: SwarmModelRef = { provider: cleanProvider, model: cleanModel };
    if (targetName === "coordinator") {
      if (this.coordinatorAdapter) {
        resolved = await this.coordinatorAdapter.setModel(cleanProvider, cleanModel);
      }
    } else {
      const slot = this.workerSlots.get(targetName);
      if (slot?.handle) {
        resolved = await slot.handle.setModel(cleanProvider, cleanModel);
      }
    }

    member.model = resolved;
    member.updatedAt = new Date().toISOString();
    this.persistMetadata();
    this.emitMemberStatus(member);

    this.postToBoard(
      "system",
      `Switched @${targetName} model to ${resolved.provider}/${resolved.model}.`,
      "status",
    );

    return { ...member, stats: { ...member.stats } };
  }

  async abortMember(name: string): Promise<boolean> {
    const member = this.members.get(name);
    if (!member) return false;

    if (name === "coordinator") {
      this.coordinatorPendingWake = false;
      if (member.state === "working" && this.coordinatorAdapter) {
        await this.coordinatorAdapter.abort();
        return true;
      }
      return false;
    }

    const slot = this.workerSlots.get(name);
    if (!slot) return false;

    let removedFromQueue = false;
    // Remove from semaphore wait queue if queued
    const queuedIdx = this.semaphoreQueue.findIndex((item) => item.workerName === name);
    if (queuedIdx >= 0) {
      const [removed] = this.semaphoreQueue.splice(queuedIdx, 1);
      removed.resolve(false);
      removedFromQueue = true;
    }

    slot.pendingWake = false;
    if (slot.running || removedFromQueue) {
      slot.abortedThisTurn = true;
      if (slot.handle) {
        await slot.handle.abort();
      } else if (member.state === "working") {
        member.currentActivity = "Stopping";
        member.updatedAt = new Date().toISOString();
        this.emitMemberStatus(member);
      }
      return true;
    }
    return false;
  }

  async killWorker(requester: string, targetName: string): Promise<SwarmMemberRecord> {
    if (targetName === "coordinator") {
      throw new Error("Cannot kill the coordinator.");
    }
    const member = this.members.get(targetName);
    if (!member) {
      throw new Error(`Swarm worker "${targetName}" not found.`);
    }
    if (
      requester !== "coordinator" &&
      requester !== "user" &&
      member.parentName !== requester
    ) {
      throw new Error(
        `Worker "${requester}" can only kill helper workers it spawned (not "${targetName}").`,
      );
    }

    if (member.state === "killed") {
      return { ...member, stats: { ...member.stats } };
    }

    // Mark killed first so no new turns start
    member.state = "killed";
    member.currentActivity = undefined;
    member.updatedAt = new Date().toISOString();
    this.persistMetadata();
    this.emitMemberStatus(member);

    const slot = this.workerSlots.get(targetName);
    if (slot) {
      slot.pendingWake = false;
      slot.abortedThisTurn = true;
      const queuedIdx = this.semaphoreQueue.findIndex((item) => item.workerName === targetName);
      if (queuedIdx >= 0) {
        const [removed] = this.semaphoreQueue.splice(queuedIdx, 1);
        removed.resolve(false);
      }
      const handle = slot.handle ?? (slot.opening ? await slot.opening.catch(() => null) : null);
      if (handle) {
        try {
          if (slot.running) await handle.abort();
        } finally {
          await handle.dispose();
        }
      }
      slot.handle = null;
      this.workerSlots.delete(targetName);
    }

    // Ensure kernel is always cleaned up even if handle was already unloaded
    await this.application.client.shutdownSession(member.kernelId);

    this.postToBoard(
      "system",
      `Worker "${targetName}" was killed and its Jupyter kernel (${member.kernelId}) was shut down.`,
      "status",
    );

    return { ...member, stats: { ...member.stats } };
  }

  async stopAll(): Promise<void> {
    this.stopRequested = true;
    this.coordinatorPendingWake = false;

    // Drain semaphore queue
    while (this.semaphoreQueue.length > 0) {
      const item = this.semaphoreQueue.shift()!;
      item.resolve(false);
    }

    const aborts: Promise<unknown>[] = [];
    if (this.coordinatorAdapter && this.members.get("coordinator")?.state === "working") {
      aborts.push(this.coordinatorAdapter.abort().catch(() => undefined));
    }

    for (const [name, slot] of this.workerSlots.entries()) {
      slot.pendingWake = false;
      if (slot.running) {
        slot.abortedThisTurn = true;
        if (slot.handle) {
          aborts.push(slot.handle.abort().catch(() => undefined));
          continue;
        }
      }
      const member = this.members.get(name);
      if (member && member.state === "working") {
        member.state = "waiting";
        member.currentActivity = undefined;
        member.updatedAt = new Date().toISOString();
        this.emitMemberStatus(member);
      }
    }

    await Promise.allSettled(aborts);
    this.persistMetadata();
    this.emitUpdated();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.stopAll();

    const disposals: Promise<unknown>[] = [];
    for (const [name, slot] of this.workerSlots.entries()) {
      const disposeSlot = async () => {
        const handle = slot.handle ?? (slot.opening ? await slot.opening.catch(() => null) : null);
        if (handle) {
          await handle.dispose().catch(() => undefined);
        }
        slot.handle = null;
      };
      disposals.push(disposeSlot());
      const member = this.members.get(name);
      if (member) {
        disposals.push(
          this.application.client.shutdownSession(member.kernelId).catch(() => undefined),
        );
      }
    }
    await Promise.allSettled(disposals);
    this.workerSlots.clear();
    this.listeners.clear();
  }

  /** Helper for tests & callers to wait until all active worker & coordinator turns settle. */
  async waitForIdle(timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const anyWorkerBusy = Array.from(this.workerSlots.values()).some(
        (s) => s.running || s.pendingWake,
      );
      const coordBusy =
        this.userTurnActive ||
        this.coordinatorRunningAutonomous ||
        this.coordinatorPendingWake;
      if (!anyWorkerBusy && !coordBusy && this.semaphoreQueue.length === 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Timed out waiting for SwarmOrchestrator to become idle.");
  }

  private getOrCreateWorkerSlot(workerName: string): WorkerRuntimeSlot {
    let slot = this.workerSlots.get(workerName);
    if (!slot) {
      slot = {
        handle: null,
        running: false,
        pendingWake: false,
        abortedThisTurn: false,
      };
      this.workerSlots.set(workerName, slot);
    }
    return slot;
  }

  private acquireWorkerSlot(workerName: string): Promise<boolean> {
    if (this.disposed || this.stopRequested) return Promise.resolve(false);
    if (this.runningWorkerCount < this.maxConcurrentWorkers) {
      this.runningWorkerCount += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      this.semaphoreQueue.push({ workerName, resolve });
    });
  }

  private releaseWorkerSlot(): void {
    this.runningWorkerCount = Math.max(0, this.runningWorkerCount - 1);
    while (this.semaphoreQueue.length > 0 && this.runningWorkerCount < this.maxConcurrentWorkers) {
      const next = this.semaphoreQueue.shift()!;
      if (this.disposed || this.stopRequested) {
        next.resolve(false);
        continue;
      }
      this.runningWorkerCount += 1;
      next.resolve(true);
    }
  }

  private scheduleWorkerTurn(workerName: string): void {
    if (this.disposed || this.stopRequested) return;
    const member = this.members.get(workerName);
    if (!member || member.role !== "worker" || member.state === "killed") return;

    const slot = this.getOrCreateWorkerSlot(workerName);
    if (slot.running) {
      slot.pendingWake = true;
      return;
    }

    slot.running = true;
    slot.pendingWake = false;
    slot.abortedThisTurn = false;
    void this.runWorkerLoop(workerName, slot);
  }

  private checkAutonomousGuard(): boolean {
    if (this.autonomousTurnCount >= this.maxAutonomousTurns) {
      const reason = `Autonomous turn limit (${this.maxAutonomousTurns}) reached. Send a message to continue.`;
      if (this.pausedReason !== reason) {
        this.pausedReason = reason;
        this.persistMetadata();
        this.emitUpdated();
      }
      return false;
    }
    return true;
  }

  private tryConsumeAutonomousTurn(): boolean {
    if (!this.checkAutonomousGuard()) {
      return false;
    }
    this.autonomousTurnCount += 1;
    return true;
  }

  private async ensureWorkerHandle(
    member: SwarmMemberRecord,
    slot: WorkerRuntimeSlot,
  ): Promise<DataScienceAgentHandle> {
    if (slot.handle) return slot.handle;
    if (slot.opening) return slot.opening;

    const workerDir = this.store.workerDir(member.name);
    const workerConfigOverrides: Partial<PiLabConfig> = {
      ...this.config,
      ...(member.model
        ? { provider: member.model.provider, model: member.model.model }
        : {}),
    };

    const opening = this.createWorkerAgent({
      sessionId: member.kernelId,
      webSessionId: this.sessionId,
      kernelIdOverride: member.kernelId,
      workspaceDir: member.workspaceDir,
      sessionHistoryDirOverride: workerDir,
      metricsDir: workerDir,
      application: this.application,
      configOverrides: workerConfigOverrides,
      swarmRole: {
        orchestrator: this,
        memberName: member.name,
        role: "worker",
        parentName: member.parentName,
        outputSubdir: member.outputSubdir,
      },
      onEvent: (event) => this.handleWorkerStreamEvent(member.name, slot, event),
    })
      .then((handle) => {
        slot.handle = handle;
        return handle;
      })
      .finally(() => {
        slot.opening = undefined;
      });

    slot.opening = opening;
    return opening;
  }

  private handleWorkerStreamEvent(
    workerName: string,
    slot: WorkerRuntimeSlot,
    event: PiLabStreamEvent,
  ): void {
    const member = this.members.get(workerName);
    if (!member) return;
    const active = slot.activeMessages;
    const turnId = active?.turnId ?? `turn_${Date.now()}`;

    if (event.type === "text_delta" && active) {
      active.assistant.content += event.delta;
    } else if (event.type === "thinking_delta" && active) {
      active.assistant.reasoning = (active.assistant.reasoning ?? "") + event.delta;
    } else if (event.type === "tool_start") {
      if (active) {
        active.assistant.toolCalls ??= [];
        active.assistant.toolCalls.push({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
          status: "running",
        });
      }
      member.currentActivity = `Running ${event.toolName}`;
      member.updatedAt = new Date().toISOString();
      this.emitMemberStatus(member);
    } else if (event.type === "tool_end") {
      if (active?.assistant.toolCalls) {
        const tc = active.assistant.toolCalls.find((c) => c.toolCallId === event.toolCallId);
        if (tc) {
          tc.isError = event.isError;
          tc.text = event.text;
          tc.details = event.details;
          tc.status = event.isError ? "error" : "done";
        }
      }
      member.currentActivity = "Thinking";
      member.updatedAt = new Date().toISOString();
      this.emitMemberStatus(member);
    } else if (event.type === "artifact_registered") {
      this.recordArtifact(workerName, event.artifact);
    }

    this.emit({
      type: "swarm_worker_event",
      workerName,
      turnId,
      event,
    });
  }

  private buildWorkerPrompt(member: SwarmMemberRecord, unread: SwarmBoardMessage[]): string {
    const lines = [
      `[Swarm Board Delivery for @${member.name}]`,
      `Swarm: ${this.title}`,
      ...(this.goal ? [`Goal: ${this.goal}`] : []),
      "",
      "New board messages:",
      ...unread.map(
        (m) => `- #${m.seq} [${m.kind}] from ${m.from}: ${m.content}`,
      ),
      "",
      `Act on your assignment using your isolated Python kernel (${member.kernelId}). When done or blocked, post a concise report using swarm_post mentioning @${member.parentName || "coordinator"}.`,
    ];
    return lines.join("\n");
  }

  private isWorkerKilled(workerName: string): boolean {
    return this.members.get(workerName)?.state === "killed";
  }

  private isWorkerTurnCancelled(workerName: string, slot: WorkerRuntimeSlot): boolean {
    return (
      this.disposed ||
      this.stopRequested ||
      this.isWorkerKilled(workerName) ||
      slot.abortedThisTurn
    );
  }

  private async runWorkerLoop(workerName: string, slot: WorkerRuntimeSlot): Promise<void> {
    try {
      while (!this.disposed && !this.stopRequested) {
        const member = this.members.get(workerName);
        if (!member || this.isWorkerKilled(workerName)) break;

        const initialUnread = this.board.filter(
          (m) => m.seq > member.lastReadSeq && m.from !== workerName,
        );
        if (initialUnread.length === 0) break;

        if (!this.checkAutonomousGuard()) break;

        const acquired = await this.acquireWorkerSlot(workerName);
        if (!acquired) {
          break;
        }

        let startedTurn = false;
        let promptStarted = false;
        let wasAborted = false;
        let turnEpoch = this.autonomousGuardEpoch;
        const turnId = `turn_${randomUUID().slice(0, 10)}`;

        try {
          if (this.isWorkerTurnCancelled(workerName, slot)) {
            wasAborted = slot.abortedThisTurn;
            break;
          }

          const unread = this.board.filter(
            (m) => m.seq > member.lastReadSeq && m.from !== workerName,
          );
          if (unread.length === 0) {
            break;
          }

          // Re-check and consume autonomous turn budget after acquiring a worker slot
          // so already-queued tasks cannot bypass maxAutonomousTurns.
          turnEpoch = this.autonomousGuardEpoch;
          if (!this.tryConsumeAutonomousTurn()) {
            break;
          }
          startedTurn = true;

          const now = new Date().toISOString();
          const prompt = this.buildWorkerPrompt(member, unread);

          member.lastReadSeq = unread[unread.length - 1].seq;
          member.state = "working";
          member.currentActivity = "Starting turn";
          member.lastError = undefined;
          member.updatedAt = now;
          this.persistMetadata();
          this.emitMemberStatus(member);

          const userMsg: SwarmWorkerMessage = {
            id: `${turnId}_u`,
            role: "user",
            content: prompt,
            createdAt: now,
            isStreaming: false,
          };
          const assistantMsg: SwarmWorkerMessage = {
            id: `${turnId}_a`,
            role: "assistant",
            content: "",
            createdAt: now,
            isStreaming: true,
          };
          slot.activeMessages = { turnId, user: userMsg, assistant: assistantMsg };

          const handle = await this.ensureWorkerHandle(member, slot);
          if (!this.isWorkerTurnCancelled(workerName, slot)) {
            if (member.model) {
              const cur = handle.resolvedModel;
              if (
                !cur ||
                cur.provider !== member.model.provider ||
                cur.model !== member.model.model
              ) {
                await handle.setModel(member.model.provider, member.model.model);
              }
            } else if (handle.resolvedModel) {
              member.model = { ...handle.resolvedModel };
            }
          }

          if (!this.isWorkerTurnCancelled(workerName, slot)) {
            promptStarted = true;
            const result = await handle.runPrompt(prompt);
            if (!assistantMsg.content && result.finalText) {
              assistantMsg.content = result.finalText;
            }
            assistantMsg.isStreaming = false;

            // Persist completed messages
            const history = this.workerHistory.get(workerName) ?? [];
            history.push(userMsg, { ...assistantMsg });
            this.workerHistory.set(workerName, history);
            this.store.appendWorkerMessage(workerName, userMsg);
            this.store.appendWorkerMessage(workerName, assistantMsg);

            member.stats.turns += 1;
            member.stats.toolCalls += result.metrics.totalToolCalls ?? 0;
            member.stats.tokens += result.metrics.tokens.total ?? 0;
            member.stats.costUsd += result.metrics.estimatedCostUsd ?? 0;
            if (handle.resolvedModel) {
              member.model = { ...handle.resolvedModel };
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!slot.abortedThisTurn && !this.isWorkerKilled(workerName)) {
            member.lastError = message;
            if (slot.activeMessages) {
              slot.activeMessages.assistant.isStreaming = false;
              if (!slot.activeMessages.assistant.content) {
                slot.activeMessages.assistant.content = `Error: ${message}`;
              }
              const history = this.workerHistory.get(workerName) ?? [];
              history.push(slot.activeMessages.user, { ...slot.activeMessages.assistant });
              this.workerHistory.set(workerName, history);
              this.store.appendWorkerMessage(workerName, slot.activeMessages.user);
              this.store.appendWorkerMessage(workerName, slot.activeMessages.assistant);
            }
            this.emit({
              type: "swarm_worker_event",
              workerName,
              turnId,
              event: { type: "error", message },
            });
          }
        } finally {
          wasAborted = wasAborted || slot.abortedThisTurn;
          if (
            startedTurn &&
            !promptStarted &&
            (wasAborted || this.stopRequested || this.disposed || this.isWorkerKilled(workerName)) &&
            this.autonomousGuardEpoch === turnEpoch
          ) {
            this.autonomousTurnCount = Math.max(0, this.autonomousTurnCount - 1);
          }
          slot.activeMessages = undefined;
          slot.abortedThisTurn = false;
          this.releaseWorkerSlot();
          if (startedTurn && !this.isWorkerKilled(workerName)) {
            member.state = "waiting";
            member.currentActivity = undefined;
            member.updatedAt = new Date().toISOString();
            this.persistMetadata();
            this.emitMemberStatus(member);
          }
        }

        if (this.disposed || this.stopRequested || this.isWorkerKilled(workerName)) {
          break;
        }
        if (wasAborted && !slot.pendingWake) {
          break;
        }

        if (!slot.pendingWake) {
          const hasMoreMentions = this.board.some(
            (m) =>
              m.seq > member.lastReadSeq &&
              m.from !== workerName &&
              m.mentions.includes(workerName),
          );
          if (!hasMoreMentions) break;
        }
        slot.pendingWake = false;
      }
    } finally {
      slot.running = false;
      slot.pendingWake = false;
      slot.abortedThisTurn = false;
      this.maybeWakeCoordinatorAfterActivity();
    }
  }

  private hasWorkingWorkers(): boolean {
    for (const member of this.members.values()) {
      if (member.role === "worker" && member.state === "working") {
        return true;
      }
    }
    for (const slot of this.workerSlots.values()) {
      if (slot.running || slot.pendingWake) return true;
    }
    return this.semaphoreQueue.length > 0;
  }

  private getUnreadCoordinatorMessages(): SwarmBoardMessage[] {
    const coord = this.members.get("coordinator");
    if (!coord) return [];
    return this.board.filter(
      (m) => m.seq > coord.lastReadSeq && m.from !== "coordinator" && m.from !== "system",
    );
  }

  private maybeWakeCoordinatorAfterActivity(): void {
    if (this.disposed || this.stopRequested) return;
    const coord = this.members.get("coordinator");
    if (!coord || coord.state === "killed") return;

    const unread = this.getUnreadCoordinatorMessages();
    if (unread.length === 0) return;

    const explicitlyMentioned = unread.some((m) => m.mentions.includes("coordinator"));
    const workersSettledWithReports =
      !this.hasWorkingWorkers() &&
      unread.some((m) => m.from !== "user" && m.from !== "coordinator");

    if (explicitlyMentioned || workersSettledWithReports) {
      this.scheduleCoordinatorTurn();
    }
  }

  private scheduleCoordinatorTurn(): void {
    if (this.disposed || this.stopRequested || !this.coordinatorAdapter) return;
    if (this.userTurnActive || this.coordinatorRunningAutonomous || this.coordinatorAdapter.isBusy()) {
      this.coordinatorPendingWake = true;
      return;
    }

    this.coordinatorRunningAutonomous = true;
    this.coordinatorPendingWake = false;
    void this.runCoordinatorLoop();
  }

  private buildCoordinatorWakePrompt(unread: SwarmBoardMessage[]): string {
    const lines = [
      "[Swarm Board Update for @coordinator]",
      ...unread.map((m) => `- #${m.seq} [${m.kind}] from ${m.from}: ${m.content}`),
      "",
      "Review the worker reports above. Update the Swarm overview (`swarm` action `overview`) if milestones changed, dispatch follow-up workers if needed, or synthesize the final response for the user.",
    ];
    return lines.join("\n");
  }

  private async runCoordinatorLoop(): Promise<void> {
    try {
      while (!this.disposed && !this.stopRequested && this.coordinatorAdapter) {
        if (this.userTurnActive || this.coordinatorAdapter.isBusy()) {
          this.coordinatorPendingWake = true;
          break;
        }
        const coord = this.members.get("coordinator");
        if (!coord || coord.state === "killed") break;

        const unread = this.getUnreadCoordinatorMessages();
        if (unread.length === 0) break;

        if (!this.tryConsumeAutonomousTurn()) break;

        coord.lastReadSeq = unread[unread.length - 1].seq;
        coord.state = "working";
        coord.currentActivity = "Synthesizing worker updates";
        coord.lastError = undefined;
        coord.updatedAt = new Date().toISOString();
        this.persistMetadata();
        this.emitMemberStatus(coord);

        const messageId = `coord_${randomUUID().slice(0, 10)}`;
        this.emit({
          type: "swarm_coordinator_turn",
          phase: "start",
          messageId,
        });

        const prompt = this.buildCoordinatorWakePrompt(unread);
        try {
          const result = await this.coordinatorAdapter.runAutonomousTurn(prompt, (event) => {
            if (event.type === "artifact_registered") {
              this.recordArtifact("coordinator", event.artifact);
            }
            this.emit({
              type: "swarm_coordinator_turn",
              phase: "event",
              messageId,
              event,
            });
          });

          coord.stats.turns += 1;
          if (result.metrics) {
            coord.stats.toolCalls += result.metrics.totalToolCalls ?? 0;
            coord.stats.tokens += result.metrics.tokens?.total ?? 0;
            coord.stats.costUsd += result.metrics.estimatedCostUsd ?? 0;
          }
          coord.model = this.coordinatorAdapter.getModel() ?? coord.model;

          this.emit({
            type: "swarm_coordinator_turn",
            phase: "end",
            messageId,
            finalText: result.finalText,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          coord.lastError = message;
          this.emit({
            type: "swarm_coordinator_turn",
            phase: "end",
            messageId,
            error: message,
          });
        } finally {
          coord.state = "waiting";
          coord.currentActivity = undefined;
          coord.updatedAt = new Date().toISOString();
          this.persistMetadata();
          this.emitMemberStatus(coord);
        }

        if (!this.coordinatorPendingWake) {
          const nextUnread = this.getUnreadCoordinatorMessages();
          const hasExplicit = nextUnread.some((m) => m.mentions.includes("coordinator"));
          const settledReports =
            !this.hasWorkingWorkers() &&
            nextUnread.some((m) => m.from !== "user" && m.from !== "coordinator");
          if (!hasExplicit && !settledReports) break;
        }
        this.coordinatorPendingWake = false;
      }
    } finally {
      this.coordinatorRunningAutonomous = false;
    }
  }
}

export function loadPersistedSwarmSnapshot(
  pilabHomeDir: string,
  sessionId: string,
): SwarmSnapshot | null {
  const store = new SwarmStore(pilabHomeDir, sessionId);
  const loaded = store.loadOrNull();
  return loaded ? buildSnapshotFromLoaded(loaded) : null;
}

export function createSwarmConfig(overrides: Partial<PiLabConfig> = {}): PiLabConfig {
  return loadConfig(overrides);
}
