import { Fragment, useEffect, useRef, useState } from "react";
import { LLMAction } from "@/types";
import { LogEntryError } from "./log-entry-error";
import { ActionBadge } from "./action-badge";
import { LogBlock } from "@/lib/play-utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  BrainCircuitIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Loader2Icon,
  SlidersHorizontalIcon,
  Volume2Icon,
} from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useSettingsStore } from "@/store";
import { Button } from "@/components/ui/button";
import { PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useLatestPassageRail } from "@/hooks/useLatestPassageRail";
import { SteerRetryPopover } from "./steer-retry-popover";
import { StoryText } from "./story-text";
import { TakeGuidance } from "./take-guidance";

interface LogBlockBubbleProps {
  block: LogBlock;
  isStreaming?: boolean;
  onEditStart?: (entryId: string) => void;
  /** The entry being edited in place, if any, and where the reader clicked to start. */
  editingEntryId?: string | null;
  editPoint?: { x: number; y: number } | null;
  onEditCommit?: (entryId: string, text: string) => void;
  onEditCancel?: () => void;
  editDisabled?: boolean;
  highlightedEntryId?: string;
  narration?: {
    isLoading: boolean;
    isActive: boolean;
    onNarrate: () => void;
  };
  passageTakes?: {
    index: number;
    count: number;
    note?: string;
    disabled?: boolean;
    onPrev: () => void;
    onNext: () => void;
  };
  steerRetry?: {
    disabled?: boolean;
    onSteer: (note: string) => void;
  };
}

