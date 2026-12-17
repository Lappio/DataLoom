import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PythonRuntimeSupervisor } from "./runtime-supervisor.js";

export interface KernelExecutionError {
  ename: string;
  evalue: string;
  traceback: string[];
}

export interface KernelCapturedImage {
  filename: string;
  relative_path: string;
  absolute_path: string;
  mime_type: string;
  source: "display_data" | "saved_file";
  size_bytes: number;
  base64_data?: string | null;
}

export interface KernelExecutionResult {
  session_id: string;
  generation?: string;
  status: "ok" | "error" | "timeout";
  execution_count: number | null;
  stdout: string;
  stderr: string;
  result: string | null;
  error: KernelExecutionError | null;
  images: KernelCapturedImage[];
  duration_ms: number;
}

export interface RuntimeHealth {
  status: string;
  workspace_root: string;
  active_sessions: number;
}

export interface PythonRuntimeClientOptions {
  /** Lazily spawn the local Python runtime on first execute() call (default: true unless PILAB_AUTO_START_RUNTIME=false). */
  autoStart?: boolean;
  runtimeDir?: string;
  workspaceRoot?: string;
  pilabHomeDir?: string;
  startupTimeoutMs?: number;
}

function shouldAutoStart(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const envVal = process.env.PILAB_AUTO_START_RUNTIME?.trim().toLowerCase();
  if (envVal === "false" || envVal === "0" || envVal === "off") return false;
  return true;
}

export class PythonRuntimeClient {
  private readonly endpoint: string;
  private readonly used = new Set<string>();
  hasKernel(id: string) {
    return this.used.has(id);
  }
  private readonly generations = new Map<string, string>();
  private get baseUrl() {
    return this.supervisor?.url ?? this.endpoint;
  }

  generation(kernelId: string) {
    return this.generations.get(kernelId);
  }
  private readonly supervisor: PythonRuntimeSupervisor | null;

  constructor(baseUrl: string, options: PythonRuntimeClientOptions = {}) {
    this.endpoint = baseUrl.replace(/\/+$/, "");
    this.supervisor = shouldAutoStart(options.autoStart)
      ? new PythonRuntimeSupervisor({
          baseUrl: this.endpoint,
          runtimeDir: options.runtimeDir,
          workspaceRoot: options.workspaceRoot,
          pilabHomeDir: options.pilabHomeDir,
          startupTimeoutMs: options.startupTimeoutMs,
        })
      : null;
  }

  get isManagedRuntimeRunning(): boolean {
    return this.supervisor?.isManagedRunning ?? false;
  }

  async ensureRunning(signal?: AbortSignal): Promise<void> {
    if (this.supervisor) {
      await this.supervisor.ensureRunning(signal);
    }
  }

  async stopManagedRuntime(): Promise<void> {
    if (this.supervisor) {
      await this.supervisor.stop();
    }
  }

  async health(): Promise<RuntimeHealth> {
    const resp = await fetch(`${this.baseUrl}/health`, { method: "GET" });
    if (!resp.ok) {
      throw new Error(`Runtime health check failed (${resp.status}): ${await resp.text()}`);
    }
    return (await resp.json()) as RuntimeHealth;
  }

  async execute(
    sessionId: string,
    code: string,
    timeout = 60,
    signal?: AbortSignal,
    workspaceDir?: string,
  ): Promise<KernelExecutionResult> {
    // Lazy-start local Python runtime only when the agent actually runs Python or inspects a dataset
    await this.ensureRunning(signal);

    signal?.throwIfAborted();
    this.used.add(sessionId);
    const executionId = randomUUID();
    const url = this.baseUrl;
    // Keep the request open until the worker acknowledges cancellation. A socket
    // disconnect by itself does not interrupt code running inside Jupyter.
    let finished = false;
    const interrupt = async () => {
      while (!finished) {
        const response = await fetch(
          url + "/sessions/" + encodeURIComponent(sessionId) + "/interrupt/" + executionId,
          {
            method: "POST",
            signal: AbortSignal.timeout(2000),
          },
        );
        if (!response.ok) throw new Error("Runtime does not support cancellation");
        if (((await response.json()) as { interrupted: boolean }).interrupted) return;
        await delay(50);
      }
    };
    const request = new AbortController();
    const cancel = () => {
      void interrupt().catch((err) => request.abort(err));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const resp = await fetch(url + "/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          execution_id: executionId,
          code,
          timeout,
          expected_generation: this.generations.get(sessionId),
          include_image_base64: false,
          workspace_dir: workspaceDir,
        }),
        signal: request.signal,
      });
      if (!resp.ok) throw new Error("Python runtime: " + (await resp.text()));
      const result = (await resp.json()) as KernelExecutionResult;
      if (result.generation) this.generations.set(sessionId, result.generation);
      signal?.throwIfAborted();
      return result;
    } finally {
      finished = true;
      signal?.removeEventListener("abort", cancel);
    }
  }

  async restartSession(sessionId: string): Promise<void> {
    await this.ensureRunning();
    const resp = await fetch(`${this.baseUrl}/sessions/${encodeURIComponent(sessionId)}/restart`, {
      method: "POST",
    });
    if (!resp.ok) {
      throw new Error(`Failed to restart kernel session (${resp.status}): ${await resp.text()}`);
    }
  }

  async shutdownSession(sessionId: string): Promise<void> {
    this.used.delete(sessionId);
    this.generations.delete(sessionId);
    try {
      const resp = await fetch(`${this.baseUrl}/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
      if (!resp.ok) {
        throw new Error(`Failed to shutdown kernel session (${resp.status}): ${await resp.text()}`);
      }
    } catch {
      // Ignore if runtime was never started or already stopped
    }
  }
}
