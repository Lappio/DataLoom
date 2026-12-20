import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { validateSessionId, type PiLabConfig } from "../config.js";
import { SessionMetricsTracker, type RunMetricsSnapshot } from "../metrics.js";
import type { PythonRuntimeClient } from "../runtime-client.js";

export function stateDirectory(home: string, id: string) {
  return path.join(home, "state", "sessions", validateSessionId(id));
}

/** A new context is built for each Pi session replacement, but not /reload. */
export class SessionContext {
  kernelId: string = randomUUID();
  readonly webSessionId?: string;
  readonly stateDir: string;
  readonly workspaceId: string;
  planDir: string;
  tracker!: SessionMetricsTracker;
  private session!: AgentSession;
  private last?: RunMetricsSnapshot;
  private closing?: Promise<RunMetricsSnapshot>;
  private unsubscribe?: () => void;
  private started = false;

  constructor(
    readonly config: PiLabConfig,
    readonly sessionId: string,
    readonly cwd: string,
    readonly metricsDir: string,
    readonly client: PythonRuntimeClient,
    kernelIdOverride?: string,
    webSessionIdOverride?: string,
  ) {
    if (kernelIdOverride) {
      this.kernelId = validateSessionId(kernelIdOverride);
    }
    if (webSessionIdOverride) {
      this.webSessionId = validateSessionId(webSessionIdOverride);
    }
    this.workspaceId = fs.realpathSync(cwd);
    this.stateDir = stateDirectory(config.pilabHomeDir, sessionId);
    this.planDir = this.stateDir;
    const binding = path.join(this.stateDir, "binding.json");
    if (fs.existsSync(binding)) {
      const previous = JSON.parse(fs.readFileSync(binding, "utf8"));
      if (previous.workspaceId !== this.workspaceId)
        throw new Error("Session already belongs to another workspace. Use a different session ID.");
    }
    fs.mkdirSync(this.stateDir, { recursive: true });
  }

  bind(session: AgentSession, unsubscribe: () => void) {
    this.session = session;
    this.unsubscribe = unsubscribe;
    const branch = session.sessionManager
      .getBranch()
      .reverse()
      .find((entry) => entry.type === "custom" && entry.customType === "pilab.branch");
    if (branch?.type === "custom" && typeof branch.data === "string")
      this.planDir = path.join(this.stateDir, "branches", validateSessionId(branch.data));
    this.begin();
  }

  private begin() {
    const { client, kernelId, session } = this;
    const { enableCustomTools, enableSkills, pilabHomeDir } = this.config;
    this.last = undefined;
    this.tracker = new SessionMetricsTracker({
      sessionId: this.sessionId,
      webSessionId: this.webSessionId,
      workspaceId: this.workspaceId,
      kernelId,
      sessionWorkspace: this.metricsDir,
      archiveRoot: path.join(pilabHomeDir, "metrics"),
      baseline: session.getSessionStats(),
      enableCustomTools,
      enableSkills,
      activeTools: session.getActiveToolNames(),
      activeSkills: session.resourceLoader.getSkills().skills.map((skill) => skill.name),
      get generation() {
        return client.generation(kernelId);
      },
      get model() {
        return session.model && session.model.provider + "/" + session.model.id;
      },
      get thinkingLevel() {
        return session.thinkingLevel;
      },
    });
  }

  startPrompt() {
    if (this.started || this.last?.finishedAt) this.begin();
    this.tracker.startClock();
    this.started = true;
    this.save();
  }

  save(done = false) {
    if (this.last?.finishedAt) return this.last;
    const metrics = this.tracker.save(this.session.getSessionStats(), done);
    this.last = metrics;
    this.writeBinding(metrics, metrics.generation ? "ready" : "cold");
    return metrics;
  }

  private writeBinding(metrics: RunMetricsSnapshot, status: "closed" | "ready" | "cold") {
    const file = path.join(this.stateDir, "binding.json");
    const tmp = file + "." + this.kernelId;
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        sessionId: this.sessionId,
        ...(this.webSessionId ? { webSessionId: this.webSessionId } : {}),
        workspaceId: this.workspaceId,
        kernelId: this.kernelId,
        runId: metrics.runId,
        generation: metrics.generation,
        status,
      }),
    );
    fs.renameSync(tmp, file);
  }

  private async release() {
    if (this.client.hasKernel(this.kernelId)) await this.client.shutdownSession(this.kernelId);
  }

  async branch() {
    this.save(true);
    await this.release();
    this.kernelId = randomUUID();
    this.session.sessionManager.appendCustomEntry("pilab.branch", this.kernelId);
    this.planDir = path.join(this.stateDir, "branches", this.kernelId);
    this.started = false;
    this.begin();
    this.save();
  }

  close() {
    return (this.closing ??= this.finish());
  }

  private async finish() {
    this.unsubscribe?.();
    try {
      // Opening a saved Web conversation without sending a prompt must not erase its metrics.
      const metrics =
        this.started || this.last ? this.save(true) : this.tracker.snapshot(this.session.getSessionStats(), true);
      this.writeBinding(metrics, "closed");
      return metrics;
    } finally {
      await this.release();
    }
  }
}
