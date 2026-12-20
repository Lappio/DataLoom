"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { ArrowLeft, Gauge, Layers, Network, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  createBackendSession,
  capabilities,
  listSavedSessions,
  deleteBackendSession,
  fetchBackendHealth,
  fetchProvidersState,
  fetchSessionState,
  fetchSessionTextFile,
  pickLocalDirectory,
  saveProviderConfig,
  streamSessionChat,
  uploadSessionFile,
  type SwarmSseEvent,
  type UploadConflictPolicy,
} from "@/lib/api";
import {
  buildSendMessagePayload,
  createPendingAttachments,
  EMPTY_FILE_ERROR_MESSAGE,
  hasBlockingPendingAttachments,
  isEmptyFileAttachment,
  reconcilePendingAttachmentsAfterUpload,
  resolvePostSendDraft,
  uploadPendingAttachmentsForSend,
  uploadSinglePendingAttachment,
  type PendingAttachment,
} from "@/lib/pending-uploads";
import {
  applyDraftSessionTransition,
  planDraftSwitch,
} from "@/lib/draft-sessions";
import {
  attachAssistantForRetry,
  clearMessageRetryState,
  formatChatSendError,
  markMessageRetrying,
  markPreStreamSendFailed,
  markRetryFailedBeforeStream,
  prepareRetryAttachments,
  toRetryAttachmentRecords,
} from "@/lib/failed-send";
import { finalizeAssistantMessageOnStreamError } from "@/lib/stream-recovery";
import {
  applyCoordinatorTurnToMessages,
  deriveSwarmSummary,
} from "@/lib/swarm-reducer";
import { useSwarm } from "@/lib/use-swarm";
import type {
  ArtifactRecord,
  BackendHealth,
  ChatMessage,
  GeneratedFileKind,
  GeneratedFileRecord,
  Profile,
  ProjectMetadata,
  ProvidersStateResponse,
  RetryMessagePayload,
  SessionRecord,
  SwarmSummary,
} from "@/lib/types";
import {
  applyProjectDisplayNamesToSessions,
  fetchProjects,
  pickFallbackSessionAfterProjectAction,
  removeProject,
  updateProject,
} from "@/lib/projects-api";
import {
  DEFAULT_EXTENSIONS_STATE,
  fetchExtensionsState,
  isPluginEnabled,
  parseContextSlashCommand,
  readCachedSidebarExtensionsCollapsed,
  updateExtensionPlugin,
  updateExtensionsPreferences,
  writeCachedSidebarExtensionsCollapsed,
  type ExtensionsStateResponse,
} from "@/lib/extensions-api";
import { workspaceKey } from "@/lib/workbench";
import {
  resolveContextInsightSessionOpen,
  type ContextInsightOpenResult,
  type ContextInsightSessionCard,
} from "@/lib/context-api";
import { cn } from "@/lib/utils";
import { ChatPane } from "./chat-pane";
import {
  ContextInsightsPage,
  ContextQuickModal,
  ContextSessionPanel,
} from "./context";
import {
  ExtensionsHubPage,
  PluginIconBadge,
} from "./extensions/extensions-hub-page";
import { InspectorPane, type InspectorTab } from "./inspector-pane";
import { type ProjectSettingsSavePayload } from "./project-settings-dialog";
import { SessionSidebar, type MainAreaView } from "./session-sidebar";
import { SettingsDialog } from "./settings-dialog";
import { SwarmPane, type SwarmSubView } from "./swarm/swarm-pane";

type RightPaneMode = "swarm" | "inspector" | "context";

function basenameFromPath(dirPath: string): string {
  const cleaned = dirPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned || "临时会话";
}

function nowTimeStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizeRelativePath(rawPath: string, workspaceDir?: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (workspaceDir) {
    const normWs = workspaceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (normWs && cleaned.startsWith(`${normWs}/`)) {
      cleaned = cleaned.slice(normWs.length + 1);
    }
  }
  cleaned = cleaned.replace(/^\.\/+/, "").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  return cleaned;
}

function fileNameFromPath(filePath: string): string {
  const parts = filePath.split("/");
  return parts[parts.length - 1] || filePath;
}

function inferGeneratedFileKind(
  filePath: string,
  explicitKind?: ArtifactRecord["kind"] | string
): GeneratedFileKind {
  if (explicitKind === "report") return "report";
  if (explicitKind === "figure") return "figure";
  if (explicitKind === "data") return "data";

  const lower = filePath.toLowerCase();
  if (/\.(md|markdown)$/.test(lower)) return "report";
  if (/\.(png|jpe?g|gif|svg|webp)$/.test(lower)) return "figure";
  if (/\.(csv|tsv|xlsx|xls|parquet|json|jsonl|pkl|joblib)$/.test(lower)) return "data";
  if (/\.(py|ts|tsx|js|jsx|sh|sql|r|ipynb|ya?ml|toml|html)$/.test(lower)) return "code";
  return "file";
}

function artifactToGeneratedFile(art: ArtifactRecord): GeneratedFileRecord {
  const normalizedPath = normalizeRelativePath(art.path);
  const name = fileNameFromPath(normalizedPath);
  return {
    path: normalizedPath,
    name,
    kind: inferGeneratedFileKind(normalizedPath, art.kind),
    title: art.title || name,
    description: art.description || undefined,
    sizeBytes: art.size_bytes,
    createdAt: art.created_at,
    previewUrl: art.previewUrl,
  };
}

function mergeGeneratedFiles(
  existing: GeneratedFileRecord[],
  incoming: GeneratedFileRecord[]
): GeneratedFileRecord[] {
  if (incoming.length === 0) return existing;
  const byPath = new Map<string, GeneratedFileRecord>();
  const order: string[] = [];

  for (const item of existing) {
    const key = normalizeRelativePath(item.path);
    if (!key) continue;
    byPath.set(key, { ...item, path: key, name: item.name || fileNameFromPath(key) });
    order.push(key);
  }

  for (const item of incoming) {
    const key = normalizeRelativePath(item.path);
    if (!key) continue;
    const prev = byPath.get(key);
    if (!prev) {
      byPath.set(key, { ...item, path: key, name: item.name || fileNameFromPath(key) });
      order.push(key);
    } else {
      byPath.set(key, {
        ...prev,
        ...item,
        path: key,
        name: item.name || prev.name || fileNameFromPath(key),
        kind: item.kind !== "file" ? item.kind : prev.kind,
        title: item.title || prev.title,
        description: item.description || prev.description,
        sizeBytes: item.sizeBytes ?? prev.sizeBytes,
        createdAt: item.createdAt || prev.createdAt,
        previewUrl: item.previewUrl || prev.previewUrl,
      });
    }
  }

  return order.map((key) => byPath.get(key)!);
}

function isSafeAgentFilePath(relPath: string): boolean {
  if (!relPath || relPath.includes("..")) return false;
  if (relPath.startsWith(".pilab/") || relPath === "plan.json" || relPath === "plan.md") {
    return false;
  }
  return true;
}

function extractGeneratedFilesFromToolCall(
  toolName: string,
  args: Record<string, unknown> | undefined,
  details: unknown,
  workspaceDir?: string
): GeneratedFileRecord[] {
  const results: GeneratedFileRecord[] = [];
  const pushPath = (
    rawPath: unknown,
    meta?: { title?: string; description?: string; kind?: string; sizeBytes?: number; createdAt?: string; previewUrl?: string }
  ) => {
    if (typeof rawPath !== "string" || !rawPath.trim()) return;
    const normalized = normalizeRelativePath(rawPath, workspaceDir);
    if (!isSafeAgentFilePath(normalized)) return;
    const name = fileNameFromPath(normalized);
    results.push({
      path: normalized,
      name,
      kind: inferGeneratedFileKind(normalized, meta?.kind),
      title: meta?.title || name,
      description: meta?.description,
      sizeBytes: meta?.sizeBytes,
      createdAt: meta?.createdAt,
      previewUrl: meta?.previewUrl,
    });
  };

  if (toolName === "write") {
    pushPath(args?.path ?? args?.file_path ?? args?.filePath);
  } else if (toolName === "register_artifact") {
    const detailsObj =
      details && typeof details === "object"
        ? (details as Record<string, unknown>)
        : undefined;
    const artifactDetail =
      detailsObj?.artifact && typeof detailsObj.artifact === "object"
        ? (detailsObj.artifact as Partial<ArtifactRecord>)
        : undefined;
    pushPath(artifactDetail?.path ?? args?.path, {
      title:
        typeof artifactDetail?.title === "string"
          ? artifactDetail.title
          : typeof args?.title === "string"
            ? args.title
            : undefined,
      description:
        typeof artifactDetail?.description === "string"
          ? artifactDetail.description
          : typeof args?.description === "string"
            ? args.description
            : undefined,
      kind:
        typeof artifactDetail?.kind === "string"
          ? artifactDetail.kind
          : typeof args?.kind === "string"
            ? args.kind
            : undefined,
      sizeBytes:
        typeof artifactDetail?.size_bytes === "number"
          ? artifactDetail.size_bytes
          : undefined,
      createdAt:
        typeof artifactDetail?.created_at === "string"
          ? artifactDetail.created_at
          : undefined,
      previewUrl:
        typeof artifactDetail?.previewUrl === "string"
          ? artifactDetail.previewUrl
          : undefined,
    });
  } else if (toolName === "execute_python" && details && typeof details === "object") {
    const detailsObj = details as Record<string, unknown>;
    const candidateLists = [
      detailsObj.artifacts,
      detailsObj.files,
      detailsObj.generated_files,
      detailsObj.saved_files,
    ];
    for (const list of candidateLists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item === "string") {
          pushPath(item);
        } else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          pushPath(rec.path, {
            title: typeof rec.title === "string" ? rec.title : undefined,
            description: typeof rec.description === "string" ? rec.description : undefined,
            kind: typeof rec.kind === "string" ? rec.kind : undefined,
            sizeBytes:
              typeof rec.size_bytes === "number"
                ? rec.size_bytes
                : typeof rec.sizeBytes === "number"
                  ? rec.sizeBytes
                  : undefined,
          });
        }
      }
    }
  }

  return mergeGeneratedFiles([], results);
}

