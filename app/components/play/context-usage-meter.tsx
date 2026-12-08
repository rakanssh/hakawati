import { memo, useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, CodeIcon } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  buildContextFractionSlices,
  useContextUsageStore,
  type ContextFractionKey,
  type NarratorContextSnapshot,
} from "@/services/llm/contextUsage";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import { RawPromptDialog } from "./raw-prompt-dialog";

type RingHoverKey = ContextFractionKey | "reserve" | "free";

const FRACTION_COLORS: Record<ContextFractionKey, string> = {
  instructions: "var(--chart-5)",
  plot: "var(--chart-4)",
  storyCards: "var(--chart-2)",
  memory: "var(--chart-3)",
  history: "var(--chart-1)",
  currentTurn: "var(--log-thinking)",
};

interface RingArc {
  key: RingHoverKey;
  start: number;
  length: number;
  color: string;
  muted?: boolean;
  transparent?: boolean;
}

function buildRingArcs(
  snapshot: NarratorContextSnapshot,
  circumference: number,
  interactive: boolean,
): RingArc[] {
  const slices = buildContextFractionSlices(snapshot);
  const windowTotal = Math.max(1, snapshot.contextLimit);
  const reserveRatio = Math.min(
    1,
    Math.max(0, snapshot.maxTokens) / windowTotal,
  );
  const reserveLength = reserveRatio * circumference;
  const promptMaxLength = Math.max(0, circumference - reserveLength);

  const rawLengths = slices.map(
    (slice) => (slice.tokens / windowTotal) * circumference,
  );
  const rawSum = rawLengths.reduce((sum, len) => sum + len, 0);
  const maxSweep =
    rawSum > promptMaxLength
      ? Math.min(circumference, rawSum)
      : promptMaxLength;

  let displayLengths = rawLengths;
  if (rawSum > 0 && maxSweep > 0) {
    if (interactive) {
      const minSlice = 3;
      const floored = rawLengths.map((len) => Math.max(minSlice, len));
      const flooredSum = floored.reduce((sum, len) => sum + len, 0);
      const scale = flooredSum > maxSweep ? maxSweep / flooredSum : 1;
      displayLengths = floored.map((len) => len * scale);
    } else {
      const minTotalSweep = Math.min(maxSweep, 4);
      const targetSweep =
        rawSum > maxSweep ? maxSweep : Math.max(rawSum, minTotalSweep);
      const scale = targetSweep / rawSum;
      displayLengths = rawLengths.map((len) => len * scale);
    }
  }

  const arcs: RingArc[] = [];
  let cursor = 0;
  for (let i = 0; i < slices.length; i += 1) {
    const length = displayLengths[i];
    if (length <= 0) continue;
    arcs.push({
      key: slices[i].key,
      start: cursor,
      length,
      color: FRACTION_COLORS[slices[i].key],
    });
    cursor += length;
  }

  const freeLength = Math.max(0, promptMaxLength - cursor);
  if (freeLength > 0.5) {
    arcs.push({
      key: "free",
      start: cursor,
      length: freeLength,
      color: "transparent",
      transparent: true,
    });
  }

  if (reserveLength > 0.5) {
    arcs.push({
      key: "reserve",
      start: Math.max(0, circumference - reserveLength),
      length: reserveLength,
      color: "var(--muted-foreground)",
      muted: true,
    });
  }

  return arcs;
}

