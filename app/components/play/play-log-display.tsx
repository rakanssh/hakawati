import { Fragment, memo, useCallback, useMemo, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2Icon } from "lucide-react";
import { LogEntryBubble, LogBlockBubble } from "@/components/play/log";
import { PassageSelectionActions } from "@/components/play/passage-selection-actions";
import { StoryText } from "@/components/play/log/story-text";
import { LogEntry, LogEntryRole } from "@/types/log.type";
import {
  getLatestGmEntryId,
  getLogBlockNarrationItem,
  getStoryEntryNarrationItem,
  LogBlock,
  NarrationItem,
} from "@/lib/play-utils";
import { useActiveMemoryChapterCount } from "@/hooks/useActiveMemoryChapterCount";
import { useSettingsStore, useTaleStore } from "@/store";
import {
  activeTakeNote,
  usePassageTakesStore,
} from "@/store/usePassageTakesStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";
import { Trans, useLingui } from "@lingui/react/macro";
import { useIsMobile } from "@/hooks/useIsMobile";
import { hasTextSelection } from "@/lib/text-selection";

interface PlayLogDisplayProps {
  blocks: LogBlock[];
  loadingOlder: boolean;
  isStreaming: boolean;
  editDisabled?: boolean;
  currentlyEditingLogId: string | null;
  setCurrentlyEditingLogId: (id: string | null) => void;
  updateLogEntry: (id: string, updates: Partial<LogEntry>) => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  onViewportScroll: () => void;
  narration?: {
    activeItemId: string | null;
    loadingItemId: string | null;
    onNarrate: (item: NarrationItem) => void;
  };
  onSelectTake?: (index: number) => void;
  onSteerRetry?: (steerNote: string) => void;
  actionsDisabled?: boolean;
}

