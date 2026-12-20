"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  PlugZap,
  Plus,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  fetchProvidersState,
  removeProviderCredential,
  saveProviderConfig,
} from "@/lib/api";
import type { ProviderConfigItem, ProvidersStateResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  SettingsProviderDetail,
  type ProviderSavePayload,
} from "./settings-provider-detail";
import { SettingsProviderPopover } from "./settings-provider-popover";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: () => void;
}

const FALLBACK_PROVIDERS: ProviderConfigItem[] = [
  {
    id: "openai-codex",
    name: "ChatGPT 订阅",
    description: "OpenAI (ChatGPT Plus/Pro)",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    supportsApiKey: false,
    supportsOAuth: true,
    models: [],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    description: "Claude models via Anthropic API",
    placeholder: "sk-ant-...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: true,
    models: [],
  },
  {
    id: "openai",
    name: "OpenAI",
    description: "GPT and reasoning models via OpenAI API",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: true,
    models: [],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    description: "Unified API across major model providers",
    placeholder: "sk-or-...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: true,
    models: [],
  },
  {
    id: "google",
    name: "Google",
    description: "Gemini models via Google AI",
    placeholder: "AIza...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: false,
    models: [],
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    description: "Multi-model gateway via OpenCode Go API key",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: false,
    models: [],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    description: "Official DeepSeek API models",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    supportsApiKey: true,
    supportsOAuth: false,
    models: [],
  },
];

type DetailSelection =
  | { mode: "none" }
  | { mode: "provider"; providerId: string }
  | { mode: "custom" };

