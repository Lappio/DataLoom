import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BACKEND_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(BACKEND_ROOT, "..");

/**
 * Resolves the global PiLab user config directory (~/.pilab by default, overridable via PILAB_HOME).
 * Falls back to <workspaceRoot>/.pilab only if the home directory is not writable (e.g. restricted sandbox).
 */
export function resolvePiLabHomeDir(fallbackRoot?: string): string {
  const preferred = process.env.PILAB_HOME?.trim()
    ? path.resolve(process.env.PILAB_HOME.trim())
    : path.join(os.homedir(), ".pilab");

  try {
    fs.mkdirSync(preferred, { recursive: true });
    const probe = path.join(preferred, `.write_probe_${process.pid}`);
    fs.writeFileSync(probe, "ok", "utf-8");
    fs.unlinkSync(probe);
    return preferred;
  } catch {
    const fallback = path.join(fallbackRoot ?? path.join(REPO_ROOT, "workspace"), ".pilab");
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

// Optionally load backend/.env if present for env-var based overrides (explicit process.env always wins)
function loadLocalDotEnv(): void {
  const localEnv = path.join(BACKEND_ROOT, ".env");
  if (fs.existsSync(localEnv)) {
    dotenv.config({ path: localEnv });
  }
}

loadLocalDotEnv();

export type ThinkingLevelOption = "off" | "minimal" | "low" | "medium" | "high";

export interface PiLabConfig {
  /** Explicit provider override (CLI flag / frontend param / PILAB_PROVIDER). Never hardcoded. */
  provider?: string;
  /** Explicit model override (CLI flag / frontend param / PILAB_MODEL). Never hardcoded. */
  model?: string;
  /** Explicit API key override (PILAB_API_KEY or matching provider env var). */
  apiKey?: string;
  /** Optional custom OpenAI-compatible base URL override. */
  baseUrl?: string;
  apiProtocol: string;
  thinkingLevel: ThinkingLevelOption;
  runtimeUrl: string;
  /** Global user directory (~/.pilab) storing Pi native agent/auth.json, settings.json, models.json. */
  pilabHomeDir: string;
  /** Default temporary sessions root used when a caller does not specify workspaceDir. */
  workspaceRoot: string;
  skillsDir: string;
  backendHost: string;
  backendPort: number;
  enableCustomTools: boolean;
  enableSkills: boolean;
  enabledTools: string[];
  enabledSkills: string[];
}

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

function parseCsvList(value: string | undefined): string[] {
  if (!value || !value.trim()) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function resolveExplicitProviderApiKey(provider?: string, explicitKey?: string): string | undefined {
  const direct = normalizeOptional(explicitKey);
  if (direct) return direct;
  if (!provider) return undefined;

  const providerEnvMap: Record<string, string[]> = {
    deepseek: ["DEEPSEEK_API_KEY"],
    "opencode-go": ["OPENCODE_API_KEY"],
    opencode: ["OPENCODE_API_KEY"],
    openai: ["OPENAI_API_KEY"],
    anthropic: ["ANTHROPIC_API_KEY"],
    google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    openrouter: ["OPENROUTER_API_KEY"],
    groq: ["GROQ_API_KEY"],
    xai: ["XAI_API_KEY"],
  };
  const candidates = providerEnvMap[provider.toLowerCase()] ?? [];
  for (const envName of candidates) {
    const val = normalizeOptional(process.env[envName]);
    if (val) return val;
  }
  return undefined;
}

export function loadConfig(overrides: Partial<PiLabConfig> = {}): PiLabConfig {
  const provider =
    "provider" in overrides
      ? normalizeOptional(overrides.provider)
      : normalizeOptional(process.env.PILAB_PROVIDER);
  const model =
    "model" in overrides
      ? normalizeOptional(overrides.model)
      : normalizeOptional(process.env.PILAB_MODEL);
  const explicitKey =
    "apiKey" in overrides ? overrides.apiKey : process.env.PILAB_API_KEY;
  const apiKey = resolveExplicitProviderApiKey(provider, explicitKey);
  const baseUrl =
    "baseUrl" in overrides
      ? normalizeOptional(overrides.baseUrl)
      : normalizeOptional(process.env.PILAB_BASE_URL);
  const apiProtocol = overrides.apiProtocol ?? process.env.PILAB_API_PROTOCOL ?? "openai-completions";

  const rawThinking = (overrides.thinkingLevel ?? process.env.PILAB_THINKING_LEVEL ?? "off").toLowerCase();
  const validThinking: ThinkingLevelOption[] = ["off", "minimal", "low", "medium", "high"];
  const thinkingLevel: ThinkingLevelOption = validThinking.includes(rawThinking as ThinkingLevelOption)
    ? (rawThinking as ThinkingLevelOption)
    : "off";

  const workspaceEnv = overrides.workspaceRoot ?? process.env.PILAB_WORKSPACE_ROOT;
  const workspaceRoot = workspaceEnv
    ? path.resolve(BACKEND_ROOT, workspaceEnv)
    : path.join(REPO_ROOT, "workspace");

  // Port zero asks the managed runtime to reserve its own OS-assigned port.
  const defaultPort = parseBool(process.env.PILAB_AUTO_START_RUNTIME, true) ? 0 : 8000;
  const pilabHomeDir = overrides.pilabHomeDir
    ? path.resolve(overrides.pilabHomeDir)
    : resolvePiLabHomeDir(workspaceRoot);

  // When running compiled code from backend/dist/, tsc does not copy .md files into dist/skills/,
  // so fall back to backend/src/skills automatically.
  const defaultSkillsDir = fs.existsSync(path.join(__dirname, "skills"))
    ? path.join(__dirname, "skills")
    : path.join(BACKEND_ROOT, "src", "skills");
  const skillsDir = overrides.skillsDir ?? defaultSkillsDir;

  return {
    provider,
    model,
    apiKey,
    baseUrl,
    apiProtocol,
    thinkingLevel,
    runtimeUrl: (overrides.runtimeUrl ?? process.env.PILAB_RUNTIME_URL ?? "http://127.0.0.1:" + defaultPort).replace(/\/+$/, ""),
    pilabHomeDir,
    workspaceRoot,
    skillsDir,
    backendHost: overrides.backendHost ?? process.env.PILAB_BACKEND_HOST ?? "127.0.0.1",
    backendPort: overrides.backendPort ?? Number(process.env.PILAB_BACKEND_PORT ?? "3001"),
    enableCustomTools:
      overrides.enableCustomTools ?? parseBool(process.env.PILAB_ENABLE_CUSTOM_TOOLS, true),
    enableSkills:
      overrides.enableSkills ?? parseBool(process.env.PILAB_ENABLE_SKILLS, true),
    enabledTools: overrides.enabledTools ?? parseCsvList(process.env.PILAB_ENABLED_TOOLS),
    enabledSkills: overrides.enabledSkills ?? parseCsvList(process.env.PILAB_ENABLED_SKILLS),
  };
}

export const SESSION_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function validateSessionId(sessionId: string): string {
  if (!SESSION_ID_REGEX.test(sessionId)) {
    throw new Error(
      `Invalid sessionId "${sessionId}": must be 1-64 chars of [A-Za-z0-9_-] starting with letter or digit.`,
    );
  }
  return sessionId;
}

export function resolveSafeWorkspacePath(sessionWorkspace: string, relativePath: string): string {
  const root = path.resolve(sessionWorkspace);
  const candidate = path.resolve(root, relativePath);
  const rel = path.relative(root, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path "${relativePath}" escapes session workspace "${root}".`);
  }
  return candidate;
}
