"use client";

import { version } from "../../../package.json";
import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  Moon,
  MoreVertical,
  PanelLeftClose,
  Plus,
  Settings,
  SlidersHorizontal,
  Sun,
  Trash2,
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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  getSidebarPinCandidates,
  getSidebarPinnedPlugins,
  type PluginManifest,
} from "@/lib/extensions-api";
import {
  partitionSidebarProjects,
  type SidebarProjectGroup,
} from "@/lib/projects-api";
import { cn } from "@/lib/utils";
import type {
  BackendHealth,
  ProjectMetadata,
  SessionRecord,
} from "@/lib/types";
import {
  ExtensionsGridPlusIcon,
  PluginIconBadge,
} from "./extensions/extensions-hub-page";
import {
  ProjectSettingsDialog,
  type ProjectSettingsSavePayload,
} from "./project-settings-dialog";

export type MainAreaView =
  | { kind: "chat" }
  | { kind: "extensions" }
  | { kind: "plugin"; pluginId: string };

interface SessionSidebarProps {
  sessions: SessionRecord[];
  projects: ProjectMetadata[];
  activeSessionId: string | null;
  mainView: MainAreaView;
  plugins: PluginManifest[];
  extensionsCollapsed: boolean;
  theme: "dark" | "light";
  health: BackendHealth | null;
  onSelectSession: (id: string) => void;
  onNewTempSession: () => void;
  onNewProject: () => void;
  onNewProjectChat: (directory: string) => void;
  onSaveProjectSettings: (
    workspaceDir: string,
    payload: ProjectSettingsSavePayload
  ) => Promise<void>;
  onToggleArchiveProject: (
    workspaceDir: string,
    archived: boolean
  ) => Promise<void>;
  onRemoveProject: (workspaceDir: string) => Promise<void>;
  mutatingProjectKeys?: ReadonlySet<string>;
  pickingProject?: boolean;
  projectError?: string | null;
  onDeleteSession: (id: string) => void;
  onToggleTheme: () => void;
  onCollapse: () => void;
  onOpenExtensions: () => void;
  onOpenPlugin: (pluginId: string) => void;
  onToggleExtensionsCollapsed: () => void;
  onTogglePluginSidebarPin: (pluginId: string, showInSidebar: boolean) => void;
  onOpenSettings: () => void;
}

