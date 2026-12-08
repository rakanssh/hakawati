import { useTaleStore } from "@/store/useTaleStore";
import {
  usePlayActivityStore,
  waitForPlayActivity,
} from "@/store/usePlayActivityStore";
import { cn } from "@/lib/utils";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/layout";
import { MobilePlayHeader } from "@/components/layout/mobile-play-header";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type CSSProperties,
} from "react";
import { ArrowDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { GameMode, LogEntryMode, LogEntryRole } from "@/types";
import { usePersistTale, useLoadTale } from "@/hooks/useGameSaves";
import { toast } from "sonner";
import {
  PlayInputControls,
  PlayLogDisplay,
  TtsPlayer,
} from "@/components/play";
import { StoryMemoryBanner } from "@/components/play/story-memory-banner";
import { TaleSearchBar } from "@/components/play/tale-search-bar";
import {
  findEnclosingChapter,
  isMeaningfulTextChange,
} from "@/lib/story-memory";
import {
  isStoryMemoryBackfilling,
  scheduleStaleMemoryRedo,
  useStoryMemoryStatusStore,
} from "@/services/story-memory";
import {
  getAutoNarrationItem,
  groupLogEntriesIntoBlocks,
} from "@/lib/play-utils";
import { Outlet } from "@tanstack/react-router";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLastPlayedStore } from "@/store/useLastPlayedStore";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { useHideOnScroll } from "@/hooks/useHideOnScroll";
import { useZoom } from "@/hooks/useZoom";
import { FONT_SIZE_MAX, FONT_SIZE_MIN } from "@/lib/appearance-limits";
import { useAutoSave } from "@/hooks/useAutoSave";
import { showSaveError } from "@/lib/save-errors";
import { usePlaySession } from "@/hooks/usePlaySession";
import {
  holdOpenTaleForPlay,
  holdOpenTaleWhile,
} from "@/services/open-tale-sync";
import { loadOlderLogEntries } from "@/services/tale-log";
import { useTtsPlayback } from "@/hooks/useTtsPlayback";
import { Trans, useLingui } from "@lingui/react/macro";
import { ThemeScene } from "@/themes/scenes/theme-scene";

const loadMoreOlderEntries = () => loadOlderLogEntries(50);
const MOBILE_SIDEBAR_STYLE: CSSProperties = {
  paddingInlineStart: "env(safe-area-inset-left)",
};

