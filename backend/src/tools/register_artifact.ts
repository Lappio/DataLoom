import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { resolveSafeWorkspacePath } from "../config.js";

export type ArtifactKind = "figure" | "model" | "report" | "data" | "other";

export interface ArtifactRecord {
  id: string;
  sessionId?: string;
  runId?: string;
  path: string;
  kind: ArtifactKind;
  title: string;
  description: string;
  size_bytes: number;
  created_at: string;
  metrics?: Record<string, number | string>;
}

export interface RegisterArtifactToolContext {
  sessionWorkspace: string;
  sessionId?: string;
  runId?: string;
  onArtifactRegistered?: (artifact: ArtifactRecord, allArtifacts: ArtifactRecord[]) => void;
}

const RegisterArtifactParams = Type.Object({
  path: Type.String({
    description:
      "Workspace-relative path of the generated file (e.g., 'figures/01_target.png', 'models/best_model.joblib', 'reports/analysis_report.md').",
  }),
  kind: Type.Union([
    Type.Literal("figure"),
    Type.Literal("model"),
    Type.Literal("report"),
    Type.Literal("data"),
    Type.Literal("other"),
  ]),
  title: Type.String({ description: "Short human-readable title for the artifact card in UI." }),
  description: Type.String({
    description: "Brief 1-sentence description summarizing what this artifact shows or contains.",
  }),
  metrics: Type.Optional(
    Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()]), {
      description: "Optional key-value metadata/metrics (e.g., {'test_f1': 0.87}).",
    }),
  ),
});

export function loadArtifacts(sessionWorkspace: string): ArtifactRecord[] {
  const registryPath = path.join(sessionWorkspace, "artifacts.json");
  if (!fs.existsSync(registryPath)) return [];
  try {
    const raw = fs.readFileSync(registryPath, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ArtifactRecord[]) : [];
  } catch {
    return [];
  }
}

async function acquireRegistryLock(file: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.openSync(file, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 40) throw error;
      await delay(25);
    }
  }
}

export function createRegisterArtifactTool(toolCtx: RegisterArtifactToolContext) {
  return defineTool({
    name: "register_artifact",
    label: "Register Artifact",
    description:
      "Register a generated figure, trained model, processed dataset, or final Markdown report into artifacts.json so the frontend artifact panel and final report can accurately reference it.",
    promptSnippet:
      "Register generated charts, models, and reports into artifacts.json for UI display and report embedding.",
    promptGuidelines: [
      "After saving any key visualization, trained model, or final Markdown report, register it via register_artifact.",
    ],
    parameters: RegisterArtifactParams,
    async execute(_toolCallId, params) {
      const absPath = resolveSafeWorkspacePath(toolCtx.sessionWorkspace, params.path);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
        throw new Error(`Cannot register artifact: file does not exist in session workspace: "${params.path}"`);
      }

      const relPosix = path.relative(toolCtx.sessionWorkspace, absPath).split(path.sep).join("/");
      const stat = fs.statSync(absPath);

      const registryPath = path.join(toolCtx.sessionWorkspace, "artifacts.json");
      const lock = registryPath + ".lock";
      const fd = await acquireRegistryLock(lock);
      try {
        const artifacts: ArtifactRecord[] = fs.existsSync(registryPath)
          ? JSON.parse(fs.readFileSync(registryPath, "utf8"))
          : [];
        const existingIdx = artifacts.findIndex((a) => a.path === relPosix);
        const record: ArtifactRecord = {
          id:
            existingIdx >= 0 ? artifacts[existingIdx].id : `art_${String(artifacts.length + 1).padStart(3, "0")}`,
          sessionId: toolCtx.sessionId,
          runId: toolCtx.runId,
          path: relPosix,
          kind: params.kind,
          title: params.title,
          description: params.description,
          size_bytes: stat.size,
          created_at: new Date().toISOString(),
          ...(params.metrics ? { metrics: params.metrics } : {}),
        };

        if (existingIdx >= 0) {
          artifacts[existingIdx] = record;
        } else {
          artifacts.push(record);
        }

        fs.writeFileSync(lock + ".tmp", JSON.stringify(artifacts, null, 2), { flag: "wx" });
        fs.renameSync(lock + ".tmp", registryPath);
        toolCtx.onArtifactRegistered?.(record, artifacts);

        return {
          content: [
            {
              type: "text",
              text: `Registered ${record.kind} artifact [${record.id}]: ${record.title} -> ${record.path} (${record.size_bytes} bytes). Total registered artifacts: ${artifacts.length}.`,
            },
          ],
          details: record,
        };
      } finally {
        fs.closeSync(fd);
        fs.rmSync(lock, { force: true });
      }
    },
  });
}
