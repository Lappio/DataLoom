import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stateDirectory } from "../core/session-context.js";
import type {
  SwarmBoardMessage,
  SwarmMemberRecord,
  SwarmSnapshot,
  SwarmSummary,
  SwarmTimelineItem,
  SwarmWorkGroup,
  SwarmWorkerMessage,
} from "./types.js";

export interface PersistedSwarmMetadata {
  swarmId: string;
  sessionId: string;
  active: boolean;
  title: string;
  goal: string;
  pausedReason?: string;
  workGroups: SwarmWorkGroup[];
  members: SwarmMemberRecord[];
  nextSeq: number;
  updatedAt: string;
}

export interface LoadedSwarmState {
  metadata: PersistedSwarmMetadata;
  board: SwarmBoardMessage[];
  timeline: SwarmTimelineItem[];
  workerMessages: Record<string, SwarmWorkerMessage[]>;
}

function readJsonlFile<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf-8");
  const items: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed) as T);
    } catch {
      // Skip malformed trailing line if a crash occurred mid-write
    }
  }
  return items;
}

function appendJsonlFile(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(value) + "\n", "utf-8");
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpPath, filePath);
}

export function swarmDirectory(pilabHomeDir: string, sessionId: string): string {
  return path.join(stateDirectory(pilabHomeDir, sessionId), "swarm");
}

export function hasPersistedSwarm(pilabHomeDir: string, sessionId: string): boolean {
  try {
    return fs.existsSync(path.join(swarmDirectory(pilabHomeDir, sessionId), "swarm.json"));
  } catch {
    return false;
  }
}

export function summarizeSwarm(
  title: string,
  members: SwarmMemberRecord[],
): SwarmSummary {
  let workingCount = 0;
  let waitingCount = 0;
  let totalMembers = 0;
  for (const m of members) {
    if (m.state === "killed") continue;
    totalMembers += 1;
    if (m.state === "working") workingCount += 1;
    else if (m.state === "waiting") waitingCount += 1;
  }
  return {
    title,
    workingCount,
    waitingCount,
    totalMembers,
  };
}

export function readPersistedSwarmSummary(
  pilabHomeDir: string,
  sessionId: string,
): SwarmSummary | null {
  try {
    const file = path.join(swarmDirectory(pilabHomeDir, sessionId), "swarm.json");
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as PersistedSwarmMetadata;
    const normalizedMembers = parsed.members.map((m) =>
      m.state === "working" || m.state === "waiting"
        ? { ...m, state: "stopped" as const, currentActivity: undefined }
        : m,
    );
    return summarizeSwarm(parsed.title || "Swarm", normalizedMembers);
  } catch {
    return null;
  }
}

/** Read-only lookup of all member session/kernel IDs persisted for a Web session's Swarm. */
export function readPersistedSwarmMemberSessionIds(
  pilabHomeDir: string,
  sessionId: string,
): string[] {
  try {
    const file = path.join(swarmDirectory(pilabHomeDir, sessionId), "swarm.json");
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as PersistedSwarmMetadata;
    return (parsed.members ?? [])
      .map((m) => m.kernelId)
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  } catch {
    return [];
  }
}

/** Read-only lookup of persisted worker run IDs from worker run_metrics.json files. */
export function readPersistedSwarmWorkerRunIds(
  pilabHomeDir: string,
  sessionId: string,
): string[] {
  try {
    const root = swarmDirectory(pilabHomeDir, sessionId);
    const file = path.join(root, "swarm.json");
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as PersistedSwarmMetadata;
    const runIds: string[] = [];
    for (const member of parsed.members ?? []) {
      if (member.role !== "worker") continue;
      const metricsPath = path.join(root, "workers", member.name, "run_metrics.json");
      if (!fs.existsSync(metricsPath)) continue;
      try {
        const metrics = JSON.parse(fs.readFileSync(metricsPath, "utf-8")) as { runId?: unknown };
        if (typeof metrics.runId === "string" && metrics.runId.trim()) {
          runIds.push(metrics.runId.trim());
        }
      } catch {
        // Ignore corrupt worker metrics
      }
    }
    return runIds;
  } catch {
    return [];
  }
}

