import { execFile } from "node:child_process";
import fs from "node:fs";

export const DEFAULT_PICKER_PROMPT = "选择工作目录";
export const DEFAULT_PICKER_TIMEOUT_MS = 5 * 60 * 1000;

export interface PickDirectoryResult {
  path: string | null;
  cancelled: boolean;
  supported: boolean;
  error?: string;
}

export interface PickerCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface CommandRunResult {
  stdout: string;
  stderr: string;
}

export interface CommandRunError extends Error {
  code?: string | number | null;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  stdout?: string;
  stderr?: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: { timeoutMs: number; env?: Record<string, string> },
) => Promise<CommandRunResult>;

export type DirectoryValidator = (dirPath: string) => boolean;

export interface PickDirectoryOptions {
  prompt?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  runCommand?: CommandRunner;
  validateDirectory?: DirectoryValidator;
}

export function sanitizePrompt(prompt?: string): string {
  const cleaned = (prompt ?? "").replace(/[\r\n\t]+/g, " ").trim();
  return cleaned || DEFAULT_PICKER_PROMPT;
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&");
}

export function buildMacOsPickerCommand(prompt?: string): PickerCommand {
  const safePrompt = escapeAppleScriptString(sanitizePrompt(prompt));
  return {
    command: "osascript",
    args: ["-e", `POSIX path of (choose folder with prompt "${safePrompt}")`],
  };
}

export function buildWindowsPickerCommand(prompt?: string): PickerCommand {
  const safePrompt = sanitizePrompt(prompt);
  const script = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$owner = New-Object System.Windows.Forms.Form",
    "$owner.TopMost = $true",
    "$owner.ShowInTaskbar = $false",
    "$owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
    "if ($dialog.PSObject.Properties['AutoUpgradeEnabled']) { $dialog.AutoUpgradeEnabled = $true }",
    "$dialog.Description = $env:PILAB_PICKER_PROMPT",
    "if ($dialog.PSObject.Properties['UseDescriptionForTitle']) { $dialog.UseDescriptionForTitle = $true }",
    "try {",
    "  $result = $dialog.ShowDialog($owner)",
    "  if ($result -eq [System.Windows.Forms.DialogResult]::OK) {",
    "    [Console]::Out.Write($dialog.SelectedPath)",
    "  }",
    "} finally {",
    "  $dialog.Dispose()",
    "  $owner.Dispose()",
    "}",
  ].join("; ");

  return {
    command: "pwsh.exe",
    args: ["-NoProfile", "-STA", "-Command", script],
    env: { PILAB_PICKER_PROMPT: safePrompt },
  };
}

export function buildLinuxPickerCommands(prompt?: string): PickerCommand[] {
  const safePrompt = sanitizePrompt(prompt);
  return [
    {
      command: "zenity",
      args: ["--file-selection", "--directory", `--title=${safePrompt}`],
    },
    {
      command: "kdialog",
      args: ["--title", safePrompt, "--getexistingdirectory"],
    },
  ];
}

export function normalizePickedPath(
  rawOutput: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const trimmed = rawOutput.replace(/^\uFEFF/, "").trim();
  if (!trimmed || trimmed.includes("\0")) {
    return null;
  }

  if (platform === "win32") {
    if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) {
      return `${trimmed[0]}:\\`;
    }
    const stripped = trimmed.replace(/[\\/]+$/, "");
    return stripped || null;
  }

  if (/^\/+$/.test(trimmed)) {
    return "/";
  }
  const stripped = trimmed.replace(/\/+$/, "");
  return stripped || null;
}

export function isMacOsCancelError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as CommandRunError;
  const text = `${err.stderr ?? ""}\n${err.stdout ?? ""}\n${err.message ?? ""}`;
  return text.includes("-128") || /user cancel(?:ed|led)/i.test(text);
}

export function isCommandNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as CommandRunError;
  return err.code === "ENOENT";
}

export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as CommandRunError;
  return Boolean(err.killed) || err.code === "ETIMEDOUT";
}

export function isLinuxDisplayUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as CommandRunError;
  const text = `${err.stderr ?? ""}\n${err.message ?? ""}`;
  return /cannot open display|could not connect to display|no display name|qt\.qpa\.xcb/i.test(text);
}

function defaultRunCommand(
  command: string,
  args: string[],
  options: { timeoutMs: number; env?: Record<string, string> },
): Promise<CommandRunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeoutMs,
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: options.env ? { ...process.env, ...options.env } : process.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          const runErr = err as CommandRunError;
          runErr.stdout = typeof stdout === "string" ? stdout : String(stdout ?? "");
          runErr.stderr = typeof stderr === "string" ? stderr : String(stderr ?? "");
          reject(runErr);
          return;
        }
        resolve({
          stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
          stderr: typeof stderr === "string" ? stderr : String(stderr ?? ""),
        });
      },
    );
  });
}

