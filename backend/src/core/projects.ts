import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type ProjectDefaultMode = "full" | "tools-only" | "skills-only" | "bare";

const VALID_DEFAULT_MODES = new Set<ProjectDefaultMode>([
  "full",
  "tools-only",
  "skills-only",
  "bare",
]);

export const MAX_PROJECT_DISPLAY_NAME_LENGTH = 120;
export const MAX_PROJECT_INSTRUCTIONS_LENGTH = 16_000;
export const MAX_PROJECT_NOTES_LENGTH = 4_000;

export interface ProjectRecord {
  key: string;
  workspaceDir: string;
  displayName?: string;
  instructions?: string;
  notes?: string;
  defaultMode?: ProjectDefaultMode;
  archived: boolean;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  key: string;
  workspaceDir: string;
  name: string;
  displayName: string;
  instructions: string;
  notes: string;
  defaultMode: ProjectDefaultMode;
  archived: boolean;
  archivedAt?: string;
  sessionCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpdateProjectPatch {
  displayName?: string | null;
  instructions?: string | null;
  notes?: string | null;
  defaultMode?: ProjectDefaultMode;
  archived?: boolean;
}

export class ProjectValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ProjectValidationError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface ProjectsDocument {
  version: 1;
  projects: Record<string, ProjectRecord>;
}

/**
 * Normalizes a workspace directory path into a canonical cross-platform project key,
 * matching the frontend's `workspaceKey()` semantics.
 */
export function normalizeProjectKey(dirPath: string): string {
  const normalized = dirPath.trim().replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^(?:[A-Za-z]:|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function defaultProjectName(workspaceDir: string): string {
  const cleaned = workspaceDir.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned || workspaceDir;
}

export function projectCapabilities(mode: ProjectDefaultMode): {
  enableCustomTools: boolean;
  enableSkills: boolean;
} {
  return {
    enableCustomTools: mode === "full" || mode === "tools-only",
    enableSkills: mode === "full" || mode === "skills-only",
  };
}

export function isValidDefaultMode(value: unknown): value is ProjectDefaultMode {
  return typeof value === "string" && VALID_DEFAULT_MODES.has(value as ProjectDefaultMode);
}

export class ProjectsStore {
  private readonly filePath: string;

  constructor(homeDir: string) {
    const stateDir = path.join(homeDir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    this.filePath = path.join(stateDir, "projects.json");
  }

  private readDoc(): ProjectsDocument {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, projects: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<ProjectsDocument>;
      if (!parsed || typeof parsed !== "object" || !parsed.projects || typeof parsed.projects !== "object") {
        return { version: 1, projects: {} };
      }
      const normalizedProjects: Record<string, ProjectRecord> = {};
      for (const [rawKey, item] of Object.entries(parsed.projects)) {
        if (!item || typeof item !== "object" || typeof item.workspaceDir !== "string" || !item.workspaceDir.trim()) {
          continue;
        }
        const key = normalizeProjectKey(item.workspaceDir || rawKey);
        normalizedProjects[key] = {
          key,
          workspaceDir: item.workspaceDir,
          ...(typeof item.displayName === "string" && item.displayName.trim()
            ? { displayName: item.displayName.trim() }
            : {}),
          ...(typeof item.instructions === "string" && item.instructions.trim()
            ? { instructions: item.instructions }
            : {}),
          ...(typeof item.notes === "string" && item.notes.trim() ? { notes: item.notes } : {}),
          ...(isValidDefaultMode(item.defaultMode) ? { defaultMode: item.defaultMode } : {}),
          archived: Boolean(item.archived),
          ...(item.archived && typeof item.archivedAt === "string" ? { archivedAt: item.archivedAt } : {}),
          createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date(0).toISOString(),
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date(0).toISOString(),
        };
      }
      return { version: 1, projects: normalizedProjects };
    } catch {
      return { version: 1, projects: {} };
    }
  }

  private writeDoc(doc: ProjectsDocument): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  listRecords(): ProjectRecord[] {
    const doc = this.readDoc();
    return Object.values(doc.projects).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(workspaceDir: string): ProjectRecord | undefined {
    const key = normalizeProjectKey(workspaceDir);
    return this.readDoc().projects[key];
  }

  upsert(
    workspaceDir: string,
    patch: UpdateProjectPatch,
  ): { record: ProjectRecord; runtimeChanged: boolean } {
    const trimmedDir = workspaceDir.trim();
    if (!trimmedDir) {
      throw new ProjectValidationError(400, "INVALID_WORKSPACE", "Missing 'workspaceDir'.");
    }

    if (patch.displayName !== undefined && patch.displayName !== null) {
      if (typeof patch.displayName !== "string") {
        throw new ProjectValidationError(400, "INVALID_DISPLAY_NAME", "'displayName' must be a string.");
      }
      if (patch.displayName.trim().length > MAX_PROJECT_DISPLAY_NAME_LENGTH) {
        throw new ProjectValidationError(
          400,
          "DISPLAY_NAME_TOO_LONG",
          `项目名称不能超过 ${MAX_PROJECT_DISPLAY_NAME_LENGTH} 个字符。`,
        );
      }
    }

    if (patch.instructions !== undefined && patch.instructions !== null) {
      if (typeof patch.instructions !== "string") {
        throw new ProjectValidationError(400, "INVALID_INSTRUCTIONS", "'instructions' must be a string.");
      }
      if (patch.instructions.length > MAX_PROJECT_INSTRUCTIONS_LENGTH) {
        throw new ProjectValidationError(
          400,
          "INSTRUCTIONS_TOO_LONG",
          `项目系统指令不能超过 ${MAX_PROJECT_INSTRUCTIONS_LENGTH} 个字符。`,
        );
      }
    }

    if (patch.notes !== undefined && patch.notes !== null) {
      if (typeof patch.notes !== "string") {
        throw new ProjectValidationError(400, "INVALID_NOTES", "'notes' must be a string.");
      }
      if (patch.notes.length > MAX_PROJECT_NOTES_LENGTH) {
        throw new ProjectValidationError(
          400,
          "NOTES_TOO_LONG",
          `项目备注不能超过 ${MAX_PROJECT_NOTES_LENGTH} 个字符。`,
        );
      }
    }

    if (patch.defaultMode !== undefined && !isValidDefaultMode(patch.defaultMode)) {
      throw new ProjectValidationError(
        400,
        "INVALID_DEFAULT_MODE",
        "无效的默认模式，必须是 full、tools-only、skills-only 或 bare。",
      );
    }

    if (patch.archived !== undefined && typeof patch.archived !== "boolean") {
      throw new ProjectValidationError(400, "INVALID_ARCHIVED", "'archived' must be a boolean.");
    }

    const doc = this.readDoc();
    const key = normalizeProjectKey(trimmedDir);
    const existing = doc.projects[key];
    const now = new Date().toISOString();

    const prevInstructions = existing?.instructions ?? "";
    const prevMode = existing?.defaultMode ?? "full";

    const nextDisplayName =
      patch.displayName !== undefined
        ? patch.displayName?.trim() || undefined
        : existing?.displayName;
    const nextInstructions =
      patch.instructions !== undefined
        ? patch.instructions?.trim()
          ? patch.instructions
          : undefined
        : existing?.instructions;
    const nextNotes =
      patch.notes !== undefined
        ? patch.notes?.trim()
          ? patch.notes
          : undefined
        : existing?.notes;
    const nextDefaultMode =
      patch.defaultMode !== undefined
        ? patch.defaultMode
        : existing?.defaultMode;
    const nextArchived =
      patch.archived !== undefined ? patch.archived : (existing?.archived ?? false);
    const nextArchivedAt = nextArchived
      ? (existing?.archived && existing.archivedAt ? existing.archivedAt : now)
      : undefined;

    const record: ProjectRecord = {
      key,
      workspaceDir: existing?.workspaceDir || trimmedDir,
      ...(nextDisplayName ? { displayName: nextDisplayName } : {}),
      ...(nextInstructions ? { instructions: nextInstructions } : {}),
      ...(nextNotes ? { notes: nextNotes } : {}),
      ...(nextDefaultMode ? { defaultMode: nextDefaultMode } : {}),
      archived: nextArchived,
      ...(nextArchivedAt ? { archivedAt: nextArchivedAt } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    doc.projects[key] = record;
    this.writeDoc(doc);

    const runtimeChanged =
      prevInstructions !== (record.instructions ?? "") ||
      prevMode !== (record.defaultMode ?? "full");

    return { record, runtimeChanged };
  }

  remove(workspaceDir: string): boolean {
    const doc = this.readDoc();
    const key = normalizeProjectKey(workspaceDir);
    if (!Object.prototype.hasOwnProperty.call(doc.projects, key)) {
      return false;
    }
    delete doc.projects[key];
    this.writeDoc(doc);
    return true;
  }

  toSummary(record: ProjectRecord | undefined, workspaceDir: string, sessionCount: number): ProjectSummary {
    const effectiveDir = record?.workspaceDir || workspaceDir;
    const key = record?.key || normalizeProjectKey(effectiveDir);
    const displayName = record?.displayName ?? "";
    const name = displayName || defaultProjectName(effectiveDir);
    return {
      key,
      workspaceDir: effectiveDir,
      name,
      displayName,
      instructions: record?.instructions ?? "",
      notes: record?.notes ?? "",
      defaultMode: record?.defaultMode ?? "full",
      archived: Boolean(record?.archived),
      ...(record?.archived && record.archivedAt ? { archivedAt: record.archivedAt } : {}),
      sessionCount,
      ...(record?.createdAt ? { createdAt: record.createdAt } : {}),
      ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}),
    };
  }
}
