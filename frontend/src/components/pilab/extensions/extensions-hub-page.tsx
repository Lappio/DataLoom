"use client";

import { useCallback, useMemo, useState } from "react";
import {
  ArrowLeft,
  Blocks,
  Bot,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  ExternalLink,
  FileText,
  Loader2,
  MoreVertical,
  Network,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  createLocalPlugin,
  createSubAgentTemplate,
  deleteLocalPlugin,
  deleteMcpServer,
  deleteSubAgentTemplate,
  deleteUserSkill,
  fetchSkillDetail,
  filterExtensionsByQuery,
  parseKeyValueLines,
  saveMcpServer,
  saveUserSkill,
  setMcpProjectTrust,
  toggleExtensionSkill,
  updateExtensionPlugin,
  updateMcpServer,
  updateSubAgentTemplate,
  type ExtensionsFilterMode,
  type ExtensionsStateResponse,
  type McpExposure,
  type PluginManifest,
  type SkillItemRecord,
  type SubAgentTemplateRecord,
} from "@/lib/extensions-api";
import { cn } from "@/lib/utils";

/**
 * Antigravity-inspired 4-square + plus icon for the Extensions section.
 */
export function ExtensionsGridPlusIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      className={cn("size-4 shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="2.25"
        y="2.25"
        width="6.25"
        height="6.25"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <rect
        x="11.5"
        y="2.25"
        width="6.25"
        height="6.25"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <rect
        x="2.25"
        y="11.5"
        width="6.25"
        height="6.25"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M14.625 11.75V17.5M11.75 14.625H17.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Crisp multi-color icon badge for built-in and local plugins.
 */
export function PluginIconBadge({
  icon,
  size = "md",
}: {
  icon: string;
  size?: "sm" | "md";
}) {
  const boxClass =
    size === "sm"
      ? "size-5 rounded-md"
      : "size-9 rounded-xl border border-border/70 bg-secondary/70 shadow-2xs";

  if (icon === "context-insights") {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center",
          size === "sm"
            ? "size-4"
            : "size-9 rounded-xl border border-border/70 bg-gradient-to-br from-sky-500/15 via-violet-500/15 to-amber-500/15"
        )}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className={size === "sm" ? "size-4" : "size-5"}
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="12"
            r="9"
            stroke="currentColor"
            strokeOpacity="0.2"
            strokeWidth="1.6"
          />
          <path
            d="M12 3a9 9 0 0 1 8.485 6"
            stroke="#38bdf8"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M20.485 9a9 9 0 0 1-3.985 10.6"
            stroke="#a78bfa"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M16.5 19.6A9 9 0 0 1 5.1 17.8"
            stroke="#f59e0b"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M5.1 17.8A9 9 0 0 1 12 3"
            stroke="#10b981"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <rect x="8.5" y="12.5" width="2" height="4" rx="0.8" fill="#38bdf8" />
          <rect x="11.2" y="9.5" width="2" height="7" rx="0.8" fill="#a78bfa" />
          <rect x="13.9" y="11" width="2" height="5.5" rx="0.8" fill="#f59e0b" />
        </svg>
      </span>
    );
  }

  if (icon === "swarm") {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center",
          boxClass,
          size === "md" &&
            "bg-gradient-to-br from-brand/15 via-emerald-500/10 to-sky-500/10 text-brand"
        )}
      >
        <Network className={size === "sm" ? "size-3.5 text-brand" : "size-4.5"} />
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center text-muted-foreground",
        boxClass
      )}
    >
      <Blocks className={size === "sm" ? "size-3.5" : "size-4.5"} />
    </span>
  );
}

const SURFACE_LABELS: Record<string, string> = {
  "sidebar-page": "侧边栏页面",
  "right-pane": "右侧面板",
  "slash-command": "斜杠命令",
  "backend-extension": "后端遥测",
};

const MCP_EXPOSURE_OPTIONS: Array<{ value: McpExposure; label: string }> = [
  { value: "direct", label: "Direct" },
  { value: "deferred", label: "Deferred" },
  { value: "codemode", label: "CodeMode" },
  { value: "hidden", label: "Hidden" },
];

const DEFAULT_SKILL_TEMPLATE = `---
name: my-custom-skill
description: 简短描述此技能的用途与触发场景
---

# 技能说明

当用户需要执行相关任务时，遵循以下规范与步骤：

1. 首先检查输入数据格式与质量。
2. 输出结构化分析结论与可复现代码。
`;

