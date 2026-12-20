"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import type {
  ProvidersStateResponse,
  SwarmMemberModel,
  SwarmMemberState,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { ModelProviderIcon } from "../model-provider-icon";

interface SwarmModelSwitcherProps {
  memberName: string;
  memberState: SwarmMemberState;
  currentModel: SwarmMemberModel | null;
  providersState?: ProvidersStateResponse | null;
  onSwitchModel: (provider: string, model: string) => Promise<void>;
  compact?: boolean;
}

interface SelectableModelOption {
  key: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  isCurrent: boolean;
}

export function SwarmModelSwitcher({
  memberName,
  memberState,
  currentModel,
  providersState,
  onSwitchModel,
  compact = false,
}: SwarmModelSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const canSwitch = memberState === "waiting" || memberState === "stopped";

  const options = useMemo<SelectableModelOption[]>(() => {
    const items: SelectableModelOption[] = [];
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
          isCurrent:
            currentModel?.provider === provider.id &&
            currentModel?.model === m.id,
        });
      }
    }

    if (currentModel?.provider && currentModel?.model) {
      const currentKey = `${currentModel.provider}::${currentModel.model}`;
      if (!seen.has(currentKey)) {
        items.unshift({
          key: currentKey,
          providerId: currentModel.provider,
          providerName: currentModel.provider,
          modelId: currentModel.model,
          modelName: currentModel.model,
          isCurrent: true,
        });
      }
    }

    return items;
  }, [providersState, currentModel]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleSelect = async (option: SelectableModelOption) => {
    if (switchingKey !== null) return;
    if (option.isCurrent) {
      setOpen(false);
      return;
    }
    setSwitchingKey(option.key);
    setErrorMsg(null);
    try {
      await onSwitchModel(option.providerId, option.modelId);
      setOpen(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "切换模型失败，请稍后重试。"
      );
    } finally {
      setSwitchingKey(null);
    }
  };

  const label = currentModel
    ? compact
      ? currentModel.model
      : `${currentModel.provider} / ${currentModel.model}`
    : "默认模型";

  return (
    <div
      ref={containerRef}
      className="relative inline-flex"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        disabled={!canSwitch}
        onClick={(e) => {
          e.stopPropagation();
          if (!canSwitch) return;
          setErrorMsg(null);
          setOpen((v) => !v);
        }}
        title={
          canSwitch
            ? `点击切换 ${memberName} 的模型`
            : memberState === "working"
              ? "运行中暂不可切换模型，待进入 waiting 状态后可切换"
              : "已终止成员无法切换模型"
        }
        className={cn(
          "inline-flex max-w-[210px] items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
          canSwitch
            ? "border-border bg-secondary/70 text-foreground/85 hover:border-brand/45 hover:bg-secondary cursor-pointer"
            : "border-border/60 bg-muted/40 text-muted-foreground cursor-default opacity-80",
          open && "border-brand/60 bg-secondary"
        )}
      >
        <ModelProviderIcon
          providerId={currentModel?.provider ?? null}
          modelId={currentModel?.model ?? null}
          className="size-3 shrink-0"
        />
        <span className="truncate">{label}</span>
        {canSwitch && (
          <ChevronDown className="size-2.5 shrink-0 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`切换 ${memberName} 模型`}
          className="absolute right-0 top-full z-50 mt-1.5 w-[272px] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95 duration-150"
        >
          <div className="border-b border-border/70 px-3 py-2">
            <p className="text-xs font-medium text-foreground">
              切换 {memberName} 模型
            </p>
            <p className="text-[10px] text-muted-foreground">
              保留当前对话上下文，下一轮生效
            </p>
          </div>

          {errorMsg && (
            <div className="mx-2 mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
              {errorMsg}
            </div>
          )}

          {options.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-muted-foreground">
              暂无其他已配置的模型
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto p-1.5">
              {options.map((opt) => {
                const isSwitching = switchingKey === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={switchingKey !== null}
                    onClick={() => void handleSelect(opt)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                      opt.isCurrent
                        ? "bg-accent/70 text-foreground"
                        : "text-foreground/90 hover:bg-accent/55"
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <ModelProviderIcon
                        providerId={opt.providerId}
                        modelId={opt.modelId}
                        className="size-3.5 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[11px]">
                          {opt.modelName}
                        </p>
                        <p className="truncate font-mono text-[10px] text-muted-foreground">
                          {opt.providerId}
                        </p>
                      </div>
                    </div>
                    {isSwitching ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-brand" />
                    ) : opt.isCurrent ? (
                      <Check className="size-3.5 shrink-0 text-brand" />
                    ) : null}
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