function ContextRing({
  snapshot,
  size,
  strokeWidth,
  activeKey = null,
  onHover,
  onSelect,
  interactive = false,
}: {
  snapshot: NarratorContextSnapshot | null;
  size: number;
  strokeWidth: number;
  activeKey?: RingHoverKey | null;
  onHover?: (key: RingHoverKey | null) => void;
  onSelect?: (key: RingHoverKey) => void;
  interactive?: boolean;
}) {
  const center = size / 2;
  const radius = (size - strokeWidth - (interactive ? 4 : 0)) / 2;
  const circumference = 2 * Math.PI * radius;

  const arcs = useMemo(
    () => (snapshot ? buildRingArcs(snapshot, circumference, interactive) : []),
    [snapshot, circumference, interactive],
  );

  const gap = interactive ? 1.2 : 0;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0 overflow-visible"
      aria-hidden="true"
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className={snapshot ? "opacity-15" : "opacity-30"}
      />
      {snapshot ? (
        <g transform={`rotate(-90 ${center} ${center})`}>
          {arcs.map((arc) => {
            const drawLength =
              !arc.transparent && arc.length > gap * 3
                ? arc.length - gap
                : arc.length;
            const isActive = activeKey === arc.key;
            const dimmed = activeKey !== null && !isActive;

            if (arc.transparent) {
              if (!interactive) return null;
              return (
                <circle
                  key={arc.key}
                  cx={center}
                  cy={center}
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={strokeWidth + 4}
                  strokeDasharray={`${Math.max(0, arc.length)} ${circumference}`}
                  strokeDashoffset={-arc.start}
                  strokeLinecap="butt"
                  className={cn(
                    "cursor-pointer transition-opacity duration-150",
                    isActive ? "opacity-25" : "opacity-0",
                  )}
                  onMouseEnter={() => onHover?.(arc.key)}
                  onMouseLeave={() => onHover?.(null)}
                />
              );
            }

            const baseOpacity = arc.muted ? (isActive ? 0.58 : 0.28) : 0.92;
            const opacity = dimmed ? (arc.muted ? 0.14 : 0.28) : baseOpacity;

            return (
              <circle
                key={arc.key}
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={arc.color}
                strokeWidth={
                  interactive && isActive ? strokeWidth + 2.5 : strokeWidth
                }
                strokeDasharray={`${Math.max(0, drawLength)} ${circumference}`}
                strokeDashoffset={-arc.start}
                strokeLinecap="butt"
                opacity={opacity}
                className={
                  interactive
                    ? "cursor-pointer transition-[opacity,stroke-width] duration-150"
                    : undefined
                }
                onMouseEnter={
                  interactive ? () => onHover?.(arc.key) : undefined
                }
                onMouseLeave={interactive ? () => onHover?.(null) : undefined}
                onClick={interactive ? () => onSelect?.(arc.key) : undefined}
              />
            );
          })}
        </g>
      ) : null}
    </svg>
  );
}

