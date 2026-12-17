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
  pilabHomeDir?: string;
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
  if (!child.pid || child.exitCode !== null) return;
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
  private baseUrl: string;
  private readonly ephemeral: boolean;

  get url() {
    return this.baseUrl;
  }
  private readonly runtimeDir: string;
  private readonly workspaceRoot?: string;
  private readonly pilabHomeDir?: string;
  private readonly startupTimeoutMs: number;
  private child: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private stderrTail = "";

  constructor(options: RuntimeSupervisorOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.ephemeral = new URL(this.baseUrl).port === "0";
    this.runtimeDir = options.runtimeDir ?? process.env.PILAB_RUNTIME_DIR ?? DEFAULT_RUNTIME_DIR;
    this.workspaceRoot = options.workspaceRoot;
    this.pilabHomeDir = options.pilabHomeDir;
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

  private readonly cleanup = () => {
    if (this.child) killProcessTreeSync(this.child);
  };

  async ensureRunning(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    // One startup per application. Cancelling A must never stop B's startup.
    this.startPromise ??= this.start().finally(() => {
      this.startPromise = null;
    });
    await this.startPromise;
    signal?.throwIfAborted();
  }

  private async start(): Promise<void> {
    if (this.isManagedRunning || (!this.ephemeral && (await this.isHealthy()))) return;
    const parsed = new URL(this.baseUrl);
    if (!isLocalHost(parsed.hostname)) {
      throw new Error(
        `Python runtime at remote URL "${this.baseUrl}" is unreachable and cannot be auto-started locally.`,
      );
    }

    const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname.replace(/^\[|\]$/g, "");
    const port = this.ephemeral ? "0" : parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    await this.spawnAndWait(host, port);
  }

  private async spawnAndWait(host: string, port: string): Promise<void> {
    if (!fs.existsSync(path.join(this.runtimeDir, "api_server.py"))) {
      throw new Error(`Cannot lazy-start Python runtime: api_server.py not found in "${this.runtimeDir}".`);
    }

    const pythonExe = resolvePythonExecutable(this.runtimeDir);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PILAB_RUNTIME_HOST: host,
      PILAB_RUNTIME_PORT: port,
      PYTHONIOENCODING: "utf-8",
    };
    if (this.pilabHomeDir) env.PILAB_HOME = this.pilabHomeDir;
    if (this.workspaceRoot) {
      env.PILAB_WORKSPACE_ROOT = this.workspaceRoot;
    }

    this.stderrTail = "";
    const child = spawn(pythonExe, ["api_server.py"], {
      cwd: this.runtimeDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child = child;
    process.once("exit", this.cleanup);
    // Standalone hosts without a signal handler would otherwise leave the runtime orphaned.
    const exitOnSignal = (signal: NodeJS.Signals) => {
      this.cleanup();
      process.exit(signal === "SIGINT" ? 130 : 143);
    };
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      if (!process.listenerCount(signal)) process.once(signal, exitOnSignal);
      child.once("close", () => process.off(signal, exitOnSignal));
    }
    child.once("exit", () => {
      process.off("exit", this.cleanup);
      if (this.child === child) this.child = null;
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf-8")).slice(-2000);
    });
    let announced = !this.ephemeral;
    let output = "";
    child.stdout?.on("data", (chunk) => {
      if (announced) return;
      output += chunk.toString();
      const match = output.match(/PILAB_PORT=(\d+)\s/);
      if (match) {
        const url = new URL(this.baseUrl);
        url.port = match[1];
        this.baseUrl = url.origin;
        announced = true;
      }
    });

    const spawnState: { error: Error | null } = { error: null };
    child.once("error", (err) => {
      spawnState.error = err;
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (spawnState.error) {
        const msg = spawnState.error.message;
        await this.stopChild();
        throw new Error(`Failed to spawn Python runtime (${pythonExe}): ${msg}`);
      }
      if (child.exitCode !== null) {
        const detail = this.stderrTail.trim();
        this.child = null;
        throw new Error(
          `Python runtime exited prematurely with code ${child.exitCode}.${detail ? `\n${detail}` : ""}`,
        );
      }
      if (announced && (await this.isHealthy(1000))) {
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    const detail = this.stderrTail.trim();
    await this.stopChild();
    throw new Error(
      `Timed out after ${this.startupTimeoutMs}ms waiting for lazy Python runtime at ${this.baseUrl}.${detail ? `\n${detail}` : ""}`,
    );
  }

  async stop(): Promise<void> {
    await this.startPromise?.catch(() => {});
    await this.stopChild();
  }

  private async stopChild(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    process.off("exit", this.cleanup);

    if (child.exitCode !== null) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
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
