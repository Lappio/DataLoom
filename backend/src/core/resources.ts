import fs from "node:fs";
import path from "node:path";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import type { PiLabConfig } from "../config.js";
import { PluginRegistry } from "../plugins/registry.js";

// Only explicitly registered factories and PiLab-selected skills may enter a session.
export const isolatedResources = {
  noExtensions: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  noSkills: true,
};

export function discoverSkills(
  config: PiLabConfig,
  builtinsOnly = false,
  options: { includeSwarmSkill?: boolean } = {},
): Skill[] {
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

  let filtered = collected;
  if (config.enabledSkills.length > 0) {
    const whitelist = new Set(config.enabledSkills.map((s) => s.trim().toLowerCase()));
    filtered = filtered.filter((skill) => whitelist.has(skill.name.toLowerCase()));
  } else if (!builtinsOnly) {
    // Respect user disabled skills in normal sessions; keep ablation/experiment mode strictly isolated.
    const disabled = new Set(
      new PluginRegistry(config.pilabHomeDir).getDisabledSkills().map((s) => s.toLowerCase()),
    );
    if (disabled.size > 0) {
      filtered = filtered.filter((skill) => !disabled.has(skill.name.toLowerCase()));
    }
  }

  // Keep the Swarm orchestration skill hidden from normal single-agent and ablation sessions.
  if (!options.includeSwarmSkill) {
    return filtered.filter((skill) => skill.name.toLowerCase() !== "swarm");
  }

  return filtered;
}