export class SwarmStore {
  readonly rootDir: string;
  readonly metadataPath: string;
  readonly boardPath: string;
  readonly timelinePath: string;
  readonly workersRootDir: string;

  constructor(
    readonly pilabHomeDir: string,
    readonly sessionId: string,
  ) {
    this.rootDir = swarmDirectory(pilabHomeDir, sessionId);
    this.metadataPath = path.join(this.rootDir, "swarm.json");
    this.boardPath = path.join(this.rootDir, "board.jsonl");
    this.timelinePath = path.join(this.rootDir, "timeline.jsonl");
    this.workersRootDir = path.join(this.rootDir, "workers");
  }

  exists(): boolean {
    return fs.existsSync(this.metadataPath);
  }

  workerDir(workerName: string): string {
    const dir = path.join(this.workersRootDir, workerName);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  workerTranscriptPath(workerName: string): string {
    return path.join(this.workerDir(workerName), "transcript.jsonl");
  }

  saveMetadata(metadata: PersistedSwarmMetadata): void {
    writeJsonAtomic(this.metadataPath, metadata);
  }

  appendBoardMessage(message: SwarmBoardMessage): void {
    appendJsonlFile(this.boardPath, message);
  }

  appendTimelineItem(item: SwarmTimelineItem): void {
    appendJsonlFile(this.timelinePath, item);
  }

  appendWorkerMessage(workerName: string, message: SwarmWorkerMessage): void {
    const persisted: SwarmWorkerMessage = { ...message, isStreaming: false };
    appendJsonlFile(this.workerTranscriptPath(workerName), persisted);
  }

  readWorkerMessages(workerName: string): SwarmWorkerMessage[] {
    const transcriptPath = path.join(this.workersRootDir, workerName, "transcript.jsonl");
    return readJsonlFile<SwarmWorkerMessage>(transcriptPath).map((msg) => ({
      ...msg,
      isStreaming: false,
    }));
  }

  /**
   * Loads persisted Swarm state from disk.
   * Any member previously marked `working` or `waiting` before a server restart
   * is transitioned to `stopped` so it never auto-burns tokens and only revives on `@mention`.
   */
  loadOrNull(): LoadedSwarmState | null {
    if (!fs.existsSync(this.metadataPath)) return null;
    const raw = JSON.parse(fs.readFileSync(this.metadataPath, "utf-8")) as PersistedSwarmMetadata;
    const board = readJsonlFile<SwarmBoardMessage>(this.boardPath);
    const timeline = readJsonlFile<SwarmTimelineItem>(this.timelinePath);

    let changed = false;
    const members: SwarmMemberRecord[] = (raw.members ?? []).map((member) => {
      if (member.state === "working" || member.state === "waiting") {
        changed = true;
        return {
          ...member,
          state: "stopped" as const,
          currentActivity: undefined,
        };
      }
      return member;
    });

    const maxBoardSeq = board.reduce((max, msg) => Math.max(max, msg.seq), 0);
    const nextSeq = Math.max(raw.nextSeq ?? 1, maxBoardSeq + 1);
    const metadata: PersistedSwarmMetadata = {
      ...raw,
      members,
      nextSeq,
    };

    if (changed) {
      this.saveMetadata(metadata);
    }

    const workerMessages: Record<string, SwarmWorkerMessage[]> = {};
    for (const member of members) {
      if (member.role === "worker") {
        workerMessages[member.name] = this.readWorkerMessages(member.name);
      }
    }

    return {
      metadata,
      board,
      timeline,
      workerMessages,
    };
  }

  deleteAll(): void {
    fs.rmSync(this.rootDir, { recursive: true, force: true });
  }
}

export function buildSnapshotFromLoaded(loaded: LoadedSwarmState): SwarmSnapshot {
  return {
    swarmId: loaded.metadata.swarmId,
    sessionId: loaded.metadata.sessionId,
    active: loaded.metadata.active,
    title: loaded.metadata.title,
    goal: loaded.metadata.goal,
    ...(loaded.metadata.pausedReason ? { pausedReason: loaded.metadata.pausedReason } : {}),
    workGroups: loaded.metadata.workGroups,
    members: loaded.metadata.members,
    board: loaded.board,
    timeline: loaded.timeline,
    workerMessages: loaded.workerMessages,
    updatedAt: loaded.metadata.updatedAt,
  };
}
