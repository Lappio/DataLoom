"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ProviderConfigItem } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ProviderSavePayload {
  providerId: string;
  apiKey?: string;
  modelId?: string;
  baseUrl?: string;
  apiProtocol?: string;
  contextWindow?: number;
  setAsDefault?: boolean;
}

interface SettingsProviderDetailProps {
  /** Existing catalog/configured provider, or null when adding a brand-new custom endpoint. */
  provider: ProviderConfigItem | null;
  isActiveProvider: boolean;
  defaultModelId: string;
  saving: boolean;
  backendReady: boolean;
  onBack: () => void;
  onSave: (payload: ProviderSavePayload) => Promise<void>;
  onDisconnect: (provider: ProviderConfigItem) => Promise<void>;
  onRefresh: () => void;
}

const API_PROTOCOL_OPTIONS = [
  { value: "openai-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
];

export function SettingsProviderDetail({
  provider,
  isActiveProvider,
  defaultModelId,
  saving,
  backendReady,
  onBack,
  onSave,
  onDisconnect,
  onRefresh,
}: SettingsProviderDetailProps) {
  const isCustomMode = provider === null || Boolean(provider.isCustom);
  const isOAuthOnly =
    provider !== null &&
    !isCustomMode &&
    provider.supportsApiKey === false &&
    Boolean(provider.supportsOAuth);

  const [customProviderId, setCustomProviderId] = useState(
    provider?.id ?? "custom-openai"
  );
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiProtocol, setApiProtocol] = useState(
    provider?.apiProtocol || "openai-completions"
  );
  const [customModelId, setCustomModelId] = useState(
    defaultModelId || provider?.models[0]?.id || ""
  );
  const [customContextWindow, setCustomContextWindow] = useState("");
  const configuredContextWindow = provider?.models.find((model) => model.id === customModelId.trim())?.contextWindow;
  const [selectedModel, setSelectedModel] = useState(
    defaultModelId || provider?.models[0]?.id || ""
  );
  const [modelFilter, setModelFilter] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const filteredModels = useMemo(() => {
    if (!provider) return [];
    const q = modelFilter.trim().toLowerCase();
    if (!q) return provider.models;
    return provider.models.filter(
      (m) =>
        m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    );
  }, [provider, modelFilter]);

  const effectiveSelectedModel = useMemo(() => {
    if (!provider || provider.models.length === 0) return "";
    if (provider.models.some((m) => m.id === selectedModel)) {
      return selectedModel;
    }
    return provider.models[0]?.id ?? "";
  }, [provider, selectedModel]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (isCustomMode) {
      const pid = customProviderId.trim();
      const url = baseUrl.trim();
      const mid = customModelId.trim();
      if (!pid) {
        setLocalError("请输入提供商标识（例如 custom-openai）。");
        return;
      }
      if (!url) {
        setLocalError("请输入自定义 Base URL（例如 https://api.openai.com/v1）。");
        return;
      }
      if (!mid) {
        setLocalError("请输入模型 ID（例如 deepseek-chat 或 gpt-4o）。");
        return;
      }
      await onSave({
        providerId: pid,
        baseUrl: url,
        apiProtocol,
        modelId: mid,
        ...(customContextWindow.trim() ? { contextWindow: Number(customContextWindow) } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        setAsDefault: true,
      });
      setApiKey("");
      return;
    }

    if (!provider) return;

    if (isOAuthOnly) {
      if (!provider.configured) {
        setLocalError("该提供商需要通过 OAuth 订阅方式登录认证。");
        return;
      }
      await onSave({
        providerId: provider.id,
        ...(effectiveSelectedModel ? { modelId: effectiveSelectedModel } : {}),
        setAsDefault: true,
      });
      return;
    }

    const trimmedKey = apiKey.trim();
    if (!trimmedKey && !provider.configured) {
      setLocalError(`请输入 ${provider.name} 的 API Key。`);
      return;
    }

    await onSave({
      providerId: provider.id,
      ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      ...(effectiveSelectedModel ? { modelId: effectiveSelectedModel } : {}),
      setAsDefault: true,
    });
    setApiKey("");
  };

  const title = isCustomMode
    ? provider?.name ?? "自定义 OpenAI 兼容端点"
    : provider.name;

  return (
    <div className="space-y-4">
      {/* Back navigation + provider header */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 -ml-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
        >
          <ChevronLeft className="size-3.5" />
          <span>提供商</span>
        </button>

        <div className="flex items-center gap-1.5">
          {isActiveProvider && provider?.configured && (
            <Badge className="bg-brand/15 text-brand border border-brand/30 text-[10px]">
              当前使用
            </Badge>
          )}
          {provider?.configured ? (
            <Badge
              variant="secondary"
              className="gap-1 text-[10px] text-emerald-600 dark:text-emerald-400"
            >
              <CheckCircle2 className="size-3" />
              已连接
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="text-[10px] text-muted-foreground"
            >
              未配置
            </Badge>
          )}
        </div>
      </div>

      {/* Main form card */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-border bg-card p-4 space-y-4"
      >
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            {provider && (
              <span className="font-mono text-[11px] text-muted-foreground">
                {provider.id}
              </span>
            )}
          </div>
          {provider?.accountLabel && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              账号：{provider.accountLabel}
            </p>
          )}
          {provider?.description && !provider.accountLabel && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {provider.description}
            </p>
          )}
        </div>

        {localError && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {localError}
          </div>
        )}

        {/* Custom Endpoint fields */}
        {isCustomMode && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">
                  提供商标识 (ID)
                </label>
                <Input
                  value={customProviderId}
                  onChange={(e) => setCustomProviderId(e.target.value)}
                  disabled={Boolean(provider?.isCustom)}
                  placeholder="custom-openai"
                  className="h-8 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">
                  API 协议
                </label>
                <select
                  value={apiProtocol}
                  onChange={(e) => setApiProtocol(e.target.value)}
                  className="flex h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {API_PROTOCOL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Globe className="size-3" />
                <span>Base URL</span>
              </label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="h-8 font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-muted-foreground">
                模型 ID
              </label>
              <Input
                value={customModelId}
                onChange={(e) => setCustomModelId(e.target.value)}
                placeholder="例如 deepseek-chat / gpt-4o"
                className="h-8 font-mono text-xs"
              />
              {provider && provider.models.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {provider.models.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setCustomModelId(m.id)}
                      className={cn(
                        "rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer",
                        customModelId === m.id
                          ? "border-brand/50 bg-brand/10 text-brand"
                          : "border-border bg-muted/50 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {m.id}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label className="block space-y-1.5 text-[11px] font-medium text-muted-foreground">
              <span>上下文窗口（tokens）</span>
              <Input
                type="number"
                min={1}
                step={1}
                value={customContextWindow}
                onChange={(e) => setCustomContextWindow(e.target.value)}
                placeholder={String(configuredContextWindow ?? 128_000)}
                className="h-8 font-mono text-xs"
              />
            </label>
          </div>
        )}

        {/* OAuth-only notice */}
        {isOAuthOnly && !provider.configured && (
          <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck className="size-4 text-brand" />
              <span>使用 OAuth 订阅认证</span>
            </div>
            <p className="leading-relaxed">
              {provider.name} 使用 OAuth 订阅登录，不支持直接填写 API Key。请先在终端运行 Pi 登录认证完成授权，然后点击下方刷新状态。
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRefresh}
              className="h-7 gap-1.5 text-xs"
            >
              <RefreshCw className="size-3" />
              刷新授权状态
            </Button>
          </div>
        )}

        {/* Built-in provider model selector */}
        {!isCustomMode && provider && provider.models.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-muted-foreground">
                默认模型（共 {provider.models.length} 个）
              </label>
            </div>
            {provider.models.length > 12 && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                <Input
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  placeholder="筛选模型..."
                  className="h-7 pl-7 text-xs"
                />
              </div>
            )}
            <select
              value={effectiveSelectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="flex h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            >
              {filteredModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}
                </option>
              ))}
              {filteredModels.length === 0 && (
                <option value={effectiveSelectedModel} disabled>
                  无匹配模型
                </option>
              )}
            </select>
          </div>
        )}

        {/* API Key input (for standard API key providers & custom endpoints) */}
        {!isOAuthOnly && (
          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <KeyRound className="size-3" />
              <span>
                API Key
                {provider?.configured ? "（已保存，留空保持不变）" : ""}
              </span>
            </label>
            <div className="relative">
              <Input
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  provider?.configured
                    ? "••••••••••••••••（已配置）"
                    : provider?.placeholder || "sk-..."
                }
                className="h-8 pr-8 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="切换 API Key 可见性"
              >
                {showKey ? (
                  <EyeOff className="size-3.5" />
                ) : (
                  <Eye className="size-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div>
            {provider?.configured && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => onDisconnect(provider)}
                className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
                <span>断开连接</span>
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onBack}
              className="h-8 px-3 text-xs"
            >
              取消
            </Button>

            {(!isOAuthOnly || provider.configured) && (
              <Button
                type="submit"
                size="sm"
                disabled={saving || !backendReady}
                className="h-8 bg-brand px-3.5 text-xs text-brand-foreground hover:bg-brand/90"
              >
                {saving ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : provider?.configured && !apiKey.trim() && !isCustomMode ? (
                  "设为默认"
                ) : (
                  "保存并启用"
                )}
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