export const PlayLogDisplay = memo(function PlayLogDisplay({
  blocks,
  loadingOlder,
  isStreaming,
  editDisabled = false,
  currentlyEditingLogId,
  setCurrentlyEditingLogId,
  updateLogEntry,
  viewportRef,
  onViewportScroll,
  narration,
  onSelectTake,
  onSteerRetry,
  actionsDisabled = false,
}: PlayLogDisplayProps) {
  const disableEdits = isStreaming || editDisabled;
  const { t } = useLingui();
  const fontSize = useSettingsStore((state) => state.fontSize);
  const highlightLatestSection = useSettingsStore(
    (state) => state.highlightLatestSection,
  );
  const storyMemory = useSettingsStore((state) => state.storyMemory);
  const taleId = useTaleStore((state) => state.id);
  const memoryChapters = useTaleStore((state) => state.memoryChapters);
  const activeTakes = usePassageTakesStore((state) => state.active);
  const activeChapterCount = useActiveMemoryChapterCount(isStreaming);
  const boundaryEntryId =
    activeChapterCount > 0
      ? (memoryChapters[activeChapterCount - 1]?.endEntryId ?? null)
      : null;
  const latestGmEntryId = useMemo(() => getLatestGmEntryId(blocks), [blocks]);
  const { isMobilePlatform } = useIsMobile();
  const openStoryMemory = useCallback(() => {
    const panel = useStoryPanelStore.getState();
    panel.setTab("story");
    panel.setOpen(true);
  }, []);
  // Remember where the reader pressed, so an edit can put the caret right there.
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const [editPoint, setEditPoint] = useState<{ x: number; y: number } | null>(
    null,
  );
  const startEditing = useCallback(
    (entryId: string) => {
      if (pointerRef.current && hasTextSelection()) return;
      setEditPoint(pointerRef.current);
      setCurrentlyEditingLogId(entryId);
    },
    [setCurrentlyEditingLogId],
  );
  const commitEdit = useCallback(
    (entryId: string, text: string) => {
      updateLogEntry(entryId, { text });
      setCurrentlyEditingLogId(null);
    },
    [setCurrentlyEditingLogId, updateLogEntry],
  );
  const cancelEdit = useCallback(
    () => setCurrentlyEditingLogId(null),
    [setCurrentlyEditingLogId],
  );

  const displayBlocks = useMemo(
    () =>
      storyMemory && boundaryEntryId !== null
        ? blocks.flatMap((block): LogBlock[] => {
            if (block.role !== LogEntryRole.GM || block.entries.length <= 1) {
              return [block];
            }
            const cut = block.entries.findIndex(
              (entry) => entry.id === boundaryEntryId,
            );
            if (cut < 0 || cut === block.entries.length - 1) return [block];
            return [
              {
                ...block,
                chainId: undefined,
                entries: block.entries.slice(0, cut + 1),
              },
              {
                ...block,
                chainId: undefined,
                entries: block.entries.slice(cut + 1),
              },
            ];
          })
        : blocks,
    [blocks, boundaryEntryId, storyMemory],
  );

  return (
    <div
      ref={logRef}
      className="relative min-h-0"
      onPointerDownCapture={(event) => {
        pointerRef.current = { x: event.clientX, y: event.clientY };
      }}
      onKeyDownCapture={() => {
        pointerRef.current = null;
      }}
    >
      {/* The reading surface, styled by the theme. The story scrolls inside it, so text and the scrollbar stay within its frame. */}
      <div
        data-play-backdrop=""
        className="absolute inset-x-0 mx-auto flex w-full max-w-(--play-column-max) flex-col overflow-hidden"
      >
        <ScrollArea
          className="min-h-0 w-full flex-1"
          viewportRef={viewportRef}
          onViewportScroll={onViewportScroll}
          viewportClassName="!flex !flex-col"
          style={
            {
              "--game-log-font-size": `calc(${fontSize}rem * var(--story-scale, 1))`,
            } as React.CSSProperties
          }
        >
          <div
            data-play-column=""
            className="mx-auto flex min-h-full w-full max-w-(--play-column-max) flex-col px-3 pt-8 pb-2.5 sm:px-5 sm:pt-7 lg:px-7"
            // Room for the phone's top bar.
            style={isMobilePlatform ? { paddingTop: "3rem" } : undefined}
          >
            {loadingOlder && (
              <div className="flex items-center justify-center py-2 text-muted-foreground">
                <Loader2Icon className="me-2 h-4 w-4 animate-spin" />
                <span className="text-sm">
                  <Trans>Loading older entries...</Trans>
                </span>
              </div>
            )}
            {displayBlocks.length > 0 ? (
              displayBlocks.map((block, blockIndex) => {
                const isLastBlock = blockIndex === displayBlocks.length - 1;
                const isStreamingBlock =
                  isStreaming && isLastBlock && block.role === LogEntryRole.GM;
                const lastBlockEntryId = block.entries.at(-1)?.id;
                const blockPassageTakes =
                  isLastBlock &&
                  !isStreamingBlock &&
                  block.role === LogEntryRole.GM &&
                  onSelectTake &&
                  activeTakes &&
                  activeTakes.taleId === taleId &&
                  activeTakes.takes.length > 1 &&
                  lastBlockEntryId ===
                    activeTakes.takes[activeTakes.activeIndex]?.id
                    ? {
                        index: activeTakes.activeIndex,
                        count: activeTakes.takes.length,
                        note: activeTakeNote(activeTakes),
                        disabled: actionsDisabled,
                        onPrev: () => onSelectTake(activeTakes.activeIndex - 1),
                        onNext: () => onSelectTake(activeTakes.activeIndex + 1),
                      }
                    : undefined;
                const blockSteerRetry =
                  isMobilePlatform &&
                  isLastBlock &&
                  !isStreamingBlock &&
                  block.role === LogEntryRole.GM &&
                  onSteerRetry
                    ? {
                        disabled: actionsDisabled,
                        onSteer: onSteerRetry,
                      }
                    : undefined;
                const blockNarrationItem = getLogBlockNarrationItem(block);
                const blockNarration =
                  narration && blockNarrationItem
                    ? {
                        isLoading:
                          narration.loadingItemId === blockNarrationItem.id,
                        isActive:
                          narration.activeItemId === blockNarrationItem.id,
                        onNarrate: () =>
                          narration.onNarrate(blockNarrationItem),
                      }
                    : undefined;

                const showMemoryDivider =
                  storyMemory &&
                  boundaryEntryId !== null &&
                  block.entries.some((entry) => entry.id === boundaryEntryId);

                return (
                  <Fragment key={block.entries[0].id}>
                    <div className="py-1.5">
                      {block.role === LogEntryRole.GM ? (
                        <LogBlockBubble
                          block={block}
                          isStreaming={isStreamingBlock}
                          onEditStart={startEditing}
                          editingEntryId={currentlyEditingLogId}
                          editPoint={editPoint}
                          onEditCommit={commitEdit}
                          onEditCancel={cancelEdit}
                          editDisabled={disableEdits}
                          highlightedEntryId={
                            highlightLatestSection
                              ? (latestGmEntryId ?? undefined)
                              : undefined
                          }
                          narration={blockNarration}
                          passageTakes={blockPassageTakes}
                          steerRetry={blockSteerRetry}
                        />
                      ) : (
                        block.entries.map((entry) => {
                          const isEditing = currentlyEditingLogId === entry.id;
                          const entryNarrationItem =
                            getStoryEntryNarrationItem(entry);

                          return (
                            <div
                              key={entry.id}
                              data-log-entry-id={entry.id}
                              className={`rounded-xs ${!isEditing && !disableEdits ? "cursor-pointer hover:bg-accent/20" : ""}`}
                              role={
                                !isEditing && !disableEdits
                                  ? "button"
                                  : undefined
                              }
                              tabIndex={
                                !isEditing && !disableEdits ? 0 : undefined
                              }
                              aria-label={
                                !isEditing && !disableEdits
                                  ? t`Edit entry`
                                  : undefined
                              }
                              onClick={
                                !isEditing && !disableEdits
                                  ? () => startEditing(entry.id)
                                  : undefined
                              }
                              onKeyDown={(event) => {
                                if (
                                  isEditing ||
                                  disableEdits ||
                                  event.target !== event.currentTarget
                                )
                                  return;
                                if (
                                  event.key === "Enter" ||
                                  event.key === " "
                                ) {
                                  event.preventDefault();
                                  startEditing(entry.id);
                                }
                              }}
                            >
                              <LogEntryBubble
                                entry={entry}
                                narration={
                                  narration && entryNarrationItem
                                    ? {
                                        isLoading:
                                          narration.loadingItemId ===
                                          entryNarrationItem.id,
                                        isActive:
                                          narration.activeItemId ===
                                          entryNarrationItem.id,
                                        onNarrate: () =>
                                          narration.onNarrate(
                                            entryNarrationItem,
                                          ),
                                      }
                                    : undefined
                                }
                                content={
                                  isEditing ? (
                                    <StoryText
                                      segments={[
                                        { id: entry.id, text: entry.text },
                                      ]}
                                      editingSegmentId={entry.id}
                                      editPoint={editPoint}
                                      onCommitEdit={commitEdit}
                                      onCancelEdit={cancelEdit}
                                    />
                                  ) : undefined
                                }
                              />
                            </div>
                          );
                        })
                      )}
                    </div>
                    {showMemoryDivider && (
                      <div
                        data-story-memory-divider=""
                        className="my-3 flex items-center gap-3 select-none"
                      >
                        <div className="h-px flex-1 bg-border/60" />
                        <button
                          type="button"
                          onClick={openStoryMemory}
                          className="text-xs text-muted-foreground/80 transition-colors hover:text-foreground"
                        >
                          <Trans>Compacted above</Trans>
                        </button>
                        <div className="h-px flex-1 bg-border/60" />
                      </div>
                    )}
                  </Fragment>
                );
              })
            ) : (
              <div className="flex flex-1 items-center justify-center">
                <p
                  className="text-muted-foreground"
                  style={{ fontSize: "var(--game-log-font-size, 1rem)" }}
                >
                  <Trans>
                    Take an action or send a director&apos;s note to start the
                    adventure.
                  </Trans>
                </p>
              </div>
            )}
          </div>
        </ScrollArea>
      </div>
      <PassageSelectionActions containerRef={logRef} />
    </div>
  );
});