function formatPercent(tokens: number, total: number): string {
  if (tokens <= 0 || total <= 0) return "0%";
  const pct = (tokens / total) * 100;
  if (pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

export const ContextUsageMeter = memo(function ContextUsageMeter({
  side = "top",
  align = "end",
  className,
  ringSize = 20,
}: {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  ringSize?: number;
}) {
  const { t, i18n } = useLingui();
  const taleId = useTaleStore((state) => state.id);
  const snapshot = useContextUsageStore((state) =>
    state.snapshot?.taleId === taleId ? state.snapshot : null,
  );
  const currentContextWindow = useSettingsStore((state) => state.contextWindow);
  const currentMaxTokens = useSettingsStore((state) => state.maxTokens);
  const currentModelId = useSettingsStore(
    (state) => state.modelRoles.narrator.model?.id,
  );

  const [open, setOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<RingHoverKey | null>(null);
  const [expanded, setExpanded] = useState<
    Partial<Record<ContextFractionKey, boolean>>
  >({});

  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n?.locale),
    [i18n?.locale],
  );
  const fmt = (value: number) => numberFormat.format(value);

  const toggleExpand = (key: ContextFractionKey) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const promptPercentValue = snapshot
    ? Math.round(
        (snapshot.usedTokens / Math.max(1, snapshot.promptBudget)) * 100,
      )
    : 0;
  const promptPercent =
    promptPercentValue > 999 ? ">999" : String(promptPercentValue);
  const freeTokens = snapshot
    ? Math.max(0, snapshot.promptBudget - snapshot.usedTokens)
    : 0;
  const overBudget = snapshot
    ? snapshot.usedTokens > snapshot.promptBudget
    : false;
  const settingsChanged = snapshot
    ? snapshot.contextWindow !== currentContextWindow ||
      snapshot.maxTokens !== currentMaxTokens ||
      (currentModelId !== undefined && snapshot.modelId !== currentModelId)
    : false;

  const sectionLabel = (key: RingHoverKey): string => {
    switch (key) {
      case "instructions":
        return t`Instructions & notes`;
      case "plot":
        return t`Plot`;
      case "storyCards":
        return t`Story cards`;
      case "memory":
        return t`Story compaction`;
      case "history":
        return t`Story history`;
      case "currentTurn":
        return t`Current turn`;
      case "reserve":
        return t`Reply reserve`;
      case "free":
        return t`Available`;
    }
  };

  const sectionTokens = (key: RingHoverKey): number => {
    if (!snapshot) return 0;
    switch (key) {
      case "instructions":
        return snapshot.sections.instructionsTokens;
      case "plot":
        return snapshot.sections.plotTokens;
      case "storyCards":
        return snapshot.sections.storyCardsTokens;
      case "memory":
        return snapshot.sections.memoryTokens;
      case "history":
        return snapshot.sections.historyTokens;
      case "currentTurn":
        return snapshot.sections.currentTurnTokens;
      case "reserve":
        return snapshot.maxTokens;
      case "free":
        return freeTokens;
    }
  };

  const slices = useMemo(
    () => (snapshot ? buildContextFractionSlices(snapshot) : []),
    [snapshot],
  );

  const usedLabel = snapshot ? fmt(snapshot.usedTokens) : "0";
  const budgetLabel = snapshot ? fmt(snapshot.promptBudget) : "0";
  const triggerLabel = snapshot
    ? t`Context usage: ${promptPercent}%`
    : t`Context usage`;
  const triggerTitle = snapshot
    ? t`Context usage: ~${usedLabel} / ${budgetLabel} tokens (${promptPercent}%)`
    : t`Context usage — send a turn first`;

  const renderDetails = (key: ContextFractionKey) => {
    if (!snapshot) return null;

    if (key === "instructions") {
      const subItems = [
        {
          id: "ai",
          label: t`AI instructions`,
          tokens: snapshot.sections.aiInstructionsTokens,
        },
        {
          id: "gm",
          label: t`Game Master rules`,
          tokens: snapshot.sections.gmPromptTokens,
        },
        {
          id: "author",
          label: t`Author's note`,
          tokens: snapshot.sections.authorNoteTokens,
        },
        {
          id: "continue",
          label: t`Continue note`,
          tokens: snapshot.sections.continueNoteTokens,
        },
        {
          id: "steer",
          label: t`Writing guidance`,
          tokens: snapshot.sections.steerNoteTokens ?? 0,
        },
      ].filter((item) => item.tokens > 0);
      return (
        <div className="ms-5 flex flex-col gap-1 border-s border-border/60 ps-2.5 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          {subItems.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2"
            >
              <span className="truncate">{item.label}</span>
              <span className="shrink-0 tabular-nums">~{fmt(item.tokens)}</span>
            </div>
          ))}
        </div>
      );
    }

    if (key === "storyCards") {
      return (
        <div className="ms-5 flex flex-col gap-1 border-s border-border/60 ps-2.5 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          {snapshot.includedCards.map((card) => (
            <div
              key={card.id}
              className="flex items-center justify-between gap-2"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span dir="auto" className="truncate text-foreground/85">
                  {card.title.trim() || "—"}
                </span>
                <span className="shrink-0 rounded-xs bg-muted px-1 py-px text-[10px] text-muted-foreground">
                  {card.isPinned ? (
                    <Trans>Pinned</Trans>
                  ) : (
                    <Trans>Triggered</Trans>
                  )}
                </span>
              </div>
              <span className="shrink-0 tabular-nums">~{fmt(card.tokens)}</span>
            </div>
          ))}
        </div>
      );
    }

    if (key === "memory") {
      const expandedChapters = snapshot.expandedChapterCount;
      const droppedChapters = snapshot.droppedChapterCount;
      return (
        <div className="ms-5 flex flex-col gap-1 border-s border-border/60 ps-2.5 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          {snapshot.includedChapters.map((chapter) => {
            const { partNumber } = chapter;
            return (
              <div
                key={chapter.endEntryId}
                className="flex items-center justify-between gap-2"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">
                    {chapter.folded ? (
                      <Trans>Earlier</Trans>
                    ) : (
                      <Trans>Part {partNumber}</Trans>
                    )}
                  </span>
                  {chapter.stale ? (
                    <span className="shrink-0 rounded-xs bg-muted px-1 py-px text-[10px] text-muted-foreground">
                      <Trans>Outdated</Trans>
                    </span>
                  ) : null}
                </div>
                <span className="shrink-0 tabular-nums">
                  ~{fmt(chapter.tokens)}
                </span>
              </div>
            );
          })}
          {expandedChapters > 0 ? (
            <p className="pt-0.5 text-[11px] text-muted-foreground/85">
              <Trans>{expandedChapters} newer chapters sent as full text</Trans>
            </p>
          ) : null}
          {droppedChapters > 0 ? (
            <p className="pt-0.5 text-[11px] text-warning">
              <Trans>{droppedChapters} older chapters omitted</Trans>
            </p>
          ) : null}
        </div>
      );
    }

    if (key === "history") {
      const verbatimMessages = snapshot.verbatimMessageCount;
      const expandedChapters = snapshot.expandedChapterCount;
      return (
        <div className="ms-5 flex flex-col gap-0.5 border-s border-border/60 ps-2.5 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          <span>
            <Trans>{verbatimMessages} messages in context</Trans>
          </span>
          {expandedChapters > 0 && snapshot.sections.memoryTokens === 0 ? (
            <span>
              <Trans>
                Includes {expandedChapters} compacted chapters in full
              </Trans>
            </span>
          ) : null}
          {snapshot.trimmedHistory ? (
            <span className="text-warning">
              <Trans>Older passages didn&apos;t fit</Trans>
            </span>
          ) : null}
        </div>
      );
    }

    if (key === "currentTurn" && snapshot.sections.gameStateTokens > 0) {
      const inputTokens = Math.max(
        0,
        snapshot.sections.currentTurnTokens - snapshot.sections.gameStateTokens,
      );
      return (
        <div className="ms-5 flex flex-col gap-1 border-s border-border/60 ps-2.5 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span>
              <Trans>Game state</Trans>
            </span>
            <span className="shrink-0 tabular-nums">
              ~{fmt(snapshot.sections.gameStateTokens)}
            </span>
          </div>
          {inputTokens > 0 ? (
            <div className="flex items-center justify-between gap-2">
              <span>
                <Trans>Your input</Trans>
              </span>
              <span className="shrink-0 tabular-nums">~{fmt(inputTokens)}</span>
            </div>
          ) : null}
        </div>
      );
    }

    return null;
  };

  const isExpandable = (key: ContextFractionKey): boolean => {
    if (!snapshot) return false;
    if (key === "instructions") return true;
    if (key === "storyCards") return snapshot.includedCards.length > 0;
    if (key === "memory") return snapshot.includedChapters.length > 0;
    if (key === "history") return true;
    if (key === "currentTurn") return snapshot.sections.gameStateTokens > 0;
    return false;
  };

  const activeTokens = activeKey ? sectionTokens(activeKey) : 0;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setActiveKey(null);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-context-meter=""
            data-empty={snapshot ? undefined : ""}
            aria-label={triggerLabel}
            title={triggerTitle}
            className={cn(
              "size-10 shrink-0 rounded-xs border border-transparent bg-transparent text-muted-foreground shadow-none hover:bg-muted/45 hover:text-foreground",
              className,
            )}
          >
            <ContextRing
              snapshot={snapshot}
              size={ringSize}
              strokeWidth={ringSize <= 18 ? 2.5 : 2.75}
            />
          </Button>
        </PopoverTrigger>

        <PopoverContent
          side={side}
          align={align}
          sideOffset={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className={cn(
            "overflow-hidden p-0",
            snapshot ? "w-[min(22rem,calc(100vw-1.5rem))]" : "w-64",
          )}
        >
          {!snapshot ? (
            <div className="flex items-center gap-3 p-3.5">
              <ContextRing snapshot={null} size={34} strokeWidth={3.5} />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground">
                  <Trans>Context usage</Trans>
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  <Trans>
                    Send a turn to see how your context window is used.
                  </Trans>
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
                <span className="text-xs font-semibold text-foreground">
                  <Trans>Context usage</Trans>
                </span>
                <span
                  className="max-w-[11rem] truncate text-[11px] text-muted-foreground"
                  title={snapshot.modelName || snapshot.modelId}
                >
                  {snapshot.modelName || snapshot.modelId}
                </span>
              </div>

              <div className="flex items-center gap-4 px-3.5 py-3">
                <div className="relative flex size-28 shrink-0 items-center justify-center">
                  <ContextRing
                    snapshot={snapshot}
                    size={112}
                    strokeWidth={11}
                    activeKey={activeKey}
                    onHover={setActiveKey}
                    onSelect={(key) => {
                      setActiveKey(key);
                      if (
                        key !== "reserve" &&
                        key !== "free" &&
                        isExpandable(key)
                      ) {
                        toggleExpand(key);
                      }
                    }}
                    interactive
                  />
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
                    {activeKey ? (
                      <>
                        <span className="text-sm font-semibold text-foreground tabular-nums">
                          {activeKey === "reserve"
                            ? fmt(activeTokens)
                            : `~${fmt(activeTokens)}`}
                        </span>
                        <span className="max-w-[78px] truncate text-[10px] text-muted-foreground">
                          {sectionLabel(activeKey)}
                        </span>
                      </>
                    ) : (
                      <>
                        <span
                          className={cn(
                            "text-base font-semibold tabular-nums",
                            overBudget
                              ? "text-destructive"
                              : promptPercentValue >= 90
                                ? "text-warning"
                                : "text-foreground",
                          )}
                        >
                          {promptPercent}%
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {overBudget ? (
                            <Trans>over limit</Trans>
                          ) : (
                            <Trans>of prompt</Trans>
                          )}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-muted-foreground">
                      <Trans>Prompt</Trans>
                    </span>
                    <span className="font-medium text-foreground tabular-nums">
                      ~{fmt(snapshot.usedTokens)} / {fmt(snapshot.promptBudget)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-muted-foreground">
                      <Trans>Available</Trans>
                    </span>
                    <span className="text-foreground/90 tabular-nums">
                      ~{fmt(freeTokens)}
                    </span>
                  </div>
                  {snapshot.maxTokens > 0 ? (
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-muted-foreground">
                        <Trans>Reply reserve</Trans>
                      </span>
                      <span className="text-foreground/90 tabular-nums">
                        {fmt(snapshot.maxTokens)}
                      </span>
                    </div>
                  ) : null}
                  <div className="flex items-baseline justify-between gap-2 border-t border-border/50 pt-1 text-[11px] text-muted-foreground">
                    <span>
                      <Trans>Window</Trans>
                    </span>
                    <span className="tabular-nums">
                      {fmt(snapshot.contextLimit)}
                    </span>
                  </div>
                </div>
              </div>

              {(overBudget || settingsChanged) && (
                <div className="flex flex-col gap-0.5 px-3.5 pb-2 text-[11px]">
                  {overBudget ? (
                    <span className="text-destructive">
                      <Trans>Required sections exceed the prompt budget.</Trans>
                    </span>
                  ) : null}
                  {settingsChanged ? (
                    <span className="text-muted-foreground">
                      <Trans>Settings changed since last turn.</Trans>
                    </span>
                  ) : null}
                </div>
              )}

              <div className="max-h-56 overflow-y-auto border-t border-border/50 px-2 py-1.5">
                {slices.map((slice) => {
                  const expandable = isExpandable(slice.key);
                  const isOpen = Boolean(expanded[slice.key]);
                  const isActive = activeKey === slice.key;

                  return (
                    <div key={slice.key}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveKey(slice.key)}
                        onMouseLeave={() => setActiveKey(null)}
                        onFocus={() => setActiveKey(slice.key)}
                        onBlur={() => setActiveKey(null)}
                        onClick={
                          expandable ? () => toggleExpand(slice.key) : undefined
                        }
                        aria-expanded={expandable ? isOpen : undefined}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-start text-xs transition-colors",
                          expandable ? "cursor-pointer" : "cursor-default",
                          isActive && "bg-muted/70",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{
                              backgroundColor: FRACTION_COLORS[slice.key],
                            }}
                          />
                          <span className="truncate text-foreground/90">
                            {sectionLabel(slice.key)}
                          </span>
                          {expandable ? (
                            isOpen ? (
                              <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                            ) : (
                              <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground rtl:rotate-180" />
                            )
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2 tabular-nums">
                          <span className="text-foreground/90">
                            ~{fmt(slice.tokens)}
                          </span>
                          <span className="w-8 text-end text-[11px] text-muted-foreground">
                            {formatPercent(slice.tokens, snapshot.contextLimit)}
                          </span>
                        </div>
                      </button>
                      {expandable && isOpen ? renderDetails(slice.key) : null}
                    </div>
                  );
                })}

                {snapshot.maxTokens > 0 ? (
                  <div
                    onMouseEnter={() => setActiveKey("reserve")}
                    onMouseLeave={() => setActiveKey(null)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-xs transition-colors",
                      activeKey === "reserve" && "bg-muted/70",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="size-2 shrink-0 rounded-full bg-muted-foreground/45" />
                      <span className="truncate text-muted-foreground">
                        {sectionLabel("reserve")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      <span className="text-muted-foreground">
                        {fmt(snapshot.maxTokens)}
                      </span>
                      <span className="w-8 text-end text-[11px] text-muted-foreground">
                        {formatPercent(
                          snapshot.maxTokens,
                          snapshot.contextLimit,
                        )}
                      </span>
                    </div>
                  </div>
                ) : null}

                {freeTokens > 0 ? (
                  <div
                    onMouseEnter={() => setActiveKey("free")}
                    onMouseLeave={() => setActiveKey(null)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-xs transition-colors",
                      activeKey === "free" && "bg-muted/70",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="size-2 shrink-0 rounded-full border border-muted-foreground/50" />
                      <span className="truncate text-muted-foreground">
                        {sectionLabel("free")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      <span className="text-muted-foreground">
                        ~{fmt(freeTokens)}
                      </span>
                      <span className="w-8 text-end text-[11px] text-muted-foreground">
                        {formatPercent(freeTokens, snapshot.contextLimit)}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/25 px-3 py-2">
                <span className="text-[11px] text-muted-foreground">
                  <Trans>~ Approximate</Trans>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  onClick={() => {
                    setOpen(false);
                    setRawOpen(true);
                  }}
                >
                  <CodeIcon className="size-3.5" />
                  <Trans>View raw prompt</Trans>
                </Button>
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>

      {snapshot ? (
        <RawPromptDialog
          open={rawOpen}
          onOpenChange={setRawOpen}
          snapshot={snapshot}
        />
      ) : null}
    </>
  );
});