function hydrateRestoredMessagesWithFiles(
  messages: ChatMessage[],
  sessionFiles: GeneratedFileRecord[],
  workspaceDir?: string
): ChatMessage[] {
  if (messages.length === 0) return messages;

  const attachedPaths = new Set<string>();
  const hydrated = messages.map((msg) => {
    if (msg.role !== "assistant") return msg;
    let msgFiles = msg.generatedFiles ? [...msg.generatedFiles] : [];
    for (const tc of msg.toolCalls ?? []) {
      if (tc.state === "output-error") continue;
      const fromTool = extractGeneratedFilesFromToolCall(
        tc.name,
        tc.args,
        tc.details,
        workspaceDir
      );
      if (fromTool.length > 0) {
        msgFiles = mergeGeneratedFiles(msgFiles, fromTool);
      }
    }
    for (const f of msgFiles) attachedPaths.add(f.path);
    return msgFiles.length > 0 ? { ...msg, generatedFiles: msgFiles } : msg;
  });

  if (sessionFiles.length === 0) return hydrated;

  const unattached = sessionFiles.filter((f) => !attachedPaths.has(f.path));
  if (unattached.length === 0) return hydrated;

  // Map unattached session files to assistant messages that mention them, or fall back to the last assistant message.
  const lastAssistantIdx = [...hydrated]
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.role === "assistant")
    .pop()?.idx;

  if (lastAssistantIdx === undefined) return hydrated;

  const extraByIdx = new Map<number, GeneratedFileRecord[]>();
  for (const file of unattached) {
    let targetIdx = lastAssistantIdx;
    for (let i = hydrated.length - 1; i >= 0; i--) {
      const m = hydrated[i];
      if (
        m.role === "assistant" &&
        m.content &&
        (m.content.includes(file.path) || m.content.includes(file.name))
      ) {
        targetIdx = i;
        break;
      }
    }
    const existingList = extraByIdx.get(targetIdx) ?? [];
    existingList.push(file);
    extraByIdx.set(targetIdx, existingList);
  }

  return hydrated.map((msg, idx) => {
    const extras = extraByIdx.get(idx);
    if (!extras || extras.length === 0) return msg;
    return {
      ...msg,
      generatedFiles: mergeGeneratedFiles(msg.generatedFiles ?? [], extras),
    };
  });
}

function createEmptySessionPlaceholder(mode: Profile): SessionRecord {
  return {
    id: "",
    title: "新数据科学对话",
    workspaceDir: "未绑定目录（发送消息后自动创建临时工作区）",
    workspaceName: "临时会话",
    mode,
    updatedAt: "",
    messages: [],
    plan: null,
    artifacts: [],
    experiments: [],
    metrics: null,
    reportMarkdown: null,
    agentFiles: [],
  };
}