export function SessionSidebar({
  sessions,
  projects,
  activeSessionId,
  mainView,
  plugins,
  extensionsCollapsed,
  theme,
  health,
  onSelectSession,
  onNewTempSession,
  onNewProject,
  onNewProjectChat,
  onSaveProjectSettings,
  onToggleArchiveProject,
  onRemoveProject,
  mutatingProjectKeys,
  pickingProject = false,
  projectError,
  onDeleteSession,
  onToggleTheme,
  onCollapse,
  onOpenExtensions,
  onOpenPlugin,
  onToggleExtensionsCollapsed,
  onTogglePluginSidebarPin,
  onOpenSettings,
}: SessionSidebarProps) {
  const [deleteTarget, setDeleteTarget] = useState<SessionRecord | null>(null);
  const [extMenuOpen, setExtMenuOpen] = useState(false);
  const [openProjectMenuKey, setOpenProjectMenuKey] = useState<string | null>(
    null
  );
  const [settingsTargetKey, setSettingsTargetKey] = useState<string | null>(
    null
  );
  const [removeTarget, setRemoveTarget] = useState<SidebarProjectGroup | null>(
    null
  );
  const [removingProject, setRemovingProject] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  const {
    activeGroups,
    archivedGroups,
    activeProjectCount,
    archivedProjectCount,
  } = useMemo(
    () => partitionSidebarProjects(sessions, projects),
    [sessions, projects]
  );

  const allProjectGroups = useMemo(
    () => [...activeGroups, ...archivedGroups],
    [activeGroups, archivedGroups]
  );

  const settingsTarget = useMemo(
    () =>
      settingsTargetKey
        ? allProjectGroups.find((g) => g.key === settingsTargetKey) ?? null
        : null,
    [allProjectGroups, settingsTargetKey]
  );

  const pinCandidates = useMemo(
    () => getSidebarPinCandidates(plugins),
    [plugins]
  );
  const pinnedPlugins = useMemo(
    () => getSidebarPinnedPlugins(plugins),
    [plugins]
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const backendOnline = health?.status === "ok";
  const backendReady = backendOnline && Boolean(health.hasConfiguredAuth);
  const backendStatusLabel = backendOnline
    ? health.hasConfiguredAuth
      ? "Backend Ready"
      : "No Provider"
    : "Backend Offline";
  const activeKernelSessions =
    backendOnline && health.runtime?.status === "ok"
      ? health.runtime.active_sessions ?? 0
      : 0;

  const renderProjectGroup = (
    group: SidebarProjectGroup,
    siblingGroups: SidebarProjectGroup[]
  ) => {
    const key = group.key;
    const isRealProject = Boolean(key);
    const isMenuOpen = isRealProject && openProjectMenuKey === key;
    const isMutating = isRealProject && Boolean(mutatingProjectKeys?.has(key));
    const hasDuplicateName =
      isRealProject &&
      siblingGroups.some((other) => other.key !== key && other.name === group.name);
    const parentDir = isRealProject
      ? group.workspaceDir.split(/[\\/]/).slice(0, -1).join("/")
      : "";

    return (
      <div
        key={key || "__temporary__"}
        className="space-y-0.5"
        data-testid={isRealProject ? "sidebar-project-group" : "sidebar-temp-group"}
      >
        <div
          className={cn(
            "group/proj-header flex items-center gap-0.5 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors",
            isRealProject && "hover:bg-sidebar-accent/45",
            group.archived && "opacity-80"
          )}
        >
          <button
            type="button"
            title={
              isRealProject
                ? group.displayName
                  ? `${group.name} (${group.workspaceDir})`
                  : group.workspaceDir
                : "临时会话"
            }
            aria-expanded={!collapsed.has(key)}
            onClick={() => toggle(key)}
            className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1.5 text-left hover:bg-sidebar-accent/70 hover:text-foreground cursor-pointer"
          >
            <ChevronRight
              className={cn(
                "size-3 shrink-0 transition-transform",
                !collapsed.has(key) && "rotate-90"
              )}
            />
            {isRealProject &&
              (group.archived ? (
                <Archive className="size-3.5 shrink-0 text-muted-foreground/75" />
              ) : (
                <FolderOpen className="size-3.5 shrink-0" />
              ))}
            <span className="truncate">{group.name}</span>
            {hasDuplicateName && parentDir && (
              <span className="max-w-16 truncate text-[10px] text-muted-foreground/70" dir="rtl">
                {parentDir}
              </span>
            )}
          </button>

          {isRealProject && (
            <div
              className={cn(
                "flex shrink-0 items-center gap-0.5 transition-opacity",
                isMenuOpen
                  ? "opacity-100"
                  : "opacity-55 group-hover/proj-header:opacity-100 focus-within:opacity-100"
              )}
            >
              {!group.archived && (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={pickingProject || isMutating}
                  title="在此项目中新建对话"
                  aria-label={`在 ${group.name} 中新建对话`}
                  className="size-6 opacity-0 group-hover/proj-header:opacity-100 focus:opacity-100 text-muted-foreground hover:text-foreground"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (collapsed.has(key)) toggle(key);
                    onNewProjectChat(group.workspaceDir);
                  }}
                >
                  <Plus className="size-3.5" />
                </Button>
              )}

              <DropdownMenu
                open={isMenuOpen}
                onOpenChange={(open) => setOpenProjectMenuKey(open ? key : null)}
              >
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`项目 ${group.name} 操作菜单`}
                      data-testid="project-menu-trigger"
                      className={cn(
                        "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground cursor-pointer transition-colors disabled:opacity-40",
                        isMenuOpen && "bg-sidebar-accent text-foreground"
                      )}
                    >
                      <MoreVertical className="size-3.5" />
                    </button>
                  }
                />
                <DropdownMenuContent
                  align="start"
                  side="right"
                  sideOffset={8}
                  className="w-52 p-1.5"
                  data-testid="project-menu-card"
                >
                  <div className="px-2 py-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {group.name}
                      </span>
                      {group.archived && (
                        <Badge
                          variant="secondary"
                          className="h-4 shrink-0 px-1 text-[10px]"
                        >
                          已归档
                        </Badge>
                      )}
                    </div>
                    <p
                      className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80"
                      title={group.workspaceDir}
                    >
                      {group.workspaceDir}
                    </p>
                  </div>

                  <DropdownMenuSeparator />

                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={pickingProject || isMutating}
                      onClick={() => {
                        setOpenProjectMenuKey(null);
                        if (collapsed.has(key)) toggle(key);
                        onNewProjectChat(group.workspaceDir);
                      }}
                      className="cursor-pointer gap-2 px-2 py-1.5 text-xs"
                      data-testid="project-menu-chat"
                    >
                      <MessageSquarePlus className="size-3.5 text-brand" />
                      <span>聊天</span>
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        新建对话
                      </span>
                    </DropdownMenuItem>

                    <DropdownMenuItem
                      disabled={isMutating}
                      onClick={() => {
                        setOpenProjectMenuKey(null);
                        setSettingsTargetKey(key);
                      }}
                      className="cursor-pointer gap-2 px-2 py-1.5 text-xs"
                      data-testid="project-menu-settings"
                    >
                      <SlidersHorizontal className="size-3.5 text-muted-foreground" />
                      <span>项目设置</span>
                    </DropdownMenuItem>

                    <DropdownMenuItem
                      disabled={isMutating}
                      onClick={() => {
                        setOpenProjectMenuKey(null);
                        void onToggleArchiveProject(
                          group.workspaceDir,
                          !group.archived
                        );
                      }}
                      className="cursor-pointer gap-2 px-2 py-1.5 text-xs"
                      data-testid="project-menu-archive"
                    >
                      {group.archived ? (
                        <>
                          <ArchiveRestore className="size-3.5 text-muted-foreground" />
                          <span>取消归档</span>
                        </>
                      ) : (
                        <>
                          <Archive className="size-3.5 text-muted-foreground" />
                          <span>归档</span>
                        </>
                      )}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>

                  <DropdownMenuSeparator />

                  <DropdownMenuItem
                    variant="destructive"
                    disabled={isMutating}
                    onClick={() => {
                      setOpenProjectMenuKey(null);
                      setRemoveError(null);
                      setRemoveTarget(group);
                    }}
                    className="cursor-pointer gap-2 px-2 py-1.5 text-xs"
                    data-testid="project-menu-remove"
                  >
                    <Trash2 className="size-3.5" />
                    <span>移除项目</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>

        {!collapsed.has(key) &&
          (group.items.length === 0 ? (
            <div className="ml-6 px-2.5 py-1 text-[11px] text-muted-foreground/65">
              暂无对话
            </div>
          ) : (
            group.items.map((session) => {
              const active =
                mainView.kind === "chat" && session.id === activeSessionId;
              return (
                <div
                  key={session.id}
                  className={cn(
                    "group relative flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs cursor-pointer transition-colors",
                    key && "ml-6",
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                      : "text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-foreground"
                  )}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 pr-1 text-left cursor-pointer"
                    title={session.title}
                    aria-current={active ? "page" : undefined}
                    onClick={() => onSelectSession(session.id)}
                  >
                    {session.localDraft && (
                      <span className="shrink-0 text-[10px] text-brand">
                        草稿
                      </span>
                    )}
                    <span className="truncate">{session.title}</span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {session.deletion === "pending" ? (
                      <span role="status" className="text-muted-foreground">
                        删除中…
                      </span>
                    ) : session.deletion === "failed" ? (
                      <span role="alert" className="text-destructive">
                        删除失败
                      </span>
                    ) : (
                      <span className="text-[10px] text-muted-foreground/70 group-hover:hidden">
                        {session.updatedAt}
                      </span>
                    )}
                    {session.deletion !== "pending" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (session.deletion === "failed") {
                            onDeleteSession(session.id);
                          } else {
                            setDeleteTarget(session);
                          }
                        }}
                        className={
                          session.deletion === "failed"
                            ? "underline underline-offset-2"
                            : "hidden group-hover:inline-flex items-center justify-center rounded p-0.5 text-muted-foreground hover:text-destructive cursor-pointer"
                        }
                        aria-label={
                          session.deletion === "failed"
                            ? "重试删除会话"
                            : "删除会话"
                        }
                      >
                        {session.deletion === "failed" ? (
                          "重试"
                        ) : (
                          <Trash2 className="size-3" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          ))}
      </div>
    );
  };

  return (
    <aside className="flex h-full w-[256px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground select-none">
      {/* Top window / brand bar */}
      <div className="flex h-11 items-center justify-between px-3 border-b border-sidebar-border/80">
        <div className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/dataloom-icon.png"
            alt="DataLoom"
            className="size-6 rounded-md object-cover ring-1 ring-border/60 shadow-xs"
          />
          <span className="font-semibold text-sm tracking-tight">DataLoom</span>
          <Badge
            variant="secondary"
            className="h-4 px-1.5 text-[10px] font-mono bg-sidebar-accent text-muted-foreground"
          >
            v{version}
          </Badge>
        </div>

        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  onClick={onToggleTheme}
                  aria-label="切换白天/夜间主题"
                >
                  {theme === "dark" ? (
                    <Sun className="size-3.5" />
                  ) : (
                    <Moon className="size-3.5" />
                  )}
                </Button>
              }
            />
            <TooltipContent side="bottom">
              {theme === "dark" ? "切换到白天模式" : "切换到夜间模式"}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  onClick={onCollapse}
                  aria-label="收起侧边栏"
                >
                  <PanelLeftClose className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent side="bottom">收起会话栏</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Primary actions matching Antigravity top menu */}
      <div className="p-2.5 space-y-1">
        <button
          type="button"
          disabled={pickingProject}
          onClick={onNewTempSession}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium bg-sidebar-accent/85 hover:bg-sidebar-accent text-sidebar-accent-foreground transition-colors cursor-pointer"
        >
          <Plus className="size-4 text-brand" />
          <span>新建对话</span>
        </button>

        {/* Extensions Section (replaces old Token & Metrics button) */}
        <div
          className="pt-0.5 space-y-0.5"
          data-testid="sidebar-extensions-section"
        >
          <div
            className={cn(
              "group/ext-header flex items-center justify-between rounded-lg transition-colors",
              mainView.kind === "extensions"
                ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                : "text-sidebar-foreground/85 hover:bg-sidebar-accent/60 hover:text-foreground"
            )}
          >
            <button
              type="button"
              onClick={onOpenExtensions}
              aria-current={mainView.kind === "extensions" ? "page" : undefined}
              className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left text-xs cursor-pointer"
            >
              <ExtensionsGridPlusIcon className="size-3.5 shrink-0" />
              <span className="truncate">扩展插件</span>
            </button>

            <div
              className={cn(
                "flex shrink-0 items-center gap-0.5 pr-1 transition-opacity",
                extMenuOpen
                  ? "opacity-100"
                  : "opacity-45 group-hover/ext-header:opacity-100 focus-within:opacity-100"
              )}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleExtensionsCollapsed();
                      }}
                      aria-label={
                        extensionsCollapsed
                          ? "展开已固定插件列表"
                          : "收起已固定插件列表"
                      }
                      aria-expanded={!extensionsCollapsed}
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground cursor-pointer"
                    >
                      {extensionsCollapsed ? (
                        <ChevronsUpDown className="size-3.5" />
                      ) : (
                        <ChevronsDownUp className="size-3.5" />
                      )}
                    </button>
                  }
                />
                <TooltipContent side="right">
                  {extensionsCollapsed ? "展开插件快捷入口" : "收起插件快捷入口"}
                </TooltipContent>
              </Tooltip>

              <DropdownMenu open={extMenuOpen} onOpenChange={setExtMenuOpen}>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      onClick={(e) => e.stopPropagation()}
                      aria-label="配置侧边栏显示的插件"
                      data-testid="sidebar-extensions-menu-trigger"
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground cursor-pointer"
                    >
                      <MoreVertical className="size-3.5" />
                    </button>
                  }
                />
                <DropdownMenuContent
                  align="start"
                  side="right"
                  sideOffset={8}
                  className="w-48"
                >
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                      在侧边栏中显示
                    </DropdownMenuLabel>
                    {pinCandidates.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-muted-foreground/80">
                        暂无可固定的已启用插件
                      </div>
                    ) : (
                      pinCandidates.map((plugin) => (
                        <DropdownMenuCheckboxItem
                          key={plugin.id}
                          checked={plugin.showInSidebar}
                          onCheckedChange={(checked) =>
                            onTogglePluginSidebarPin(plugin.id, Boolean(checked))
                          }
                          className="cursor-pointer py-1.5 text-xs"
                        >
                          <PluginIconBadge icon={plugin.icon} size="sm" />
                          <span className="truncate">{plugin.name}</span>
                        </DropdownMenuCheckboxItem>
                      ))
                    )}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {!extensionsCollapsed && pinnedPlugins.length > 0 && (
            <div
              className="space-y-0.5 pl-2"
              data-testid="sidebar-pinned-plugins"
            >
              {pinnedPlugins.map((plugin) => {
                const isPluginActive =
                  mainView.kind === "plugin" && mainView.pluginId === plugin.id;
                return (
                  <button
                    key={plugin.id}
                    type="button"
                    onClick={() => onOpenPlugin(plugin.id)}
                    aria-current={isPluginActive ? "page" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                      isPluginActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                        : "text-sidebar-foreground/80 hover:bg-sidebar-accent/55 hover:text-foreground"
                    )}
                  >
                    <PluginIconBadge icon={plugin.icon} size="sm" />
                    <span className="truncate">{plugin.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Separator className="bg-sidebar-border/80" />

      {/* Grouped workspace / session list */}
      <div className="flex items-center justify-between px-3.5 pt-3 pb-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            项目管理
          </span>
          <span className="text-[10px] font-mono text-muted-foreground/70">
            {activeProjectCount}
          </span>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-6 text-muted-foreground hover:text-foreground"
                onClick={onNewProject}
                disabled={pickingProject}
                aria-label="新建项目"
              >
                <FolderPlus
                  className={cn("size-3.5", pickingProject && "animate-pulse")}
                />
              </Button>
            }
          />
          <TooltipContent side="top">新建项目或打开目录</TooltipContent>
        </Tooltip>
      </div>

      {projectError && (
        <p
          role="alert"
          className="mx-3 mb-2 break-words rounded-lg bg-destructive/10 p-2 text-xs text-destructive"
        >
          {projectError}
        </p>
      )}
      <ScrollArea className="flex-1 px-2">
        <div className="space-y-3 pb-4">
          {activeGroups.length === 0 && archivedGroups.length === 0 ? (
            <div className="px-2.5 py-6 text-center text-[11px] leading-relaxed text-muted-foreground/75">
              点击「新建项目」选择本地目录，或点击「新建对话」开始聊天。
            </div>
          ) : (
            <>
              {activeGroups.length === 0 ? (
                <div className="px-2.5 py-4 text-center text-[11px] leading-relaxed text-muted-foreground/75">
                  暂无活跃项目，可点击上方「新建项目」或展开下方已归档项目。
                </div>
              ) : (
                activeGroups.map((group) =>
                  renderProjectGroup(group, activeGroups)
                )
              )}

              {archivedProjectCount > 0 && (
                <div
                  className="pt-2 border-t border-sidebar-border/60 space-y-1.5"
                  data-testid="sidebar-archived-section"
                >
                  <button
                    type="button"
                    aria-expanded={archivedExpanded}
                    onClick={() => setArchivedExpanded((v) => !v)}
                    data-testid="sidebar-archived-toggle"
                    className="flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChevronRight
                        className={cn(
                          "size-3 shrink-0 transition-transform",
                          archivedExpanded && "rotate-90"
                        )}
                      />
                      <Archive className="size-3 shrink-0" />
                      <span>已归档项目</span>
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground/75">
                      {archivedProjectCount}
                    </span>
                  </button>

                  {archivedExpanded && (
                    <div className="space-y-2">
                      {archivedGroups.map((group) =>
                        renderProjectGroup(group, archivedGroups)
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      {/* Footer status & Settings gear button */}
      <div className="border-t border-sidebar-border/80 px-2.5 py-2 text-[11px] space-y-1.5">
        <div className="px-1 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      className={cn(
                        "inline-block size-2 shrink-0 rounded-full",
                        backendOnline
                          ? health.hasConfiguredAuth
                            ? "bg-emerald-500"
                            : "bg-amber-500"
                          : "bg-muted-foreground/50"
                      )}
                      role="status"
                      aria-label={backendStatusLabel}
                    />
                  }
                />
                <TooltipContent side="top">{backendStatusLabel}</TooltipContent>
              </Tooltip>
              {!backendReady && (
                <span className="text-muted-foreground truncate">
                  {backendStatusLabel}
                </span>
              )}
            </div>
            <span
              className={cn(
                "font-mono text-[10px] text-muted-foreground/80 truncate",
                backendReady ? "max-w-[180px]" : "max-w-[115px]"
              )}
            >
              {backendOnline ? health.model ?? "unconfigured" : "offline"}
            </span>
          </div>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground/75">
            <span>Python Kernel</span>
            {backendOnline ? (
              activeKernelSessions > 0 ? (
                <span className="font-mono">
                  {`active (${activeKernelSessions})`}
                </span>
              ) : null
            ) : (
              <span className="font-mono">offline</span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground transition-colors cursor-pointer"
          aria-label="Open Settings"
        >
          <span className="flex items-center gap-2">
            <Settings className="size-3.5 shrink-0" />
            <span>Settings</span>
          </span>
          {backendOnline && !health.hasConfiguredAuth && (
            <span
              className="size-2 rounded-full bg-brand"
              title="Configure a provider"
            />
          )}
        </button>
      </div>

      {/* Delete session confirmation dialog */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认删除项目会话</DialogTitle>
            <DialogDescription>
              确定要删除会话「
              <span className="font-medium text-foreground">
                {deleteTarget?.title}
              </span>
              」
              {deleteTarget?.workspaceName &&
              deleteTarget.workspaceName !== "临时会话"
                ? `（工作区：${deleteTarget.workspaceName}）`
                : ""}
              吗？此操作无法撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleteTarget) return;
                const targetId = deleteTarget.id;
                setDeleteTarget(null);
                onDeleteSession(targetId);
              }}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Project Settings dialog */}
      <ProjectSettingsDialog
        project={settingsTarget}
        open={settingsTarget !== null}
        onOpenChange={(open) => {
          if (!open) setSettingsTargetKey(null);
        }}
        onSave={onSaveProjectSettings}
      />

      {/* Remove Project confirmation dialog */}
      <Dialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !removingProject) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          data-testid="remove-project-dialog"
        >
          <DialogHeader>
            <DialogTitle>确认移除项目</DialogTitle>
            <DialogDescription>
              确定要从 DataLoom 中移除项目「
              <span className="font-medium text-foreground">
                {removeTarget?.name}
              </span>
              」吗？
            </DialogDescription>
          </DialogHeader>

          {removeTarget && (
            <div className="space-y-2.5 text-xs">
              <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 space-y-1">
                <p className="font-mono text-[11px] break-all text-foreground/90">
                  {removeTarget.workspaceDir}
                </p>
                <p className="text-muted-foreground">
                  将一并移除该项目在 DataLoom 中的{" "}
                  <span className="font-medium text-foreground">
                    {removeTarget.items.length}
                  </span>{" "}
                  条会话记录与项目配置。
                </p>
              </div>
              <p className="text-muted-foreground leading-relaxed">
                安全提示：此操作仅移除 DataLoom 的工作区条目与会话元数据，
                <span className="font-medium text-foreground">
                  不会删除本地磁盘上的任何项目文件
                </span>
                。
              </p>
              {removeError && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
                >
                  {removeError}
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              disabled={removingProject}
              onClick={() => {
                setRemoveTarget(null);
                setRemoveError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={removingProject}
              data-testid="confirm-remove-project-btn"
              onClick={async () => {
                if (!removeTarget || removingProject) return;
                const dir = removeTarget.workspaceDir;
                setRemovingProject(true);
                setRemoveError(null);
                try {
                  await onRemoveProject(dir);
                  setRemoveTarget(null);
                } catch (err) {
                  setRemoveError(
                    err instanceof Error
                      ? err.message
                      : "移除项目失败，请重试。"
                  );
                } finally {
                  setRemovingProject(false);
                }
              }}
            >
              {removingProject ? "移除中…" : "确认移除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
