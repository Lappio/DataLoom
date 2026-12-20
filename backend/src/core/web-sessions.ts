import fs from "node:fs";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { validateSessionId } from "../config.js";
import type { DataScienceAgentHandle } from "../agent.js";
import { profile } from "../metrics.js";

function extractTitleLine(text: string): string {
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/^#+\s*|[*`]/g, "").replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const sentence = cleaned
      .split(/[。！？!?]/)
      .map((part) => part.trim())
      .find((part) => part.length > 0 && !/^[\p{P}\s]+$/u.test(part));
    if (sentence) return sentence;
  }
  return "";
}

// Store only the user's first request in the sidebar, never the upload envelope.
export function parseWebPrompt(prompt: string) {
  const upload = /^Uploaded dataset file\(s\) in workspace: (.*?)\.\r?\n\r?\n([\s\S]*)$/i.exec(prompt);
  const files = upload?.[1].split(", ");
  const request = upload?.[2] ?? prompt;
  const onlyFiles = upload && request === "请先概览数据集并制定完整数据科学分析计划。";
  const content = onlyFiles ? `已上传数据集：${upload[1]}` : request;
  const swarmPrefix = /^\s*\/swarm(?:\s+|$)/i;
  const isSwarm = swarmPrefix.test(request);
  const body = isSwarm ? request.replace(swarmPrefix, "") : request;
  const extracted = extractTitleLine(body);
  const label = onlyFiles
    ? "分析 " + files?.[0]
    : extracted || (isSwarm ? "多智能体协作" : "新数据科学对话");
  let title = label;
  let count = 0;
  let cutoff = 0;
  for (const { index } of new Intl.Segmenter().segment(label)) {
    if (++count === 26) cutoff = index;
    if (count > 26) {
      title = label.slice(0, cutoff).trimEnd() + "…";
      break;
    }
  }
  return { title, content, ...(files && { attachments: files }) };
}

type WebRecord = {
  sessionId: string;
  nativeId: string;
  workspaceDir: string;
  mode: ReturnType<typeof profile>;
  enableSkills: boolean;
  enableCustomTools: boolean;
  updatedAt: string;
  title?: string;
  titleVersion?: number;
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
      .map(item => {
        if (!item.title || item.titleVersion) return item;
        // Old titles could consist entirely of a truncated upload prefix.
        const legacyUpload = item.title.startsWith("Uploaded dataset file(s) in workspace:");
        let title = legacyUpload ? "数据集分析" : parseWebPrompt(item.title).title;
        if (legacyUpload) {
          try {
            const first = this.messages(item.sessionId).find(m => m.role === "user");
            if (first) title = parseWebPrompt(first.content).title;
          } catch { /* An unavailable legacy transcript should not hide other sessions. */ }
        }
        return { ...item, title };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  save(id: string, handle: DataScienceAgentHandle, prompt?: string) {
    const { enableCustomTools, enableSkills } = handle.config;
    const previous = this.get(id);
    const record: WebRecord = {
      sessionId: id,
      nativeId: handle.sessionId,
      workspaceDir: handle.sessionWorkspace,
      mode: profile(enableCustomTools, enableSkills),
      enableCustomTools,
      enableSkills,
      updatedAt: new Date().toISOString(),
      title: previous?.title || (prompt ? parseWebPrompt(prompt).title : undefined),
      titleVersion: previous?.title ? previous.titleVersion : 1,
    };
    const file = this.file(id);
    fs.writeFileSync(file + ".tmp", JSON.stringify(record));
    fs.renameSync(file + ".tmp", file);
    return record.titleVersion ? record.title : undefined;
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
    // Preserve per-turn tool counts without returning private arguments or results.
    type Message = {
      id: string; role: "user" | "assistant"; content: string; createdAt: string;
      attachments?: string[]; toolSummary?: { total: number; failed: number };
    };
    const messages: Message[] = [];
    for (const entry of SessionManager.open(file, dir).getBranch()) {
      if (entry.type !== "message") continue;
      const msg = entry.message;
      if (msg.role !== "user" && msg.role !== "assistant" && msg.role !== "toolResult") continue;
      const last = messages.at(-1);
      if (msg.role === "toolResult") {
        if (last?.role === "assistant") {
          const counts = last.toolSummary ??= { total: 0, failed: 0 };
          counts.total++;
          if (msg.isError) counts.failed++;
        }
        continue;
      }
      const text = typeof msg.content === "string" ? msg.content : msg.content
        .filter(block => block.type === "text").map(block => block.text).join("\n");
      if (msg.role === "assistant" && last?.role === "assistant") {
        last.content = [last.content, text].filter(Boolean).join("\n\n");
      } else {
        const parsed = msg.role === "user" ? parseWebPrompt(text) : { content: text };
        messages.push({ id: entry.id, role: msg.role, content: parsed.content,
          ...("attachments" in parsed && { attachments: parsed.attachments }), createdAt: entry.timestamp });
      }
    }
    return messages.filter(m => m.content || m.toolSummary);
  }
}
