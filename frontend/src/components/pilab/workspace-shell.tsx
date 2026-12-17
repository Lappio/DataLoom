"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
  fetchWorkspaceFiles,
  saveProviderConfig,
  streamSessionChat,
  uploadSessionFile,
} from "@/lib/api";
import type {
  BackendHealth,
  ChatMessage,
  Profile,
  ProvidersStateResponse,
  SessionRecord,
} from "@/lib/types";
import { ChatPane } from "./chat-pane";
import { InspectorPane, type InspectorTab } from "./inspector-pane";
import { SessionSidebar } from "./session-sidebar";
import { SettingsDialog } from "./settings-dialog";

function basenameFromPath(dirPath: string): string {
  const cleaned = dirPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned || "临时会话";
}

function nowTimeStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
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
    files: [],
  };
}

export function PiLabWorkspace() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [defaultMode, setDefaultMode] = useState<Profile>("full");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("report");
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const [providersState, setProvidersState] =
    useState<ProvidersStateResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [draft, setDraft] = useState("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const streams = useRef(new Map<string, AbortController>());
  const creatingSessionRef = useRef(false);

  // Open local workspace folder dialog & Settings dialog
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderInput, setFolderInput] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? null;
  const inspectorSession = useMemo(
    () => activeSession ?? createEmptySessionPlaceholder(defaultMode),
    [activeSession, defaultMode]
  );

  // Sync dark/light class onto <html>
  useEffect(() => {
    const saved = window.localStorage.getItem("pilab-theme");
    if (saved === "light" || saved === "dark") {
      setTheme(saved);
      document.documentElement.classList.toggle("dark", saved === "dark");
    } else {
      document.documentElement.classList.add("dark");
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
    listSavedSessions().then(records => {
      if (cancelled) return;
      setSessions(prev => [
        ...records.filter(item => !prev.some(s => s.id === item.sessionId)).map(item => ({
          id: item.sessionId, title: item.title || "新数据科学对话",
          workspaceDir: item.workspaceDir, workspaceName: basenameFromPath(item.workspaceDir) === item.sessionId ? "临时会话" : basenameFromPath(item.workspaceDir),
          mode: item.mode, updatedAt: new Date(item.updatedAt).toLocaleTimeString("zh-CN", {
            hour: "2-digit", minute: "2-digit",
          }),
          messages: [], plan: null, artifacts: [], experiments: [], metrics: null,
          reportMarkdown: null, files: [],
        })),
        ...prev,
      ]);
    }).catch(() => { /* Keep local sessions available while reconnecting. */ });
    return () => { cancelled = true; };
  }, [online]);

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
    (providersState?.hasConfiguredAuth ? providersState.activeProvider : null) ??
    (health?.hasConfiguredAuth ? health.provider : null);
  const selectedModel =
    (providersState?.hasConfiguredAuth ? providersState.activeModel : null) ??
    (health?.hasConfiguredAuth ? health.model : null);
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
    async (sessionId: string, workspaceDir?: string, history = false) => {
      try {
        const [state, filesResp] = await Promise.all([
          fetchSessionState(sessionId, workspaceDir, history),
          fetchWorkspaceFiles(sessionId, workspaceDir),
        ]);

        const reportArtifact = state.artifacts.find((a) => a.kind === "report");
        const reportPath = reportArtifact?.path ?? "reports/analysis_report.md";
        const reportText = !reportArtifact && state.hasDefaultReport === false ? null : await fetchSessionTextFile(
          sessionId,
          reportPath,
          state.workspaceDir
        );

        updateSession(sessionId, (prev) => ({
          ...prev,
          workspaceDir: state.workspaceDir || prev.workspaceDir,
          messages: prev.messages.length ? prev.messages : state.messages ?? prev.messages,
          plan: state.plan,
          artifacts: state.artifacts.length > 0 ? state.artifacts : prev.artifacts,
          experiments:
            state.experiments.length > 0 ? state.experiments : prev.experiments,
          metrics: state.metrics ?? prev.metrics,
          reportMarkdown: reportText ?? prev.reportMarkdown,
          files: filesResp.entries,
        }));
      } catch {
        // Backend offline or session not yet materialized
      }
    },
    [updateSession]
  );

  const createNewSession = useCallback(
    async (explicitWorkspaceDir?: string) => {
      const id = `web_${Date.now()}`;
      const mode = defaultMode;
      let resolvedDir = explicitWorkspaceDir?.trim() || "";
      let initialFiles: SessionRecord["files"] = [];

      try {
        const { provider, model } = selectedModelRef.current;
        const created = await createBackendSession({
          sessionId: id,
          ...(resolvedDir ? { workspaceDir: resolvedDir } : {}),
          ...(provider && model ? { provider, model } : {}),
          ...capabilities(mode),
        });
        resolvedDir = created.workspaceDir;
        const listed = await fetchWorkspaceFiles(id, resolvedDir);
        initialFiles = listed.entries;
      } catch {
        resolvedDir = resolvedDir || `workspace/${id}`;
      }

      const workspaceName = explicitWorkspaceDir?.trim()
        ? basenameFromPath(resolvedDir)
        : "临时会话";

      const newSession: SessionRecord = {
        id,
        title: explicitWorkspaceDir?.trim()
          ? `${workspaceName} 分析对话`
          : "新数据科学对话",
        workspaceDir: resolvedDir,
        workspaceName,
        mode,
        updatedAt: nowTimeStr(),
        messages: [],
        plan: null,
        artifacts: [],
        experiments: [],
        metrics: null,
        reportMarkdown: null,
        files: initialFiles,
      };

      setSessions((prev) => [newSession, ...prev]);
      setActiveSessionId(id);
      setInspectorTab(initialFiles.length > 0 ? "files" : "plan");
    },
    [defaultMode]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      updateSession(sessionId, (prev) => ({ ...prev, deletion: "pending" }));
      streams.current.get(sessionId)?.abort();
      try {
        await deleteBackendSession(sessionId);
      } catch {
        updateSession(sessionId, (prev) => ({ ...prev, deletion: "failed" }));
        return;
      }
      const next = sessions.find((s) => s.id !== sessionId && s.deletion !== "pending");
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setActiveSessionId((current) =>
        current === sessionId ? (next?.id ?? null) : current
      );
    },
    [sessions, updateSession]
  );

  const handleSend = useCallback(async () => {
    if (
      creatingSessionRef.current ||
      (activeSession &&
        (activeSession.deletion === "pending" ||
          streams.current.has(activeSession.id)))
    ) {
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed && pendingFiles.length === 0) return;

    // If no session exists yet, spin up a live session seamlessly
    let targetSession = activeSession;
    const controller = new AbortController();
    if (!targetSession) {
      creatingSessionRef.current = true;
      try {
        const id = `web_${Date.now()}`;
        let resolvedDir = `workspace/${id}`;
        try {
          const { provider, model } = selectedModelRef.current;
          const created = await createBackendSession({
            sessionId: id,
            ...(provider && model ? { provider, model } : {}),
            ...capabilities(defaultMode),
          });
          resolvedDir = created.workspaceDir;
        } catch {
          // Fallback when backend isn't started yet
        }
        const createdSession: SessionRecord = {
          id,
          title: trimmed.slice(0, 18) || "新分析任务",
          workspaceDir: resolvedDir,
          workspaceName: "临时会话",
          mode: defaultMode,
          updatedAt: nowTimeStr(),
          messages: [],
          plan: null,
          artifacts: [],
          experiments: [],
          metrics: null,
          reportMarkdown: null,
          files: [],
        };
        targetSession = createdSession;
        streams.current.set(id, controller);
        setSessions((prev) => [createdSession, ...prev]);
        setActiveSessionId(id);
      } finally {
        creatingSessionRef.current = false;
      }
    } else {
      streams.current.set(targetSession.id, controller);
    }

    const sid = targetSession.id;
    const filesToUpload = [...pendingFiles];
    setDraft("");
    setPendingFiles([]);

    // 1. Upload attached CSV/Excel files first
    const uploadedNames: string[] = [];
    for (const file of filesToUpload) {
      try {
        const res = await uploadSessionFile(
          sid,
          file,
          targetSession.workspaceDir.startsWith("workspace/")
            ? undefined
            : targetSession.workspaceDir,
          controller.signal
        );
        uploadedNames.push(res.filename);
      } catch {
        uploadedNames.push(file.name);
      }
      // A deletion during upload must not start a new chat after DELETE completes.
      if (controller.signal.aborted) {
        if (streams.current.get(sid) === controller) streams.current.delete(sid);
        return;
      }
    }

    const finalPrompt =
      uploadedNames.length > 0
        ? `Uploaded dataset file(s) in workspace: ${uploadedNames.join(", ")}.\n\n${trimmed || "请先概览数据集并制定完整数据科学分析计划。"}`
        : trimmed;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      content: trimmed || `已上传数据集：${uploadedNames.join(", ")}`,
      attachments: uploadedNames.length > 0 ? uploadedNames : undefined,
      createdAt: nowTimeStr(),
    };

    const asstId = `a_${Date.now() + 1}`;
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
      title:
        prev.messages.length === 0 && trimmed
          ? trimmed.slice(0, 22)
          : prev.title,
      updatedAt: nowTimeStr(),
      messages: [...prev.messages, userMsg, asstMsg],
    }));

    const reasoningStartRef = { ts: 0 };

    try {
      const { provider, model } = selectedModelRef.current;
      await streamSessionChat(
        {
          sessionId: sid,
          prompt: finalPrompt,
          workspaceDir: targetSession.workspaceDir.startsWith("workspace/")
            ? undefined
            : targetSession.workspaceDir,
          ...(provider && model ? { provider, model } : {}),
          ...capabilities(targetSession.mode),
          signal: controller.signal,
        },
        (ev) => {
          if (ev.type === "thinking_delta") {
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
            updateSession(sid, (prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === asstId
                  ? {
                      ...m,
                      toolCalls: (m.toolCalls ?? []).map((tc) =>
                        tc.id === ev.toolCallId
                          ? {
                              ...tc,
                              state: ev.isError ? "output-error" : "output-available",
                              outputText: ev.isError ? undefined : ev.text,
                              errorText: ev.isError ? ev.text : undefined,
                              details: ev.details,
                            }
                          : tc
                      ),
                    }
                  : m
              ),
            }));
          } else if (ev.type === "plan_update") {
            updateSession(sid, (prev) => ({ ...prev, plan: ev.plan }));
            setInspectorTab("plan");
          } else if (ev.type === "artifact_registered") {
            updateSession(sid, (prev) => ({ ...prev, artifacts: ev.artifacts }));
            if (ev.artifact.kind === "report") {
              setInspectorTab("report");
            } else if (ev.artifact.kind === "figure") {
              setInspectorTab("artifacts");
            }
          } else if (ev.type === "metrics" || ev.type === "done") {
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
                        ev.type === "done" && !m.content && ev.finalText
                          ? ev.finalText
                          : m.content,
                    }
                  : m
              ),
            }));
          } else if (ev.type === "error") {
            updateSession(sid, (prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === asstId
                  ? {
                      ...m,
                      isStreaming: false,
                      isReasoningStreaming: false,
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

      if (controller.signal.aborted) return;
      void refreshSessionWorkspaceState(
        sid,
        targetSession.workspaceDir.startsWith("workspace/")
          ? undefined
          : targetSession.workspaceDir
      );
    } catch (err) {
      const isAbort = controller.signal.aborted;
      updateSession(sid, (prev) => ({
        ...prev,
        messages: prev.messages.map((m) =>
          m.id === asstId
            ? {
                ...m,
                isStreaming: false,
                isReasoningStreaming: false,
                content: isAbort
                  ? `${m.content}\n\n_(已手动停止生成)_`
                  : `无法连接 PiLab 后端服务（\`http://127.0.0.1:3001\`）。\n\n请先运行 \`npm --prefix backend run dev\` 启动后端 SSE 服务（Python 计算底座会在首次执行代码时自动懒加载）。\n\n> 错误详情：${err instanceof Error ? err.message : String(err)}`,
              }
            : m
        ),
      }));
    } finally {
      if (streams.current.get(sid) === controller) streams.current.delete(sid);
    }
  }, [
    activeSession,
    defaultMode,
    draft,
    pendingFiles,
    refreshSessionWorkspaceState,
    updateSession,
  ]);

  const handleStop = useCallback(() => {
    if (activeSession) {
      streams.current.get(activeSession.id)?.abort();
    }
  }, [activeSession]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      {/* Column 1: Left Sessions & Projects Sidebar */}
      {!sidebarCollapsed && (
        <SessionSidebar
          sessions={sessions}
          activeSessionId={activeSession?.id ?? null}
          theme={theme}
          defaultMode={defaultMode}
          health={health}
          onSelectSession={(id) => {
            setActiveSessionId(id);
            const found = sessions.find((s) => s.id === id);
            if (found) {
              refreshSessionWorkspaceState(
                found.id,
                found.workspaceDir.startsWith("workspace/")
                  ? undefined
                  : found.workspaceDir,
                !found.messages.length
              );
            }
          }}
          onNewTempSession={() => createNewSession()}
          onOpenFolderDialog={() => setFolderDialogOpen(true)}
          onDeleteSession={handleDeleteSession}
          onToggleTheme={handleToggleTheme}
          onToggleDefaultMode={setDefaultMode}
          onCollapse={() => setSidebarCollapsed(true)}
          onJumpToMetrics={() => {
            setInspectorOpen(true);
            setInspectorTab("experiments");
          }}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {/* Columns 2 & 3: Resizable Chat + Workspace Inspector */}
      <main className="flex-1 min-w-0 h-full">
        <ResizablePanelGroup orientation="horizontal" className="h-full w-full">
          <ResizablePanel defaultSize={inspectorOpen ? 50 : 100} minSize={34}>
            <ChatPane
              session={activeSession}
              health={health}
              providersState={providersState}
              modelsLoading={modelsLoading}
              isStreaming={Boolean(
                activeSession?.messages.some((m) => m.isStreaming)
              )}
              sidebarCollapsed={sidebarCollapsed}
              inspectorOpen={inspectorOpen}
              pendingFiles={pendingFiles}
              draft={draft}
              onDraftChange={setDraft}
              onAddFiles={(files) =>
                setPendingFiles((prev) => [...prev, ...files])
              }
              onRemovePendingFile={(idx) =>
                setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
              }
              onSend={handleSend}
              onStop={handleStop}
              onSelectModel={handleSelectModel}
              onRefreshModels={handleRefreshModels}
              onExpandSidebar={() => setSidebarCollapsed(false)}
              onToggleInspector={() => setInspectorOpen((v) => !v)}
              onOpenFolderDialog={() => setFolderDialogOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </ResizablePanel>

          {inspectorOpen && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel defaultSize={50} minSize={28}>
                <InspectorPane
                  session={inspectorSession}
                  activeTab={inspectorTab}
                  onTabChange={setInspectorTab}
                  onRefresh={() => {
                    if (activeSession) {
                      refreshSessionWorkspaceState(
                        activeSession.id,
                        activeSession.workspaceDir.startsWith("workspace/")
                          ? undefined
                          : activeSession.workspaceDir
                      );
                    }
                  }}
                  onUseFileInPrompt={(filename) => {
                    setDraft(
                      `请概览 ${filename}，然后完成 EDA、防泄漏建模与带图分析报告。`
                    );
                  }}
                />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      </main>

      {/* Open Local Folder Dialog (Antigravity-style decoupled workspaceDir) */}
      <Dialog open={folderDialogOpen} onOpenChange={setFolderDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderOpen className="size-4 text-brand" />
              打开本地数据工作区目录
            </DialogTitle>
            <DialogDescription>
              输入任意本地文件夹路径作为本次会话的 <code className="font-mono">workspaceDir</code>。
              Agent 与 Python Kernel 将直接在该目录读写文件；留空则创建隔离的临时会话目录。
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Input
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              placeholder="例如 D:\04_Projects\my_dataset_folder"
              className="font-mono text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setFolderDialogOpen(false);
                  createNewSession(folderInput);
                }
              }}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setFolderDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              className="bg-brand text-brand-foreground hover:bg-brand/90"
              onClick={() => {
                setFolderDialogOpen(false);
                createNewSession(folderInput);
              }}
            >
              打开并新建会话
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Settings Modal */}
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onUpdated={() => {
          void handleRefreshModels();
        }}
      />
    </div>
  );
}
