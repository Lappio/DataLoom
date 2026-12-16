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
  startupTimeoutMs?: number;
}

function shouldAutoStart(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const envVal = process.env.PILAB_AUTO_START_RUNTIME?.trim().toLowerCase();
  if (envVal === "false" || envVal === "0" || envVal === "off") return false;
  return true;
}

export class PythonRuntimeClient {
  private readonly baseUrl: string;
  private readonly supervisor: PythonRuntimeSupervisor | null;

  constructor(baseUrl: string, options: PythonRuntimeClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.supervisor = shouldAutoStart(options.autoStart)
      ? new PythonRuntimeSupervisor({
          baseUrl: this.baseUrl,
          runtimeDir: options.runtimeDir,
          workspaceRoot: options.workspaceRoot,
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

    const resp = await fetch(`${this.baseUrl}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: sessionId,
        code,
        timeout,
        include_image_base64: false,
        ...(workspaceDir ? { workspace_dir: workspaceDir } : {}),
      }),
      signal,
    });

    if (!resp.ok) {
      const detail = await resp.text();
      throw new Error(`Python runtime HTTP ${resp.status}: ${detail}`);
    }
    return (await resp.json()) as KernelExecutionResult;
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
