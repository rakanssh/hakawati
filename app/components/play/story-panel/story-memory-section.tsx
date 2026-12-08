import { useMemo, useState } from "react";
import {
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  TrashIcon,
} from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SetupSection } from "@/components/layout/settings/settings-rows";
import { type IndexedMemoryChapter } from "@/lib/story-memory";
import { useActiveMemoryChapterCount } from "@/hooks/useActiveMemoryChapterCount";
import { useIsMobile } from "@/hooks/useIsMobile";
import { countMemoryChapterTokens } from "@/services/llm/contextAssembly";
import { estimateHistoryBudget } from "@/services/llm/memoryContext";
import { goToLogEntry } from "@/services/tale-search";
import {
  clearStoryMemory,
  editMemoryChapter,
  hasUnsummarizedEarlierGap,
  planMemoryCompaction,
  redoMemoryChapter,
  stopStoryMemoryJob,
  summarizeEarlier,
  summarizeNow,
  useStoryMemoryStatusStore,
} from "@/services/story-memory";
import { usePlayActivityStore } from "@/store/usePlayActivityStore";
import { useSettingsModalStore } from "@/store/useSettingsModalStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";

function ChapterCard({
  chapter,
  partNumber,
  fullTextFits,
  busy,
  updating,
  helperReady,
  narrating,
  taleId,
}: {
  chapter: IndexedMemoryChapter;
  partNumber: number;
  fullTextFits: boolean;
  busy: boolean;
  updating: boolean;
  helperReady: boolean;
  narrating: boolean;
  taleId: string;
}) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const tokens = countMemoryChapterTokens(chapter.text);

  const goToChapter = () => {
    if (isMobilePlatform) useStoryPanelStore.getState().setOpen(false);
    void goToLogEntry({ index: chapter.startIndex, entryId: chapter.fromId });
  };

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      await editMemoryChapter(taleId, chapter.endEntryId, draft);
      setDraft(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const redo = async () => {
    try {
      await redoMemoryChapter(taleId, chapter.endEntryId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xs border p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={goToChapter}
            title={t`Go to this part of the story`}
            className="rounded-xs text-xs font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {chapter.folded ? (
              <Trans>Earlier</Trans>
            ) : (
              <Trans>Part {partNumber}</Trans>
            )}
          </button>
          <span className="text-xs text-muted-foreground">
            {t`~${tokens} tokens`}
          </span>
          {updating ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2Icon className="size-3 animate-spin" />
              <Trans>Updating…</Trans>
            </span>
          ) : chapter.stale ? (
            <span className="text-xs text-muted-foreground">
              <Trans>Outdated</Trans>
            </span>
          ) : fullTextFits ? (
            <span className="text-xs text-muted-foreground">
              <Trans>Full text fits</Trans>
            </span>
          ) : null}
        </div>
        {draft === null && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              disabled={busy || narrating || !helperReady}
              aria-label={t`Redo summary`}
              onClick={() => void redo()}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              disabled={busy}
              aria-label={t`Edit summary`}
              onClick={() => setDraft(chapter.text)}
            >
              <PencilIcon className="size-3.5" />
            </Button>
          </div>
        )}
      </div>

      {draft !== null ? (
        <div className="flex flex-col gap-2">
          <Textarea
            dir="auto"
            rows={5}
            value={draft}
            aria-label={t`Story compaction`}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => setDraft(null)}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || !draft.trim()}
              onClick={() => void save()}
            >
              <Trans>Save</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <p
          dir="auto"
          className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90"
        >
          {chapter.text}
        </p>
      )}
    </div>
  );
}

