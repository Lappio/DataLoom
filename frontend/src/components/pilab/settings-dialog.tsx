"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Trash2,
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
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  fetchProvidersState,
  removeProviderCredential,
  saveProviderConfig,
} from "@/lib/api";
import type { ProviderConfigItem, ProvidersStateResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: () => void;
}

const FALLBACK_PROVIDERS: ProviderConfigItem[] = [
  {
    id: "opencode-go",
    name: "OpenCode Go",
    description: "Multi-model gateway (Claude, MiniMax, Qwen, GLM) via OpenCode Go API key",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    models: [],
  },
  {
    id: "deepseek",
    name: "DeepSeek (API)",
    description: "Official DeepSeek API models with high cost efficiency",
    placeholder: "sk-...",
    configured: false,
    authSource: null,
    models: [],
  },
];

export function SettingsDialog({
  open,
  onOpenChange,
  onUpdated,
}: SettingsDialogProps) {
  const [data, setData] = useState<ProvidersStateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await fetchProvidersState();
      setData(resp);
      setSelectedModels((prev) => {
        const next = { ...prev };
        for (const p of resp.providers) {
          if (!next[p.id]) {
            if (resp.defaultProvider === p.id && resp.defaultModel) {
              next[p.id] = resp.defaultModel;
            } else if (resp.activeProvider === p.id && resp.activeModel) {
              next[p.id] = resp.activeModel;
            } else if (p.models[0]) {
              next[p.id] = p.models[0].id;
            }
          }
        }
        return next;
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Unable to reach PiLab backend (http://127.0.0.1:3001)."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setStatusMsg(null);
      loadProviders();
    }
  }, [open, loadProviders]);

  const handleSave = async (provider: ProviderConfigItem) => {
    const keyVal = (apiKeys[provider.id] ?? "").trim();
    const modelId = selectedModels[provider.id] || provider.models[0]?.id;

    if (!keyVal && !provider.configured) {
      setErrorMsg(`Please enter an API key for ${provider.name}.`);
      return;
    }

    setSavingId(provider.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await saveProviderConfig({
        providerId: provider.id,
        ...(keyVal ? { apiKey: keyVal } : {}),
        ...(modelId ? { modelId } : {}),
        setAsDefault: true,
      });
      setData(updated);
      setApiKeys((prev) => ({ ...prev, [provider.id]: "" }));
      setStatusMsg(
        `Saved to Pi native config & activated ${updated.activeProvider}/${updated.activeModel}.`
      );
      onUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingId(null);
    }
  };

  const handleDisconnect = async (provider: ProviderConfigItem) => {
    setSavingId(provider.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await removeProviderCredential(provider.id);
      setData(updated);
      setStatusMsg(`Disconnected ${provider.name} from auth.json.`);
      onUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingId(null);
    }
  };

  const providers = data?.providers ?? FALLBACK_PROVIDERS;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl p-0 gap-0 overflow-hidden">
        <div className="flex h-[540px] max-h-[82vh]">
          {/* Left Settings Navigation */}
          <div className="w-44 shrink-0 border-r border-border bg-sidebar p-3 flex flex-col justify-between">
            <div className="space-y-1">
              <p className="px-2.5 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Settings
              </p>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg bg-sidebar-accent px-2.5 py-2 text-xs font-medium text-sidebar-accent-foreground"
              >
                <PlugZap className="size-3.5 text-brand" />
                <span>Providers</span>
              </button>
            </div>

            <div className="px-2 text-[10px] leading-relaxed text-muted-foreground/75">
              <p className="font-medium text-muted-foreground">Pi Native Store</p>
              <p className="mt-0.5 font-mono break-all">
                ~/.pilab/agent/auth.json
              </p>
              <p className="font-mono break-all">
                ~/.pilab/agent/settings.json
              </p>
            </div>
          </div>

          {/* Right Settings Content */}
          <div className="flex flex-1 min-w-0 flex-col bg-background">
            <DialogHeader className="border-b border-border px-5 py-4 text-left">
              <div className="flex items-center justify-between pr-6">
                <div>
                  <DialogTitle className="text-base">Providers</DialogTitle>
                  <DialogDescription className="text-xs mt-0.5">
                    Configure API keys and default models stored natively by Pi.
                  </DialogDescription>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  onClick={loadProviders}
                  disabled={loading}
                  aria-label="Refresh providers"
                >
                  <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                </Button>
              </div>
            </DialogHeader>

            <ScrollArea className="flex-1 min-h-0">
              <div className="p-5 space-y-4">
                {/* Active model summary banner */}
                <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        data?.hasConfiguredAuth ? "bg-emerald-500" : "bg-amber-500"
                      )}
                    />
                    <span className="text-muted-foreground">Active Model:</span>
                    <span className="font-mono font-medium text-foreground">
                      {data?.activeProvider && data?.activeModel
                        ? `${data.activeProvider} / ${data.activeModel}`
                        : "Not configured"}
                    </span>
                  </div>
                  {data?.resolutionSource && data.resolutionSource !== "none" && (
                    <Badge variant="secondary" className="font-mono text-[10px]">
                      via {data.resolutionSource}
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

                {/* Curated Provider Cards */}
                <div className="space-y-3.5">
                  {providers.map((provider) => {
                    const isActive = data?.activeProvider === provider.id && provider.configured;
                    const isSaving = savingId === provider.id;
                    const currentModel =
                      selectedModels[provider.id] ?? provider.models[0]?.id ?? "";

                    return (
                      <div
                        key={provider.id}
                        className={cn(
                          "rounded-xl border p-4 space-y-3 transition-colors",
                          isActive
                            ? "border-brand/50 bg-brand/5"
                            : "border-border bg-card/70"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-semibold">
                                {provider.name}
                              </h3>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {provider.id}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {provider.description}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isActive && (
                              <Badge className="bg-brand/15 text-brand border border-brand/30 text-[10px]">
                                Active
                              </Badge>
                            )}
                            {provider.configured ? (
                              <Badge
                                variant="secondary"
                                className="gap-1 text-[10px] text-emerald-600 dark:text-emerald-400"
                              >
                                <CheckCircle2 className="size-3" />
                                Connected
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-[10px] text-muted-foreground"
                              >
                                Not configured
                              </Badge>
                            )}
                          </div>
                        </div>

                        {/* Model selector */}
                        {provider.models.length > 0 && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Model
                            </label>
                            <select
                              value={currentModel}
                              onChange={(e) =>
                                setSelectedModels((prev) => ({
                                  ...prev,
                                  [provider.id]: e.target.value,
                                }))
                              }
                              className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                            >
                              {provider.models.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.id}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {/* API Key input */}
                        <div className="space-y-1">
                          <label className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                            <KeyRound className="size-3" />
                            <span>
                              API Key{" "}
                              {provider.configured
                                ? "(already stored — leave blank to keep)"
                                : ""}
                            </span>
                          </label>
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1">
                              <Input
                                type={showKey[provider.id] ? "text" : "password"}
                                value={apiKeys[provider.id] ?? ""}
                                onChange={(e) =>
                                  setApiKeys((prev) => ({
                                    ...prev,
                                    [provider.id]: e.target.value,
                                  }))
                                }
                                placeholder={
                                  provider.configured
                                    ? "•••••••••••••••• (stored in auth.json)"
                                    : provider.placeholder
                                }
                                className="h-8 pr-8 font-mono text-xs"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setShowKey((prev) => ({
                                    ...prev,
                                    [provider.id]: !prev[provider.id],
                                  }))
                                }
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                aria-label="Toggle API key visibility"
                              >
                                {showKey[provider.id] ? (
                                  <EyeOff className="size-3.5" />
                                ) : (
                                  <Eye className="size-3.5" />
                                )}
                              </button>
                            </div>

                            <Button
                              type="button"
                              size="sm"
                              disabled={isSaving || !data}
                              onClick={() => handleSave(provider)}
                              className="h-8 bg-brand px-3 text-xs text-brand-foreground hover:bg-brand/90"
                            >
                              {isSaving ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : provider.configured && !(apiKeys[provider.id] ?? "").trim() ? (
                                "Set Default"
                              ) : (
                                "Save & Activate"
                              )}
                            </Button>

                            {provider.configured && (
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                disabled={isSaving}
                                onClick={() => handleDisconnect(provider)}
                                className="size-8 text-muted-foreground hover:text-destructive"
                                title={`Disconnect ${provider.name}`}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </ScrollArea>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
