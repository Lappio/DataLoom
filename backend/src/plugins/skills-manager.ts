import fs from "node:fs";
import path from "node:path";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { PiLabConfig } from "../config.js";
import type { PluginRegistry } from "./registry.js";
import { ExtensionsError, type SkillItemRecord, type UpsertSkillInput } from "./types.js";

const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_NAME_LENGTH = 64;
const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

function normalizeSkillSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SKILL_NAME_LENGTH);
}

function yamlScalar(value: string): string {
  const singleLine = value.replace(/\r?\n+/g, " ").trim();
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(singleLine) || singleLine === "") {
    return JSON.stringify(singleLine);
  }
  return singleLine;
}

function buildSkillMarkdown(name: string, description: string, rawContent?: string): string {
  const trimmed = (rawContent ?? "").trim();
  if (trimmed.startsWith("---")) {
    const parsed = parseFrontmatter<{ name?: string; description?: string }>(trimmed);
    const body = parsed.body.trim();
    const effectiveDesc =
      description.trim() ||
      (typeof parsed.frontmatter.description === "string" ? parsed.frontmatter.description.trim() : "") ||
      `Custom skill: ${name}`;
    const bodyText = body || `# ${name}\n\n${effectiveDesc}`;
    return `---\nname: ${yamlScalar(name)}\ndescription: ${yamlScalar(effectiveDesc.slice(0, MAX_SKILL_DESCRIPTION_LENGTH))}\n---\n\n${bodyText}\n`;
  }

  const effectiveDesc = description.trim() || `Custom skill: ${name}`;
  const bodyText = trimmed || `# ${name}\n\n${effectiveDesc}`;
  return `---\nname: ${yamlScalar(name)}\ndescription: ${yamlScalar(effectiveDesc.slice(0, MAX_SKILL_DESCRIPTION_LENGTH))}\n---\n\n${bodyText}\n`;
}

export class SkillsManager {
  readonly builtinSkillsDir: string;
  readonly userSkillsDir: string;
  private readonly registry: PluginRegistry;

  constructor(
    config: Pick<PiLabConfig, "skillsDir" | "pilabHomeDir">,
    registry: PluginRegistry,
  ) {
    this.builtinSkillsDir = path.resolve(config.skillsDir);
    this.userSkillsDir = path.join(path.resolve(config.pilabHomeDir), "skills");
    this.registry = registry;
  }

  listSkills(): SkillItemRecord[] {
    const disabled = new Set(this.registry.getDisabledSkills().map((s) => s.toLowerCase()));
    const items: SkillItemRecord[] = [];
    const seen = new Set<string>();

    const scan = (dir: string, source: "pilab" | "pilab-user", builtin: boolean) => {
      if (!fs.existsSync(dir)) return;
      const { skills } = loadSkillsFromDir({ dir, source });
      for (const skill of skills) {
        const key = skill.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          name: skill.name,
          description: skill.description,
          source,
          filePath: skill.filePath,
          enabled: !disabled.has(key),
          builtin,
        });
      }
    };

    scan(this.builtinSkillsDir, "pilab", true);
    scan(this.userSkillsDir, "pilab-user", false);

    return items.sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.name.localeCompare(b.name, "en");
    });
  }

  getSkill(name: string): SkillItemRecord {
    const key = name.trim().toLowerCase();
    const found = this.listSkills().find((item) => item.name.toLowerCase() === key);
    if (!found) {
      throw new ExtensionsError(404, `Skill "${name}" not found.`);
    }
    const content = fs.existsSync(found.filePath)
      ? fs.readFileSync(found.filePath, "utf-8")
      : "";
    return {
      ...found,
      content,
    };
  }

  upsertUserSkill(input: UpsertSkillInput): SkillItemRecord {
    const rawName = typeof input.name === "string" ? input.name.trim() : "";
    if (!rawName) {
      throw new ExtensionsError(400, "Skill 'name' is required.");
    }
    const slug = normalizeSkillSlug(rawName);
    if (!slug || !SKILL_NAME_REGEX.test(slug)) {
      throw new ExtensionsError(
        400,
        `Invalid skill name "${rawName}": use lowercase letters, digits, and single hyphens (max ${MAX_SKILL_NAME_LENGTH} chars).`,
      );
    }

    const existing = this.listSkills().find((item) => item.name.toLowerCase() === slug);
    if (existing?.builtin) {
      throw new ExtensionsError(
        400,
        `Built-in skill "${existing.name}" cannot be overwritten. Use a different name.`,
      );
    }

    const description =
      typeof input.description === "string" ? input.description.trim() : "";
    const content = typeof input.content === "string" ? input.content : "";

    let effectiveDescription = description;
    if (!effectiveDescription && content.trim().startsWith("---")) {
      const parsed = parseFrontmatter<{ description?: string }>(content);
      if (typeof parsed.frontmatter.description === "string") {
        effectiveDescription = parsed.frontmatter.description.trim();
      }
    }
    if (!effectiveDescription) {
      throw new ExtensionsError(400, "Skill 'description' is required.");
    }
    if (effectiveDescription.length > MAX_SKILL_DESCRIPTION_LENGTH) {
      throw new ExtensionsError(
        400,
        `Skill 'description' exceeds ${MAX_SKILL_DESCRIPTION_LENGTH} characters.`,
      );
    }

    const targetDir = path.join(this.userSkillsDir, slug);
    const rel = path.relative(this.userSkillsDir, targetDir);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new ExtensionsError(400, `Invalid skill path for "${slug}".`);
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const filePath = path.join(targetDir, "SKILL.md");
    const markdown = buildSkillMarkdown(slug, effectiveDescription, content);
    fs.writeFileSync(filePath, markdown, "utf-8");

    return this.getSkill(slug);
  }

  setSkillEnabled(name: string, enabled: boolean): SkillItemRecord {
    const existing = this.listSkills().find(
      (item) => item.name.toLowerCase() === name.trim().toLowerCase(),
    );
    if (!existing) {
      throw new ExtensionsError(404, `Skill "${name}" not found.`);
    }
    this.registry.setSkillEnabled(existing.name, enabled);
    return {
      ...existing,
      enabled,
    };
  }

  deleteUserSkill(name: string): void {
    const key = name.trim().toLowerCase();
    const existing = this.listSkills().find((item) => item.name.toLowerCase() === key);
    if (!existing) {
      throw new ExtensionsError(404, `Skill "${name}" not found.`);
    }
    if (existing.builtin) {
      throw new ExtensionsError(
        400,
        `Built-in skill "${existing.name}" cannot be deleted; disable it instead.`,
      );
    }

    const userRoot = path.resolve(this.userSkillsDir);
    const skillFile = path.resolve(existing.filePath);
    const relFile = path.relative(userRoot, skillFile);
    if (!relFile || relFile.startsWith("..") || path.isAbsolute(relFile)) {
      throw new ExtensionsError(400, `Refusing to delete skill outside "${userRoot}".`);
    }

    const skillDir = path.dirname(skillFile);
    if (skillDir === userRoot) {
      fs.rmSync(skillFile, { force: true });
    } else {
      const relDir = path.relative(userRoot, skillDir);
      if (relDir && !relDir.startsWith("..") && !path.isAbsolute(relDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
    }

    // Clear any stale disabled entry for the deleted skill.
    this.registry.setSkillEnabled(existing.name, true);
  }
}
