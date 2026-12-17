"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Loader2,
  RotateCw,
  Settings2,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BackendHealth, ProvidersStateResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ModelSelectorPopoverProps {
  health: BackendHealth | null;
  providersState?: ProvidersStateResponse | null;
  modelsLoading?: boolean;
  onSelectModel?: (providerId: string, modelId: string) => Promise<void> | void;
  onRefreshModels?: () => Promise<void> | void;
  onOpenSettings: () => void;
}

interface SelectableModel {
  key: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  isActive: boolean;
}

function getProviderAccentClass(providerId: string): string {
  const id = providerId.toLowerCase();
  if (id.includes("deepseek")) return "text-sky-500";
  if (id.includes("google") || id.includes("gemini")) return "text-blue-500";
  if (id.includes("openai") || id.includes("codex")) return "text-emerald-500";
  if (id.includes("anthropic") || id.includes("claude")) return "text-brand";
  if (id.includes("openrouter") || id.includes("groq")) return "text-violet-500";
  return "text-brand";
}

export function ModelSelectorPopover({
  health,
  providersState,
  modelsLoading = false,
  onSelectModel,
  onRefreshModels,
  onOpenSettings,
}: ModelSelectorPopoverProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<"top" | "bottom">("top");
  const [refreshing, setRefreshing] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);

  const activeProvider =
    providersState?.activeProvider ??
    (health?.hasConfiguredAuth ? health.provider : null);
  const activeModel =
    providersState?.activeModel ??
    (health?.hasConfiguredAuth ? health.model : null);

  const models = useMemo<SelectableModel[]>(() => {
    const items: SelectableModel[] = [];
    const seen = new Set<string>();

    for (const provider of providersState?.providers ?? []) {
      if (!provider.configured) continue;
      for (const m of provider.models) {
        const key = `${provider.id}::${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          key,
          providerId: provider.id,
          providerName: provider.name || provider.id,
          modelId: m.id,
          modelName: m.name || m.id,
          isActive: activeProvider === provider.id && activeModel === m.id,
        });
      }
    }

    if (activeProvider && activeModel) {
      const activeKey = `${activeProvider}::${activeModel}`;
      if (!seen.has(activeKey)) {
        const matchedProvider = providersState?.providers.find(
          (p) => p.id === activeProvider
        );
        items.unshift({
          key: activeKey,
          providerId: activeProvider,
          providerName: matchedProvider?.name || activeProvider,
          modelId: activeModel,
          modelName: activeModel,
          isActive: true,
        });
      }
    }

    return items;
  }, [providersState, activeProvider, activeModel]);

  const computePlacement = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const spaceAbove = rect.top;
    const spaceBelow = window.innerHeight - rect.bottom;
    setPlacement(spaceAbove < 320 && spaceBelow > spaceAbove ? "bottom" : "top");
  }, []);

  const triggerRefresh = useCallback(async () => {
    if (!onRefreshModels) return;
    setRefreshing(true);
    setErrorMsg(null);
    try {
      await onRefreshModels();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "刷新模型列表失败，请稍后重试。"
      );
    } finally {
      setRefreshing(false);
    }
  }, [onRefreshModels]);

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    computePlacement();
    setErrorMsg(null);
    setOpen(true);
    if (!providersState && !modelsLoading) {
      void triggerRefresh();
    }
  };

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleResize = () => computePlacement();

    activeItemRef.current?.scrollIntoView({ block: "nearest" });

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, computePlacement]);

  const handleSelect = async (item: SelectableModel) => {
    if (switchingKey !== null) return;
    if (item.isActive) {
      setOpen(false);
      return;
    }
    if (!onSelectModel) {
      setOpen(false);
      return;
    }

    setSwitchingKey(item.key);
    setErrorMsg(null);
    try {
      await onSelectModel(item.providerId, item.modelId);
      setOpen(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "切换模型失败，请稍后重试。"
      );
    } finally {
      setSwitchingKey(null);
    }
  };

  const isBusyLoading = modelsLoading || refreshing;

  const pillLabel =
    activeProvider && activeModel
      ? `${activeProvider} / ${activeModel}`
      : health?.status === "ok"
        ? "配置模型..."
        : "选择模型";

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="切换模型"
        className={cn(
          "inline-flex max-w-[280px] items-center gap-1.5 rounded-full bg-secondary/70 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
          open && "bg-secondary text-foreground ring-1 ring-border"
        )}
      >
        <Sparkles className="size-3 shrink-0 text-brand" />
        <span className="truncate">{pillLabel}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="选择模型"
          className={cn(
            "absolute left-0 z-50 w-[332px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95 duration-150",
            placement === "top" ? "bottom-full mb-2" : "top-full mt-2"
          )}
        >
          {/* Header row matching reference card */}
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <span className="text-[13px] font-medium text-foreground">模型</span>
            <button
              type="button"
              onClick={() => void triggerRefresh()}
              disabled={isBusyLoading}
              aria-label="刷新模型列表"
              title="刷新可用模型"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RotateCw
                className={cn("size-3.5", isBusyLoading && "animate-spin")}
              />
            </button>
          </div>

          {errorMsg && (
            <div className="mx-3 mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
              {errorMsg}
            </div>
          )}

          {/* Scrollable list or empty state */}
          {models.length === 0 ? (
            <div className="px-4 pt-2 pb-4 text-center">
              {isBusyLoading ? (
                <div className="flex flex-col items-center gap-2 py-6 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin text-brand" />
                  <span>正在加载可用模型…</span>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 py-4">
                  <div className="flex size-9 items-center justify-center rounded-full bg-secondary text-muted-foreground">
                    <Settings2 className="size-4" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-foreground">
                      尚未配置可用模型
                    </p>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {health?.status === "ok"
                        ? "请先在设置中连接提供商并填写 API Key。"
                        : "当前未检测到后端服务，或尚未配置提供商。"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setOpen(false);
                      onOpenSettings();
                    }}
                    className="mt-1 h-7 rounded-lg bg-brand px-3 text-xs text-brand-foreground hover:bg-brand/90"
                  >
                    打开设置
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div
              role="listbox"
              aria-label="可用模型列表"
              className="max-h-[296px] overflow-y-auto px-2 pb-2"
            >
              {models.map((item) => {
                const isSwitchingThis = switchingKey === item.key;
                return (
                  <button
                    key={item.key}
                    ref={item.isActive ? activeItemRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={item.isActive}
                    disabled={switchingKey !== null}
                    onClick={() => void handleSelect(item)}
                    title={`${item.providerName} · ${item.modelId}`}
                    className={cn(
                      "group flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors",
                      item.isActive
                        ? "bg-accent/70 text-foreground"
                        : "text-foreground/90 hover:bg-accent/60",
                      switchingKey !== null && "cursor-wait opacity-75"
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Sparkles
                        className={cn(
                          "size-4 shrink-0",
                          getProviderAccentClass(item.providerId)
                        )}
                      />
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className={cn(
                            "truncate text-[13px]",
                            item.isActive ? "font-medium" : "font-normal"
                          )}
                        >
                          {item.modelName}
                        </span>
                        <span className="shrink-0 rounded-md bg-secondary/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {item.providerId}
                        </span>
                      </div>
                    </div>

                    <span className="flex shrink-0 items-center">
                      {isSwitchingThis ? (
                        <Loader2 className="size-3.5 animate-spin text-brand" />
                      ) : item.isActive ? (
                        <Check className="size-4 text-foreground" />
                      ) : (
                        <ChevronRight className="size-3.5 text-muted-foreground/55 transition-colors group-hover:text-muted-foreground" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
