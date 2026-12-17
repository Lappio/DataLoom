"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search } from "lucide-react";
import type { ProviderConfigItem } from "@/lib/types";
import { cn } from "@/lib/utils";

export const CUSTOM_PROVIDER_SENTINEL = "__custom_endpoint__";

interface SettingsProviderPopoverProps {
  open: boolean;
  providers: ProviderConfigItem[];
  triggerRef: React.RefObject<HTMLElement | null>;
  containerRef: React.RefObject<HTMLElement | null>;
  onSelectProvider: (provider: ProviderConfigItem) => void;
  onSelectCustom: () => void;
  onClose: () => void;
}

type PopoverEntry =
  | { kind: "provider"; key: string; label: string; provider: ProviderConfigItem }
  | { kind: "custom"; key: string; label: string };

export function SettingsProviderPopover({
  open,
  providers,
  triggerRef,
  containerRef,
  onSelectProvider,
  onSelectCustom,
  onClose,
}: SettingsProviderPopoverProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [positionStyle, setPositionStyle] = useState<React.CSSProperties>({
    opacity: 0,
  });
  const [listMaxHeight, setListMaxHeight] = useState(260);

  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Reset search state whenever popover opens
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [open]);

  const entries = useMemo<PopoverEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const matchedProviders: PopoverEntry[] = providers
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
        );
      })
      .map((provider) => ({
        kind: "provider",
        key: provider.id,
        label: provider.name,
        provider,
      }));

    const customMatches =
      !q ||
      "自定义".includes(q) ||
      "custom".includes(q) ||
      "openai".includes(q) ||
      "endpoint".includes(q) ||
      "端点".includes(q) ||
      "base url".includes(q);

    if (customMatches) {
      matchedProviders.push({
        kind: "custom",
        key: CUSTOM_PROVIDER_SENTINEL,
        label: "自定义 OpenAI 兼容端点",
      });
    }

    return matchedProviders;
  }, [providers, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Compute anchored position relative to containerRef without clipping
  useLayoutEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const trigger = triggerRef.current;
      const container = containerRef.current;
      if (!trigger || !container) return;

      const tRect = trigger.getBoundingClientRect();
      const cRect = container.getBoundingClientRect();

      const margin = 12;
      const gap = 6;
      const searchHeaderHeight = 56;
      const desiredTotalHeight = 336;
      const popoverWidth = Math.min(320, Math.max(240, cRect.width - margin * 2));

      const spaceAbove = tRect.top - cRect.top - margin - gap;
      const spaceBelow = cRect.bottom - tRect.bottom - margin - gap;

      // Prefer opening above the "+ 添加提供商" row (matching reference design) when room permits
      const openUpward = spaceAbove >= 220 || spaceAbove >= spaceBelow;

      const left = Math.max(
        margin,
        Math.min(tRect.left - cRect.left, cRect.width - popoverWidth - margin)
      );

      if (openUpward) {
        const available = Math.max(150, Math.min(desiredTotalHeight, spaceAbove));
        setListMaxHeight(Math.max(96, available - searchHeaderHeight));
        setPositionStyle({
          position: "absolute",
          left,
          bottom: cRect.bottom - tRect.top + gap,
          width: popoverWidth,
          opacity: 1,
        });
      } else {
        const available = Math.max(150, Math.min(desiredTotalHeight, spaceBelow));
        setListMaxHeight(Math.max(96, available - searchHeaderHeight));
        setPositionStyle({
          position: "absolute",
          left,
          top: tRect.bottom - cRect.top + gap,
          width: popoverWidth,
          opacity: 1,
        });
      }
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, triggerRef, containerRef]);

  // Close on outside click or Escape (capture phase so Escape closes popover before dialog)
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, onClose, triggerRef]);

  // Scroll highlighted option into view during keyboard navigation
  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open) return null;

  const commitEntry = (entry: PopoverEntry) => {
    if (entry.kind === "custom") {
      onSelectCustom();
    } else {
      onSelectProvider(entry.provider);
    }
    onClose();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) =>
        entries.length === 0 ? 0 : (prev + 1) % entries.length
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = entries[activeIndex];
      if (target) commitEntry(target);
    }
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="添加提供商"
      style={positionStyle}
      className="z-50 rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl ring-1 ring-black/5 dark:ring-white/5 animate-in fade-in-0 zoom-in-95 duration-100"
    >
      {/* Search bar */}
      <div className="p-2.5 pb-1.5">
        <div className="flex h-9 items-center gap-2 rounded-xl border border-border bg-muted/60 px-3 transition-colors focus-within:border-ring/60 focus-within:bg-background">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索"
            aria-label="搜索提供商"
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
          />
        </div>
      </div>

      {/* Scrollable provider list */}
      <div
        role="listbox"
        style={{ maxHeight: listMaxHeight }}
        className="overflow-y-auto px-1.5 pb-1.5"
      >
        {entries.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            未找到匹配的提供商
          </div>
        ) : (
          entries.map((entry, idx) => {
            const isHighlighted = idx === activeIndex;
            const isCustomRow = entry.kind === "custom";
            const showDividerBeforeCustom =
              isCustomRow && idx > 0;

            return (
              <div key={entry.key}>
                {showDividerBeforeCustom && (
                  <div className="my-1 mx-2 h-px bg-border" />
                )}
                <button
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => commitEntry(entry)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors cursor-pointer",
                    isHighlighted
                      ? "bg-accent text-accent-foreground"
                      : "text-popover-foreground hover:bg-accent/70"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2 truncate">
                    {isCustomRow && (
                      <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">{entry.label}</span>
                  </span>

                  {entry.kind === "provider" && entry.provider.configured && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                      <Check className="size-3 text-emerald-500" />
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
