import fs from "node:fs";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { validateSessionId } from "../config.js";
import type { DataScienceAgentHandle } from "../agent.js";
import { profile } from "../metrics.js";

type WebRecord = {
  sessionId: string;
  nativeId: string;
  workspaceDir: string;
  mode: ReturnType<typeof profile>;
  enableSkills: boolean;
  enableCustomTools: boolean;
  updatedAt: string;
  title?: string;
};

export class WebSessions {
  private dir: string;
  constructor(private home: string) {
    this.dir = path.join(home, "state", "web");
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private file(id: string) {
    return path.join(this.dir, validateSessionId(id) + ".json");
  }

  get(id: string): WebRecord | undefined {
    const file = this.file(id);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
  }

  list() {
    return fs
      .readdirSync(this.dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.get(name.slice(0, -5))!)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  save(id: string, handle: DataScienceAgentHandle, prompt?: string) {
    const { enableCustomTools, enableSkills } = handle.config;
    const record: WebRecord = {
      sessionId: id,
      nativeId: handle.sessionId,
      workspaceDir: handle.sessionWorkspace,
      mode: profile(enableCustomTools, enableSkills),
      enableCustomTools,
      enableSkills,
      updatedAt: new Date().toISOString(),
      title: this.get(id)?.title || prompt?.slice(0, 38),
    };
    const file = this.file(id);
    fs.writeFileSync(file + ".tmp", JSON.stringify(record));
    fs.renameSync(file + ".tmp", file);
  }

  forget(id: string) {
    fs.rmSync(this.file(id), { force: true });
  }

  messages(id: string) {
    const record = this.get(id);
    if (!record) return [];
    const dir = path.join(this.home, "agent", "sessions");
    const file =
      SessionManager.findById(record.workspaceDir, record.nativeId, dir) ??
      SessionManager.findById(record.workspaceDir, record.nativeId, path.join(dir, id));
    if (!file) return [];
    // Show only the active branch, without internal tool payloads or reasoning.
    return SessionManager.open(file, dir)
      .getBranch()
      .flatMap((entry) => {
        if (entry.type !== "message") return [];
        const { role } = entry.message;
        if (role !== "user" && role !== "assistant") return [];
        const { content } = entry.message;
        const text =
          typeof content === "string"
            ? content
            : content
                .filter((block) => block.type === "text")
                .map((block) => block.text)
                .join("\n");
        return text ? [{ id: entry.id, role, content: text, createdAt: entry.timestamp }] : [];
      });
  }
}