export function LogBlockBubble({
  block,
  isStreaming,
  onEditStart,
  editingEntryId,
  editPoint,
  onEditCommit,
  onEditCancel,
  editDisabled,
  highlightedEntryId,
  narration,
  passageTakes,
  steerRetry,
}: LogBlockBubbleProps) {
  const { t } = useLingui();
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [steerOpen, setSteerOpen] = useState(false);
  const thinkingVisibility = useSettingsStore(
    (state) => state.thinkingVisibility,
  );
  const prevStreamingTextLengthRef = useRef(0);

  const storyRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLSpanElement>(null);
  const marksLatest =
    !!highlightedEntryId &&
    block.entries.some((entry) => entry.id === highlightedEntryId) &&
    !block.entries.some((entry) => entry.id === editingEntryId);
  useLatestPassageRail(storyRef, railRef, marksLatest);

  const actions: LLMAction[] = block.entries.flatMap((e) => e.actions || []);
  const latestError = block.entries.at(-1)?.error;
  const hasActionError = block.entries.some((entry) => entry.isActionError);
  const thinkingEntries = block.entries
    .map((entry, entryIndex) => ({
      id: entry.id,
      text: entry.thinking?.trim() ?? "",
      chainIndex: entryIndex,
    }))
    .filter((entry) => entry.text.length > 0);
  const visibleThinkingEntries =
    thinkingVisibility === "latest"
      ? thinkingEntries.slice(-1)
      : thinkingEntries;
  const showThinkingSection =
    thinkingVisibility !== "none" && visibleThinkingEntries.length > 0;
  const showThinkingCountBadge =
    thinkingVisibility === "all" && thinkingEntries.length > 1;
  const showThinkingLabels =
    thinkingVisibility === "all"
      ? visibleThinkingEntries.length > 1
      : thinkingEntries.length > 1;
  const latestStreamingEntry = block.entries.at(-1);
  const footerControls = (
    <div
      data-log-meta=""
      className="mt-2 flex w-full flex-row flex-wrap items-center gap-1.5"
    >
      {narration && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                "!h-7 !w-7 shrink-0 text-muted-foreground hover:text-foreground",
                narration.isActive && "text-primary hover:text-primary",
              )}
              onClick={narration.onNarrate}
              disabled={narration.isLoading}
              aria-label={t`Narrate section`}
            >
              {narration.isLoading ? (
                <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Volume2Icon className="h-3.5 w-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">
            <Trans>Narrate section</Trans>
          </TooltipContent>
        </Tooltip>
      )}
      {showThinkingSection && (
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            aria-label={t`Toggle thinking output`}
          >
            <BrainCircuitIcon className="h-3.5 w-3.5" />
            <span>
              <Trans>Thinking</Trans>
            </span>
            {showThinkingCountBadge && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[10px] leading-none text-foreground">
                {thinkingEntries.length}
              </span>
            )}
            <ChevronDownIcon
              className={`h-3.5 w-3.5 transition-transform ${
                thinkingOpen ? "rotate-180" : ""
              }`}
            />
          </button>
        </CollapsibleTrigger>
      )}
      {passageTakes && passageTakes.count > 1 && (
        <div
          data-passage-takes=""
          className="inline-flex h-7 items-center text-xs text-muted-foreground"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={passageTakes.onPrev}
            disabled={passageTakes.disabled || passageTakes.index === 0}
            aria-label={t`Previous take`}
            className="relative !h-7 !w-6 shrink-0 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-35 phone:after:absolute phone:after:-inset-x-2.5 phone:after:-inset-y-2"
          >
            <ChevronLeftIcon className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
          </Button>
          <span
            data-passage-takes-count=""
            className="min-w-[1.75rem] select-none px-0.5 text-center tabular-nums"
          >
            {passageTakes.index + 1} / {passageTakes.count}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={passageTakes.onNext}
            disabled={
              passageTakes.disabled ||
              passageTakes.index >= passageTakes.count - 1
            }
            aria-label={t`Next take`}
            className="relative !h-7 !w-6 shrink-0 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-35 phone:after:absolute phone:after:-inset-x-2.5 phone:after:-inset-y-2"
          >
            <ChevronRightIcon className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
          </Button>
          {passageTakes.note && <TakeGuidance note={passageTakes.note} />}
        </div>
      )}
      {steerRetry && (
        <SteerRetryPopover
          open={steerOpen}
          onOpenChange={setSteerOpen}
          onSteer={steerRetry.onSteer}
          disabled={steerRetry.disabled}
          align="start"
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              data-passage-steer=""
              disabled={steerRetry.disabled}
              aria-label={t`Steer retry`}
              className="relative inline-flex h-7 items-center gap-1.5 px-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-35 phone:after:absolute phone:after:inset-x-0 phone:after:-inset-y-2"
            >
              <SlidersHorizontalIcon className="h-3.5 w-3.5" />
              <span>
                <Trans>Steer</Trans>
              </span>
            </button>
          </PopoverTrigger>
        </SteerRetryPopover>
      )}
      {actions.length > 0 && (
        <div className="flex flex-row flex-wrap gap-y-1">
          {actions.map((action, idx) => (
            <ActionBadge key={`${action.type}-${idx}`} action={action} />
          ))}
        </div>
      )}
    </div>
  );

  useEffect(() => {
    if (!isStreaming) {
      prevStreamingTextLengthRef.current = 0;
      return;
    }

    const nextLength = latestStreamingEntry?.text.length ?? 0;
    const prevLength = prevStreamingTextLengthRef.current;
    if (prevLength === 0 && nextLength > 0) {
      setThinkingOpen(false);
    }
    prevStreamingTextLengthRef.current = nextLength;
  }, [isStreaming, latestStreamingEntry?.text]);

  const editingInBlock = block.entries.some(
    (entry) => entry.id === editingEntryId,
  );
  const highlightedInBlock =
    !!highlightedEntryId &&
    block.entries.some((entry) => entry.id === highlightedEntryId);

  return (
    <div data-log-block="" className="flex w-full flex-col items-start">
      <div
        ref={storyRef}
        data-log-story=""
        className="relative w-full whitespace-pre-wrap break-words font-normal leading-[1.72] tracking-normal text-foreground/95"
        style={{ fontSize: "var(--game-log-font-size, 1rem)" }}
      >
        {marksLatest && (
          <span ref={railRef} data-latest-rail="" aria-hidden="true" hidden />
        )}
        <StoryText
          segments={block.entries}
          onEditSegment={editDisabled || isStreaming ? undefined : onEditStart}
          highlightedSegmentId={
            highlightedInBlock ? highlightedEntryId : undefined
          }
          editingSegmentId={
            editingInBlock ? (editingEntryId ?? undefined) : undefined
          }
          editPoint={editingInBlock ? editPoint : undefined}
          onCommitEdit={onEditCommit}
          onCancelEdit={onEditCancel}
        />
        {isStreaming && (
          <span
            data-log-caret=""
            className="ms-0.5 inline-block h-[1.1em] w-0.5 animate-pulse bg-primary/70 align-middle"
          />
        )}
      </div>
      {latestError !== undefined && <LogEntryError error={latestError} />}
      {hasActionError && (
        <LogEntryError error={t`A stat or item change failed`} />
      )}
      {showThinkingSection ? (
        <Collapsible
          open={thinkingOpen}
          onOpenChange={setThinkingOpen}
          className="mt-2 w-full max-w-full"
        >
          {footerControls}
          <CollapsibleContent className="mt-2 flex w-full flex-col rounded-xs border border-border/60 bg-card/60 p-2.5 shadow-sm backdrop-blur-sm">
            {visibleThinkingEntries.map((entry, index) => (
              <Fragment key={entry.id}>
                <div className="rounded-xs border border-border/60 bg-background/50 p-2.5">
                  {showThinkingLabels && (
                    <div className="mb-1 flex items-center">
                      <span className="inline-flex items-center rounded-xs border border-log-thinking/25 bg-log-thinking/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-log-thinking-foreground">
                        {entry.chainIndex === 0 ? (
                          <Trans>Initial</Trans>
                        ) : (
                          <Trans>Continuation {entry.chainIndex}</Trans>
                        )}
                      </span>
                    </div>
                  )}
                  <p
                    className="whitespace-pre-wrap text-muted-foreground"
                    style={{ fontSize: "var(--game-log-font-size, 1rem)" }}
                  >
                    {entry.text}
                  </p>
                </div>
                {index < visibleThinkingEntries.length - 1 && (
                  <div className="my-2 border-t border-dashed border-muted-foreground/40" />
                )}
              </Fragment>
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : (
        (narration ||
          actions.length > 0 ||
          (passageTakes && passageTakes.count > 1) ||
          steerRetry) &&
        footerControls
      )}
    </div>
  );
}

export default LogBlockBubble;
