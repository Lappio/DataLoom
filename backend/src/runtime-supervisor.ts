import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_RUNTIME_DIR = path.resolve(__dirname, "..", "..", "runtime");

export interface RuntimeSupervisorOptions {
  baseUrl: string;
  runtimeDir?: string;
  workspaceRoot?: string;
  startupTimeoutMs?: number;
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function resolvePythonExecutable(runtimeDir: string): string {
  if (process.env.PILAB_PYTHON_BIN && fs.existsSync(process.env.PILAB_PYTHON_BIN)) {
    return process.env.PILAB_PYTHON_BIN;
  }
  const winVenv = path.join(runtimeDir, ".venv", "Scripts", "python.exe");
  if (fs.existsSync(winVenv)) return winVenv;

  const unixVenv = path.join(runtimeDir, ".venv", "bin", "python");
  if (fs.existsSync(unixVenv)) return unixVenv;

  return process.platform === "win32" ? "python" : "python3";
}

function killProcessTreeSync(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.killed) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

/**
 * Lazily spawns the local Phase 1 FastAPI Python Kernel runtime on first tool invocation
 * and guarantees clean shutdown when the parent Node.js process exits.
 */
export class PythonRuntimeSupervisor {
  private readonly baseUrl: string;
  private readonly runtimeDir: string;
  private readonly workspaceRoot?: string;
  private readonly startupTimeoutMs: number;
  private child: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private exitHookRegistered = false;
  private stderrTail = "";

  constructor(options: RuntimeSupervisorOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.runtimeDir = options.runtimeDir ?? process.env.PILAB_RUNTIME_DIR ?? DEFAULT_RUNTIME_DIR;
    this.workspaceRoot = options.workspaceRoot;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 25_000;
  }

  get isManagedRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed;
  }

  private async isHealthy(timeoutMs = 1500): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/health`, {
        method: "GET",
        signal: controller.signal,
      });
      return resp.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private registerExitHooks(): void {
    if (this.exitHookRegistered) return;
    this.exitHookRegistered = true;

    const syncCleanup = () => {
      if (this.child) {
        killProcessTreeSync(this.child);
        this.child = null;
      }
    };

    process.once("exit", syncCleanup);
    process.once("SIGINT", () => {
      syncCleanup();
      process.exit(130);
    });
    process.once("SIGTERM", () => {
      syncCleanup();
      process.exit(143);
    });
  }

  async ensureRunning(signal?: AbortSignal): Promise<void> {
    // Fast path: already managed & alive, or an external runtime is already serving
    if (await this.isHealthy()) {
      return;
    }

    if (this.startPromise) {
      return this.startPromise;
    }

    const parsed = new URL(this.baseUrl);
    if (!isLocalHost(parsed.hostname)) {
      throw new Error(
        `Python runtime at remote URL "${this.baseUrl}" is unreachable and cannot be auto-started locally.`,
      );
    }

    const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname.replace(/^\[|\]$/g, "");
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");

    this.startPromise = this.spawnAndWait(host, port, signal).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnAndWait(host: string, port: string, signal?: AbortSignal): Promise<void> {
    if (!fs.existsSync(path.join(this.runtimeDir, "api_server.py"))) {
      throw new Error(`Cannot lazy-start Python runtime: api_server.py not found in "${this.runtimeDir}".`);
    }

    const pythonExe = resolvePythonExecutable(this.runtimeDir);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
    };
    if (this.workspaceRoot) {
      env.PILAB_WORKSPACE_ROOT = this.workspaceRoot;
    }

    this.stderrTail = "";
    const child = spawn(
      pythonExe,
      ["-m", "uvicorn", "api_server:app", "--host", host, "--port", port, "--log-level", "warning"],
      {
        cwd: this.runtimeDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );

    this.child = child;
    this.registerExitHooks();

    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf-8")).slice(-2000);
    });
    child.stdout?.on("data", () => {
      // Drain stdout silently so TUI screen is never corrupted and pipe never blocks
    });

    const spawnState: { error: Error | null } = { error: null };
    child.once("error", (err) => {
      spawnState.error = err;
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await this.stop();
        throw new Error("Aborted while starting Python runtime.");
      }
      if (spawnState.error) {
        const msg = spawnState.error.message;
        await this.stop();
        throw new Error(`Failed to spawn Python runtime (${pythonExe}): ${msg}`);
      }
      if (child.exitCode !== null) {
        const detail = this.stderrTail.trim();
        this.child = null;
        throw new Error(
          `Python runtime exited prematurely with code ${child.exitCode}.${detail ? `\n${detail}` : ""}`,
        );
      }
      if (await this.isHealthy(1000)) {
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    const detail = this.stderrTail.trim();
    await this.stop();
    throw new Error(
      `Timed out after ${this.startupTimeoutMs}ms waiting for lazy Python runtime at ${this.baseUrl}.${detail ? `\n${detail}` : ""}`,
    );
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;

    if (child.exitCode !== null) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        killProcessTreeSync(child);
        resolve();
      }, 3000);

      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });

      try {
        if (process.platform === "win32") {
          killProcessTreeSync(child);
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}
