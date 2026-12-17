import fs from "node:fs";
import path from "node:path";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import type { PiLabConfig } from "../config.js";

// Only explicitly registered factories and PiLab-selected skills may enter a session.
export const isolatedResources = {
  noExtensions: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  noSkills: true,
};

export function discoverSkills(config: PiLabConfig, builtinsOnly = false): Skill[] {
  if (!config.enableSkills) return [];

  const collected: Skill[] = [];
  const seenNames = new Set<string>();

  const scanDir = (dir: string, source: string) => {
    if (!fs.existsSync(dir)) return;
    const { skills } = loadSkillsFromDir({ dir, source });
    for (const skill of skills) {
      const key = skill.name.toLowerCase();
      if (!seenNames.has(key)) {
        seenNames.add(key);
        collected.push(skill);
      }
    }
  };

  // 1. Built-in PiLab data science skills (backend/src/skills/)
  scanDir(config.skillsDir, "pilab");
  // 2. Optional user-installed skills in ~/.pilab/skills/
  if (!builtinsOnly) scanDir(path.join(config.pilabHomeDir, "skills"), "pilab-user");

  if (config.enabledSkills.length === 0) {
    return collected;
  }

  const whitelist = new Set(config.enabledSkills.map((s) => s.trim().toLowerCase()));
  return collected.filter((skill) => whitelist.has(skill.name.toLowerCase()));
}
