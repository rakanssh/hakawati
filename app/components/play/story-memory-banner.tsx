import { memo, useMemo } from "react";
import { Loader2Icon, XIcon } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { estimateHistoryBudget } from "@/services/llm/memoryContext";
import {
  shouldOfferCatchUpBanner,
  stopStoryMemoryJob,
  summarizeEarlier,
  useStoryMemoryStatusStore,
} from "@/services/story-memory";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";

export const StoryMemoryBanner = memo(function StoryMemoryBanner({
  isStreaming,
}: {
  isStreaming: boolean;
}) {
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
  const helperConfigured = useSettingsStore((state) =>
    isModelRoleConfigured(state.modelRoles.utility),
  );

  const statusTaleId = useStoryMemoryStatusStore((state) => state.taleId);
  const activity = useStoryMemoryStatusStore((state) => state.activity);
  const progress = useStoryMemoryStatusStore((state) => state.progress);
  const dismissed = useStoryMemoryStatusStore((state) =>
    Boolean(state.dismissedBannerTaleIds[taleId]),
  );
  const dismissBanner = useStoryMemoryStatusStore(
    (state) => state.dismissBanner,
  );

  const isBackfilling = statusTaleId === taleId && activity === "backfilling";

  const showPrompt = useMemo(() => {
    if (isStreaming || dismissed || isBackfilling) return false;
    void contextWindow;
    void maxTokens;
    void components;
    void storyCards;
    return shouldOfferCatchUpBanner({
      taleId,
      log,
      oldestLoadedIndex,
      memoryChapters,
      storyMemory,
      helperConfigured,
      historyBudget: estimateHistoryBudget(taleId),
    });
  }, [
    isStreaming,
    dismissed,
    isBackfilling,
    contextWindow,
    maxTokens,
    components,
    storyCards,
    taleId,
    log,
    oldestLoadedIndex,
    memoryChapters,
    storyMemory,
    helperConfigured,
  ]);

  if (!isBackfilling && !showPrompt) return null;

  const handleSummarize = async () => {
    try {
      await summarizeEarlier(taleId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div
      data-story-memory-banner=""
      className="mx-auto w-full max-w-(--play-column-max) px-3 pb-2 sm:px-5 lg:px-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xs border border-border/70 bg-card/85 px-3 py-2 text-sm shadow-xs backdrop-blur-sm">
        {isBackfilling ? (
          <>
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
              <span className="truncate">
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
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={stopStoryMemoryJob}
            >
              <Trans>Stop</Trans>
            </Button>
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground sm:text-sm">
              <Trans>
                Summarize earlier passages so the AI keeps up? Your story text
                won&apos;t change.
              </Trans>
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                onClick={() => void handleSummarize()}
              >
                <Trans>Summarize</Trans>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setStoryMemory(false)}
              >
                <Trans>Turn off</Trans>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                aria-label={t`Dismiss`}
                onClick={() => dismissBanner(taleId)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
});