export default function Play() {
  const { t } = useLingui();
  const {
    log,
    updateLogEntry,
    oldestLoadedIndex,
    isLoadingOlderEntries,
    name,
    description,
    components,
    stats,
    inventory,
    storyCards,
    gameMode,
    undoStack,
    id: taleId,
  } = useTaleStore();

  const { fontSize, setFontSize } = useSettingsStore();
  const narratorConfig = useSettingsStore((state) => state.modelRoles.narrator);
  const autoNarrate = useSettingsStore((state) => state.autoNarrate);
  const isBackfillingMemory = useStoryMemoryStatusStore(
    (state) => state.taleId === taleId && state.activity === "backfilling",
  );
  const speechBusy = usePlayActivityStore((state) => state.speech > 0);
  const { isMobilePlatform } = useIsMobile();
  const { lastPlayedTaleId } = useLastPlayedStore();
  const { load, loading: isLoadingTale } = useLoadTale();
  const { save, editEntry } = usePersistTale();

  const [currentlyEditingLogId, setCurrentlyEditingLogId] = useState<
    string | null
  >(null);

  const lastTaleIdRef = useRef(taleId);
  const hasAutoSentRef = useRef(false);
  const autoNarratedEntryIdsRef = useRef<Set<string>>(new Set());
  const autoNarrationInitializedRef = useRef(false);

  const {
    input,
    setInput,
    action,
    setAction,
    loading,
    saving,
    handleSubmit,
    handleContinue,
    handleRetry,
    handleSelectTake,
    handleUndo,
    handleRedo,
    handleStop,
    executeLlmSend,
  } = usePlaySession();

  const handleTtsError = useCallback(
    (error: unknown) => {
      const message =
        error instanceof Error
          ? error.message
          : t`Failed to generate narration audio.`;
      toast.error(message);
    },
    [t],
  );

  const ttsPlayback = useTtsPlayback({
    taleId,
    onError: handleTtsError,
  });
  const enqueueNarration = ttsPlayback.enqueue;

  const infiniteScroll = useMemo(
    () => ({
      loadThreshold: 200,
      debounceMs: 300,
      hasMore: oldestLoadedIndex > 0,
      isLoading: isLoadingOlderEntries,
      onLoadMore: loadMoreOlderEntries,
    }),
    [oldestLoadedIndex, isLoadingOlderEntries],
  );

  const {
    stickToBottom,
    setStickToBottom,
    viewportRef,
    scrollToBottom,
    handleScroll,
    loadingOlder,
  } = useStickToBottom({
    threshold: 64,
    infiniteScroll,
  });

  // The phone's top bar tucks away while the reader scrolls on.
  const { hidden: headerHidden, onScroll: trackHeaderScroll } =
    useHideOnScroll(viewportRef);
  const handleViewportScroll = useCallback(() => {
    handleScroll();
    if (isMobilePlatform) trackHeaderScroll();
  }, [handleScroll, isMobilePlatform, trackHeaderScroll]);

  const { showIndicator: showZoomIndicator, isIndicatorVisible } = useZoom({
    zoom: fontSize,
    setZoom: setFontSize,
    keyboard: false,
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    step: 0.1,
    defaultZoom: 1,
    fadeDuration: 250,
  });

  const autoSaveData = useMemo(
    () => ({
      id: taleId,
      name,
      description,
      components,
      gameMode,
      stats,
      inventory,
      storyCards,
      undoStack,
    }),
    [
      taleId,
      name,
      description,
      components,
      gameMode,
      stats,
      inventory,
      storyCards,
      undoStack,
    ],
  );

  useAutoSave({
    data: autoSaveData,
    save: useCallback(
      (snapshot: typeof autoSaveData) => save(snapshot.id, snapshot),
      [save],
    ),
    scopeKey: taleId,
    debounceMs: 2000,
    disabled: loading,
    warnOnLeave: true,
    onError: showSaveError,
    saveWhenEnabled: useCallback(
      () =>
        holdOpenTaleWhile(async () => {
          await waitForPlayActivity("narrating");
          if (useTaleStore.getState().id === taleId) await save(taleId);
        }),
      [save, taleId],
    ),
  });

  useEffect(() => holdOpenTaleForPlay(), []);

  // Load last played tale on mount
  useEffect(() => {
    if (!lastPlayedTaleId) return;

    if (!taleId || taleId !== lastPlayedTaleId) {
      load(lastPlayedTaleId).catch((err) => {
        console.error("Failed to auto-load tale in Play:", err);
        toast.error("Failed to load game session.");
      });
    }
  }, [lastPlayedTaleId, taleId, load]);

  useEffect(() => {
    if (loading) setStickToBottom(true);
  }, [loading, setStickToBottom]);

  useEffect(() => {
    if (lastTaleIdRef.current !== taleId) {
      hasAutoSentRef.current = false;
      autoNarratedEntryIdsRef.current = new Set();
      autoNarrationInitializedRef.current = false;
      lastTaleIdRef.current = taleId;
    }

    setStickToBottom(true);
    const timer = setTimeout(() => {
      if (viewportRef.current) {
        viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [taleId, setStickToBottom, viewportRef]);

  useEffect(() => {
    if (!stickToBottom) return;
    scrollToBottom(loading ? "auto" : "smooth");
  }, [log, loading, stickToBottom, scrollToBottom]);

  useEffect(() => {
    if (
      hasAutoSentRef.current ||
      loading ||
      !isModelRoleConfigured(narratorConfig) ||
      isLoadingTale
    ) {
      return;
    }

    if (log.length === 1 && log[0].role === LogEntryRole.PLAYER) {
      const firstEntry = log[0];
      hasAutoSentRef.current = true;
      void executeLlmSend(
        firstEntry.text,
        firstEntry.mode ?? LogEntryMode.DIRECT,
        {
          persistence: {
            type: "new-turn",
            pendingEntries: [firstEntry],
            leadingEntries: [firstEntry],
            fallbackToAppend: true,
          },
        },
      );
    }
  }, [log, loading, narratorConfig, executeLlmSend, isLoadingTale]);

  const blocks = useMemo(() => groupLogEntriesIntoBlocks(log), [log]);
  const narration = useMemo(
    () => ({
      activeItemId: ttsPlayback.activeItemId,
      loadingItemId: ttsPlayback.loadingItemId,
      onNarrate: ttsPlayback.playNow,
    }),
    [ttsPlayback.activeItemId, ttsPlayback.loadingItemId, ttsPlayback.playNow],
  );

  useEffect(() => {
    if (isBackfillingMemory) setCurrentlyEditingLogId(null);
  }, [isBackfillingMemory]);

  const commitLogEntryEdit = useCallback(
    (entryId: string, updates: Parameters<typeof updateLogEntry>[1]) => {
      if (isStoryMemoryBackfilling(taleId)) return;
      const before = useTaleStore.getState();
      const editedOffset = before.log.findIndex(
        (entry) => entry.id === entryId,
      );
      const editedEntry =
        editedOffset >= 0 ? before.log[editedOffset] : undefined;
      const markedChapter =
        editedEntry &&
        isMeaningfulTextChange(editedEntry.text, updates.text) &&
        !("memory" in updates)
          ? findEnclosingChapter(
              before.memoryChapters,
              before.oldestLoadedIndex + editedOffset,
            )
          : undefined;
      updateLogEntry(entryId, updates);
      void editEntry(taleId, entryId, updates)
        .then(() => {
          if (markedChapter && !markedChapter.folded) {
            scheduleStaleMemoryRedo(taleId);
          }
        })
        .catch((error) => {
          console.error("Failed to save edited log entry:", error);
          showSaveError();
        });
    },
    [editEntry, taleId, updateLogEntry],
  );

  useEffect(() => {
    if (loading || isLoadingTale) return;

    const narratableEntries = log
      .map((entry) => ({ entry, item: getAutoNarrationItem(entry) }))
      .filter((candidate) => candidate.item !== null);

    if (!autoNarrationInitializedRef.current) {
      narratableEntries.forEach(({ entry }) =>
        autoNarratedEntryIdsRef.current.add(entry.id),
      );
      autoNarrationInitializedRef.current = true;
      return;
    }

    for (const { entry, item } of narratableEntries) {
      if (autoNarratedEntryIdsRef.current.has(entry.id)) continue;
      autoNarratedEntryIdsRef.current.add(entry.id);
      if (!autoNarrate) continue;
      if (!item) continue;

      enqueueNarration(item);
    }
  }, [autoNarrate, enqueueNarration, isLoadingTale, loading, log]);

  const renderMainContent = () => {
    if (isLoadingTale) {
      return (
        <div className="flex h-full items-center justify-center">
          <div className="text-sm text-muted-foreground animate-pulse">
            <Trans>Loading adventure...</Trans>
          </div>
        </div>
      );
    }

    return (
      <div
        data-play-stage=""
        className="relative grid h-full grid-rows-[1fr_auto]"
      >
        <div data-play-device="" className="contents">
          <PlayLogDisplay
            blocks={blocks}
            loadingOlder={loadingOlder}
            isStreaming={loading}
            editDisabled={isBackfillingMemory}
            currentlyEditingLogId={currentlyEditingLogId}
            setCurrentlyEditingLogId={setCurrentlyEditingLogId}
            updateLogEntry={commitLogEntryEdit}
            viewportRef={viewportRef}
            onViewportScroll={handleViewportScroll}
            narration={narration}
            onSelectTake={handleSelectTake}
            onSteerRetry={handleRetry}
            actionsDisabled={
              loading || saving || isBackfillingMemory || speechBusy
            }
          />
          <div className="flex flex-col">
            <StoryMemoryBanner isStreaming={loading} />
            <PlayInputControls
              action={action}
              setAction={setAction}
              input={input}
              setInput={setInput}
              onSubmit={handleSubmit}
              onStop={handleStop}
              loading={loading}
              saving={saving}
              locked={isBackfillingMemory}
              onContinue={handleContinue}
              onRetry={handleRetry}
              onUndo={handleUndo}
              onRedo={handleRedo}
            />
          </div>
        </div>
        <TaleSearchBar />
        <TtsPlayer
          visible={ttsPlayback.isVisible}
          status={ttsPlayback.status}
          currentTime={ttsPlayback.currentTime}
          duration={ttsPlayback.duration}
          onPause={ttsPlayback.pause}
          onResume={ttsPlayback.resume}
          onSeek={ttsPlayback.seek}
          onStop={ttsPlayback.stop}
        />
        {showZoomIndicator && (
          <div
            className={`pointer-events-none absolute top-4 end-4 z-50 transition-opacity duration-[250ms] ${
              isIndicatorVisible ? "opacity-100" : "opacity-0"
            }`}
          >
            <div className="rounded-xs bg-background/95 px-2 py-1 shadow-lg border border-border backdrop-blur-sm">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                {Math.round(fontSize * 100)}%
              </div>
            </div>
          </div>
        )}
        {!stickToBottom && !loading && (
          <div className="absolute bottom-[calc(9rem+env(safe-area-inset-bottom))] end-4 z-40 animate-in fade-in slide-in-from-bottom-2 duration-200 md:bottom-36">
            <Button
              variant="secondary"
              size="icon"
              className="h-10 w-10 rounded-xs shadow-lg border border-border"
              onClick={() => scrollToBottom()}
              aria-label={t`Scroll to bottom`}
            >
              <ArrowDownIcon className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0">
          <Outlet />
        </div>
      </div>
    );
  };

  return (
    <>
      <ThemeScene withSidebar={gameMode === GameMode.GM} />
      <MobilePlayHeader hidden={headerHidden} />
      {gameMode === GameMode.GM ? (
        <SidebarProvider
          data-play-shell=""
          defaultOpen={true}
          className="min-h-0 h-full"
          style={
            {
              height: "100%",
              "--sidebar-width": "18rem",
            } as CSSProperties
          }
        >
          <AppSidebar
            style={isMobilePlatform ? MOBILE_SIDEBAR_STYLE : undefined}
          />
          <SidebarInset
            className={cn(
              "relative flex h-full flex-col overflow-hidden !rounded-none border-x bg-transparent",
              // On phones the story starts right under the status bar.
              isMobilePlatform && "pt-0",
            )}
            style={
              isMobilePlatform
                ? { paddingInlineEnd: "env(safe-area-inset-right)" }
                : undefined
            }
          >
            {renderMainContent()}
          </SidebarInset>
        </SidebarProvider>
      ) : (
        <div className="flex h-full overflow-hidden">
          <div
            className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-transparent"
            style={
              isMobilePlatform
                ? {
                    paddingInlineStart: "env(safe-area-inset-left)",
                    paddingInlineEnd: "env(safe-area-inset-right)",
                  }
                : undefined
            }
          >
            {renderMainContent()}
          </div>
        </div>
      )}
    </>
  );
}