export function SettingsDialog({
  open,
  onOpenChange,
  onUpdated,
}: SettingsDialogProps) {
  const [data, setData] = useState<ProvidersStateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [detail, setDetail] = useState<DetailSelection>({ mode: "none" });
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);

  const rightPanelRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await fetchProvidersState();
      setData(resp);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "无法连接 DataLoom 后端服务 (http://127.0.0.1:3001)。"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setStatusMsg(null);
      setErrorMsg(null);
      setDetail({ mode: "none" });
      setAddPopoverOpen(false);
      loadProviders();
    }
  }, [open, loadProviders]);

  const providers = data?.providers ?? FALLBACK_PROVIDERS;

  const configuredProviders = useMemo(
    () => providers.filter((p) => p.configured),
    [providers]
  );

  const selectedProvider = useMemo(() => {
    if (detail.mode !== "provider") return null;
    return providers.find((p) => p.id === detail.providerId) ?? null;
  }, [detail, providers]);

  const handleSaveProvider = async (payload: ProviderSavePayload) => {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await saveProviderConfig(payload);
      setData(updated);
      setStatusMsg(
        updated.activeProvider && updated.activeModel
          ? `已保存并启用 ${updated.activeProvider} / ${updated.activeModel}`
          : "提供商配置已保存。"
      );
      setDetail({ mode: "none" });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnectProvider = async (provider: ProviderConfigItem) => {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await removeProviderCredential(provider.id);
      setData(updated);
      setStatusMsg(`已断开 ${provider.name}。`);
      setDetail({ mode: "none" });
      onUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const getDefaultModelForProvider = (provider: ProviderConfigItem | null) => {
    if (!provider) return "";
    if (data?.defaultProvider === provider.id && data.defaultModel) {
      return data.defaultModel;
    }
    if (data?.activeProvider === provider.id && data.activeModel) {
      return data.activeModel;
    }
    return provider.models[0]?.id ?? "";
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl p-0 gap-0 overflow-hidden">
        <div className="flex h-[540px] max-h-[82vh]">
          {/* Left Settings Navigation */}
          <div className="w-44 shrink-0 border-r border-border bg-sidebar p-3 flex flex-col">
            <div className="space-y-1">
              <p className="px-2.5 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                设置
              </p>
              <button
                type="button"
                onClick={() => {
                  setDetail({ mode: "none" });
                  setAddPopoverOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg bg-sidebar-accent px-2.5 py-2 text-xs font-medium text-sidebar-accent-foreground cursor-pointer"
              >
                <PlugZap className="size-3.5 text-brand" />
                <span>提供商</span>
              </button>
            </div>
          </div>

          {/* Right Settings Content */}
          <div
            ref={rightPanelRef}
            className="relative flex flex-1 min-w-0 flex-col bg-background"
          >
            <DialogHeader className="border-b border-border px-5 py-4 text-left">
              <div className="flex items-center justify-between pr-6">
                <div>
                  <DialogTitle className="text-base">提供商</DialogTitle>
                  <DialogDescription className="text-xs mt-0.5">
                    管理已接入的模型提供商与默认模型配置。
                  </DialogDescription>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  onClick={loadProviders}
                  disabled={loading}
                  aria-label="刷新提供商列表"
                >
                  <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                </Button>
              </div>
            </DialogHeader>

            <ScrollArea className="flex-1 min-h-0">
              <div className="p-5 space-y-4">
                {/* Active model summary banner */}
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        data?.hasConfiguredAuth ? "bg-emerald-500" : "bg-amber-500"
                      )}
                    />
                    <span className="shrink-0 text-muted-foreground">当前模型：</span>
                    <span className="truncate font-mono font-medium text-foreground">
                      {data?.activeProvider && data?.activeModel
                        ? `${data.activeProvider} / ${data.activeModel}`
                        : "未配置"}
                    </span>
                  </div>
                  {configuredProviders.length > 0 && (
                    <Badge variant="secondary" className="shrink-0 text-[10px]">
                      {configuredProviders.length} 个已接入
                    </Badge>
                  )}
                </div>

                {errorMsg && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {errorMsg}
                  </div>
                )}

                {statusMsg && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">
                    {statusMsg}
                  </div>
                )}

                {detail.mode === "none" ? (
                  <div className="space-y-2.5">
                    <h3 className="text-sm font-medium text-foreground">提供商</h3>

                    {/* Clean rounded Providers card matching reference design */}
                    <div className="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
                      {configuredProviders.map((provider) => {
                        const isActive = data?.activeProvider === provider.id;
                        const displayLabel = provider.accountLabel
                          ? `${provider.name} (${provider.accountLabel})`
                          : provider.name;

                        return (
                          <button
                            key={provider.id}
                            type="button"
                            onClick={() => {
                              setErrorMsg(null);
                              setStatusMsg(null);
                              setAddPopoverOpen(false);
                              setDetail({
                                mode: "provider",
                                providerId: provider.id,
                              });
                            }}
                            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/60 cursor-pointer"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-sm text-foreground">
                                {displayLabel}
                              </span>
                              {isActive && (
                                <span className="shrink-0 rounded-full bg-brand/12 px-2 py-0.5 text-[10px] font-medium text-brand">
                                  当前
                                </span>
                              )}
                            </div>
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                          </button>
                        );
                      })}

                      {/* + 添加提供商 row */}
                      <button
                        ref={addButtonRef}
                        type="button"
                        onClick={() => setAddPopoverOpen((prev) => !prev)}
                        aria-expanded={addPopoverOpen}
                        aria-haspopup="listbox"
                        className={cn(
                          "flex w-full items-center gap-2.5 px-4 py-3.5 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground cursor-pointer",
                          addPopoverOpen && "bg-muted/50 text-foreground"
                        )}
                      >
                        <Plus className="size-4 shrink-0" />
                        <span>添加提供商</span>
                      </button>
                    </div>

                    {configuredProviders.length === 0 && !loading && (
                      <p className="px-1 text-xs text-muted-foreground">
                        暂未接入任何模型提供商，点击上方「添加提供商」选择并配置 API Key 或自定义端点。
                      </p>
                    )}
                  </div>
                ) : (
                  <SettingsProviderDetail
                    key={
                      detail.mode === "custom"
                        ? "custom-new"
                        : selectedProvider?.id ?? detail.providerId
                    }
                    provider={detail.mode === "custom" ? null : selectedProvider}
                    isActiveProvider={
                      detail.mode === "provider" &&
                      data?.activeProvider === detail.providerId
                    }
                    defaultModelId={
                      detail.mode === "provider"
                        ? getDefaultModelForProvider(selectedProvider)
                        : ""
                    }
                    saving={saving}
                    backendReady={Boolean(data)}
                    onBack={() => {
                      setErrorMsg(null);
                      setDetail({ mode: "none" });
                    }}
                    onSave={handleSaveProvider}
                    onDisconnect={handleDisconnectProvider}
                    onRefresh={loadProviders}
                  />
                )}
              </div>
            </ScrollArea>

            {/* Floating searchable Add Provider popover */}
            <SettingsProviderPopover
              open={addPopoverOpen && detail.mode === "none"}
              providers={providers}
              triggerRef={addButtonRef}
              containerRef={rightPanelRef}
              onSelectProvider={(provider) => {
                setErrorMsg(null);
                setStatusMsg(null);
                setDetail({ mode: "provider", providerId: provider.id });
              }}
              onSelectCustom={() => {
                setErrorMsg(null);
                setStatusMsg(null);
                setDetail({ mode: "custom" });
              }}
              onClose={() => setAddPopoverOpen(false)}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