const SAMPLE_MCP_JSON = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}`;

interface ExtensionsHubPageProps {
  state: ExtensionsStateResponse;
  activeWorkspaceDir?: string;
  loading?: boolean;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onStateChange: (next: ExtensionsStateResponse) => void;
  onRefresh: () => Promise<void> | void;
  onOpenPlugin: (pluginId: string) => void;
  onBackToChat: () => void;
}

export function ExtensionsHubPage({
  state,
  activeWorkspaceDir,
  loading = false,
  sidebarCollapsed,
  onExpandSidebar,
  onStateChange,
  onRefresh,
  onOpenPlugin,
  onBackToChat,
}: ExtensionsHubPageProps) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<ExtensionsFilterMode>("all");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<
    Record<"plugins" | "skills" | "subAgents" | "mcpServers", boolean>
  >({
    plugins: false,
    skills: false,
    subAgents: false,
    mcpServers: false,
  });

  // Create local plugin dialog
  const [createPluginOpen, setCreatePluginOpen] = useState(false);
  const [newPluginId, setNewPluginId] = useState("");
  const [newPluginName, setNewPluginName] = useState("");
  const [newPluginDesc, setNewPluginDesc] = useState("");
  const [newPluginPin, setNewPluginPin] = useState(true);

  // Skill inspector / editor dialog
  const [skillDialogOpen, setSkillDialogOpen] = useState(false);
  const [skillDialogMode, setSkillDialogMode] = useState<"create" | "edit" | "view">("view");
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillContent, setSkillContent] = useState("");

  // Sub-agent CRUD dialog
  const [agentDialogOpen, setAgentDialogOpen] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [agentName, setAgentName] = useState("");
  const [agentRole, setAgentRole] = useState("");
  const [agentDesc, setAgentDesc] = useState("");
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentProvider, setAgentProvider] = useState("");
  const [agentModel, setAgentModel] = useState("");
  const [agentEnabled, setAgentEnabled] = useState(true);

  // MCP Add dialog
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [mcpInputMode, setMcpInputMode] = useState<"form" | "json">("form");
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
  const [mcpCommand, setMcpCommand] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");
  const [mcpEnvText, setMcpEnvText] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpHeadersText, setMcpHeadersText] = useState("");
  const [mcpExposure, setMcpExposure] = useState<McpExposure>("deferred");
  const [mcpDesc, setMcpDesc] = useState("");
  const [mcpRawJson, setMcpRawJson] = useState(SAMPLE_MCP_JSON);

  // Confirm delete dialog
  const [deleteConfirm, setDeleteConfirm] = useState<{
    kind: "plugin" | "skill" | "subagent" | "mcp";
    id: string;
    label: string;
    scope?: "global" | "project";
  } | null>(null);

  const filtered = useMemo(
    () => filterExtensionsByQuery(state, query, filterMode),
    [state, query, filterMode]
  );

  const toggleSection = (
    key: "plugins" | "skills" | "subAgents" | "mcpServers"
  ) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const runMutation = useCallback(
    async (
      key: string,
      action: () => Promise<ExtensionsStateResponse>,
      onSuccess?: () => void,
      options?: { errorTarget?: "page" | "dialog" }
    ) => {
      const target = options?.errorTarget ?? "page";
      setBusyKey(key);
      if (target === "dialog") {
        setDialogError(null);
      } else {
        setErrorMsg(null);
      }
      try {
        const next = await action();
        onStateChange(next);
        onSuccess?.();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (target === "dialog") {
          setDialogError(message);
        } else {
          setErrorMsg(message);
        }
      } finally {
        setBusyKey(null);
      }
    },
    [onStateChange]
  );

  const handleOpenSkill = async (skill: SkillItemRecord) => {
    setDialogError(null);
    setSkillDialogOpen(true);
    setSkillDialogMode(skill.builtin ? "view" : "edit");
    setSkillName(skill.name);
    setSkillDesc(skill.description);
    setSkillContent(skill.content ?? "");
    setSkillLoading(true);
    try {
      const detail = await fetchSkillDetail(skill.name);
      setSkillName(detail.name);
      setSkillDesc(detail.description);
      setSkillContent(detail.content ?? "");
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillLoading(false);
    }
  };

  const handleOpenCreateSkill = () => {
    setDialogError(null);
    setSkillDialogMode("create");
    setSkillName("");
    setSkillDesc("");
    setSkillContent(DEFAULT_SKILL_TEMPLATE);
    setSkillLoading(false);
    setSkillDialogOpen(true);
  };

  const handleOpenCreateAgent = () => {
    setDialogError(null);
    setEditingAgentId(null);
    setAgentName("");
    setAgentRole("analyst");
    setAgentDesc("");
    setAgentPrompt("");
    setAgentProvider("");
    setAgentModel("");
    setAgentEnabled(true);
    setAgentDialogOpen(true);
  };

  const handleOpenEditAgent = (agent: SubAgentTemplateRecord) => {
    setDialogError(null);
    setEditingAgentId(agent.id);
    setAgentName(agent.name);
    setAgentRole(agent.role);
    setAgentDesc(agent.description);
    setAgentPrompt(agent.systemPrompt);
    setAgentProvider(agent.defaultModel?.provider ?? "");
    setAgentModel(agent.defaultModel?.model ?? "");
    setAgentEnabled(agent.enabled);
    setAgentDialogOpen(true);
  };

  const handleOpenCreateMcp = () => {
    setDialogError(null);
    setMcpInputMode("form");
    setMcpName("");
    setMcpTransport("stdio");
    setMcpCommand("");
    setMcpArgs("");
    setMcpEnvText("");
    setMcpUrl("");
    setMcpHeadersText("");
    setMcpExposure("deferred");
    setMcpDesc("");
    setMcpRawJson(SAMPLE_MCP_JSON);
    setMcpDialogOpen(true);
  };

  const handleSubmitCreatePlugin = async () => {
    const cleanId = newPluginId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
    if (!cleanId || !newPluginName.trim()) {
      setDialogError("请填写有效的插件 ID 与名称");
      return;
    }
    await runMutation(
      "create-plugin",
      () =>
        createLocalPlugin(
          {
            id: cleanId,
            name: newPluginName.trim(),
            description: newPluginDesc.trim() || "本地自定义扩展插件",
            supportsSidebarPin: newPluginPin,
          },
          activeWorkspaceDir
        ),
      () => {
        setCreatePluginOpen(false);
        setDialogError(null);
        setNewPluginId("");
        setNewPluginName("");
        setNewPluginDesc("");
        setNewPluginPin(true);
      },
      { errorTarget: "dialog" }
    );
  };

  const handleSubmitSkill = async () => {
    const cleanName = skillName.trim();
    if (!cleanName || !skillContent.trim()) {
      setDialogError("请填写技能名称和 SKILL.md 内容");
      return;
    }
    await runMutation(
      "save-skill",
      () =>
        saveUserSkill(
          {
            name: cleanName,
            description: skillDesc.trim(),
            content: skillContent,
          },
          activeWorkspaceDir
        ),
      () => {
        setSkillDialogOpen(false);
        setDialogError(null);
      },
      { errorTarget: "dialog" }
    );
  };

  const handleSubmitAgent = async () => {
    if (!agentName.trim() || !agentRole.trim()) {
      setDialogError("请填写子 Agent 名称与角色标识");
      return;
    }
    const defaultModel =
      agentProvider.trim() && agentModel.trim()
        ? { provider: agentProvider.trim(), model: agentModel.trim() }
        : null;
    if (editingAgentId) {
      await runMutation(
        `update-agent-${editingAgentId}`,
        () =>
          updateSubAgentTemplate(
            editingAgentId,
            {
              name: agentName.trim(),
              role: agentRole.trim(),
              description: agentDesc.trim(),
              systemPrompt: agentPrompt.trim(),
              defaultModel,
              enabled: agentEnabled,
            },
            activeWorkspaceDir
          ),
        () => {
          setAgentDialogOpen(false);
          setDialogError(null);
        },
        { errorTarget: "dialog" }
      );
    } else {
      await runMutation(
        "create-agent",
        () =>
          createSubAgentTemplate(
            {
              name: agentName.trim(),
              role: agentRole.trim(),
              description: agentDesc.trim(),
              systemPrompt: agentPrompt.trim(),
              defaultModel,
              enabled: agentEnabled,
            },
            activeWorkspaceDir
          ),
        () => {
          setAgentDialogOpen(false);
          setDialogError(null);
        },
        { errorTarget: "dialog" }
      );
    }
  };

  const handleSubmitMcp = async () => {
    if (mcpInputMode === "json") {
      if (!mcpRawJson.trim()) {
        setDialogError("请输入合法的 mcpServers JSON 配置");
        return;
      }
      await runMutation(
        "save-mcp-json",
        () => saveMcpServer({ rawJson: mcpRawJson }, activeWorkspaceDir),
        () => {
          setMcpDialogOpen(false);
          setDialogError(null);
        },
        { errorTarget: "dialog" }
      );
      return;
    }

    if (!mcpName.trim()) {
      setDialogError("请填写 MCP 服务器名称");
      return;
    }
    if (mcpTransport === "stdio" && !mcpCommand.trim()) {
      setDialogError("Stdio 模式必须填写启动命令 (Command)");
      return;
    }
    if (mcpTransport === "http" && !mcpUrl.trim()) {
      setDialogError("HTTP 模式必须填写服务地址 (URL)");
      return;
    }

    const args = mcpArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const env = parseKeyValueLines(mcpEnvText);
    const headers = parseKeyValueLines(mcpHeadersText);

    await runMutation(
      "save-mcp-form",
      () =>
        saveMcpServer(
          {
            name: mcpName.trim(),
            transport: mcpTransport,
            ...(mcpTransport === "stdio"
              ? {
                  command: mcpCommand.trim(),
                  args,
                  ...(Object.keys(env).length > 0 ? { env } : {}),
                }
              : {
                  url: mcpUrl.trim(),
                  ...(Object.keys(headers).length > 0 ? { headers } : {}),
                }),
            exposure: mcpExposure,
            description: mcpDesc.trim() || undefined,
            enabled: true,
          },
          activeWorkspaceDir
        ),
      () => {
        setMcpDialogOpen(false);
        setDialogError(null);
      },
      { errorTarget: "dialog" }
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteConfirm) return;
    const target = deleteConfirm;
    setDeleteConfirm(null);
    if (target.kind === "plugin") {
      await runMutation(`delete-plugin-${target.id}`, () =>
        deleteLocalPlugin(target.id, activeWorkspaceDir)
      );
    } else if (target.kind === "skill") {
      await runMutation(`delete-skill-${target.id}`, () =>
        deleteUserSkill(target.id, activeWorkspaceDir)
      );
    } else if (target.kind === "subagent") {
      await runMutation(`delete-agent-${target.id}`, () =>
        deleteSubAgentTemplate(target.id, activeWorkspaceDir)
      );
    } else {
      await runMutation(`delete-mcp-${target.id}`, () =>
        deleteMcpServer(target.id, activeWorkspaceDir, target.scope)
      );
    }
  };

  const enabledPluginCount = state.plugins.filter((p) => p.enabled).length;

  return (
    <section
      className="flex h-full min-w-0 flex-col bg-background text-foreground"
      data-testid="extensions-hub-page"
    >
      {/* Top Bar */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          {sidebarCollapsed && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              onClick={onExpandSidebar}
              aria-label="展开侧边栏"
            >
              <PanelLeftOpen className="size-4" />
            </Button>
          )}
          <ExtensionsGridPlusIcon className="size-4 text-brand" />
          <h1 className="truncate text-sm font-semibold tracking-tight">
            扩展插件
          </h1>
          <Badge
            variant="secondary"
            className="hidden sm:inline-flex h-5 px-1.5 font-mono text-[10px] text-muted-foreground"
          >
            {enabledPluginCount}/{state.plugins.length} 已启用
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            role="tablist"
            aria-label="扩展状态筛选"
            className="inline-flex items-center rounded-lg border border-border bg-secondary/70 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === "all"}
              onClick={() => setFilterMode("all")}
              className={cn(
                "h-6 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                filterMode === "all"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === "enabled"}
              onClick={() => setFilterMode("enabled")}
              className={cn(
                "h-6 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                filterMode === "enabled"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              已启用
            </button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            onClick={() => void onRefresh()}
            disabled={loading}
            aria-label="刷新扩展列表"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={onBackToChat}
          >
            <ArrowLeft className="size-3.5" />
            <span>返回对话</span>
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <ScrollArea className="flex-1 min-h-0">
        <div className="mx-auto w-full max-w-5xl space-y-6 px-5 py-6">
          {/* Hero Search Bar */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索插件、技能、子 Agent 或 MCP..."
                aria-label="搜索扩展插件、技能、子 Agent 或 MCP"
                className="h-10 rounded-xl border-border/90 bg-card/80 pl-10 pr-9 text-sm shadow-2xs focus-visible:border-brand/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="清除搜索"
                  className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2 text-xs text-destructive"
              >
                <span className="min-w-0 break-words">{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="shrink-0 opacity-75 hover:opacity-100"
                  aria-label="关闭错误提示"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Section 1: Plugins */}
          <section className="space-y-3" data-testid="extensions-section-plugins">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => toggleSection("plugins")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground hover:text-foreground/80 cursor-pointer"
                aria-expanded={!collapsedSections.plugins}
              >
                {collapsedSections.plugins ? (
                  <ChevronRight className="size-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-4 text-muted-foreground" />
                )}
                <span>扩展插件</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">
                  ({filtered.plugins.length})
                </span>
              </button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => {
                  setDialogError(null);
                  setCreatePluginOpen(true);
                }}
              >
                <Plus className="size-3.5" />
                <span>Create</span>
              </Button>
            </div>

            {!collapsedSections.plugins &&
              (filtered.plugins.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
                  没有匹配的扩展插件。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filtered.plugins.map((plugin) => (
                    <PluginCard
                      key={plugin.id}
                      plugin={plugin}
                      busy={busyKey === `plugin-${plugin.id}`}
                      onToggleEnabled={(checked) =>
                        void runMutation(`plugin-${plugin.id}`, () =>
                          updateExtensionPlugin(
                            plugin.id,
                            { enabled: checked },
                            activeWorkspaceDir
                          )
                        )
                      }
                      onTogglePin={(pinned) =>
                        void runMutation(`plugin-${plugin.id}`, () =>
                          updateExtensionPlugin(
                            plugin.id,
                            {
                              showInSidebar: pinned,
                            },
                            activeWorkspaceDir
                          )
                        )
                      }
                      onOpen={() => onOpenPlugin(plugin.id)}
                      onDelete={() =>
                        setDeleteConfirm({
                          kind: "plugin",
                          id: plugin.id,
                          label: plugin.name,
                        })
                      }
                    />
                  ))}
                </div>
              ))}
          </section>

          {/* Section 2: Skills & Rules */}
          <section className="space-y-3" data-testid="extensions-section-skills">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => toggleSection("skills")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground hover:text-foreground/80 cursor-pointer"
                aria-expanded={!collapsedSections.skills}
              >
                {collapsedSections.skills ? (
                  <ChevronRight className="size-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-4 text-muted-foreground" />
                )}
                <span>技能与规则</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">
                  ({filtered.skills.length})
                </span>
              </button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={handleOpenCreateSkill}
              >
                <Plus className="size-3.5" />
                <span>新建技能</span>
              </Button>
            </div>

            {!collapsedSections.skills &&
              (filtered.skills.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
                  {state.skills.length === 0
                    ? "尚未发现可用技能，点击右上角「+ 新建技能」创建 SKILL.md。"
                    : "没有匹配的技能与规则。"}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {filtered.skills.map((skill) => {
                    const isBusy = busyKey === `skill-${skill.name}`;
                    return (
                      <div
                        key={`${skill.source}:${skill.name}`}
                        className={cn(
                          "group flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-card/75 p-3.5 transition-colors hover:border-border",
                          !skill.enabled && "opacity-70"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => void handleOpenSkill(skill)}
                            className="flex min-w-0 flex-1 items-start gap-2.5 text-left cursor-pointer"
                          >
                            <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-secondary/70 text-brand">
                              <Sparkles className="size-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-mono text-xs font-semibold text-foreground">
                                  {skill.name}
                                </span>
                                <Badge
                                  variant="secondary"
                                  className="h-4 px-1.5 text-[10px]"
                                >
                                  {skill.builtin ? "内置" : "用户"}
                                </Badge>
                              </div>
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                {skill.description || "点击查看 SKILL.md 详细规则"}
                              </p>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <Switch
                              size="sm"
                              checked={skill.enabled}
                              disabled={isBusy}
                              aria-label={`切换技能 ${skill.name}`}
                              onCheckedChange={(checked) =>
                                void runMutation(`skill-${skill.name}`, () =>
                                  toggleExtensionSkill(
                                    skill.name,
                                    checked,
                                    activeWorkspaceDir
                                  )
                                )
                              }
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
                          <span className="truncate font-mono text-[10px] opacity-80" title={skill.filePath}>
                            {skill.filePath}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 gap-1 px-2 text-[11px]"
                              onClick={() => void handleOpenSkill(skill)}
                            >
                              {skill.builtin ? (
                                <>
                                  <Eye className="size-3" />
                                  <span>查看</span>
                                </>
                              ) : (
                                <>
                                  <Pencil className="size-3" />
                                  <span>编辑</span>
                                </>
                              )}
                            </Button>
                            {!skill.builtin && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                className="size-6 text-muted-foreground hover:text-destructive"
                                aria-label={`删除技能 ${skill.name}`}
                                onClick={() =>
                                  setDeleteConfirm({
                                    kind: "skill",
                                    id: skill.name,
                                    label: skill.name,
                                  })
                                }
                              >
                                <Trash2 className="size-3" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
          </section>

          {/* Section 3: Custom Sub-Agents */}
          <section
            className="space-y-3"
            data-testid="extensions-section-subagents"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => toggleSection("subAgents")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground hover:text-foreground/80 cursor-pointer"
                aria-expanded={!collapsedSections.subAgents}
              >
                {collapsedSections.subAgents ? (
                  <ChevronRight className="size-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-4 text-muted-foreground" />
                )}
                <span>自定义子 Agent</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">
                  ({filtered.subAgents.length})
                </span>
                <Badge
                  variant="outline"
                  className="ml-1 h-4 border-amber-500/40 bg-amber-500/10 px-1.5 text-[10px] font-normal text-amber-700 dark:text-amber-300"
                >
                  尚未接入运行
                </Badge>
              </button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={handleOpenCreateAgent}
              >
                <Plus className="size-3.5" />
                <span>新建子 Agent</span>
              </Button>
            </div>

            {!collapsedSections.subAgents && (
              <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                当前版本仅支持保存与管理自定义子 Agent 模板，尚未接入 Swarm 运行时创建 Worker 的执行流程。
              </p>
            )}

            {!collapsedSections.subAgents &&
              (filtered.subAgents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
                  {state.subAgents.length === 0
                    ? "尚未配置自定义子 Agent / Swarm 角色模板，点击「+ 新建子 Agent」添加。"
                    : "没有匹配的自定义子 Agent。"}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {filtered.subAgents.map((agent) => {
                    const isBusy = busyKey === `agent-${agent.id}`;
                    return (
                      <div
                        key={agent.id}
                        className={cn(
                          "flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-card/75 p-3.5 transition-colors hover:border-border",
                          !agent.enabled && "opacity-70"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-secondary/70 text-sky-600 dark:text-sky-400">
                              <Bot className="size-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {agent.name}
                                </span>
                                <Badge
                                  variant="outline"
                                  className="h-4 px-1.5 font-mono text-[10px]"
                                >
                                  {agent.role}
                                </Badge>
                                {agent.builtin && (
                                  <Badge
                                    variant="secondary"
                                    className="h-4 px-1.5 text-[10px]"
                                  >
                                    内置
                                  </Badge>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                {agent.description || agent.systemPrompt || "暂无描述"}
                              </p>
                            </div>
                          </div>

                          <Switch
                            size="sm"
                            checked={agent.enabled}
                            disabled={isBusy}
                            aria-label={`切换子 Agent ${agent.name}`}
                            onCheckedChange={(checked) =>
                              void runMutation(`agent-${agent.id}`, () =>
                                updateSubAgentTemplate(
                                  agent.id,
                                  {
                                    enabled: checked,
                                  },
                                  activeWorkspaceDir
                                )
                              )
                            }
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
                          <span className="truncate font-mono text-[10px]">
                            {agent.defaultModel
                              ? `${agent.defaultModel.provider}/${agent.defaultModel.model}`
                              : "继承主会话模型"}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 gap-1 px-2 text-[11px]"
                              onClick={() => handleOpenEditAgent(agent)}
                            >
                              <Pencil className="size-3" />
                              <span>编辑</span>
                            </Button>
                            {!agent.builtin && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                className="size-6 text-muted-foreground hover:text-destructive"
                                aria-label={`删除子 Agent ${agent.name}`}
                                onClick={() =>
                                  setDeleteConfirm({
                                    kind: "subagent",
                                    id: agent.id,
                                    label: agent.name,
                                  })
                                }
                              >
                                <Trash2 className="size-3" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
          </section>

          {/* Section 4: MCP Servers */}
          <section className="space-y-3" data-testid="extensions-section-mcp">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => toggleSection("mcpServers")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground hover:text-foreground/80 cursor-pointer"
                aria-expanded={!collapsedSections.mcpServers}
              >
                {collapsedSections.mcpServers ? (
                  <ChevronRight className="size-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-4 text-muted-foreground" />
                )}
                <span>MCP 服务器</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">
                  ({filtered.mcpServers.length})
                </span>
              </button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={handleOpenCreateMcp}
              >
                <Plus className="size-3.5" />
                <span>添加 MCP</span>
              </Button>
            </div>

            {!collapsedSections.mcpServers && state.projectMcp?.exists && (
              <div
                className={cn(
                  "flex flex-col gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between",
                  state.projectMcp.trusted
                    ? "border-emerald-500/35 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                )}
              >
                <div className="flex min-w-0 items-start gap-2">
                  {state.projectMcp.trusted ? (
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">
                      {state.projectMcp.trusted
                        ? `已授权此项目 MCP 配置（${state.projectMcp.serverCount} 项）`
                        : `检测到未授权的项目级 MCP 配置（.pi/mcp.json，含 ${state.projectMcp.serverCount} 项）`}
                    </p>
                    <p className="truncate font-mono text-[10.5px] opacity-80" title={state.projectMcp.configPath}>
                      {state.projectMcp.trusted
                        ? `${state.projectMcp.configPath} · 已允许会话加载此项目 MCP`
                        : "默认仅加载全局 MCP；项目内 stdio 配置可启动本地进程，请确认来源可信后再授权。"}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant={state.projectMcp.trusted ? "outline" : "default"}
                  size="sm"
                  className="h-7 shrink-0 px-2.5 text-xs"
                  disabled={busyKey === "mcp-trust"}
                  onClick={() => {
                    const targetDir = state.projectMcp?.workspaceDir;
                    if (!targetDir) return;
                    void runMutation("mcp-trust", () =>
                      setMcpProjectTrust(targetDir, !state.projectMcp?.trusted)
                    );
                  }}
                >
                  {state.projectMcp.trusted ? "撤销项目授权" : "信任此项目 MCP"}
                </Button>
              </div>
            )}

            {!collapsedSections.mcpServers &&
              (filtered.mcpServers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
                  {state.mcpServers.length === 0
                    ? "尚未配置 MCP 服务器（读写 ~/.pilab/agent/mcp.json），点击「+ 添加 MCP」配置或粘贴 mcpServers JSON。"
                    : "没有匹配的 MCP 服务器。"}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filtered.mcpServers.map((server) => {
                    const isBusy = busyKey === `mcp-${server.name}`;
                    const isUntrustedProject =
                      server.scope === "project" && server.trusted === false;
                    const endpointText =
                      server.transport === "http"
                        ? server.url ?? ""
                        : [server.command, ...(server.args ?? [])]
                            .filter(Boolean)
                            .join(" ");
                    return (
                      <div
                        key={`${server.scope}:${server.name}`}
                        className={cn(
                          "flex flex-col gap-3 rounded-xl border border-border/80 bg-card/75 p-3.5 transition-colors hover:border-border sm:flex-row sm:items-center sm:justify-between",
                          (!server.enabled || isUntrustedProject) && "opacity-70"
                        )}
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-secondary/70 text-emerald-600 dark:text-emerald-400">
                            <Plug className="size-4" />
                          </span>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-semibold text-foreground">
                                {server.name}
                              </span>
                              <Badge
                                variant="outline"
                                className="h-4 px-1.5 font-mono text-[10px] uppercase"
                              >
                                {server.transport}
                              </Badge>
                              <Badge
                                variant="secondary"
                                className="h-4 px-1.5 text-[10px]"
                              >
                                {server.scope === "project" ? "项目级" : "全局"}
                              </Badge>
                              {isUntrustedProject && (
                                <Badge
                                  variant="outline"
                                  className="h-4 border-amber-500/40 bg-amber-500/12 px-1.5 text-[10px] text-amber-700 dark:text-amber-300"
                                >
                                  未授权 · 未加载
                                </Badge>
                              )}
                              {server.envKeys && server.envKeys.length > 0 && (
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  env: {server.envKeys.length}
                                </span>
                              )}
                              {server.headersKeys &&
                                server.headersKeys.length > 0 && (
                                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                    headers: {server.headersKeys.length}
                                  </span>
                                )}
                            </div>
                            {endpointText && (
                              <p
                                className="truncate font-mono text-[11px] text-muted-foreground"
                                title={endpointText}
                              >
                                {endpointText}
                              </p>
                            )}
                            {server.description && (
                              <p className="text-xs text-muted-foreground">
                                {server.description}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className="hidden sm:inline">暴露</span>
                            <select
                              aria-label={`${server.name} 工具暴露策略`}
                              value={server.exposure}
                              disabled={isBusy || isUntrustedProject}
                              onChange={(e) =>
                                void runMutation(`mcp-${server.name}`, () =>
                                  updateMcpServer(
                                    server.name,
                                    {
                                      exposure: e.target.value as McpExposure,
                                      scope: server.scope,
                                    },
                                    activeWorkspaceDir
                                  )
                                )
                              }
                              className="h-7 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-brand disabled:opacity-50"
                            >
                              {MCP_EXPOSURE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>

                          <Switch
                            size="sm"
                            checked={server.enabled && !isUntrustedProject}
                            disabled={isBusy || isUntrustedProject}
                            aria-label={`启用 MCP 服务器 ${server.name}`}
                            onCheckedChange={(checked) =>
                              void runMutation(`mcp-${server.name}`, () =>
                                updateMcpServer(
                                  server.name,
                                  {
                                    enabled: checked,
                                    scope: server.scope,
                                  },
                                  activeWorkspaceDir
                                )
                              )
                            }
                          />

                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="size-7 text-muted-foreground hover:text-destructive"
                            aria-label={`删除 MCP 服务器 ${server.name}`}
                            disabled={isBusy || isUntrustedProject}
                            onClick={() =>
                              setDeleteConfirm({
                                kind: "mcp",
                                id: server.name,
                                label: server.name,
                                scope: server.scope,
                              })
                            }
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
          </section>
        </div>
      </ScrollArea>

      {/* Dialog: Create Local Plugin */}
      <Dialog
        open={createPluginOpen}
        onOpenChange={(open) => {
          setCreatePluginOpen(open);
          setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>创建本地扩展插件</DialogTitle>
            <DialogDescription>
              在 <code className="font-mono text-xs">~/.pilab/plugins/&lt;id&gt;/</code>{" "}
              下生成标准 <code className="font-mono text-xs">plugin.json</code> 脚手架。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                插件 ID（小写字母、数字、连字符）
              </label>
              <Input
                value={newPluginId}
                onChange={(e) => setNewPluginId(e.target.value)}
                placeholder="例如：my-data-monitor"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                显示名称
              </label>
              <Input
                value={newPluginName}
                onChange={(e) => setNewPluginName(e.target.value)}
                placeholder="例如：数据质量监控"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">简介</label>
              <Textarea
                value={newPluginDesc}
                onChange={(e) => setNewPluginDesc(e.target.value)}
                placeholder="描述此插件提供的能力与界面入口"
                rows={3}
              />
            </div>
            <label className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
              <span>支持固定到左侧边栏</span>
              <Switch
                size="sm"
                checked={newPluginPin}
                onCheckedChange={setNewPluginPin}
              />
            </label>
          </div>
          {dialogError && (
            <div
              role="alert"
              data-testid="dialog-error-alert"
              className="flex items-start justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 break-words">{dialogError}</span>
              <button
                type="button"
                onClick={() => setDialogError(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
                aria-label="关闭错误提示"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCreatePluginOpen(false);
                setDialogError(null);
              }}
            >
              取消
            </Button>
            <Button
              onClick={() => void handleSubmitCreatePlugin()}
              disabled={busyKey === "create-plugin"}
            >
              {busyKey === "create-plugin" && (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              )}
              创建插件
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: View / Create / Edit Skill */}
      <Dialog
        open={skillDialogOpen}
        onOpenChange={(open) => {
          setSkillDialogOpen(open);
          setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="size-4 text-brand" />
              <span>
                {skillDialogMode === "create"
                  ? "新建用户技能 (SKILL.md)"
                  : skillDialogMode === "edit"
                    ? `编辑技能：${skillName}`
                    : `查看内置技能：${skillName}`}
              </span>
            </DialogTitle>
            <DialogDescription>
              {skillDialogMode === "view"
                ? "内置技能仅支持只读预览与启停控制；如需定制可新建同名或衍生用户技能。"
                : "用户技能保存在 ~/.pilab/skills/<name>/SKILL.md，会在普通会话中按需注入。"}
            </DialogDescription>
          </DialogHeader>

          {skillLoading ? (
            <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />
              正在读取 SKILL.md...
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">技能名称</label>
                  <Input
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                    disabled={skillDialogMode !== "create"}
                    placeholder="例如：time-series-forecast"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">简短描述</label>
                  <Input
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    disabled={skillDialogMode === "view"}
                    placeholder="用于列表展示与触发说明"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">SKILL.md 正文</label>
                <Textarea
                  value={skillContent}
                  onChange={(e) => setSkillContent(e.target.value)}
                  readOnly={skillDialogMode === "view"}
                  rows={14}
                  className="max-h-[48dvh] font-mono text-xs leading-relaxed"
                />
              </div>
            </div>
          )}

          {dialogError && (
            <div
              role="alert"
              data-testid="dialog-error-alert"
              className="flex items-start justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 break-words">{dialogError}</span>
              <button
                type="button"
                onClick={() => setDialogError(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
                aria-label="关闭错误提示"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setSkillDialogOpen(false);
                setDialogError(null);
              }}
            >
              {skillDialogMode === "view" ? "关闭" : "取消"}
            </Button>
            {skillDialogMode !== "view" && (
              <Button
                onClick={() => void handleSubmitSkill()}
                disabled={busyKey === "save-skill" || skillLoading}
              >
                {busyKey === "save-skill" && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                保存技能
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Create / Edit Sub-Agent */}
      <Dialog
        open={agentDialogOpen}
        onOpenChange={(open) => {
          setAgentDialogOpen(open);
          setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingAgentId ? "编辑自定义子 Agent" : "新建自定义子 Agent"}
            </DialogTitle>
            <DialogDescription>
              配置可复用的 Swarm 角色预设，包括职责说明、系统提示词与可选默认模型。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">显示名称</label>
                <Input
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder="例如：特征工程专家"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">角色标识 (Role)</label>
                <Input
                  value={agentRole}
                  onChange={(e) => setAgentRole(e.target.value)}
                  placeholder="例如：feature-engineer"
                  className="font-mono text-xs"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">职责简介</label>
              <Input
                value={agentDesc}
                onChange={(e) => setAgentDesc(e.target.value)}
                placeholder="一句话描述该子 Agent 的专长"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">System Prompt</label>
              <Textarea
                value={agentPrompt}
                onChange={(e) => setAgentPrompt(e.target.value)}
                rows={5}
                placeholder="为该子 Agent 编写角色指令与验收标准..."
                className="font-mono text-xs"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">
                  默认 Provider（可选）
                </label>
                <Input
                  value={agentProvider}
                  onChange={(e) => setAgentProvider(e.target.value)}
                  placeholder="如 openai / anthropic"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">默认 Model（可选）</label>
                <Input
                  value={agentModel}
                  onChange={(e) => setAgentModel(e.target.value)}
                  placeholder="如 gpt-4.1 / claude-sonnet-4"
                  className="font-mono text-xs"
                />
              </div>
            </div>
            <label className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
              <span>启用此子 Agent 模板</span>
              <Switch
                size="sm"
                checked={agentEnabled}
                onCheckedChange={setAgentEnabled}
              />
            </label>
          </div>
          {dialogError && (
            <div
              role="alert"
              data-testid="dialog-error-alert"
              className="flex items-start justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 break-words">{dialogError}</span>
              <button
                type="button"
                onClick={() => setDialogError(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
                aria-label="关闭错误提示"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAgentDialogOpen(false);
                setDialogError(null);
              }}
            >
              取消
            </Button>
            <Button
              onClick={() => void handleSubmitAgent()}
              disabled={busyKey?.startsWith("create-agent") || busyKey?.startsWith("update-agent")}
            >
              保存配置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Add MCP Server */}
      <Dialog
        open={mcpDialogOpen}
        onOpenChange={(open) => {
          setMcpDialogOpen(open);
          setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plug className="size-4 text-brand" />
              <span>添加 MCP 服务器</span>
            </DialogTitle>
            <DialogDescription>
              写入 Pi 原生 <code className="font-mono text-xs">~/.pilab/agent/mcp.json</code>
              ，普通会话自动加载，消融实验模式保持隔离。
            </DialogDescription>
          </DialogHeader>

          <div className="inline-flex w-fit items-center rounded-lg border border-border bg-secondary/70 p-0.5">
            <button
              type="button"
              onClick={() => {
                setMcpInputMode("form");
                setDialogError(null);
              }}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                mcpInputMode === "form"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Wrench className="size-3.5" />
              <span>结构化表单</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMcpInputMode("json");
                setDialogError(null);
              }}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                mcpInputMode === "json"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Code2 className="size-3.5" />
              <span>粘贴 mcpServers JSON</span>
            </button>
          </div>

          {mcpInputMode === "json" ? (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                标准 mcpServers JSON（兼容 Claude Desktop / Cursor / Pi）
              </label>
              <Textarea
                value={mcpRawJson}
                onChange={(e) => setMcpRawJson(e.target.value)}
                rows={11}
                className="font-mono text-xs leading-relaxed"
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">服务器名称</label>
                  <Input
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    placeholder="例如：postgres / github"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">传输协议</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMcpTransport("stdio");
                        setDialogError(null);
                      }}
                      className={cn(
                        "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                        mcpTransport === "stdio"
                          ? "border-brand bg-brand/10 text-brand"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Terminal className="size-3.5" />
                      <span>stdio</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMcpTransport("http");
                        setDialogError(null);
                      }}
                      className={cn(
                        "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                        mcpTransport === "http"
                          ? "border-brand bg-brand/10 text-brand"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <ExternalLink className="size-3.5" />
                      <span>http</span>
                    </button>
                  </div>
                </div>
              </div>

              {mcpTransport === "stdio" ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Command</label>
                      <Input
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="npx / uvx / python"
                        className="font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">
                        Args（空格分隔）
                      </label>
                      <Input
                        value={mcpArgs}
                        onChange={(e) => setMcpArgs(e.target.value)}
                        placeholder="-y @modelcontextprotocol/server-memory"
                        className="font-mono text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">
                      环境变量（每行 KEY=VALUE，可选）
                    </label>
                    <Textarea
                      value={mcpEnvText}
                      onChange={(e) => setMcpEnvText(e.target.value)}
                      rows={3}
                      placeholder="API_KEY=sk-..."
                      className="font-mono text-xs"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Server URL</label>
                    <Input
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="https://example.com/mcp"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">
                      HTTP Headers（每行 Header=Value，可选）
                    </label>
                    <Textarea
                      value={mcpHeadersText}
                      onChange={(e) => setMcpHeadersText(e.target.value)}
                      rows={3}
                      placeholder="Authorization=Bearer ..."
                      className="font-mono text-xs"
                    />
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">工具暴露模式</label>
                  <select
                    value={mcpExposure}
                    onChange={(e) =>
                      setMcpExposure(e.target.value as McpExposure)
                    }
                    className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-brand"
                  >
                    {MCP_EXPOSURE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">备注（可选）</label>
                  <Input
                    value={mcpDesc}
                    onChange={(e) => setMcpDesc(e.target.value)}
                    placeholder="用途说明"
                  />
                </div>
              </div>
            </div>
          )}

          {dialogError && (
            <div
              role="alert"
              data-testid="dialog-error-alert"
              className="flex items-start justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 break-words">{dialogError}</span>
              <button
                type="button"
                onClick={() => setDialogError(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
                aria-label="关闭错误提示"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMcpDialogOpen(false);
                setDialogError(null);
              }}
            >
              取消
            </Button>
            <Button
              onClick={() => void handleSubmitMcp()}
              disabled={busyKey?.startsWith("save-mcp")}
            >
              {(busyKey === "save-mcp-form" || busyKey === "save-mcp-json") && (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              )}
              保存服务器
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Delete Confirmation */}
      <Dialog
        open={deleteConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认删除</DialogTitle>
            <DialogDescription>
              确定要移除「
              <span className="font-medium text-foreground">
                {deleteConfirm?.label}
              </span>
              」吗？此操作会更新本地配置文件且无法撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirm(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function PluginCard({
  plugin,
  busy,
  onToggleEnabled,
  onTogglePin,
  onOpen,
  onDelete,
}: {
  plugin: PluginManifest;
  busy: boolean;
  onToggleEnabled: (checked: boolean) => void;
  onTogglePin: (pinned: boolean) => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const canOpenPage =
    plugin.enabled && plugin.surfaces.includes("sidebar-page");

  return (
    <div
      className={cn(
        "flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-card/80 p-4 transition-all hover:border-border",
        !plugin.enabled && "opacity-70"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <PluginIconBadge icon={plugin.icon} size="md" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!canOpenPage}
                onClick={() => {
                  if (canOpenPage) onOpen();
                }}
                className={cn(
                  "truncate text-sm font-semibold text-foreground text-left",
                  canOpenPage && "hover:text-brand cursor-pointer"
                )}
              >
                {plugin.name}
              </button>
              <Badge
                variant="secondary"
                className="h-4 px-1.5 text-[10px] font-medium"
              >
                {plugin.builtin ? "内置" : "本地"}
              </Badge>
              <span className="font-mono text-[10px] text-muted-foreground">
                v{plugin.version}
              </span>
            </div>
            {plugin.subtitle && (
              <p className="font-mono text-[11px] text-muted-foreground/85">
                {plugin.subtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Switch
            size="sm"
            checked={plugin.enabled}
            disabled={busy}
            aria-label={`启用插件 ${plugin.name}`}
            onCheckedChange={onToggleEnabled}
          />

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={`${plugin.name} 更多操作`}
                >
                  <MoreVertical className="size-3.5" />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-44">
              {canOpenPage && (
                <DropdownMenuItem onClick={onOpen}>
                  <ExternalLink className="size-3.5" />
                  <span>打开插件</span>
                </DropdownMenuItem>
              )}
              {plugin.enabled && plugin.supportsSidebarPin && (
                <DropdownMenuItem
                  onClick={() => onTogglePin(!plugin.showInSidebar)}
                >
                  {plugin.showInSidebar ? (
                    <>
                      <PinOff className="size-3.5" />
                      <span>从侧边栏隐藏</span>
                    </>
                  ) : (
                    <>
                      <Pin className="size-3.5" />
                      <span>固定到侧边栏</span>
                    </>
                  )}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => onToggleEnabled(!plugin.enabled)}
              >
                <span>{plugin.enabled ? "禁用插件" : "启用插件"}</span>
              </DropdownMenuItem>
              {!plugin.builtin && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={onDelete}>
                    <Trash2 className="size-3.5" />
                    <span>卸载插件</span>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
        {plugin.description}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {plugin.surfaces.map((surface) => (
            <span
              key={surface}
              className="rounded-md bg-secondary/80 px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {SURFACE_LABELS[surface] ?? surface}
            </span>
          ))}
        </div>

        {canOpenPage && (
          <Button
            variant="ghost"
            size="xs"
            className="h-6 gap-1 px-2 text-[11px] text-brand hover:text-brand"
            onClick={onOpen}
          >
            <span>打开</span>
            <ExternalLink className="size-3" />
          </Button>
        )}
      </div>
    </div>
  );
}
