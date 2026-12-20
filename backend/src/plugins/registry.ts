import fs from "node:fs";
import path from "node:path";
import {
  type CreatePluginInput,
  type CreateSubAgentInput,
  ExtensionsError,
  type ExtensionsUiPreferences,
  type PluginManifest,
  type PluginSurface,
  type SubAgentTemplateRecord,
  type UpdatePluginInput,
  type UpdateSubAgentInput,
} from "./types.js";

const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_SURFACES = new Set<PluginSurface>([
  "sidebar-page",
  "right-pane",
  "slash-command",
  "backend-extension",
]);

interface PluginOverrideRecord {
  enabled?: boolean;
  showInSidebar?: boolean;
}

interface PersistedPluginsFile {
  version: number;
  preferences: ExtensionsUiPreferences;
  pluginOverrides: Record<string, PluginOverrideRecord>;
  disabledSkills: string[];
  trustedMcpProjects: string[];
}

interface PersistedSubAgentsFile {
  version: number;
  overrides: Record<string, Partial<Omit<SubAgentTemplateRecord, "id" | "builtin">>>;
  custom: SubAgentTemplateRecord[];
}

export const BUILTIN_PLUGINS: readonly PluginManifest[] = [
  {
    id: "pilab-context",
    name: "上下文洞察",
    subtitle: "dsh-context",
    description:
      "跨会话上下文热力图、六大类 Token 构成、Token/耗时联动条带、系统提示词 Diff、手动压缩与上下文剪枝。",
    version: "0.4.0",
    icon: "context-insights",
    builtin: true,
    enabled: true,
    surfaces: ["sidebar-page", "right-pane", "slash-command", "backend-extension"],
    supportsSidebarPin: true,
    showInSidebar: true,
  },
  {
    id: "pilab-swarm",
    name: "蜂群协作",
    subtitle: "Swarm Multi-Agent",
    description:
      "多智能体协同数据科学工作流：Coordinator 统筹、独立 Jupyter 内核 Worker 并行实验与共享消息板。",
    version: "0.4.0",
    icon: "swarm",
    builtin: true,
    enabled: true,
    surfaces: ["right-pane", "slash-command"],
    supportsSidebarPin: false,
    showInSidebar: false,
  },
];

export const BUILTIN_SUBAGENTS: readonly SubAgentTemplateRecord[] = [
  {
    id: "ds-eda",
    name: "EDA 探索专家",
    role: "eda",
    description: "负责数据结构检查、缺失值/异常值诊断、目标分布与相关性可视化。",
    systemPrompt:
      "Focus on exploratory data analysis: inspect schema, missing values, class/target distribution, outliers, and leakage risks. Save concise charts under figures/eda_*.png and register key artifacts.",
    defaultModel: null,
    builtin: true,
    enabled: true,
  },
  {
    id: "ds-modeling",
    name: "特征与建模专家",
    role: "modeling",
    description: "负责特征工程、交叉验证建模、超参数调优并记录结构化实验日志。",
    systemPrompt:
      "Build reproducible sklearn/LightGBM/XGBoost pipelines with fixed random_state=42. Prevent leakage by fitting transformers inside CV folds and append structured metrics to experiment_log.jsonl.",
    defaultModel: null,
    builtin: true,
    enabled: true,
  },
  {
    id: "ds-evaluator",
    name: "评估与报告专家",
    role: "evaluator",
    description: "负责对比实验日志、误差分析、显著性校验与最终分析报告撰写。",
    systemPrompt:
      "Compare recorded experiments objectively, perform error and slice analysis, verify statistical gains, and synthesize actionable conclusions in reports/analysis_report.md.",
    defaultModel: null,
    builtin: true,
    enabled: true,
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpPath, filePath);
}

function slugifyId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

function sanitizeSurfaces(raw: unknown, fallback: PluginSurface[]): PluginSurface[] {
  if (!Array.isArray(raw)) return [...fallback];
  const filtered = raw.filter((item): item is PluginSurface =>
    typeof item === "string" && VALID_SURFACES.has(item as PluginSurface),
  );
  return filtered.length > 0 ? Array.from(new Set(filtered)) : [...fallback];
}

function normalizeDefaultModel(
  raw: unknown,
): { provider: string; model: string } | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return null;
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  if (!provider || !model) return null;
  return { provider, model };
}