export function PiLabWorkspace() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [projects, setProjects] = useState<ProjectMetadata[]>([]);
  const [mutatingProjectKeys, setMutatingProjectKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mainView, setMainView] = useState<MainAreaView>({ kind: "chat" });
  const mainViewRef = useRef<MainAreaView>(mainView);
  useEffect(() => {
    mainViewRef.current = mainView;
  }, [mainView]);
  const [extensionsState, setExtensionsState] = useState<ExtensionsStateResponse>(
    DEFAULT_EXTENSIONS_STATE
  );
  const [extensionsLoading, setExtensionsLoading] = useState(false);
  const [contextQuickModalOpen, setContextQuickModalOpen] = useState(false);
  const [contextRefreshNonce, setContextRefreshNonce] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [rightPaneMode, setRightPaneMode] = useState<RightPaneMode>("inspector");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("plan");
  const [swarmSubView, setSwarmSubView] = useState<SwarmSubView>("overview");
  const [selectedSwarmWorker, setSelectedSwarmWorker] = useState<string | null>(
    null
  );
  const [selectedFile, setSelectedFile] = useState<GeneratedFileRecord | null>(null);
  const [pickingProject, setPickingProject] = useState(false);
  const [newChatCounter, setNewChatCounter] = useState(0);
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const [providersState, setProvidersState] =
    useState<ProvidersStateResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1099px)");
    const resize = () => {
      setCompact(media.matches);
      setSidebarCollapsed(media.matches);
    };
    resize();
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  const [draft, setDraft] = useState("");
  const drafts = useRef(new Map<string, { text: string; files: PendingAttachment[] }>());
  const draftRef = useRef("");
  const changeDraft = useCallback((text: string) => {
    draftRef.current = text;
    setDraft(text);
  }, []);
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const pendingFilesRef = useRef<PendingAttachment[]>(pendingFiles);
  const uploadControllersRef = useRef(new Map<string, AbortController>());
  const sendUploadControllerRef = useRef<{
    sessionId: string;
    controller: AbortController;
    fileIds: Set<string>;
  } | null>(null);
  const streams = useRef(new Map<string, AbortController>());
  const coordinatorReasoningStartRef = useRef(new Map<string, number>());
  const creatingSessionRef = useRef(false);
  const pickingProjectRef = useRef(false);
  const sessionsRef = useRef<SessionRecord[]>(sessions);
  const projectsRef = useRef<ProjectMetadata[]>(projects);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const [projectError, setProjectError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? null;
  const inspectorSession = useMemo(
    () => activeSession ?? createEmptySessionPlaceholder("full"),
    [activeSession]
  );

  // Sync dark/light class & cached sidebar extensions collapse state
  useEffect(() => {
    const saved = window.localStorage.getItem("pilab-theme");
    if (saved === "light" || saved === "dark") {
      setTheme(saved);
      document.documentElement.classList.toggle("dark", saved === "dark");
    } else {
      document.documentElement.classList.add("dark");
    }
    const cachedExtCollapsed = readCachedSidebarExtensionsCollapsed();
    if (cachedExtCollapsed) {
      setExtensionsState((prev) => ({
        ...prev,
        preferences: {
          ...prev.preferences,
          sidebarExtensionsCollapsed: true,
        },
      }));
    }
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      document.documentElement.classList.toggle("dark", next === "dark");
      window.localStorage.setItem("pilab-theme", next);
      return next;
    });
  }, []);

  // Poll backend health lightly
  useEffect(() => {
    let mounted = true;
    const poll = async () => {
      const h = await fetchBackendHealth();
      if (mounted) setHealth(h);
    };
    poll();
    const timer = setInterval(poll, 10_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  const online = health?.status === "ok";
  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    void fetchProjects()
      .then((loadedProjects) => {
        if (cancelled) return;
        projectsRef.current = loadedProjects;
        setProjects(loadedProjects);
        setSessions((prev) =>
          applyProjectDisplayNamesToSessions(prev, loadedProjects)
        );
      })
      .catch(() => {
        /* Keep local project state while reconnecting. */
      });
    listSavedSessions().then(records => {
      if (cancelled) return;
      const metaByKey = new Map(
        projectsRef.current.map((p) => [workspaceKey(p.workspaceDir), p] as const)
      );
      setSessions(prev => [
        ...records.filter(item => !prev.some(s => s.id === item.sessionId)).map(item => {
          const isTemp = basenameFromPath(item.workspaceDir) === item.sessionId;
          const customName = isTemp
            ? ""
            : metaByKey.get(workspaceKey(item.workspaceDir))?.displayName?.trim() || "";
          const workspaceName = isTemp
            ? "临时会话"
            : customName || basenameFromPath(item.workspaceDir);
          return {
            id: item.sessionId,
            title: item.title || (isTemp
              ? "新数据科学对话" : `${workspaceName} 分析对话`),
            temporary: isTemp,
            workspaceDir: item.workspaceDir,
            workspaceName,
            mode: item.mode,
            updatedAt: new Date(item.updatedAt).toLocaleTimeString("zh-CN", {
              hour: "2-digit", minute: "2-digit",
            }),
            messages: [], plan: null, artifacts: [], experiments: [], metrics: null,
            reportMarkdown: null, agentFiles: [],
            hasSwarm: Boolean(item.hasSwarm),
          };
        }),
        ...prev,
      ]);
    }).catch(() => { /* Keep local sessions available while reconnecting. */ });
    return () => { cancelled = true; };
  }, [online]);

  const activeWorkspaceDirForExtensions =
    activeSession &&
    !activeSession.localDraft &&
    !activeSession.workspaceDir.startsWith("workspace/")
      ? activeSession.workspaceDir
      : undefined;

  const handleRefreshExtensions = useCallback(async () => {
    setExtensionsLoading(true);
    try {
      const next = await fetchExtensionsState(activeWorkspaceDirForExtensions);
      setExtensionsState(next);
      writeCachedSidebarExtensionsCollapsed(
        next.preferences.sidebarExtensionsCollapsed
      );
    } catch {
      // Keep fallback/cached state while backend reconnects
    } finally {
      setExtensionsLoading(false);
    }
  }, [activeWorkspaceDirForExtensions]);

  useEffect(() => {
    if (!online) return;
    void handleRefreshExtensions();
  }, [online, handleRefreshExtensions]);

  const contextPluginEnabled = useMemo(
    () => isPluginEnabled(extensionsState.plugins, "pilab-context"),
    [extensionsState.plugins]
  );

  const handleExtensionsStateChange = useCallback(
    (next: ExtensionsStateResponse) => {
      setExtensionsState(next);
      writeCachedSidebarExtensionsCollapsed(
        next.preferences.sidebarExtensionsCollapsed
      );
    },
    []
  );

  const handleToggleExtensionsCollapsed = useCallback(() => {
    const nextCollapsed = !extensionsState.preferences.sidebarExtensionsCollapsed;
    writeCachedSidebarExtensionsCollapsed(nextCollapsed);
    setExtensionsState((prev) => ({
      ...prev,
      preferences: {
        ...prev.preferences,
        sidebarExtensionsCollapsed: nextCollapsed,
      },
    }));
    void updateExtensionsPreferences(
      { sidebarExtensionsCollapsed: nextCollapsed },
      activeWorkspaceDirForExtensions
    )
      .then((updated) => {
        setExtensionsState(updated);
        writeCachedSidebarExtensionsCollapsed(
          updated.preferences.sidebarExtensionsCollapsed
        );
      })
      .catch(() => {
        // Optimistic state + localStorage mirror remain active if offline
      });
  }, [
    activeWorkspaceDirForExtensions,
    extensionsState.preferences.sidebarExtensionsCollapsed,
  ]);

  const handleTogglePluginSidebarPin = useCallback(
    (pluginId: string, showInSidebar: boolean) => {
      setExtensionsState((prev) => ({
        ...prev,
        plugins: prev.plugins.map((p) =>
          p.id === pluginId ? { ...p, showInSidebar } : p
        ),
      }));
      void updateExtensionPlugin(
        pluginId,
        { showInSidebar },
        activeWorkspaceDirForExtensions
      )
        .then((updated) => {
          setExtensionsState(updated);
        })
        .catch(() => {
          void handleRefreshExtensions();
        });
    },
    [activeWorkspaceDirForExtensions, handleRefreshExtensions]
  );

  const handleOpenExtensions = useCallback(() => {
    setMainView({ kind: "extensions" });
    if (window.matchMedia("(max-width: 1099px)").matches) {
      setSidebarCollapsed(true);
    }
  }, []);

  const handleOpenPlugin = useCallback((pluginId: string) => {
    setMainView({ kind: "plugin", pluginId });
    if (window.matchMedia("(max-width: 1099px)").matches) {
      setSidebarCollapsed(true);
    }
  }, []);

  const handleRefreshModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const [nextProviders, nextHealth] = await Promise.all([
        fetchProvidersState().catch(() => null),
        fetchBackendHealth(),
      ]);
      if (nextProviders) setProvidersState(nextProviders);
      setHealth(nextHealth);
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    setModelsLoading(true);
    fetchProvidersState()
      .then((resp) => {
        if (!cancelled) setProvidersState(resp);
      })
      .catch(() => {
        /* Keep existing provider list while backend reconnects. */
      })
      .finally(() => {
        if (!cancelled) setModelsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [online]);

  const selectedProvider =
    providersState != null
      ? providersState.hasConfiguredAuth
        ? providersState.activeProvider
        : null
      : health?.hasConfiguredAuth
        ? health.provider
        : null;
  const selectedModel =
    providersState != null
      ? providersState.hasConfiguredAuth
        ? providersState.activeModel
        : null
      : health?.hasConfiguredAuth
        ? health.model
        : null;
  const selectedModelRef = useRef<{
    provider: string | null;
    model: string | null;
  }>({
    provider: selectedProvider,
    model: selectedModel,
  });
  selectedModelRef.current = {
    provider: selectedProvider,
    model: selectedModel,
  };

  const handleSelectModel = useCallback(
    async (providerId: string, modelId: string) => {
      const updated = await saveProviderConfig({
        providerId,
        modelId,
        setAsDefault: true,
      });
      selectedModelRef.current = {
        provider: updated.hasConfiguredAuth ? updated.activeProvider : null,
        model: updated.hasConfiguredAuth ? updated.activeModel : null,
      };
      setProvidersState(updated);
      setContextRefreshNonce((nonce) => nonce + 1);
      const nextHealth = await fetchBackendHealth();
      if (nextHealth) {
        setHealth(nextHealth);
      } else {
        setHealth((prev) =>
          prev
            ? {
                ...prev,
                provider: updated.activeProvider,
                model: updated.activeModel,
                hasConfiguredAuth: updated.hasConfiguredAuth,
              }
            : prev
        );
      }
    },
    []
  );

  const updateSession = useCallback(
    (sessionId: string, updater: (prev: SessionRecord) => SessionRecord) => {
      setSessions((list) =>
        list.map((s) => (s.id === sessionId ? updater(s) : s))
      );
    },
    []
  );

  const refreshSessionWorkspaceState = useCallback(
    async (
      sessionId: string,
      workspaceDir?: string,
      history = false,
      attachNewFilesToMessageId?: string
    ) => {
      try {
        const state = await fetchSessionState(sessionId, workspaceDir, history);

        const reportArtifact = state.artifacts.find((a) => a.kind === "report");
        const reportPath = reportArtifact?.path ?? "reports/analysis_report.md";
        const reportText =
          !reportArtifact && state.hasDefaultReport === false
            ? null
            : await fetchSessionTextFile(
                sessionId,
                reportPath,
                state.workspaceDir
              );

        const artifactFiles = state.artifacts.map(artifactToGeneratedFile);
        const reportFiles: GeneratedFileRecord[] =
          reportText !== null || state.hasDefaultReport
            ? [
                {
                  path: normalizeRelativePath(reportPath),
                  name: fileNameFromPath(normalizeRelativePath(reportPath)),
                  kind: "report",
                  title: reportArtifact?.title || "分析报告",
                  description: reportArtifact?.description,
                  sizeBytes: reportArtifact?.size_bytes,
                  createdAt: reportArtifact?.created_at,
                },
              ]
            : [];

        updateSession(sessionId, (prev) => {
          const effectiveWorkspaceDir = state.workspaceDir || prev.workspaceDir;
          const baseMessages = prev.messages.length
            ? prev.messages
            : (state.messages ?? prev.messages);

          const toolDerivedFiles: GeneratedFileRecord[] = [];
          for (const msg of baseMessages) {
            if (msg.role !== "assistant") continue;
            for (const tc of msg.toolCalls ?? []) {
              if (tc.state === "output-error") continue;
              toolDerivedFiles.push(
                ...extractGeneratedFilesFromToolCall(
                  tc.name,
                  tc.args,
                  tc.details,
                  effectiveWorkspaceDir
                )
              );
            }
          }

          const derivedFiles = mergeGeneratedFiles(
            mergeGeneratedFiles(artifactFiles, reportFiles),
            toolDerivedFiles
          );
          const prevPaths = new Set(prev.agentFiles.map((f) => f.path));
          const mergedAgentFiles = mergeGeneratedFiles(prev.agentFiles, derivedFiles);
          const newlyDiscovered = derivedFiles.filter((f) => !prevPaths.has(f.path));

          let nextMessages = baseMessages;
          if (!prev.messages.length && state.messages?.length) {
            nextMessages = hydrateRestoredMessagesWithFiles(
              state.messages,
              mergedAgentFiles,
              effectiveWorkspaceDir
            );
          } else if (attachNewFilesToMessageId && newlyDiscovered.length > 0) {
            nextMessages = baseMessages.map((m) =>
              m.id === attachNewFilesToMessageId
                ? {
                    ...m,
                    generatedFiles: mergeGeneratedFiles(
                      m.generatedFiles ?? [],
                      newlyDiscovered
                    ),
                  }
                : m
            );
          }

          return {
            ...prev,
            workspaceDir: effectiveWorkspaceDir,
            nativeId: state.nativeId,
            messages: nextMessages,
            plan: state.plan,
            artifacts: state.artifacts.length > 0 ? state.artifacts : prev.artifacts,
            experiments: state.experiments,
            metrics: state.metrics ?? prev.metrics,
            reportMarkdown: reportText ?? prev.reportMarkdown,
            agentFiles: mergedAgentFiles,
            hasSwarm:
              state.hasSwarm !== undefined ? state.hasSwarm : prev.hasSwarm,
            swarmSummary:
              state.swarmSummary !== undefined
                ? state.swarmSummary
                : prev.swarmSummary,
          };
        });
      } catch {
        // Backend offline or session not yet materialized
      }
    },
    [updateSession]
  );

  const handleCoordinatorSwarmTurn = useCallback(
    (
      sid: string,
      ev: Extract<SwarmSseEvent, { type: "swarm_coordinator_turn" }>
    ) => {
      updateSession(sid, (prev) => {
        let nextMessages = applyCoordinatorTurnToMessages(
          prev.messages,
          ev,
          coordinatorReasoningStartRef.current
        );
        let nextPlan = prev.plan;
        let nextArtifacts = prev.artifacts;
        let nextAgentFiles = prev.agentFiles;

        if (ev.phase === "event" && ev.event) {
          if (ev.event.type === "plan_update") {
            nextPlan = ev.event.plan;
          } else if (ev.event.type === "tool_end" && !ev.event.isError) {
            const toolEndEvent = ev.event;
            const targetMsg = nextMessages.find((m) => m.id === ev.messageId);
            const matchedToolCall = targetMsg?.toolCalls?.find(
              (tc) => tc.id === toolEndEvent.toolCallId
            );
            const extracted = extractGeneratedFilesFromToolCall(
              toolEndEvent.toolName,
              matchedToolCall?.args,
              toolEndEvent.details,
              prev.workspaceDir
            );
            if (extracted.length > 0) {
              nextAgentFiles = mergeGeneratedFiles(nextAgentFiles, extracted);
              nextMessages = nextMessages.map((m) =>
                m.id === ev.messageId
                  ? {
                      ...m,
                      generatedFiles: mergeGeneratedFiles(
                        m.generatedFiles ?? [],
                        extracted
                      ),
                    }
                  : m
              );
            }
          } else if (ev.event.type === "artifact_registered") {
            const prevPaths = new Set(
              prev.artifacts.map((a) => normalizeRelativePath(a.path))
            );
            const allGen = ev.event.artifacts.map(artifactToGeneratedFile);
            const singleGen = artifactToGeneratedFile(ev.event.artifact);
            const diffGen = allGen.filter((f) => !prevPaths.has(f.path));
            const turnGen = mergeGeneratedFiles([singleGen], diffGen);
            nextArtifacts = ev.event.artifacts;
            nextAgentFiles = mergeGeneratedFiles(nextAgentFiles, allGen);
            nextMessages = nextMessages.map((m) =>
              m.id === ev.messageId
                ? {
                    ...m,
                    generatedFiles: mergeGeneratedFiles(
                      m.generatedFiles ?? [],
                      turnGen
                    ),
                  }
                : m
            );
          }
        }

        return {
          ...prev,
          updatedAt: nowTimeStr(),
          messages: nextMessages,
          plan: nextPlan,
          artifacts: nextArtifacts,
          agentFiles: nextAgentFiles,
        };
      });
      if (
        ev.phase === "end" ||
        (ev.phase === "event" &&
          (ev.event?.type === "context_usage" ||
            ev.event?.type === "compaction_end"))
      ) {
        setContextRefreshNonce((n) => n + 1);
      }
    },
    [updateSession]
  );

  const handleSwarmSummaryChange = useCallback(
    (sid: string, summary: SwarmSummary | null) => {
      updateSession(sid, (prev) => ({
        ...prev,
        hasSwarm: true,
        swarmSummary: summary,
      }));
    },
    [updateSession]
  );

  const handleSwarmWorkspaceRefresh = useCallback(
    (sid: string) => {
      const target = sessionsRef.current.find((s) => s.id === sid);
      const effectiveWs =
        target && !target.workspaceDir.startsWith("workspace/")
          ? target.workspaceDir
          : undefined;
      void refreshSessionWorkspaceState(sid, effectiveWs, false);
    },
    [refreshSessionWorkspaceState]
  );

  const swarm = useSwarm({
    sessionId: activeSession?.id ?? null,
    enabled: Boolean(activeSession?.hasSwarm),
    isBoardVisible:
      inspectorOpen &&
      rightPaneMode === "swarm" &&
      swarmSubView === "board",
    onCoordinatorTurn: handleCoordinatorSwarmTurn,
    onWorkspaceArtifactsChanged: handleSwarmWorkspaceRefresh,
    onSwarmSummaryChange: handleSwarmSummaryChange,
  });

  const activeHasSwarm = Boolean(
    activeSession &&
      (activeSession.hasSwarm ||
        (swarm.snapshot && swarm.snapshot.sessionId === activeSession.id))
  );
  const activeSwarmSummary =
    (swarm.snapshot && swarm.snapshot.sessionId === activeSession?.id
      ? swarm.summary
      : null) ??
    activeSession?.swarmSummary ??
    null;

  const abortAllPendingUploads = useCallback(() => {
    for (const ctrl of uploadControllersRef.current.values()) {
      ctrl.abort();
    }
    uploadControllersRef.current.clear();
    if (sendUploadControllerRef.current) {
      sendUploadControllerRef.current.controller.abort();
      sendUploadControllerRef.current = null;
    }
  }, []);

  const applyPendingFilesUpdate = useCallback(
    (updater: (prev: PendingAttachment[]) => PendingAttachment[]) => {
      const next = updater(pendingFilesRef.current);
      pendingFilesRef.current = next;
      setPendingFiles(next);
      return next;
    },
    []
  );

  const switchConversation = useCallback((id: string | null, discard = false) => {
    setMainView({ kind: "chat" });
    const current = activeSessionIdRef.current;
    if (id && current === id) {
      if (window.matchMedia("(max-width: 1099px)").matches) setSidebarCollapsed(true);
      return;
    }
    abortAllPendingUploads();
    const { sessionAction, restoredText, restoredFiles } = planDraftSwitch({
      currentSessionId: current,
      targetSessionId: id,
      discard,
      draftText: draftRef.current,
      pendingFiles: pendingFilesRef.current,
      drafts: drafts.current,
      nowTime: nowTimeStr(),
      createLocalDraftSession: (key, title, updatedAt) => ({
        ...createEmptySessionPlaceholder("full"),
        id: key,
        localDraft: true,
        temporary: true,
        title,
        updatedAt,
      }),
      generateDraftId: () => `web_${nanoid()}`,
    });
    if (sessionAction.type !== "none") {
      setSessions((prev) => applyDraftSessionTransition(prev, sessionAction));
    }
    changeDraft(restoredText);
    applyPendingFilesUpdate(() => restoredFiles);
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
    setSessionError(null);
    setSelectedFile(null);
    setSelectedSwarmWorker(null);
    setSwarmSubView("overview");
    setRightPaneMode("inspector");
    setInspectorTab("plan");
    setInspectorOpen(false);
    setNewChatCounter(c => c + 1);
    if (window.matchMedia("(max-width: 1099px)").matches) setSidebarCollapsed(true);
  }, [abortAllPendingUploads, applyPendingFilesUpdate, changeDraft]);

  const createNewSession = useCallback(async (directory?: string): Promise<SessionRecord | null> => {
    if (creatingSessionRef.current) return null;
    creatingSessionRef.current = true;
    setCreating(true);
    setSessionError(null);
    setProjectError(null);
    const origin = activeSessionIdRef.current;
    const original = sessionsRef.current.find(s => s.id === origin);
    const projectMeta = directory
      ? projectsRef.current.find(
          (p) => workspaceKey(p.workspaceDir) === workspaceKey(directory)
        )
      : undefined;
    const id = (!directory && original?.localDraft) ? original.id : `web_${nanoid()}`;
    const mode = directory
      ? (projectMeta?.defaultMode ?? "full")
      : original?.localDraft
        ? original.mode
        : "full";
    try {
      const { provider, model } = selectedModelRef.current;
      const created = await createBackendSession({
        sessionId: id, ...(directory ? { workspaceDir: directory } : {}),
        ...(provider && model ? { provider, model } : {}), ...capabilities(mode),
      });
      const workspaceName = directory
        ? projectMeta?.displayName?.trim() || basenameFromPath(created.workspaceDir)
        : "临时会话";
      const entry: SessionRecord = {
        ...createEmptySessionPlaceholder(mode), id, workspaceDir: created.workspaceDir,
        workspaceName, temporary: !directory, updatedAt: nowTimeStr(),
        title: directory ? `${workspaceName} 分析对话` : "新数据科学对话",
      };
      setSessions(prev => [entry, ...prev.filter(s => s.id !== id)]);
      if (directory) {
        switchConversation(id);
        void refreshSessionWorkspaceState(id, created.workspaceDir);
      } else {
        // The first send materializes this draft in place, including pending uploads.
        activeSessionIdRef.current = id;
        setActiveSessionId(id);
      }
      return entry;
    } catch (error) {
      const message = error instanceof TypeError
        ? "无法连接 DataLoom 后端，请检查服务后重试。"
        : error instanceof Error ? error.message : "创建会话失败，请重试。";
      if (directory) setProjectError(message);
      else setSessionError(message);
      return null;
    } finally {
      creatingSessionRef.current = false;
      setCreating(false);
    }
  }, [switchConversation, refreshSessionWorkspaceState]);

  const updatePendingAttachment = useCallback(
    (id: string, updater: (prev: PendingAttachment) => PendingAttachment) => {
      applyPendingFilesUpdate((prev) =>
        prev.map((item) => (item.id === id ? updater(item) : item))
      );
    },
    [applyPendingFilesUpdate]
  );

  const handleAddFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const additions = createPendingAttachments(files);
      applyPendingFilesUpdate((prev) => [...prev, ...additions]);
    },
    [applyPendingFilesUpdate]
  );

  const handleRemovePendingFile = useCallback(
    (id: string) => {
      uploadControllersRef.current.get(id)?.abort();
      uploadControllersRef.current.delete(id);
      if (sendUploadControllerRef.current?.fileIds.has(id)) {
        sendUploadControllerRef.current.controller.abort();
        sendUploadControllerRef.current = null;
      }
      applyPendingFilesUpdate((prev) => prev.filter((item) => item.id !== id));
    },
    [applyPendingFilesUpdate]
  );

  const ensureTargetSession = useCallback(async () => {
    const existing = sessionsRef.current.find(s => s.id === activeSessionIdRef.current);
    return existing && !existing.localDraft ? existing : createNewSession();
  }, [createNewSession]);

  const handleNewChat = useCallback(() => {
    setMainView({ kind: "chat" });
    if (!creatingSessionRef.current) switchConversation(null);
  }, [switchConversation]);

  async function handleNewProject() {
    if (pickingProjectRef.current || creatingSessionRef.current) return;
    pickingProjectRef.current = true;
    setPickingProject(true);
    setProjectError(null);
    try {
      const result = await pickLocalDirectory("选择项目文件夹");
      if (result.cancelled) return;
      if (!result.path) {
        setProjectError(result.error === "Directory picker timed out"
          ? "选择文件夹已超时，请重新选择。"
          : "无法打开项目文件夹。请确认本机 DataLoom 后端和桌面环境可用后重试。");
        return;
      }
      const key = workspaceKey(result.path);
      const archivedMeta = projectsRef.current.find(
        (p) => workspaceKey(p.workspaceDir) === key && p.archived
      );
      if (archivedMeta) {
        try {
          const updated = await updateProject({
            workspaceDir: result.path,
            archived: false,
          });
          projectsRef.current = updated.projects;
          setProjects(updated.projects);
        } catch {
          // Proceed with opening the project even if unarchive fails transiently
        }
      }
      const existing = sessionsRef.current.find(s =>
        !s.temporary && s.deletion !== "pending" && workspaceKey(s.workspaceDir) === key
      );
      if (existing) selectSession(existing);
      else await createNewSession(result.path);
    } finally {
      pickingProjectRef.current = false;
      setPickingProject(false);
    }
  }

  function selectSession(found: SessionRecord) {
    if (creatingSessionRef.current || found.deletion === "pending") return;
    switchConversation(found.id);
    if (found.hasSwarm) {
      setRightPaneMode("swarm");
      setInspectorOpen(true);
    }
    if (!found.localDraft) {
      void refreshSessionWorkspaceState(found.id, found.workspaceDir, !found.messages.length);
    }
  }

  const handleOpenSessionContext = useCallback(
    async (
      sessionId: string,
      card?: ContextInsightSessionCard
    ): Promise<ContextInsightOpenResult> => {
      if (creatingSessionRef.current) {
        return { opened: false, reason: "error", message: "正在创建会话，请稍后再试。" };
      }

      const resolved = await resolveContextInsightSessionOpen({
        sessionId,
        cardSource: card?.source,
        localSessions: sessionsRef.current,
        listSavedSessions,
      });

      if (resolved.kind === "cli") {
        return { opened: false, reason: "cli" };
      }
      if (resolved.kind === "deleted") {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        setContextRefreshNonce((n) => n + 1);
        return { opened: false, reason: "deleted" };
      }
      if (resolved.kind === "error") {
        return { opened: false, reason: "error", message: resolved.message };
      }

      let target = resolved.existingLocal;
      if (!target && resolved.matched) {
        const matched = resolved.matched;
        const isTemp =
          basenameFromPath(matched.workspaceDir) === matched.sessionId;
        const customName = isTemp
          ? ""
          : projectsRef.current
              .find(
                (p) =>
                  workspaceKey(p.workspaceDir) ===
                  workspaceKey(matched.workspaceDir)
              )
              ?.displayName?.trim() || "";
        const wsName = isTemp
          ? "临时会话"
          : customName || basenameFromPath(matched.workspaceDir);
        target = {
          id: matched.sessionId,
          title:
            matched.title ||
            (isTemp ? "新数据科学对话" : `${wsName} 分析对话`),
          temporary: isTemp,
          workspaceDir: matched.workspaceDir,
          workspaceName: wsName,
          mode: matched.mode,
          updatedAt: new Date(matched.updatedAt).toLocaleTimeString(
            "zh-CN",
            { hour: "2-digit", minute: "2-digit" }
          ),
          messages: [],
          plan: null,
          artifacts: [],
          experiments: [],
          metrics: null,
          reportMarkdown: null,
          agentFiles: [],
          hasSwarm: Boolean(matched.hasSwarm),
        };
        setSessions((prev) =>
          prev.some((s) => s.id === target!.id) ? prev : [target!, ...prev]
        );
      }

      if (!target) {
        setContextRefreshNonce((n) => n + 1);
        return { opened: false, reason: "deleted" };
      }

      switchConversation(target.id);
      setRightPaneMode("context");
      setInspectorOpen(true);
      setContextRefreshNonce((n) => n + 1);
      if (!target.localDraft) {
        void refreshSessionWorkspaceState(
          target.id,
          target.workspaceDir,
          !target.messages.length
        );
      }
      return { opened: true };
    },
    [refreshSessionWorkspaceState, switchConversation]
  );

  const handleOpenGeneratedFile = useCallback((file: GeneratedFileRecord) => {
    setSelectedFile(file);
    setInspectorTab("files");
    setRightPaneMode("inspector");
    setInspectorOpen(true);
  }, []);

  const handleClearSelectedFile = useCallback(() => {
    setSelectedFile(null);
  }, []);

  const handleInspectorTabChange = useCallback((tab: InspectorTab) => {
    setInspectorTab(tab);
    if (tab !== "files") {
      setSelectedFile(null);
    }
  }, []);

  const withProjectMutation = useCallback(
    async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
      setMutatingProjectKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      try {
        return await fn();
      } finally {
        setMutatingProjectKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    []
  );

  const handleNewProjectChat = useCallback(
    async (directory: string) => {
      setMainView({ kind: "chat" });
      setProjectError(null);
      const key = workspaceKey(directory);
      const existingMeta = projectsRef.current.find(
        (p) => workspaceKey(p.workspaceDir) === key
      );
      if (existingMeta?.archived) {
        try {
          const updated = await updateProject({
            workspaceDir: directory,
            archived: false,
          });
          projectsRef.current = updated.projects;
          setProjects(updated.projects);
        } catch {
          // Continue creating the chat even if unarchive request failed
        }
      }
      await createNewSession(directory);
    },
    [createNewSession]
  );

  const handleSaveProjectSettings = useCallback(
    async (workspaceDir: string, payload: ProjectSettingsSavePayload) => {
      const key = workspaceKey(workspaceDir);
      await withProjectMutation(key, async () => {
        setProjectError(null);
        const res = await updateProject({
          workspaceDir,
          displayName: payload.displayName,
          instructions: payload.instructions,
          notes: payload.notes,
          defaultMode: payload.defaultMode,
        });
        projectsRef.current = res.projects;
        setProjects(res.projects);
        setSessions((prev) =>
          applyProjectDisplayNamesToSessions(prev, res.projects)
        );
      });
    },
    [withProjectMutation]
  );

  const handleToggleArchiveProject = useCallback(
    async (workspaceDir: string, archived: boolean) => {
      const key = workspaceKey(workspaceDir);
      await withProjectMutation(key, async () => {
        setProjectError(null);
        try {
          const res = await updateProject({ workspaceDir, archived });
          projectsRef.current = res.projects;
          setProjects(res.projects);

          if (archived) {
            const { shouldSwitch, nextSessionId } =
              pickFallbackSessionAfterProjectAction({
                sessions: sessionsRef.current,
                activeSessionId: activeSessionIdRef.current,
                affectedProjectKey: key,
                projects: res.projects,
              });
            if (shouldSwitch) {
              switchConversation(nextSessionId);
              const next = sessionsRef.current.find(
                (s) => s.id === nextSessionId
              );
              if (next && !next.localDraft) {
                void refreshSessionWorkspaceState(
                  next.id,
                  next.workspaceDir,
                  !next.messages.length
                );
              }
            }
          }
        } catch (err) {
          setProjectError(
            err instanceof Error
              ? err.message
              : archived
                ? "归档项目失败，请重试。"
                : "取消归档项目失败，请重试。"
          );
        }
      });
    },
    [refreshSessionWorkspaceState, switchConversation, withProjectMutation]
  );

  const handleRemoveProject = useCallback(
    async (workspaceDir: string) => {
      const key = workspaceKey(workspaceDir);
      await withProjectMutation(key, async () => {
        setProjectError(null);
        const targetSessions = sessionsRef.current.filter(
          (s) => !s.temporary && workspaceKey(s.workspaceDir) === key
        );
        for (const s of targetSessions) {
          streams.current.get(s.id)?.abort();
        }
        const res = await removeProject(workspaceDir);
        const removedIds = new Set([
          ...targetSessions.map((s) => s.id),
          ...res.deletedSessionIds,
        ]);
        for (const sid of removedIds) {
          drafts.current.delete(sid);
        }
        const { shouldSwitch, nextSessionId } =
          pickFallbackSessionAfterProjectAction({
            sessions: sessionsRef.current,
            activeSessionId: activeSessionIdRef.current,
            affectedProjectKey: key,
            projects: res.projects,
          });
        projectsRef.current = res.projects;
        setProjects(res.projects);
        setSessions((prev) =>
          prev.filter(
            (s) =>
              !removedIds.has(s.id) &&
              (s.temporary || workspaceKey(s.workspaceDir) !== key)
          )
        );
        setContextRefreshNonce((n) => n + 1);
        if (shouldSwitch) {
          setContextQuickModalOpen(false);
          const stayOnContextInsights =
            mainViewRef.current.kind === "plugin" &&
            mainViewRef.current.pluginId === "pilab-context";
          switchConversation(nextSessionId, true);
          if (stayOnContextInsights) {
            setMainView({ kind: "plugin", pluginId: "pilab-context" });
          }
          const next = sessionsRef.current.find(
            (s) => s.id === nextSessionId && !removedIds.has(s.id)
          );
          if (next && !next.localDraft) {
            void refreshSessionWorkspaceState(
              next.id,
              next.workspaceDir,
              !next.messages.length
            );
          }
        }
      });
    },
    [refreshSessionWorkspaceState, switchConversation, withProjectMutation]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      updateSession(sessionId, (prev) => ({ ...prev, deletion: "pending" }));
      streams.current.get(sessionId)?.abort();
      try {
        if (!sessionsRef.current.find(s => s.id === sessionId)?.localDraft) {
          await deleteBackendSession(sessionId);
        }
        drafts.current.delete(sessionId);
      } catch {
        updateSession(sessionId, (prev) => ({ ...prev, deletion: "failed" }));
        return;
      }
      const remaining = sessionsRef.current.filter((s) => s.id !== sessionId);
      const archivedKeys = new Set(
        projectsRef.current
          .filter((p) => p.archived)
          .map((p) => workspaceKey(p.workspaceDir))
      );
      const nextActive =
        remaining.find(
          (s) =>
            s.deletion !== "pending" &&
            (s.temporary || !archivedKeys.has(workspaceKey(s.workspaceDir)))
        )?.id ?? null;
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setContextRefreshNonce((n) => n + 1);
      if (activeSessionIdRef.current === sessionId) {
        setContextQuickModalOpen(false);
        const stayOnContextInsights =
          mainViewRef.current.kind === "plugin" &&
          mainViewRef.current.pluginId === "pilab-context";
        switchConversation(nextActive, true);
        if (stayOnContextInsights) {
          setMainView({ kind: "plugin", pluginId: "pilab-context" });
        }
        const next = remaining.find(s => s.id === nextActive);
        if (next && !next.localDraft) void refreshSessionWorkspaceState(next.id, next.workspaceDir, !next.messages.length);
      }
    },
    [switchConversation, refreshSessionWorkspaceState, updateSession]
  );

  const retryPendingFile = useCallback(
    async (id: string, conflictOverride?: UploadConflictPolicy) => {
      const current = pendingFilesRef.current.find((item) => item.id === id);
      if (!current || current.status === "uploading") return;

      if (isEmptyFileAttachment(current)) {
        updatePendingAttachment(id, (prev) => ({
          ...prev,
          status: "error",
          errorCode: "EMPTY_FILE",
          errorMessage: EMPTY_FILE_ERROR_MESSAGE,
          suggestedFilename: undefined,
        }));
        return;
      }

      const existingSession =
        sessionsRef.current.find((s) => s.id === activeSessionIdRef.current) ??
        null;
      if (
        existingSession &&
        (existingSession.deletion === "pending" ||
          streams.current.has(existingSession.id))
      ) {
        return;
      }

      const targetSession = await ensureTargetSession();
      if (!targetSession) return;

      const controller = new AbortController();
      uploadControllersRef.current.set(id, controller);
      const effectiveWorkspaceDir = targetSession.workspaceDir.startsWith(
        "workspace/"
      )
        ? undefined
        : targetSession.workspaceDir;
      try {
        const res = await uploadSinglePendingAttachment({
          item: current,
          sessionId: targetSession.id,
          workspaceDir: effectiveWorkspaceDir,
          conflict: conflictOverride,
          signal: controller.signal,
          uploader: uploadSessionFile,
          onUpdate: (fileId, update) => {
            if (uploadControllersRef.current.get(fileId) === controller) updatePendingAttachment(fileId, update);
          },
        });
        if (res.ok && !controller.signal.aborted) {
          void refreshSessionWorkspaceState(
            targetSession.id,
            effectiveWorkspaceDir
          );
        }
      } finally {
        if (uploadControllersRef.current.get(id) === controller) {
          uploadControllersRef.current.delete(id);
        }
      }
    },
    [
      ensureTargetSession,
      refreshSessionWorkspaceState,
      updatePendingAttachment,
    ]
  );

  const runChatStreamTurn = useCallback(
    async (params: {
      targetSession: SessionRecord;
      userMsgId: string;
      asstId: string;
      retryPayload: RetryMessagePayload;
      controller: AbortController;
    }) => {
      const { targetSession, userMsgId, asstId, retryPayload, controller } = params;
      const sid = targetSession.id;
      const reasoningStartRef = { ts: 0 };
      let receivedTerminal = false;
      let receivedEvent = false;

      try {
        const { provider, model } = selectedModelRef.current;
        await streamSessionChat(
          {
            sessionId: sid,
            prompt: retryPayload.finalPrompt,
            workspaceDir: targetSession.workspaceDir.startsWith("workspace/")
              ? undefined
              : targetSession.workspaceDir,
            ...(provider && model ? { provider, model } : {}),
            ...capabilities(targetSession.mode),
            ...(retryPayload.isSwarmCommand ? { swarm: true } : {}),
            signal: controller.signal,
          },
          (ev) => {
            const isFirstEvent = !receivedEvent;
            receivedEvent = true;
            if (isFirstEvent) {
              updateSession(sid, (prev) => ({
                ...prev,
                messages: clearMessageRetryState(prev.messages, userMsgId),
              }));
            }
            if (ev.type === "session_title") {
              updateSession(sid, prev => ({ ...prev, title: ev.title }));
            } else if (ev.type === "swarm_activated") {
              swarm.hydrateFromActivated(ev.snapshot);
              updateSession(sid, (prev) => ({
                ...prev,
                hasSwarm: true,
                swarmSummary: deriveSwarmSummary(ev.snapshot),
              }));
              if (activeSessionIdRef.current === sid) {
                setRightPaneMode("swarm");
                setInspectorOpen(true);
              }
            } else if (ev.type === "thinking_delta") {
              if (!reasoningStartRef.ts) reasoningStartRef.ts = Date.now();
              updateSession(sid, (prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        reasoning: (m.reasoning ?? "") + ev.delta,
                        isReasoningStreaming: true,
                      }
                    : m
                ),
              }));
            } else if (ev.type === "text_delta") {
              const elapsedSec = reasoningStartRef.ts
                ? Math.max(1, Math.round((Date.now() - reasoningStartRef.ts) / 1000))
                : undefined;
              updateSession(sid, (prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        content: m.content + ev.delta,
                        isReasoningStreaming: false,
                        ...(elapsedSec && !m.reasoningDurationSec
                          ? { reasoningDurationSec: elapsedSec }
                          : {}),
                      }
                    : m
                ),
              }));
            } else if (ev.type === "tool_start") {
              updateSession(sid, (prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        isReasoningStreaming: false,
                        toolCalls: [
                          ...(m.toolCalls ?? []),
                          {
                            id: ev.toolCallId,
                            name: ev.toolName,
                            args: (ev.args as Record<string, unknown>) ?? {},
                            state: "input-available",
                          },
                        ],
                      }
                    : m
                ),
              }));
            } else if (ev.type === "tool_end") {
              updateSession(sid, (prev) => {
                let extracted: GeneratedFileRecord[] = [];
                const nextMessages: ChatMessage[] = prev.messages.map((m) => {
                  if (m.id !== asstId) return m;
                  const matchedTc = (m.toolCalls ?? []).find(
                    (tc) => tc.id === ev.toolCallId
                  );
                  if (!ev.isError) {
                    extracted = extractGeneratedFilesFromToolCall(
                      ev.toolName,
                      matchedTc?.args,
                      ev.details,
                      prev.workspaceDir
                    );
                  }
                  return {
                    ...m,
                    toolCalls: (m.toolCalls ?? []).map((tc) =>
                      tc.id === ev.toolCallId
                        ? {
                            ...tc,
                            state: ev.isError
                              ? ("output-error" as const)
                              : ("output-available" as const),
                            outputText: ev.isError ? undefined : ev.text,
                            errorText: ev.isError ? ev.text : undefined,
                            details: ev.details,
                          }
                        : tc
                    ),
                    ...(extracted.length > 0
                      ? {
                          generatedFiles: mergeGeneratedFiles(
                            m.generatedFiles ?? [],
                            extracted
                          ),
                        }
                      : {}),
                  };
                });
                return {
                  ...prev,
                  messages: nextMessages,
                  agentFiles:
                    extracted.length > 0
                      ? mergeGeneratedFiles(prev.agentFiles, extracted)
                      : prev.agentFiles,
                };
              });
            } else if (ev.type === "plan_update") {
              updateSession(sid, (prev) => ({ ...prev, plan: ev.plan }));
            } else if (ev.type === "artifact_registered") {
              updateSession(sid, (prev) => {
                const prevArtifactPaths = new Set(
                  prev.artifacts.map((a) => normalizeRelativePath(a.path))
                );
                const allGenerated = ev.artifacts.map(artifactToGeneratedFile);
                const singleGenerated = artifactToGeneratedFile(ev.artifact);
                const diffGenerated = allGenerated.filter(
                  (f) => !prevArtifactPaths.has(f.path)
                );
                const turnGenerated = mergeGeneratedFiles(
                  [singleGenerated],
                  diffGenerated
                );

                return {
                  ...prev,
                  artifacts: ev.artifacts,
                  agentFiles: mergeGeneratedFiles(prev.agentFiles, allGenerated),
                  messages: prev.messages.map((m) =>
                    m.id === asstId
                      ? {
                          ...m,
                          generatedFiles: mergeGeneratedFiles(
                            m.generatedFiles ?? [],
                            turnGenerated
                          ),
                        }
                      : m
                  ),
                };
              });
            } else if (ev.type === "metrics") {
              updateSession(sid, (prev) => ({
                ...prev,
                metrics: ev.metrics,
              }));
            } else if (
              ev.type === "context_usage" ||
              ev.type === "compaction_end"
            ) {
              setContextRefreshNonce((n) => n + 1);
            } else if (ev.type === "done") {
              receivedTerminal = true;
              setContextRefreshNonce((n) => n + 1);
              updateSession(sid, (prev) => ({
                ...prev,
                metrics: ev.metrics,
                messages: prev.messages.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        isStreaming: false,
                        isReasoningStreaming: false,
                        content:
                          !m.content && ev.finalText ? ev.finalText : m.content,
                      }
                    : m
                ),
              }));
            } else if (ev.type === "error") {
              receivedTerminal = true;
              updateSession(sid, (prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        isStreaming: false,
                        isReasoningStreaming: false,
                        toolCalls: m.toolCalls?.map(tc => tc.state === "input-available"
                          ? { ...tc, state: "output-error", errorText: ev.message } : tc),
                        content:
                          (m.content ? `${m.content}\n\n` : "") +
                          `> **运行出错**：${ev.message}`,
                      }
                    : m
                ),
              }));
            }
          }
        );

        if (controller.signal.aborted) {
          if (!receivedTerminal) {
            updateSession(sid, (prev) => ({
              ...prev,
              messages: clearMessageRetryState(prev.messages, userMsgId).map((m) =>
                m.id === asstId
                  ? finalizeAssistantMessageOnStreamError(m, null, true)
                  : m
              ),
            }));
          }
          return;
        }
        void refreshSessionWorkspaceState(
          sid,
          targetSession.workspaceDir.startsWith("workspace/")
            ? undefined
            : targetSession.workspaceDir,
          false,
          asstId
        );
      } catch (err) {
        const isAbort = controller.signal.aborted;
        if (!receivedEvent && !isAbort) {
          updateSession(sid, (prev) => ({
            ...prev,
            messages: markPreStreamSendFailed(prev.messages, {
              userMessageId: userMsgId,
              assistantMessageId: asstId,
              errorMessage: formatChatSendError(err),
              retryPayload,
            }),
          }));
          return;
        }
        updateSession(sid, (prev) => ({
          ...prev,
          messages: clearMessageRetryState(prev.messages, userMsgId).map((m) =>
            m.id === asstId
              ? finalizeAssistantMessageOnStreamError(m, err, isAbort)
              : m
          ),
        }));
      } finally {
        if (streams.current.get(sid) === controller) streams.current.delete(sid);
      }
    },
    [refreshSessionWorkspaceState, swarm, updateSession]
  );

  const handleSend = useCallback(async () => {
    setSessionError(null);
    const filesSnapshot = [...pendingFilesRef.current];
    if (
      creatingSessionRef.current ||
      filesSnapshot.some((item) => item.status === "uploading") ||
      (activeSession &&
        (activeSession.deletion === "pending" ||
          streams.current.has(activeSession.id)))
    ) {
      return;
    }
    const sentDraft = draft;
    const trimmed = sentDraft.trim();
    if (!trimmed && filesSnapshot.length === 0) return;

    if (contextPluginEnabled && parseContextSlashCommand(trimmed).isContextCommand) {
      changeDraft("");
      setContextQuickModalOpen(true);
      return;
    }

    // Never send while unresolved duplicate conflicts or 0-byte empty files exist.
    if (hasBlockingPendingAttachments(filesSnapshot)) {
      return;
    }

    // If no session exists yet, spin up a live session seamlessly and keep it active
    // so any subsequent per-file retry uploads into the exact same session workspace.
    const targetSession = await ensureTargetSession();
    if (!targetSession) return;

    const sid = targetSession.id;
    const controller = new AbortController();
    streams.current.set(sid, controller);

    const effectiveWorkspaceDir = targetSession.workspaceDir.startsWith(
      "workspace/"
    )
      ? undefined
      : targetSession.workspaceDir;

    // 1. Upload attached CSV/Excel files first without clearing draft or pendingFiles.
    let uploadedNames: string[] = [];
    let uploadedIds: string[] = [];
    let sentFiles: PendingAttachment[] = [];
    if (filesSnapshot.length > 0) {
      const snapshotIds = new Set(filesSnapshot.map((item) => item.id));
      sendUploadControllerRef.current = {
        sessionId: sid,
        controller,
        fileIds: snapshotIds,
      };
      let uploadResult;
      try {
        uploadResult = await uploadPendingAttachmentsForSend({
          items: filesSnapshot,
          sessionId: sid,
          workspaceDir: effectiveWorkspaceDir,
          signal: controller.signal,
          uploader: uploadSessionFile,
          onUpdate: (fileId, update) => {
            if (streams.current.get(sid) === controller && activeSessionIdRef.current === sid) {
              updatePendingAttachment(fileId, update);
            }
          },
        });
      } finally {
        if (sendUploadControllerRef.current?.controller === controller) {
          sendUploadControllerRef.current = null;
        }
      }

      if (
        !uploadResult.ok ||
        uploadResult.aborted ||
        controller.signal.aborted ||
        activeSessionIdRef.current !== sid
      ) {
        if (streams.current.get(sid) === controller) streams.current.delete(sid);
        return;
      }

      // Re-verify against current pending list in case user removed or added attachments mid-upload.
      const reconciled = reconcilePendingAttachmentsAfterUpload({
        snapshot: filesSnapshot,
        latestPending: pendingFilesRef.current,
        uploadedAttachments: uploadResult.uploadedAttachments,
        sessionId: sid,
      });
      if (!reconciled.ok) {
        if (streams.current.get(sid) === controller) streams.current.delete(sid);
        return;
      }

      uploadedNames = reconciled.uploadedNames;
      uploadedIds = reconciled.uploadedIds;
      sentFiles = reconciled.uploadedAttachments;

      if (!trimmed && uploadedNames.length === 0) {
        if (streams.current.get(sid) === controller) streams.current.delete(sid);
        return;
      }
    } else if (activeSessionIdRef.current !== sid) {
      if (streams.current.get(sid) === controller) streams.current.delete(sid);
      return;
    }

    // Only clear draft if it is still identical to what was sent; preserve any
    // edits the user typed while session creation or file uploads were in flight.
    changeDraft(resolvePostSendDraft(draftRef.current, sentDraft));
    const uploadedIdSet = new Set(uploadedIds);
    if (uploadedIds.length > 0) {
      applyPendingFilesUpdate((prev) =>
        prev.filter((item) => !uploadedIdSet.has(item.id))
      );
    }

    const { finalPrompt, userContent, attachments } = buildSendMessagePayload(
      trimmed,
      uploadedNames
    );

    const isSwarmCommand = /^\/swarm(?:\s|$)/i.test(trimmed);
    if (isSwarmCommand) {
      updateSession(sid, (prev) => ({ ...prev, hasSwarm: true }));
      setRightPaneMode("swarm");
      setSwarmSubView("overview");
      setInspectorOpen(true);
    }

    const retryPayload: RetryMessagePayload = {
      trimmedDraft: trimmed,
      finalPrompt,
      uploadedNames,
      files: toRetryAttachmentRecords(sentFiles),
      isSwarmCommand,
    };

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}_${nanoid(4)}`,
      role: "user",
      content: userContent,
      attachments,
      createdAt: nowTimeStr(),
    };

    const asstId = `a_${Date.now()}_${nanoid(4)}`;
    const asstMsg: ChatMessage = {
      id: asstId,
      role: "assistant",
      content: "",
      reasoning: "",
      isReasoningStreaming: false,
      toolCalls: [],
      createdAt: nowTimeStr(),
      isStreaming: true,
    };

    updateSession(sid, (prev) => ({
      ...prev,
      updatedAt: nowTimeStr(),
      messages: [...prev.messages, userMsg, asstMsg],
    }));

    await runChatStreamTurn({
      targetSession,
      userMsgId: userMsg.id,
      asstId,
      retryPayload,
      controller,
    });
  }, [
    activeSession,
    applyPendingFilesUpdate,
    contextPluginEnabled,
    draft,
    changeDraft,
    ensureTargetSession,
    runChatStreamTurn,
    updatePendingAttachment,
    updateSession,
  ]);

  const handleRetryMessage = useCallback(
    async (messageId: string) => {
      const targetSession = sessionsRef.current.find(
        (s) => s.id === activeSessionIdRef.current
      );
      if (
        !targetSession ||
        targetSession.localDraft ||
        targetSession.deletion === "pending" ||
        creatingSessionRef.current ||
        streams.current.has(targetSession.id)
      ) {
        return;
      }

      const failedMsg = targetSession.messages.find(
        (m) =>
          m.id === messageId &&
          m.role === "user" &&
          m.sendStatus === "failed" &&
          Boolean(m.retryPayload)
      );
      if (!failedMsg || !failedMsg.retryPayload) return;

      const sid = targetSession.id;
      const initialRetryPayload = failedMsg.retryPayload;
      const controller = new AbortController();
      streams.current.set(sid, controller);

      const effectiveWorkspaceDir = targetSession.workspaceDir.startsWith(
        "workspace/"
      )
        ? undefined
        : targetSession.workspaceDir;

      updateSession(sid, (prev) => ({
        ...prev,
        messages: markMessageRetrying(prev.messages, messageId),
      }));

      const prepared = await prepareRetryAttachments({
        files: initialRetryPayload.files,
        sessionId: sid,
        workspaceDir: effectiveWorkspaceDir,
        signal: controller.signal,
        uploader: uploadSessionFile,
      });

      if (!prepared.ok || controller.signal.aborted) {
        const updatedPayload: RetryMessagePayload = {
          ...initialRetryPayload,
          files: prepared.files,
        };
        updateSession(sid, (prev) => ({
          ...prev,
          messages: markRetryFailedBeforeStream(prev.messages, {
            messageId,
            errorMessage: controller.signal.aborted
              ? "已取消发送，可重新重试。"
              : prepared.errorMessage || "附件上传失败，请重试。",
            retryPayload: updatedPayload,
          }),
        }));
        if (streams.current.get(sid) === controller) {
          streams.current.delete(sid);
        }
        return;
      }

      const effectiveUploadedNames =
        initialRetryPayload.files.length > 0
          ? prepared.uploadedNames
          : initialRetryPayload.uploadedNames;

      const { finalPrompt, userContent, attachments } = buildSendMessagePayload(
        initialRetryPayload.trimmedDraft,
        effectiveUploadedNames
      );
      const nextRetryPayload: RetryMessagePayload = {
        trimmedDraft: initialRetryPayload.trimmedDraft,
        finalPrompt,
        uploadedNames: effectiveUploadedNames,
        files: prepared.files,
        isSwarmCommand: initialRetryPayload.isSwarmCommand,
      };

      if (nextRetryPayload.isSwarmCommand) {
        updateSession(sid, (prev) => ({ ...prev, hasSwarm: true }));
        if (activeSessionIdRef.current === sid) {
          setRightPaneMode("swarm");
          setSwarmSubView("overview");
          setInspectorOpen(true);
        }
      }

      const asstId = `a_${Date.now()}_${nanoid(4)}`;
      const asstMsg: ChatMessage = {
        id: asstId,
        role: "assistant",
        content: "",
        reasoning: "",
        isReasoningStreaming: false,
        toolCalls: [],
        createdAt: nowTimeStr(),
        isStreaming: true,
      };

      updateSession(sid, (prev) => ({
        ...prev,
        updatedAt: nowTimeStr(),
        messages: attachAssistantForRetry(prev.messages, {
          messageId,
          content: userContent,
          attachments,
          retryPayload: nextRetryPayload,
          assistantMessage: asstMsg,
        }),
      }));

      await runChatStreamTurn({
        targetSession,
        userMsgId: messageId,
        asstId,
        retryPayload: nextRetryPayload,
        controller,
      });
    },
    [runChatStreamTurn, updateSession]
  );

  const handleStop = useCallback(() => {
    abortAllPendingUploads();
    if (!activeSession) return;
    const ctrl = streams.current.get(activeSession.id);
    if (ctrl) {
      ctrl.abort();
      return;
    }
    if (
      activeSession.messages.some(
        (m) =>
          m.isStreaming ||
          m.isReasoningStreaming ||
          m.sendStatus === "retrying"
      )
    ) {
      updateSession(activeSession.id, (prev) => ({
        ...prev,
        messages: prev.messages.map((m) => {
          if (m.isStreaming || m.isReasoningStreaming) {
            return finalizeAssistantMessageOnStreamError(m, null, true);
          }
          if (m.sendStatus === "retrying") {
            return m.retryPayload
              ? {
                  ...m,
                  sendStatus: "failed" as const,
                  sendError: "已取消发送，可重新重试。",
                }
              : { ...m, sendStatus: undefined, sendError: undefined };
          }
          return m;
        }),
      }));
    }
  }, [abortAllPendingUploads, activeSession, updateSession]);

  const effectiveRightPaneMode: RightPaneMode =
    rightPaneMode === "swarm" && !activeHasSwarm
      ? "inspector"
      : rightPaneMode === "context" && !contextPluginEnabled
        ? "inspector"
        : rightPaneMode;

  const showRightPaneModeSwitch = activeHasSwarm || contextPluginEnabled;
  const activeContextWorkspaceDir =
    activeSession &&
    !activeSession.localDraft &&
    !activeSession.workspaceDir.startsWith("workspace/")
      ? activeSession.workspaceDir
      : undefined;

  const inspector = inspectorOpen && (
    <div className="flex h-full min-w-0 flex-col bg-background">
      {showRightPaneModeSwitch && (
        <div
          data-testid="right-pane-mode-switch"
          className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/30 px-3"
        >
          <div className="inline-flex items-center rounded-lg border border-border/80 bg-secondary/70 p-0.5">
            {activeHasSwarm && (
              <button
                type="button"
                onClick={() => setRightPaneMode("swarm")}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                  effectiveRightPaneMode === "swarm"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Network className="size-3.5 text-brand" />
                <span>Swarm 协作</span>
                {activeSwarmSummary &&
                  activeSwarmSummary.workingCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                      <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      {activeSwarmSummary.workingCount}
                    </span>
                  )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setRightPaneMode("inspector")}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                effectiveRightPaneMode === "inspector"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Layers className="size-3.5" />
              <span>产物检视</span>
              {inspectorSession.artifacts.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {inspectorSession.artifacts.length}
                </span>
              )}
            </button>
            {contextPluginEnabled && (
              <button
                type="button"
                onClick={() => setRightPaneMode("context")}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
                  effectiveRightPaneMode === "context"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Gauge className="size-3.5 text-brand" />
                <span>上下文</span>
              </button>
            )}
          </div>

          {activeHasSwarm &&
            effectiveRightPaneMode !== "swarm" &&
            swarm.unreadBoardCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setRightPaneMode("swarm");
                  setSwarmSubView("board");
                }}
                className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/10 px-2 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/15 cursor-pointer"
              >
                <span>{swarm.unreadBoardCount} 条新消息</span>
              </button>
            )}
        </div>
      )}

      {activeHasSwarm && effectiveRightPaneMode === "swarm" ? (
        <SwarmPane
          sessionId={activeSession?.id ?? ""}
          workspaceDir={activeSession?.workspaceDir}
          snapshot={
            swarm.snapshot &&
            swarm.snapshot.sessionId === activeSession?.id
              ? swarm.snapshot
              : null
          }
          workers={swarm.workers}
          coordinatorChatMessages={activeSession?.messages ?? []}
          unreadBoardCount={swarm.unreadBoardCount}
          connectionState={swarm.connectionState}
          isLoading={swarm.isLoading}
          providersState={providersState}
          subView={swarmSubView}
          onSubViewChange={setSwarmSubView}
          selectedWorkerName={selectedSwarmWorker}
          onSelectWorker={setSelectedSwarmWorker}
          onRefresh={swarm.refreshSwarm}
          onSendBoardMessage={swarm.sendBoardMessage}
          onSwitchWorkerModel={swarm.switchWorkerModel}
          onAbortWorker={swarm.abortWorker}
          onKillWorker={swarm.killWorker}
          onStopAll={swarm.stopAll}
          onOpenFile={handleOpenGeneratedFile}
        />
      ) : contextPluginEnabled && effectiveRightPaneMode === "context" ? (
        <div className="flex-1 min-h-0">
          {activeSession && !activeSession.localDraft ? (
            <ContextSessionPanel
              key={activeSession.id}
              sessionId={activeSession.id}
              workspaceDir={activeContextWorkspaceDir}
              refreshNonce={contextRefreshNonce}
              isStreaming={Boolean(
                activeSession.messages.some(
                  (m) => m.isStreaming || m.sendStatus === "retrying"
                )
              )}
              onOpenGlobalInsights={() =>
                setMainView({ kind: "plugin", pluginId: "pilab-context" })
              }
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-secondary/70 text-brand">
                <Gauge className="size-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  尚无活跃会话上下文
                </p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                  发送第一条消息后即可在此实时查看六大类上下文构成、Token 与耗时联动、演化时间线与压缩剪枝控制。
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  setMainView({ kind: "plugin", pluginId: "pilab-context" })
                }
              >
                打开全局上下文洞察
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <InspectorPane
            key={inspectorSession.id}
            session={inspectorSession}
            activeTab={inspectorTab}
            onTabChange={handleInspectorTabChange}
            selectedFile={selectedFile}
            onSelectFile={handleOpenGeneratedFile}
            onClearSelectedFile={handleClearSelectedFile}
            onRefresh={() => {
              if (activeSession && !activeSession.localDraft) {
                refreshSessionWorkspaceState(
                  activeSession.id,
                  activeSession.workspaceDir.startsWith("workspace/")
                    ? undefined
                    : activeSession.workspaceDir
                );
              }
            }}
          />
        </div>
      )}
    </div>
  );

  const activePluginManifest =
    mainView.kind === "plugin"
      ? extensionsState.plugins.find((p) => p.id === mainView.pluginId) ?? null
      : null;

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {/* Column 1: Left Sessions & Projects Sidebar */}
      {!sidebarCollapsed && (
        <>
        {compact && <button aria-label="关闭会话栏" className="fixed inset-0 z-40 bg-black/40" onClick={() => setSidebarCollapsed(true)} />}
        <div className={compact ? "fixed inset-y-0 left-0 z-50" : "shrink-0"}>
        <SessionSidebar
          sessions={sessions}
          projects={projects}
          activeSessionId={activeSession?.id ?? null}
          mainView={mainView}
          plugins={extensionsState.plugins}
          extensionsCollapsed={
            extensionsState.preferences.sidebarExtensionsCollapsed
          }
          theme={theme}
          health={health}
          onSelectSession={(id) => {
            const found = sessions.find(s => s.id === id);
            if (found) selectSession(found);
          }}
          onNewProjectChat={(directory) => void handleNewProjectChat(directory)}
          onNewTempSession={handleNewChat}
          onNewProject={handleNewProject}
          onSaveProjectSettings={handleSaveProjectSettings}
          onToggleArchiveProject={handleToggleArchiveProject}
          onRemoveProject={handleRemoveProject}
          mutatingProjectKeys={mutatingProjectKeys}
          pickingProject={pickingProject || creating}
          projectError={projectError}
          onDeleteSession={handleDeleteSession}
          onToggleTheme={handleToggleTheme}
          onCollapse={() => setSidebarCollapsed(true)}
          onOpenExtensions={handleOpenExtensions}
          onOpenPlugin={handleOpenPlugin}
          onToggleExtensionsCollapsed={handleToggleExtensionsCollapsed}
          onTogglePluginSidebarPin={handleTogglePluginSidebarPin}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        </div>
        </>
      )}

      {/* Columns 2 & 3: Main View (Chat + Inspector / Extensions Hub / Plugin Page) */}
      <main className="flex-1 min-w-0 h-full">
        {mainView.kind === "extensions" ? (
          <ExtensionsHubPage
            state={extensionsState}
            activeWorkspaceDir={activeWorkspaceDirForExtensions}
            loading={extensionsLoading}
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => setSidebarCollapsed(false)}
            onStateChange={handleExtensionsStateChange}
            onRefresh={handleRefreshExtensions}
            onOpenPlugin={handleOpenPlugin}
            onBackToChat={() => setMainView({ kind: "chat" })}
          />
        ) : mainView.kind === "plugin" ? (
          mainView.pluginId === "pilab-context" && contextPluginEnabled ? (
            <div className="relative flex h-full min-w-0 flex-col bg-background">
              {sidebarCollapsed && (
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-foreground"
                    onClick={() => setSidebarCollapsed(false)}
                    aria-label="展开侧边栏"
                  >
                    <PanelLeftOpen className="size-4" />
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    上下文洞察
                  </span>
                </div>
              )}
              <div className="flex-1 min-h-0">
                <ContextInsightsPage
                  refreshNonce={contextRefreshNonce}
                  onOpenSessionContext={(sid, card) =>
                    handleOpenSessionContext(sid, card)
                  }
                  onBackToChat={() => setMainView({ kind: "chat" })}
                />
              </div>
            </div>
          ) : (
            <section className="flex h-full min-w-0 flex-col bg-background">
              <header className="flex h-11 shrink-0 items-center justify-between border-b border-border px-4">
                <div className="flex items-center gap-2">
                  {sidebarCollapsed && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-foreground"
                      onClick={() => setSidebarCollapsed(false)}
                      aria-label="展开侧边栏"
                    >
                      <PanelLeftOpen className="size-4" />
                    </Button>
                  )}
                  <span className="text-sm font-semibold">
                    {activePluginManifest?.name ?? mainView.pluginId}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setMainView({ kind: "extensions" })}
                  >
                    管理扩展
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 text-xs"
                    onClick={() => setMainView({ kind: "chat" })}
                  >
                    <ArrowLeft className="size-3.5" />
                    <span>返回对话</span>
                  </Button>
                </div>
              </header>
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <PluginIconBadge
                  icon={activePluginManifest?.icon ?? "blocks"}
                  size="md"
                />
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">
                    {activePluginManifest?.name ?? mainView.pluginId}
                  </h2>
                  <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                    {activePluginManifest?.enabled === false
                      ? "该插件当前处于禁用状态，可在「扩展插件」管理中心重新启用。"
                      : activePluginManifest?.description ??
                        "该本地扩展插件未注册自定义主页面视图。"}
                  </p>
                  {activePluginManifest?.sourcePath && (
                    <p className="font-mono text-[11px] text-muted-foreground/80">
                      {activePluginManifest.sourcePath}
                    </p>
                  )}
                </div>
              </div>
            </section>
          )
        ) : (
          <ResizablePanelGroup orientation="horizontal" className="h-full w-full">
            <ResizablePanel minSize={compact ? "100%" : "420px"}>
              <ChatPane
                session={activeSession}
                health={health}
                providersState={providersState}
                modelsLoading={modelsLoading}
                isStreaming={Boolean(
                  activeSession?.messages.some(
                    (m) => m.isStreaming || m.sendStatus === "retrying"
                  )
                )}
                isUploading={pendingFiles.some(
                  (item) => item.status === "uploading"
                )}
                sidebarCollapsed={sidebarCollapsed}
                inspectorOpen={inspectorOpen}
                greetingSeed={newChatCounter}
                pendingFiles={pendingFiles}
                draft={draft}
                onDraftChange={changeDraft}
                creating={creating}
                sessionError={sessionError}
                onAddFiles={handleAddFiles}
                onRemovePendingFile={handleRemovePendingFile}
                onRetryPendingFile={retryPendingFile}
                onSend={handleSend}
                onRetryMessage={handleRetryMessage}
                onStop={handleStop}
                onSelectModel={handleSelectModel}
                onRefreshModels={handleRefreshModels}
                onExpandSidebar={() => setSidebarCollapsed(false)}
                onToggleInspector={() => setInspectorOpen((v) => !v)}
                onOpenGeneratedFile={handleOpenGeneratedFile}
                onOpenSettings={() => setSettingsOpen(true)}
                hasSwarm={activeHasSwarm}
                swarmSummary={activeSwarmSummary}
                swarmPaneActive={
                  inspectorOpen && effectiveRightPaneMode === "swarm"
                }
                onFocusSwarm={() => {
                  if (inspectorOpen && effectiveRightPaneMode === "swarm") {
                    setInspectorOpen(false);
                  } else {
                    setRightPaneMode("swarm");
                    setInspectorOpen(true);
                  }
                }}
                contextEnabled={contextPluginEnabled}
                contextPaneActive={
                  inspectorOpen && effectiveRightPaneMode === "context"
                }
                contextRefreshNonce={contextRefreshNonce}
                onFocusContext={() => {
                  if (inspectorOpen && effectiveRightPaneMode === "context") {
                    setInspectorOpen(false);
                  } else {
                    setRightPaneMode("context");
                    setInspectorOpen(true);
                  }
                }}
                onOpenContextModal={() => setContextQuickModalOpen(true)}
              />
            </ResizablePanel>

            {inspectorOpen && !compact && (
              <>
                <ResizableHandle withHandle />
                <ResizablePanel defaultSize="38%" minSize="360px">
                  {inspector}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        )}
      </main>

      {mainView.kind === "chat" && compact && inspectorOpen && (
        <Dialog open onOpenChange={setInspectorOpen}>
          <DialogContent className="inset-y-0 right-0 left-auto top-0 h-dvh w-full max-w-full translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none p-0 sm:max-w-lg">
            <DialogHeader className="px-4 py-3"><DialogTitle>实验工作区</DialogTitle></DialogHeader>
            {inspector}
          </DialogContent>
        </Dialog>
      )}

      {/* /context Quick Modal */}
      {contextPluginEnabled && (
        <ContextQuickModal
          open={contextQuickModalOpen}
          onOpenChange={setContextQuickModalOpen}
          sessionId={
            activeSession && !activeSession.localDraft ? activeSession.id : null
          }
          workspaceDir={activeContextWorkspaceDir}
          refreshNonce={contextRefreshNonce}
          isStreaming={Boolean(
            activeSession?.messages.some(
              (m) => m.isStreaming || m.sendStatus === "retrying"
            )
          )}
          onOpenFullPanel={() => {
            setContextQuickModalOpen(false);
            setMainView({ kind: "chat" });
            setRightPaneMode("context");
            setInspectorOpen(true);
          }}
        />
      )}

      {/* Settings Modal */}
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onUpdated={() => {
          void handleRefreshModels();
          setContextRefreshNonce((nonce) => nonce + 1);
        }}
      />
    </div>
  );
}