function defaultValidateDirectory(dirPath: string): boolean {
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function finalizePickedOutput(
  stdout: string,
  platform: NodeJS.Platform,
  validateDirectory: DirectoryValidator,
): PickDirectoryResult {
  const normalized = normalizePickedPath(stdout, platform);
  if (!normalized) {
    return { path: null, cancelled: true, supported: true };
  }
  if (!validateDirectory(normalized)) {
    return {
      path: null,
      cancelled: false,
      supported: true,
      error: `Selected path is not an accessible directory: ${normalized}`,
    };
  }
  return { path: normalized, cancelled: false, supported: true };
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== "object") return fallback;
  const err = error as CommandRunError;
  const detail = (err.stderr ?? "").trim() || (err.message ?? "").trim();
  return detail || fallback;
}

export async function pickLocalDirectory(
  options: PickDirectoryOptions = {},
): Promise<PickDirectoryResult> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PICKER_TIMEOUT_MS;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const validateDirectory = options.validateDirectory ?? defaultValidateDirectory;

  if (platform === "darwin") {
    const cmd = buildMacOsPickerCommand(options.prompt);
    try {
      const { stdout } = await runCommand(cmd.command, cmd.args, {
        timeoutMs,
        ...(cmd.env ? { env: cmd.env } : {}),
      });
      return finalizePickedOutput(stdout, platform, validateDirectory);
    } catch (err) {
      if (isMacOsCancelError(err)) {
        return { path: null, cancelled: true, supported: true };
      }
      if (isCommandNotFoundError(err)) {
        return {
          path: null,
          cancelled: false,
          supported: false,
          error: "No native directory picker available",
        };
      }
      if (isTimeoutError(err)) {
        return {
          path: null,
          cancelled: false,
          supported: true,
          error: "Directory picker timed out",
        };
      }
      return {
        path: null,
        cancelled: false,
        supported: true,
        error: extractErrorMessage(err, "Failed to open macOS directory picker"),
      };
    }
  }

  if (platform === "win32") {
    const cmd = buildWindowsPickerCommand(options.prompt);
    try {
      // Modern WinForms uses the Explorer folder picker with an address bar.
      // Older Windows installations still ship Windows PowerShell.
      const run = (command: string) => runCommand(command, cmd.args, { timeoutMs, env: cmd.env });
      const { stdout } = await run(cmd.command).catch(error => {
        if (!isCommandNotFoundError(error)) throw error;
        return run("powershell.exe");
      });
      return finalizePickedOutput(stdout, platform, validateDirectory);
    } catch (err) {
      if (isCommandNotFoundError(err)) {
        return {
          path: null,
          cancelled: false,
          supported: false,
          error: "No native directory picker available",
        };
      }
      if (isTimeoutError(err)) {
        return {
          path: null,
          cancelled: false,
          supported: true,
          error: "Directory picker timed out",
        };
      }
      return {
        path: null,
        cancelled: false,
        supported: true,
        error: extractErrorMessage(err, "Failed to open Windows directory picker"),
      };
    }
  }

  if (platform === "linux") {
    const commands = buildLinuxPickerCommands(options.prompt);
    for (const cmd of commands) {
      try {
        const { stdout } = await runCommand(cmd.command, cmd.args, {
        timeoutMs,
        ...(cmd.env ? { env: cmd.env } : {}),
      });
        return finalizePickedOutput(stdout, platform, validateDirectory);
      } catch (err) {
        if (isCommandNotFoundError(err) || isLinuxDisplayUnavailableError(err)) {
          continue;
        }
        if (isTimeoutError(err)) {
          return {
            path: null,
            cancelled: false,
            supported: true,
            error: "Directory picker timed out",
          };
        }
        const runErr = err as CommandRunError;
        if (runErr.code === 1) {
          return { path: null, cancelled: true, supported: true };
        }
        return {
          path: null,
          cancelled: false,
          supported: true,
          error: extractErrorMessage(err, `Failed to open Linux directory picker (${cmd.command})`),
        };
      }
    }
    return {
      path: null,
      cancelled: false,
      supported: false,
      error: "No native directory picker available",
    };
  }

  return {
    path: null,
    cancelled: false,
    supported: false,
    error: `No native directory picker available for platform: ${platform}`,
  };
}