export function StoryMemorySection() {
  const { t } = useLingui();
  const taleId = useTaleStore((state) => state.id);
  const log = useTaleStore((state) => state.log);
  const oldestLoadedIndex = useTaleStore((state) => state.oldestLoadedIndex);
  const memoryChapters = useTaleStore((state) => state.memoryChapters);
  const components = useTaleStore((state) => state.components);
  const storyCards = useTaleStore((state) => state.storyCards);

  const storyMemory = useSettingsStore((state) => state.storyMemory);
  const setStoryMemory = useSettingsStore((state) => state.setStoryMemory);
  const contextWindow = useSettingsStore((state) => state.contextWindow);
  const maxTokens = useSettingsStore((state) => state.maxTokens);
  const helperReady = useSettingsStore((state) =>
    isModelRoleConfigured(state.modelRoles.utility),
  );
  const openSettings = useSettingsModalStore((state) => state.openSettings);
  const narrating = usePlayActivityStore((state) => state.narrating > 0);

  const statusTaleId = useStoryMemoryStatusStore((state) => state.taleId);
  const activity = useStoryMemoryStatusStore((state) => state.activity);
  const targetEntryId = useStoryMemoryStatusStore(
    (state) => state.targetEntryId,
  );
  const progress = useStoryMemoryStatusStore((state) => state.progress);

  const [confirmClear, setConfirmClear] = useState(false);

  const activeHere = statusTaleId === taleId && activity !== "idle";
  const isBackfilling = activeHere && activity === "backfilling";
  const isSummarizing = activeHere && activity === "summarizing";

  const canSummarizeNow = useMemo(() => {
    if (!storyMemory || !helperReady || narrating || activeHere) return false;
    void contextWindow;
    void maxTokens;
    void components;
    void storyCards;
    return (
      planMemoryCompaction({
        log,
        oldestLoadedIndex,
        chapters: memoryChapters,
        historyBudget: estimateHistoryBudget(taleId),
        force: true,
      }) !== null
    );
  }, [
    storyMemory,
    helperReady,
    narrating,
    activeHere,
    contextWindow,
    maxTokens,
    components,
    storyCards,
    log,
    oldestLoadedIndex,
    memoryChapters,
    taleId,
  ]);

  const activeChapterCount = useActiveMemoryChapterCount(narrating);

  const hasEarlierUnsummarized = hasUnsummarizedEarlierGap(
    memoryChapters,
    oldestLoadedIndex,
  );

  const handleSummarizeNow = async () => {
    try {
      await summarizeNow(taleId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleSummarizeEarlier = async () => {
    try {
      await summarizeEarlier(taleId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleClear = async () => {
    setConfirmClear(false);
    try {
      await clearStoryMemory(taleId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <SetupSection title={<Trans>Story compaction</Trans>}>
      {!storyMemory ? (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <p className="text-sm text-muted-foreground">
            <Trans>Story compaction is off.</Trans>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setStoryMemory(true)}
          >
            <Trans>Turn on</Trans>
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {!helperReady ? (
            <div className="flex items-center justify-between gap-2 px-0.5">
              <p className="text-sm text-muted-foreground">
                <Trans>Set up the Helper for story compaction</Trans>
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openSettings("ai-setup")}
              >
                <Trans>AI Setup</Trans>
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {activeHere ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={stopStoryMemoryJob}
                >
                  <Loader2Icon className="size-3.5 animate-spin" />
                  <Trans>Stop</Trans>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canSummarizeNow}
                  onClick={() => void handleSummarizeNow()}
                >
                  <Trans>Summarize now</Trans>
                </Button>
              )}
              {memoryChapters.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-destructive"
                  disabled={activeHere}
                  aria-label={t`Clear story compaction`}
                  onClick={() => setConfirmClear(true)}
                >
                  <TrashIcon className="size-4" />
                </Button>
              )}
            </div>
          )}

          {isBackfilling ? (
            <div className="flex items-center justify-between gap-2 rounded-xs border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-2">
                <Loader2Icon className="size-3.5 animate-spin" />
                {progress ? (
                  <Trans>
                    Summarizing earlier story ({progress.done} of{" "}
                    {progress.total})…
                  </Trans>
                ) : (
                  <Trans>Summarizing earlier story…</Trans>
                )}
              </span>
            </div>
          ) : isSummarizing ? (
            <div className="flex items-center gap-2 rounded-xs border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" />
              <Trans>Summarizing…</Trans>
            </div>
          ) : hasEarlierUnsummarized && helperReady ? (
            <div className="flex items-center justify-between gap-2 rounded-xs border border-dashed px-3 py-2">
              <span className="text-xs text-muted-foreground">
                <Trans>Earlier passages aren&apos;t compacted yet.</Trans>
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={activeHere || narrating}
                onClick={() => void handleSummarizeEarlier()}
              >
                <Trans>Summarize earlier</Trans>
              </Button>
            </div>
          ) : null}

          {memoryChapters.length === 0 ? (
            !hasEarlierUnsummarized && (
              <p className="px-0.5 text-sm text-muted-foreground">
                <Trans>
                  Summaries appear once the story fills the context window.
                </Trans>
              </p>
            )
          ) : (
            <div className="flex flex-col gap-2.5">
              {memoryChapters.map((chapter, index) => (
                <ChapterCard
                  key={chapter.endEntryId}
                  chapter={chapter}
                  partNumber={index + 1}
                  fullTextFits={index >= activeChapterCount}
                  busy={activeHere}
                  updating={
                    activeHere &&
                    targetEntryId === chapter.endEntryId &&
                    (activity === "redoing" || activity === "folding")
                  }
                  helperReady={helperReady}
                  narrating={narrating}
                  taleId={taleId}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Clear story compaction?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                This clears the saved summaries without touching any story text.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Trans>Cancel</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleClear()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              <Trans>Clear</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SetupSection>
  );
}
