"use client";

import { useMemo, useState } from "react";
import { Scissors, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CONTEXT_CATEGORY_META,
  buildHeatmapWeeks,
  computeStripQuartiles,
  formatBytes,
  formatCostUsd,
  formatDurationMs,
  formatContextWindow,
  formatRatePercent,
  formatShortTimestamp,
  formatTokens,
  formatTokensExact,
  normalizeCompositionSlices,
  type ContextCategoryKey,
  type ContextCompositionSlice,
  type ContextDailyTrendPoint,
  type ContextHeatmapCell,
  type ContextStripSummary,
  type StripSegment,
  type ContextTurnPoint,
} from "@/lib/context-api";

// ---------------------------------------------------------------------------
// 1. CompositionStackedBar
// ---------------------------------------------------------------------------

export interface CompositionStackedBarProps {
  slices: ContextCompositionSlice[];
  contextWindow?: number;
  totalTokens?: number | null;
  activeCategory?: ContextCategoryKey | null;
  onActiveCategoryChange?: (category: ContextCategoryKey | null) => void;
  compact?: boolean;
  showLegend?: boolean;
  className?: string;
}

export function CompositionStackedBar({
  slices,
  contextWindow,
  totalTokens,
  activeCategory: controlledActive,
  onActiveCategoryChange,
  compact = false,
  showLegend = true,
  className,
}: CompositionStackedBarProps) {
  const [internalHovered, setInternalHovered] =
    useState<ContextCategoryKey | null>(null);
  const [pinnedCategory, setPinnedCategory] =
    useState<ContextCategoryKey | null>(null);

  const normalized = useMemo(
    () => normalizeCompositionSlices(slices),
    [slices]
  );

  const sumTokens = useMemo(
    () => normalized.reduce((acc, s) => acc + s.tokens, 0),
    [normalized]
  );
  const effectiveTotal =
    totalTokens !== undefined && totalTokens !== null && totalTokens > 0
      ? totalTokens
      : sumTokens;

  const focusedCategory =
    internalHovered ?? controlledActive ?? pinnedCategory ?? null;

  const focusedSlice = useMemo(
    () =>
      focusedCategory
        ? normalized.find((s) => s.category === focusedCategory) ?? null
        : null,
    [focusedCategory, normalized]
  );

  const setCategory = (cat: ContextCategoryKey | null) => {
    setInternalHovered(cat);
    if (onActiveCategoryChange) {
      onActiveCategoryChange(cat ?? pinnedCategory);
    }
  };

  const togglePin = (cat: ContextCategoryKey) => {
    const next = pinnedCategory === cat ? null : cat;
    setPinnedCategory(next);
    onActiveCategoryChange?.(next);
  };

  return (
    <div className={cn("space-y-2.5", className)}>
      {/* Stacked horizontal bar */}
      <div
        className={cn(
          "relative flex w-full overflow-hidden rounded-full bg-muted/80 p-0.5 ring-1 ring-border/60",
          compact ? "h-3" : "h-3.5"
        )}
        role="img"
        aria-label="上下文六大类构成堆叠条"
      >
        {sumTokens <= 0 ? (
          <div className="h-full w-full rounded-full bg-muted-foreground/15" />
        ) : (
          <div className="flex h-full w-full gap-[1.5px] overflow-hidden rounded-full">
            {normalized.map((slice) => {
              if (slice.tokens <= 0) return null;
              const pct = Math.max(1.2, (slice.tokens / sumTokens) * 100);
              const meta = CONTEXT_CATEGORY_META[slice.category];
              const isDimmed =
                focusedCategory !== null && focusedCategory !== slice.category;
              const isFocused = focusedCategory === slice.category;
              return (
                <button
                  key={slice.category}
                  type="button"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: meta.color,
                  }}
                  className={cn(
                    "h-full cursor-pointer transition-all duration-150 focus-visible:outline-none",
                    isDimmed && "opacity-25",
                    isFocused && "brightness-110"
                  )}
                  title={`${meta.label}: ${formatTokensExact(slice.tokens)} tokens (${formatRatePercent(slice.ratio, 1)})`}
                  onMouseEnter={() => setCategory(slice.category)}
                  onMouseLeave={() => setCategory(null)}
                  onFocus={() => setCategory(slice.category)}
                  onBlur={() => setCategory(null)}
                  onClick={() => togglePin(slice.category)}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Live hover / pinned inspection bar */}
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/35 px-2.5 py-1 text-[11px]">
        {focusedSlice ? (
          <>
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    CONTEXT_CATEGORY_META[focusedSlice.category].color,
                }}
              />
              <span>{focusedSlice.label}</span>
              <span className="text-muted-foreground font-normal">
                · {CONTEXT_CATEGORY_META[focusedSlice.category].description}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-foreground">
              <span>{formatTokensExact(focusedSlice.tokens)} tok</span>
              <span className="text-muted-foreground">
                {formatRatePercent(focusedSlice.ratio, 1)}
              </span>
              {focusedSlice.bytes > 0 && (
                <span className="text-muted-foreground">
                  {formatBytes(focusedSlice.bytes)}
                </span>
              )}
              {contextWindow && contextWindow > 0 ? (
                <span className="text-muted-foreground">
                  窗口 {formatRatePercent(focusedSlice.tokens / contextWindow, 1)}
                </span>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <span className="text-muted-foreground">
              悬停或点击色段查看六大类明细
            </span>
            <span className="font-mono text-foreground/80">
              合计 {formatTokens(effectiveTotal)} tokens
              {contextWindow && contextWindow > 0
                ? ` / ${formatTokens(contextWindow)}`
                : ""}
            </span>
          </>
        )}
      </div>

      {/* Interactive legend */}
      {showLegend && (
        <div
          className={cn(
            "grid gap-1.5",
            compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-3"
          )}
        >
          {normalized.map((slice) => {
            const meta = CONTEXT_CATEGORY_META[slice.category];
            const isSelected = focusedCategory === slice.category;
            const isDimmed =
              focusedCategory !== null && focusedCategory !== slice.category;
            return (
              <button
                key={slice.category}
                type="button"
                onMouseEnter={() => setCategory(slice.category)}
                onMouseLeave={() => setCategory(null)}
                onClick={() => togglePin(slice.category)}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-left text-[11px] transition-all",
                  isSelected
                    ? "border-foreground/25 bg-accent/80 shadow-2xs"
                    : "border-border/60 bg-card/50 hover:bg-accent/50",
                  isDimmed && "opacity-45"
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span className="truncate font-medium text-foreground">
                    {compact ? meta.shortLabel : slice.label}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-muted-foreground">
                  {formatTokens(slice.tokens)}{" "}
                  <span className="text-[10px] opacity-75">
                    {formatRatePercent(slice.ratio, 0)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. CompositionDonutRing
// ---------------------------------------------------------------------------

export interface CompositionDonutRingProps {
  slices: ContextCompositionSlice[];
  totalTokens?: number | null;
  activeCategory?: ContextCategoryKey | null;
  onActiveCategoryChange?: (category: ContextCategoryKey | null) => void;
  size?: number;
  className?: string;
}

export function CompositionDonutRing({
  slices,
  totalTokens,
  activeCategory: controlledActive,
  onActiveCategoryChange,
  size = 176,
  className,
}: CompositionDonutRingProps) {
  const [hovered, setHovered] = useState<ContextCategoryKey | null>(null);
  const normalized = useMemo(
    () => normalizeCompositionSlices(slices),
    [slices]
  );

  const sumTokens = useMemo(
    () => normalized.reduce((acc, s) => acc + s.tokens, 0),
    [normalized]
  );
  const displayTotal =
    totalTokens !== undefined && totalTokens !== null && totalTokens > 0
      ? totalTokens
      : sumTokens;

  const active = hovered ?? controlledActive ?? null;
  const activeSlice = active
    ? normalized.find((s) => s.category === active) ?? null
    : null;

  const radius = 64;
  const circumference = 2 * Math.PI * radius;

  const arcs = useMemo(() => {
    if (sumTokens <= 0) return [];
    let offset = 0;
    const gap = 2.2;
    const nonZeroCount = normalized.filter((s) => s.tokens > 0).length;
    return normalized
      .filter((s) => s.tokens > 0)
      .map((slice) => {
        const fraction = slice.tokens / sumTokens;
        const rawLen = fraction * circumference;
        const len =
          nonZeroCount > 1 ? Math.max(2, rawLen - gap) : rawLen;
        const dashOffset = -offset;
        offset += rawLen;
        return { slice, len, dashOffset };
      });
  }, [normalized, sumTokens, circumference]);

  const handleHover = (cat: ContextCategoryKey | null) => {
    setHovered(cat);
    onActiveCategoryChange?.(cat);
  };

  return (
    <div
      className={cn(
        "flex flex-col items-center gap-4 sm:flex-row sm:items-center",
        className
      )}
    >
      <div
        className="relative shrink-0"
        style={{ width: size, height: size }}
      >
        <svg
          viewBox="0 0 180 180"
          className="size-full -rotate-90"
          role="img"
          aria-label="上下文六大类聚合占比环图"
        >
          <circle
            cx="90"
            cy="90"
            r={radius}
            fill="none"
            className="stroke-muted/70"
            strokeWidth="16"
          />
          {arcs.map(({ slice, len, dashOffset }) => {
            const meta = CONTEXT_CATEGORY_META[slice.category];
            const isFocused = active === slice.category;
            const isDimmed = active !== null && !isFocused;
            return (
              <circle
                key={slice.category}
                cx="90"
                cy="90"
                r={radius}
                fill="none"
                stroke={meta.color}
                strokeWidth={isFocused ? 20 : 16}
                strokeDasharray={`${len} ${circumference}`}
                strokeDashoffset={dashOffset}
                className={cn(
                  "cursor-pointer transition-all duration-150",
                  isDimmed && "opacity-25"
                )}
                onMouseEnter={() => handleHover(slice.category)}
                onMouseLeave={() => handleHover(null)}
              />
            );
          })}
        </svg>

        {/* Center label */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
          {activeSlice ? (
            <>
              <span className="text-[11px] font-medium text-muted-foreground">
                {activeSlice.label}
              </span>
              <span className="font-mono text-lg font-semibold leading-tight text-foreground">
                {formatRatePercent(activeSlice.ratio, 1)}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatTokens(activeSlice.tokens)}
              </span>
            </>
          ) : (
            <>
              <span className="text-[11px] text-muted-foreground">
                聚合构成
              </span>
              <span className="font-mono text-lg font-semibold leading-tight text-foreground">
                {formatTokens(displayTotal)}
              </span>
              <span className="text-[10px] text-muted-foreground">tokens</span>
            </>
          )}
        </div>
      </div>

      {/* Category breakdown list */}
      <div className="w-full min-w-0 flex-1 space-y-1.5">
        {normalized.map((slice) => {
          const meta = CONTEXT_CATEGORY_META[slice.category];
          const isFocused = active === slice.category;
          const isDimmed = active !== null && !isFocused;
          return (
            <button
              key={slice.category}
              type="button"
              onMouseEnter={() => handleHover(slice.category)}
              onMouseLeave={() => handleHover(null)}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition-all",
                isFocused ? "bg-accent" : "hover:bg-accent/50",
                isDimmed && "opacity-40"
              )}
            >
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: meta.color }}
              />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                {slice.label}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatTokens(slice.tokens)}
              </span>
              <span className="w-10 text-right font-mono text-[11px] font-medium text-foreground">
                {formatRatePercent(slice.ratio, 0)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. ActivityHeatmap (GitHub-style 90-day grid)
// ---------------------------------------------------------------------------

export interface ActivityHeatmapProps {
  cells: ContextHeatmapCell[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  className?: string;
}

const HEATMAP_LEVEL_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "bg-muted/85 dark:bg-muted/60 border-border/50",
  1: "bg-emerald-500/25 dark:bg-emerald-500/25 border-emerald-500/25",
  2: "bg-emerald-500/50 dark:bg-emerald-500/45 border-emerald-500/35",
  3: "bg-emerald-500/78 dark:bg-emerald-500/72 border-emerald-500/45",
  4: "bg-emerald-600 dark:bg-emerald-400 border-emerald-600/60 dark:border-emerald-300/60",
};

const WEEKDAY_LABELS = ["", "一", "", "三", "", "五", ""];

export function ActivityHeatmap({
  cells,
  selectedDate,
  onSelectDate,
  className,
}: ActivityHeatmapProps) {
  const [hoveredCell, setHoveredCell] = useState<ContextHeatmapCell | null>(
    null
  );

  const weeks = useMemo(() => buildHeatmapWeeks(cells), [cells]);

  const activeCell = useMemo(() => {
    if (hoveredCell) return hoveredCell;
    if (selectedDate) {
      return cells.find((c) => c.date === selectedDate) ?? null;
    }
    return null;
  }, [hoveredCell, selectedDate, cells]);

  const totalActiveDays = useMemo(
    () => cells.filter((c) => c.sessions > 0 || c.tokens > 0).length,
    [cells]
  );

  if (weeks.length === 0) {
    return (
      <div
        className={cn(
          "flex h-36 items-center justify-center rounded-xl border border-dashed text-xs text-muted-foreground",
          className
        )}
      >
        暂无活跃日历数据
      </div>
    );
  }

  return (
    <div className={cn("space-y-3", className)}>
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex flex-col gap-1.5">
          {/* Month headers */}
          <div className="flex items-center gap-[3px] pl-6 text-[10px] text-muted-foreground">
            {weeks.map((week) => (
              <div
                key={week.weekIndex}
                className="w-3.5 shrink-0 whitespace-nowrap"
              >
                {week.monthLabel ?? ""}
              </div>
            ))}
          </div>

          {/* Weekday labels + 7-row grid */}
          <div className="flex gap-1.5">
            <div className="flex flex-col justify-between py-0.5 text-[10px] leading-none text-muted-foreground">
              {WEEKDAY_LABELS.map((lbl, idx) => (
                <span key={idx} className="flex h-3.5 w-4 items-center">
                  {lbl}
                </span>
              ))}
            </div>

            <div className="flex gap-[3px]" role="grid" aria-label="90天上下文活跃热力图">
              {weeks.map((week) => (
                <div
                  key={week.weekIndex}
                  className="flex flex-col gap-[3px]"
                  role="row"
                >
                  {week.days.map((cell, dayIdx) => {
                    if (!cell) {
                      return (
                        <div
                          key={`pad-${week.weekIndex}-${dayIdx}`}
                          className="size-3.5 rounded-[3px] bg-transparent"
                        />
                      );
                    }
                    const isSelected = selectedDate === cell.date;
                    const level = (
                      cell.level >= 0 && cell.level <= 4 ? cell.level : 0
                    ) as 0 | 1 | 2 | 3 | 4;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        role="gridcell"
                        aria-selected={isSelected}
                        aria-label={`${cell.date}: ${cell.sessions} 个会话, ${formatTokens(cell.tokens)} tokens`}
                        onMouseEnter={() => setHoveredCell(cell)}
                        onMouseLeave={() => setHoveredCell(null)}
                        onFocus={() => setHoveredCell(cell)}
                        onBlur={() => setHoveredCell(null)}
                        onClick={() =>
                          onSelectDate(isSelected ? null : cell.date)
                        }
                        className={cn(
                          "size-3.5 cursor-pointer rounded-[3px] border transition-all duration-100 hover:scale-115 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                          HEATMAP_LEVEL_CLASSES[level],
                          isSelected &&
                            "ring-2 ring-brand ring-offset-1 ring-offset-card"
                        )}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Footer status & legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="min-h-4 text-muted-foreground">
          {activeCell ? (
            <span className="inline-flex flex-wrap items-center gap-1.5 text-foreground">
              <span className="font-mono font-medium">{activeCell.date}</span>
              <span className="text-muted-foreground">·</span>
              <span>{activeCell.sessions} 会话</span>
              <span className="text-muted-foreground">·</span>
              <span className="font-mono">
                {formatTokens(activeCell.tokens)} tok
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="font-mono">
                {formatCostUsd(activeCell.estimatedCostUsd)}
              </span>
              {selectedDate === activeCell.date && (
                <span className="rounded bg-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand">
                  已筛选 · 再次点击取消
                </span>
              )}
            </span>
          ) : (
            <span>
              近 {cells.length} 天内共 {totalActiveDays} 天活跃 · 点击任意格子按日筛选
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <span>少</span>
          {([0, 1, 2, 3, 4] as const).map((lvl) => (
            <span
              key={lvl}
              className={cn(
                "size-2.5 rounded-[2px] border",
                HEATMAP_LEVEL_CLASSES[lvl]
              )}
            />
          ))}
          <span>多</span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. TokenTimingDualStrips (dsh-context signature cross-highlighted strips)
// ---------------------------------------------------------------------------

export interface TokenTimingDualStripsProps {
  tokenStrip: ContextStripSummary;
  timingStrip: ContextStripSummary;
  className?: string;
}

const STRIP_SEMANTIC_META: Record<
  string,
  { color: string; fallbackLabel: string }
> = {
  reasoning: { color: "#8b5cf6", fallbackLabel: "思考推理" },
  answers: { color: "#d96b4b", fallbackLabel: "文本回复" },
  tool_calls: { color: "#10b981", fallbackLabel: "工具调用" },
  input: { color: "#0ea5e9", fallbackLabel: "输入提示" },
  cache: { color: "#6366f1", fallbackLabel: "缓存命中" },
  other: { color: "#94a3b8", fallbackLabel: "其他开销" },
};

function getStripColor(key: string): string {
  return STRIP_SEMANTIC_META[key]?.color ?? "#94a3b8";
}

function SingleStatsStripCard({
  title,
  strip,
  hoveredKey,
  onHoverKey,
}: {
  title: string;
  strip: ContextStripSummary;
  hoveredKey: string | null;
  onHoverKey: (key: string | null) => void;
}) {
  const formatVal = (v: number) =>
    strip.unit === "ms" ? formatDurationMs(v) : formatTokens(v);

  const segments = strip.segments ?? [];
  const total =
    strip.total > 0
      ? strip.total
      : segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0);
  const quartiles = computeStripQuartiles(total);

  const activeSeg = hoveredKey
    ? segments.find((s) => s.key === hoveredKey) ?? null
    : null;

  return (
    <div className="rounded-xl border border-border/80 bg-card/60 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-foreground">{title}</span>
          {activeSeg && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium text-foreground ring-1 ring-border/70 bg-background/80"
            >
              <span
                className="size-1.5 rounded-full"
                style={{ backgroundColor: getStripColor(activeSeg.key) }}
              />
              {activeSeg.label} {formatVal(activeSeg.value)}
            </span>
          )}
        </div>
        <span className="font-mono text-xs font-semibold text-foreground">
          {formatVal(total)}
        </span>
      </div>

      {/* 8px color band */}
      <div className="space-y-1">
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted/80">
          {total <= 0 ? (
            <div className="h-full w-full bg-muted-foreground/15" />
          ) : (
            <div className="flex h-full w-full gap-[1px]">
              {segments.map((seg: StripSegment) => {
                if (seg.value <= 0) return null;
                const pct = Math.max(1.5, (seg.value / total) * 100);
                const isDimmed = hoveredKey !== null && hoveredKey !== seg.key;
                const isFocused = hoveredKey === seg.key;
                return (
                  <button
                    key={seg.key}
                    type="button"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: getStripColor(seg.key),
                    }}
                    className={cn(
                      "h-full cursor-pointer transition-all duration-150 focus-visible:outline-none",
                      isDimmed && "opacity-25",
                      isFocused && "brightness-115"
                    )}
                    title={`${seg.label}: ${formatVal(seg.value)} (${formatRatePercent(seg.ratio, 1)})`}
                    onMouseEnter={() => onHoverKey(seg.key)}
                    onMouseLeave={() => onHoverKey(null)}
                    onFocus={() => onHoverKey(seg.key)}
                    onBlur={() => onHoverKey(null)}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Quartile axis */}
        <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground/80">
          {quartiles.map((q, idx) => (
            <span key={idx} className="tabular-nums">
              {idx === 0 ? "0" : formatVal(q)}
            </span>
          ))}
        </div>
      </div>

      {/* Segment breakdown rows */}
      <div className="grid grid-cols-1 gap-1 pt-0.5">
        {segments.map((seg) => {
          const isFocused = hoveredKey === seg.key;
          const isDimmed = hoveredKey !== null && !isFocused;
          return (
            <button
              key={seg.key}
              type="button"
              onMouseEnter={() => onHoverKey(seg.key)}
              onMouseLeave={() => onHoverKey(null)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[11px] transition-all",
                isFocused ? "bg-accent text-foreground" : "hover:bg-accent/50",
                isDimmed && "opacity-40"
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: getStripColor(seg.key) }}
                />
                <span className="truncate font-medium text-foreground">
                  {seg.label ||
                    STRIP_SEMANTIC_META[seg.key]?.fallbackLabel ||
                    seg.key}
                </span>
                {seg.count !== undefined && seg.count > 0 && (
                  <span className="text-[10px] text-muted-foreground">
                    ×{seg.count}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-muted-foreground">
                <span className="text-foreground">{formatVal(seg.value)}</span>{" "}
                <span className="text-[10px]">
                  ({formatRatePercent(seg.ratio, 0)})
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TokenTimingDualStrips({
  tokenStrip,
  timingStrip,
  className,
}: TokenTimingDualStripsProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Sparkles className="size-3 text-brand" />
          <span>悬停任意语义段，Token 与耗时双条带联动高亮</span>
        </div>
        {hoveredKey && (
          <span className="rounded-full bg-brand/12 px-2 py-0.5 text-[10px] font-medium text-brand">
            联动：{STRIP_SEMANTIC_META[hoveredKey]?.fallbackLabel ?? hoveredKey}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <SingleStatsStripCard
          title="Token 分布"
          strip={tokenStrip}
          hoveredKey={hoveredKey}
          onHoverKey={setHoveredKey}
        />
        <SingleStatsStripCard
          title="耗时分布"
          strip={timingStrip}
          hoveredKey={hoveredKey}
          onHoverKey={setHoveredKey}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. EvolutionTimelineChart
// ---------------------------------------------------------------------------

export interface EvolutionTimelineChartProps {
  turns: ContextTurnPoint[];
  selectedTurnIndex?: number | null;
  onSelectTurn?: (turnIndex: number | null) => void;
  className?: string;
}

export function EvolutionTimelineChart({
  turns,
  selectedTurnIndex: controlledSelected,
  onSelectTurn,
  className,
}: EvolutionTimelineChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [internalPinned, setInternalPinned] = useState<number | null>(null);

  const pinnedIdx =
    controlledSelected !== undefined ? controlledSelected : internalPinned;
  const activeIdx = hoveredIdx ?? pinnedIdx;

  const chart = useMemo(() => {
    const W = 580;
    const H = 184;
    const pad = { top: 26, right: 18, bottom: 26, left: 46 };
    const innerW = W - pad.left - pad.right;
    const innerH = H - pad.top - pad.bottom;

    if (!turns || turns.length === 0) {
      return { W, H, pad, innerW, innerH, maxY: 1, points: [], windowY: null, contextWindow: 0 };
    }

    const maxTurnTok = Math.max(
      1,
      ...turns.map((t) => Math.max(t.contextTokens, t.inputTokens))
    );
    const firstWindow = turns[0].contextWindow;
    const contextWindow = turns.every((turn) => turn.contextWindow === firstWindow) ? firstWindow : 0;
    const shouldShowCeiling = contextWindow > 0 && contextWindow <= maxTurnTok * 1.45;
    const maxY = Math.max(
      maxTurnTok * 1.15,
      shouldShowCeiling && contextWindow ? contextWindow * 1.06 : 0
    );

    const points = turns.map((turn, idx) => {
      const x =
        turns.length === 1
          ? pad.left + innerW / 2
          : pad.left + (idx / (turns.length - 1)) * innerW;
      const val = Math.max(0, turn.contextTokens);
      const y = pad.top + innerH - (val / maxY) * innerH;
      return { turn, idx, x, y, val };
    });

    const windowY =
      shouldShowCeiling && contextWindow
        ? pad.top + innerH - (contextWindow / maxY) * innerH
        : null;

    return { W, H, pad, innerW, innerH, maxY, points, windowY, contextWindow };
  }, [turns]);

  const activePoint =
    activeIdx !== null
      ? chart.points.find((p) => p.turn.turnIndex === activeIdx) ?? null
      : null;

  const handlePin = (turnIndex: number) => {
    const next = pinnedIdx === turnIndex ? null : turnIndex;
    setInternalPinned(next);
    onSelectTurn?.(next);
  };

  if (!turns || turns.length === 0) {
    return (
      <div
        className={cn(
          "flex h-40 items-center justify-center rounded-xl border border-dashed text-xs text-muted-foreground",
          className
        )}
      >
        暂无逐轮上下文演化记录，发起对话后将自动绘制增长曲线
      </div>
    );
  }

  const linePath = chart.points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const baselineY = chart.pad.top + chart.innerH;
  const areaPath = `${linePath} L ${chart.points[chart.points.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${chart.points[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`;

  const yTicks = [0, 0.5, 1].map((frac) => ({
    val: chart.maxY * frac,
    y: chart.pad.top + chart.innerH - frac * chart.innerH,
  }));

  return (
    <div className={cn("space-y-2.5", className)}>
      <div className="rounded-xl border border-border/80 bg-card/60 p-2.5">
        <svg
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          className="h-44 w-full select-none overflow-visible"
          role="img"
          aria-label="上下文逐轮演化时间线"
        >
          <defs>
            <linearGradient id="pilabCtxAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--brand)"
                stopOpacity="0.28"
              />
              <stop
                offset="100%"
                stopColor="var(--brand)"
                stopOpacity="0.02"
              />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines & Y ticks */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={chart.pad.left}
                y1={tick.y}
                x2={chart.W - chart.pad.right}
                y2={tick.y}
                className="stroke-border/70"
                strokeDasharray={idx === 0 ? undefined : "3 3"}
                strokeWidth="1"
              />
              <text
                x={chart.pad.left - 6}
                y={tick.y + 3}
                textAnchor="end"
                className="fill-muted-foreground font-mono text-[10px]"
              >
                {formatTokens(tick.val)}
              </text>
            </g>
          ))}

          {/* Context window ceiling line */}
          {chart.windowY !== null && (
            <g>
              <line
                x1={chart.pad.left}
                y1={chart.windowY}
                x2={chart.W - chart.pad.right}
                y2={chart.windowY}
                className="stroke-rose-500/70"
                strokeDasharray="4 3"
                strokeWidth="1.2"
              />
              <text
                x={chart.W - chart.pad.right}
                y={chart.windowY - 4}
                textAnchor="end"
                className="fill-rose-500 font-mono text-[9.5px]"
              >
                窗口上限 {formatContextWindow(chart.contextWindow)}
              </text>
            </g>
          )}

          {/* Area & Line */}
          <path d={areaPath} fill="url(#pilabCtxAreaGrad)" />
          <path
            d={linePath}
            fill="none"
            stroke="var(--brand)"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Compaction vertical markers & scissor badges */}
          {chart.points
            .filter((p) => p.turn.compactedBefore)
            .map((p) => (
              <g key={`compact-${p.turn.turnIndex}`}>
                <line
                  x1={p.x}
                  y1={chart.pad.top - 4}
                  x2={p.x}
                  y2={baselineY}
                  className="stroke-amber-500/75"
                  strokeDasharray="3 3"
                  strokeWidth="1.2"
                />
                <g transform={`translate(${p.x - 10}, 4)`}>
                  <rect
                    width="20"
                    height="15"
                    rx="7.5"
                    className="fill-amber-500/20 stroke-amber-500/60"
                    strokeWidth="1"
                  />
                  <text
                    x="10"
                    y="11"
                    textAnchor="middle"
                    className="fill-amber-600 dark:fill-amber-400 text-[10px]"
                  >
                    ✂
                  </text>
                </g>
              </g>
            ))}

          {/* Active crosshair */}
          {activePoint && (
            <line
              x1={activePoint.x}
              y1={chart.pad.top}
              x2={activePoint.x}
              y2={baselineY}
              className="stroke-foreground/25"
              strokeWidth="1"
            />
          )}

          {/* Turn points & interactive hit areas */}
          {chart.points.map((p) => {
            const isPinned = pinnedIdx === p.turn.turnIndex;
            const isHovered = hoveredIdx === p.turn.turnIndex;
            const isActive = isPinned || isHovered;
            return (
              <g key={p.turn.turnIndex}>
                {/* Larger invisible hit zone */}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={12}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(p.turn.turnIndex)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onClick={() => handlePin(p.turn.turnIndex)}
                />
                {p.turn.prunedBefore && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isActive ? 8 : 6.5}
                    fill="none"
                    className="stroke-amber-500/80"
                    strokeWidth="1.4"
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isActive ? 5 : 3.2}
                  className={cn(
                    "pointer-events-none transition-all duration-100",
                    p.turn.compactedBefore
                      ? "fill-amber-500 stroke-background"
                      : isPinned
                        ? "fill-foreground stroke-background"
                        : "fill-brand stroke-background"
                  )}
                  strokeWidth="1.6"
                />
              </g>
            );
          })}

          {/* X-axis labels */}
          {chart.points.map((p, idx) => {
            const step = Math.max(1, Math.ceil(chart.points.length / 7));
            if (idx !== 0 && idx !== chart.points.length - 1 && idx % step !== 0) {
              return null;
            }
            return (
              <text
                key={`x-${p.turn.turnIndex}`}
                x={p.x}
                y={chart.H - 6}
                textAnchor="middle"
                className="fill-muted-foreground font-mono text-[10px]"
              >
                #{p.turn.turnIndex}
              </text>
            );
          })}
        </svg>
      </div>

      {/* Turn inspection bar / pinned detail card */}
      {activePoint ? (
        <div className="rounded-xl border border-border/80 bg-muted/35 p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-mono font-semibold text-foreground">
                Turn #{activePoint.turn.turnIndex}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {formatShortTimestamp(activePoint.turn.timestamp)}
              </span>
              {activePoint.turn.compactedBefore && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  <Scissors className="size-2.5" /> 已压缩
                </span>
              )}
              {pinnedIdx === activePoint.turn.turnIndex && (
                <span className="rounded-full bg-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand">
                  已锁定 · 点击节点取消
                </span>
              )}
            </div>
            <span className="font-mono font-semibold text-foreground">
              上下文 {formatTokensExact(activePoint.turn.contextTokens)} / {formatContextWindow(activePoint.turn.contextWindow)} tok
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
            <div className="rounded-lg bg-background/70 px-2 py-1.5 border border-border/50">
              <div className="text-muted-foreground">输入 / 输出</div>
              <div className="font-mono font-medium text-foreground">
                {formatTokens(activePoint.turn.inputTokens)} /{" "}
                {formatTokens(activePoint.turn.outputTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-background/70 px-2 py-1.5 border border-border/50">
              <div className="text-muted-foreground">缓存读 / 写</div>
              <div className="font-mono font-medium text-foreground">
                {formatTokens(activePoint.turn.cacheReadTokens)} /{" "}
                {formatTokens(activePoint.turn.cacheWriteTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-background/70 px-2 py-1.5 border border-border/50">
              <div className="text-muted-foreground">耗时 (思/答/具)</div>
              <div className="font-mono font-medium text-foreground">
                {formatDurationMs(activePoint.turn.reasoningMs)} /{" "}
                {formatDurationMs(activePoint.turn.answerMs)} /{" "}
                {formatDurationMs(activePoint.turn.toolMs)}
              </div>
            </div>
            <div className="rounded-lg bg-background/70 px-2 py-1.5 border border-border/50">
              <div className="text-muted-foreground">费用 · 工具</div>
              <div className="font-mono font-medium text-foreground">
                {formatCostUsd(activePoint.turn.estimatedCostUsd)} ·{" "}
                {activePoint.turn.toolCalls} 次
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
          <span>悬停节点预览单轮详情，点击可锁定查看</span>
          <span className="inline-flex items-center gap-1">
            <span className="text-amber-600 dark:text-amber-400">✂</span>
            <span>表示发生上下文压缩</span>
          </span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 6. DailyTrendSparkbar (Compact 7-day trend bar chart for KPI Band)
// ---------------------------------------------------------------------------

export function DailyTrendSparkbar({
  points,
  className,
}: {
  points: ContextDailyTrendPoint[];
  className?: string;
}) {
  const [hovered, setHovered] = useState<ContextDailyTrendPoint | null>(null);
  const recent = useMemo(() => (points ?? []).slice(-7), [points]);
  const maxTokens = useMemo(
    () => Math.max(1, ...recent.map((p) => p.tokens)),
    [recent]
  );

  if (recent.length === 0) {
    return (
      <div className={cn("h-10 text-[11px] text-muted-foreground", className)}>
        暂无趋势
      </div>
    );
  }

  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex h-10 items-end gap-1" aria-label="近7日Token趋势">
        {recent.map((pt) => {
          const pct = Math.max(8, Math.round((pt.tokens / maxTokens) * 100));
          const isHov = hovered?.date === pt.date;
          return (
            <button
              key={pt.date}
              type="button"
              onMouseEnter={() => setHovered(pt)}
              onMouseLeave={() => setHovered(null)}
              style={{ height: `${pct}%` }}
              title={`${pt.date}: ${formatTokens(pt.tokens)} tokens · ${pt.sessions} 会话`}
              className={cn(
                "flex-1 cursor-pointer rounded-t-[3px] transition-all",
                pt.tokens <= 0
                  ? "bg-muted"
                  : isHov
                    ? "bg-brand"
                    : "bg-brand/55 hover:bg-brand/85"
              )}
            />
          );
        })}
      </div>
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        {hovered ? (
          <>
            <span className="font-mono">{hovered.date.slice(5)}</span>
            <span className="font-mono text-foreground">
              {formatTokens(hovered.tokens)} · {hovered.sessions}次
            </span>
          </>
        ) : (
          <>
            <span>近 {recent.length} 日趋势</span>
            <span className="font-mono">
              峰值 {formatTokens(maxTokens)}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