function normalizeProjectPath(dirPath: string): string {
  const resolved = path.resolve(dirPath.trim());
  try {
    const real = fs.realpathSync(resolved);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

export class PluginRegistry {
  readonly pilabHomeDir: string;
  readonly pluginsConfigPath: string;
  readonly userPluginsDir: string;
  readonly subAgentsConfigPath: string;

  constructor(pilabHomeDir: string) {
    this.pilabHomeDir = path.resolve(pilabHomeDir);
    this.pluginsConfigPath = path.join(this.pilabHomeDir, "plugins.json");
    this.userPluginsDir = path.join(this.pilabHomeDir, "plugins");
    this.subAgentsConfigPath = path.join(this.pilabHomeDir, "subagents.json");
  }

  private loadPluginsFile(): PersistedPluginsFile {
    const raw = readJsonSafe<unknown>(this.pluginsConfigPath);
    if (!isRecord(raw)) {
      return {
        version: 1,
        preferences: { sidebarExtensionsCollapsed: false },
        pluginOverrides: {},
        disabledSkills: [],
        trustedMcpProjects: [],
      };
    }

    const prefsRaw = isRecord(raw.preferences) ? raw.preferences : {};
    const sidebarExtensionsCollapsed =
      typeof prefsRaw.sidebarExtensionsCollapsed === "boolean"
        ? prefsRaw.sidebarExtensionsCollapsed
        : typeof raw.sidebarExtensionsCollapsed === "boolean"
          ? raw.sidebarExtensionsCollapsed
          : false;

    const overridesRaw = isRecord(raw.pluginOverrides) ? raw.pluginOverrides : {};
    const pluginOverrides: Record<string, PluginOverrideRecord> = {};
    for (const [id, entry] of Object.entries(overridesRaw)) {
      if (!isRecord(entry)) continue;
      const clean: PluginOverrideRecord = {};
      if (typeof entry.enabled === "boolean") clean.enabled = entry.enabled;
      if (typeof entry.showInSidebar === "boolean") clean.showInSidebar = entry.showInSidebar;
      if (Object.keys(clean).length > 0) {
        pluginOverrides[id] = clean;
      }
    }

    const disabledSkills = Array.isArray(raw.disabledSkills)
      ? Array.from(
          new Set(
            raw.disabledSkills
              .filter((item): item is string => typeof item === "string")
              .map((item) => item.trim().toLowerCase())
              .filter(Boolean),
          ),
        )
      : [];

    const trustedMcpProjects = Array.isArray(raw.trustedMcpProjects)
      ? Array.from(
          new Set(
            raw.trustedMcpProjects
              .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
              .map((item) => normalizeProjectPath(item)),
          ),
        ).sort()
      : [];

    return {
      version: 1,
      preferences: { sidebarExtensionsCollapsed },
      pluginOverrides,
      disabledSkills,
      trustedMcpProjects,
    };
  }

  private savePluginsFile(doc: PersistedPluginsFile): void {
    writeJsonAtomic(this.pluginsConfigPath, doc);
  }

  private scanUserPlugins(builtinIds: Set<string>): PluginManifest[] {
    if (!fs.existsSync(this.userPluginsDir)) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.userPluginsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const found: PluginManifest[] = [];
    const seen = new Set<string>(builtinIds);
    for (const dirent of entries) {
      if (!dirent.isDirectory()) continue;
      const pluginDir = path.join(this.userPluginsDir, dirent.name);
      const manifestPath = path.join(pluginDir, "plugin.json");
      const raw = readJsonSafe<unknown>(manifestPath);
      if (!isRecord(raw)) continue;

      const rawId = typeof raw.id === "string" ? raw.id.trim() : dirent.name;
      if (!PLUGIN_ID_REGEX.test(rawId) || seen.has(rawId)) continue;

      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : rawId;
      const supportsSidebarPin =
        typeof raw.supportsSidebarPin === "boolean" ? raw.supportsSidebarPin : false;
      const showInSidebar =
        supportsSidebarPin && typeof raw.showInSidebar === "boolean" ? raw.showInSidebar : false;
      const surfaces = sanitizeSurfaces(
        raw.surfaces,
        supportsSidebarPin ? ["sidebar-page"] : ["right-pane"],
      );

      seen.add(rawId);
      found.push({
        id: rawId,
        name,
        ...(typeof raw.subtitle === "string" && raw.subtitle.trim()
          ? { subtitle: raw.subtitle.trim() }
          : {}),
        description:
          typeof raw.description === "string" ? raw.description.trim() : "",
        version:
          typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : "0.1.0",
        icon: typeof raw.icon === "string" && raw.icon.trim() ? raw.icon.trim() : "puzzle",
        builtin: false,
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
        surfaces,
        supportsSidebarPin,
        showInSidebar,
        sourcePath: pluginDir,
      });
    }

    return found.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  }

  getPreferences(): ExtensionsUiPreferences {
    return { ...this.loadPluginsFile().preferences };
  }

  updatePreferences(patch: Partial<ExtensionsUiPreferences>): ExtensionsUiPreferences {
    const doc = this.loadPluginsFile();
    if (typeof patch.sidebarExtensionsCollapsed === "boolean") {
      doc.preferences.sidebarExtensionsCollapsed = patch.sidebarExtensionsCollapsed;
    }
    this.savePluginsFile(doc);
    return { ...doc.preferences };
  }

  listPlugins(): PluginManifest[] {
    const doc = this.loadPluginsFile();
    const builtinIds = new Set(BUILTIN_PLUGINS.map((p) => p.id));
    const userPlugins = this.scanUserPlugins(builtinIds);
    const combined = [
      ...BUILTIN_PLUGINS.map((plugin) => ({ ...plugin, surfaces: [...plugin.surfaces] })),
      ...userPlugins,
    ];

    return combined.map((plugin) => {
      const override = doc.pluginOverrides[plugin.id];
      const enabled = override?.enabled ?? plugin.enabled;
      const showInSidebar = plugin.supportsSidebarPin
        ? (override?.showInSidebar ?? plugin.showInSidebar)
        : false;
      return {
        ...plugin,
        enabled,
        showInSidebar,
      };
    });
  }

  getPlugin(id: string): PluginManifest | undefined {
    return this.listPlugins().find((p) => p.id === id);
  }

  isPluginEnabled(id: string): boolean {
    const plugin = this.getPlugin(id);
    return plugin ? plugin.enabled : false;
  }

  updatePlugin(id: string, patch: UpdatePluginInput): PluginManifest {
    const existing = this.getPlugin(id);
    if (!existing) {
      throw new ExtensionsError(404, `Plugin "${id}" not found.`);
    }

    const doc = this.loadPluginsFile();
    const currentOverride = doc.pluginOverrides[id] ?? {};
    if (typeof patch.enabled === "boolean") {
      currentOverride.enabled = patch.enabled;
    }
    if (typeof patch.showInSidebar === "boolean") {
      currentOverride.showInSidebar = existing.supportsSidebarPin ? patch.showInSidebar : false;
    }
    doc.pluginOverrides[id] = currentOverride;
    this.savePluginsFile(doc);

    return this.getPlugin(id)!;
  }

  createPlugin(input: CreatePluginInput): PluginManifest {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new ExtensionsError(400, "Plugin 'name' is required.");
    }

    const candidateId =
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim().toLowerCase()
        : slugifyId(name);
    if (!candidateId || !PLUGIN_ID_REGEX.test(candidateId)) {
      throw new ExtensionsError(
        400,
        `Invalid plugin id "${input.id ?? candidateId}": use 1-64 chars of [a-z0-9_-] starting with a letter or digit.`,
      );
    }

    if (this.getPlugin(candidateId)) {
      throw new ExtensionsError(409, `Plugin "${candidateId}" already exists.`);
    }

    const supportsSidebarPin = Boolean(input.supportsSidebarPin);
    const surfaces = sanitizeSurfaces(
      input.surfaces,
      supportsSidebarPin ? ["sidebar-page"] : ["right-pane"],
    );
    const pluginDir = path.join(this.userPluginsDir, candidateId);
    const rel = path.relative(this.userPluginsDir, pluginDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new ExtensionsError(400, `Invalid plugin directory for id "${candidateId}".`);
    }

    fs.mkdirSync(pluginDir, { recursive: true });
    const manifestDoc = {
      id: candidateId,
      name,
      ...(input.subtitle?.trim() ? { subtitle: input.subtitle.trim() } : {}),
      description: input.description?.trim() ?? "",
      version: input.version?.trim() || "0.1.0",
      icon: input.icon?.trim() || "puzzle",
      enabled: true,
      supportsSidebarPin,
      showInSidebar: false,
      surfaces,
    };
    writeJsonAtomic(path.join(pluginDir, "plugin.json"), manifestDoc);

    const readmePath = path.join(pluginDir, "README.md");
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(
        readmePath,
        `# ${name}\n\n${manifestDoc.description || "Custom PiLab extension plugin."}\n`,
        "utf-8",
      );
    }

    return this.getPlugin(candidateId)!;
  }

  deletePlugin(id: string): void {
    const existing = this.getPlugin(id);
    if (!existing) {
      throw new ExtensionsError(404, `Plugin "${id}" not found.`);
    }
    if (existing.builtin) {
      throw new ExtensionsError(400, `Built-in plugin "${id}" cannot be deleted; disable it instead.`);
    }

    if (existing.sourcePath) {
      const resolvedRoot = path.resolve(this.userPluginsDir);
      const resolvedTarget = path.resolve(existing.sourcePath);
      const rel = path.relative(resolvedRoot, resolvedTarget);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        fs.rmSync(resolvedTarget, { recursive: true, force: true });
      }
    }

    const doc = this.loadPluginsFile();
    if (Object.prototype.hasOwnProperty.call(doc.pluginOverrides, id)) {
      delete doc.pluginOverrides[id];
      this.savePluginsFile(doc);
    }
  }

  getDisabledSkills(): string[] {
    return [...this.loadPluginsFile().disabledSkills];
  }

  setSkillEnabled(skillName: string, enabled: boolean): string[] {
    const key = skillName.trim().toLowerCase();
    if (!key) {
      throw new ExtensionsError(400, "Skill name is required.");
    }
    const doc = this.loadPluginsFile();
    const set = new Set(doc.disabledSkills.map((s) => s.toLowerCase()));
    if (enabled) {
      set.delete(key);
    } else {
      set.add(key);
    }
    doc.disabledSkills = Array.from(set).sort();
    this.savePluginsFile(doc);
    return [...doc.disabledSkills];
  }

  listTrustedMcpProjects(): string[] {
    return [...this.loadPluginsFile().trustedMcpProjects];
  }

  isMcpProjectTrusted(workspaceDir?: string): boolean {
    if (!workspaceDir || !workspaceDir.trim()) return false;
    const normalized = normalizeProjectPath(workspaceDir);
    return this.loadPluginsFile().trustedMcpProjects.includes(normalized);
  }

  setMcpProjectTrusted(workspaceDir: string, trusted: boolean): string[] {
    if (!workspaceDir || !workspaceDir.trim()) {
      throw new ExtensionsError(400, "workspaceDir is required.");
    }
    const normalized = normalizeProjectPath(workspaceDir);
    const doc = this.loadPluginsFile();
    const set = new Set(doc.trustedMcpProjects);
    if (trusted) {
      set.add(normalized);
    } else {
      set.delete(normalized);
    }
    doc.trustedMcpProjects = Array.from(set).sort();
    this.savePluginsFile(doc);
    return [...doc.trustedMcpProjects];
  }

  private loadSubAgentsFile(): PersistedSubAgentsFile {
    const raw = readJsonSafe<unknown>(this.subAgentsConfigPath);
    if (!isRecord(raw)) {
      return { version: 1, overrides: {}, custom: [] };
    }

    const overrides: PersistedSubAgentsFile["overrides"] = {};
    if (isRecord(raw.overrides)) {
      for (const [id, entry] of Object.entries(raw.overrides)) {
        if (!isRecord(entry)) continue;
        const clean: Partial<Omit<SubAgentTemplateRecord, "id" | "builtin">> = {};
        if (typeof entry.name === "string") clean.name = entry.name;
        if (typeof entry.role === "string") clean.role = entry.role;
        if (typeof entry.description === "string") clean.description = entry.description;
        if (typeof entry.systemPrompt === "string") clean.systemPrompt = entry.systemPrompt;
        if ("defaultModel" in entry) clean.defaultModel = normalizeDefaultModel(entry.defaultModel);
        if (typeof entry.enabled === "boolean") clean.enabled = entry.enabled;
        overrides[id] = clean;
      }
    }

    const custom: SubAgentTemplateRecord[] = [];
    if (Array.isArray(raw.custom)) {
      for (const item of raw.custom) {
        if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") continue;
        custom.push({
          id: item.id,
          name: item.name,
          role: typeof item.role === "string" ? item.role : "specialist",
          description: typeof item.description === "string" ? item.description : "",
          systemPrompt: typeof item.systemPrompt === "string" ? item.systemPrompt : "",
          defaultModel: normalizeDefaultModel(item.defaultModel),
          builtin: false,
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
        });
      }
    }

    return { version: 1, overrides, custom };
  }

  private saveSubAgentsFile(doc: PersistedSubAgentsFile): void {
    writeJsonAtomic(this.subAgentsConfigPath, doc);
  }

  listSubAgents(): SubAgentTemplateRecord[] {
    const doc = this.loadSubAgentsFile();
    const builtins = BUILTIN_SUBAGENTS.map((tpl) => {
      const override = doc.overrides[tpl.id];
      return {
        ...tpl,
        ...(override ?? {}),
        id: tpl.id,
        builtin: true,
      };
    });
    return [...builtins, ...doc.custom.map((item) => ({ ...item, builtin: false }))];
  }

  createSubAgent(input: CreateSubAgentInput): SubAgentTemplateRecord {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new ExtensionsError(400, "Sub-agent 'name' is required.");
    }
    const id =
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim().toLowerCase()
        : slugifyId(name) || `agent-${Date.now()}`;
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw new ExtensionsError(
        400,
        `Invalid sub-agent id "${id}": use 1-64 chars of [a-z0-9_-] starting with a letter or digit.`,
      );
    }

    const existing = this.listSubAgents();
    if (existing.some((item) => item.id === id)) {
      throw new ExtensionsError(409, `Sub-agent "${id}" already exists.`);
    }

    const doc = this.loadSubAgentsFile();
    const record: SubAgentTemplateRecord = {
      id,
      name,
      role: input.role?.trim() || "specialist",
      description: input.description?.trim() ?? "",
      systemPrompt: input.systemPrompt?.trim() ?? "",
      defaultModel: normalizeDefaultModel(input.defaultModel),
      builtin: false,
      enabled: input.enabled ?? true,
    };
    doc.custom.push(record);
    this.saveSubAgentsFile(doc);
    return record;
  }

  updateSubAgent(id: string, patch: UpdateSubAgentInput): SubAgentTemplateRecord {
    const doc = this.loadSubAgentsFile();
    const builtin = BUILTIN_SUBAGENTS.find((item) => item.id === id);
    if (builtin) {
      const current = doc.overrides[id] ?? {};
      const next = { ...current };
      if (typeof patch.name === "string" && patch.name.trim()) next.name = patch.name.trim();
      if (typeof patch.role === "string" && patch.role.trim()) next.role = patch.role.trim();
      if (typeof patch.description === "string") next.description = patch.description.trim();
      if (typeof patch.systemPrompt === "string") next.systemPrompt = patch.systemPrompt.trim();
      if ("defaultModel" in patch) next.defaultModel = normalizeDefaultModel(patch.defaultModel);
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      doc.overrides[id] = next;
      this.saveSubAgentsFile(doc);
      return this.listSubAgents().find((item) => item.id === id)!;
    }

    const idx = doc.custom.findIndex((item) => item.id === id);
    if (idx === -1) {
      throw new ExtensionsError(404, `Sub-agent "${id}" not found.`);
    }
    const target = { ...doc.custom[idx] };
    if (typeof patch.name === "string" && patch.name.trim()) target.name = patch.name.trim();
    if (typeof patch.role === "string" && patch.role.trim()) target.role = patch.role.trim();
    if (typeof patch.description === "string") target.description = patch.description.trim();
    if (typeof patch.systemPrompt === "string") target.systemPrompt = patch.systemPrompt.trim();
    if ("defaultModel" in patch) target.defaultModel = normalizeDefaultModel(patch.defaultModel);
    if (typeof patch.enabled === "boolean") target.enabled = patch.enabled;
    doc.custom[idx] = target;
    this.saveSubAgentsFile(doc);
    return target;
  }

  deleteSubAgent(id: string): void {
    if (BUILTIN_SUBAGENTS.some((item) => item.id === id)) {
      throw new ExtensionsError(400, `Built-in sub-agent "${id}" cannot be deleted; disable it instead.`);
    }
    const doc = this.loadSubAgentsFile();
    const nextCustom = doc.custom.filter((item) => item.id !== id);
    if (nextCustom.length === doc.custom.length) {
      throw new ExtensionsError(404, `Sub-agent "${id}" not found.`);
    }
    doc.custom = nextCustom;
    this.saveSubAgentsFile(doc);
  }
}
