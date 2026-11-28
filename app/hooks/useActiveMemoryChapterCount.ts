import { useMemo, useRef } from "react";
import { resolveActiveMemoryChapterCount } from "@/services/llm/contextAssembly";
import {
  estimateHistoryBudget,
  memoryChapterSignature,
  useObservedMemoryBoundaryStore,
} from "@/services/llm/memoryContext";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";

export function useActiveMemoryChapterCount(isStreaming: boolean): number {
  const storyMemory = useSettingsStore((state) => state.storyMemory);
  const contextWindow = useSettingsStore((state) => state.contextWindow);
  const maxTokens = useSettingsStore((state) => state.maxTokens);
  const taleId = useTaleStore((state) => state.id);
  const log = useTaleStore((state) => state.log);
  const totalLogCount = useTaleStore((state) => state.totalLogCount);
  const oldestLoadedIndex = useTaleStore((state) => state.oldestLoadedIndex);
  const memoryChapters = useTaleStore((state) => state.memoryChapters);
  const components = useTaleStore((state) => state.components);
  const storyCards = useTaleStore((state) => state.storyCards);
  const observed = useObservedMemoryBoundaryStore((state) => state.observed);
  const lastCountRef = useRef(0);

  const chapterSignature = memoryChapterSignature(memoryChapters);
  const matchesObserved =
    observed !== null &&
    observed.taleId === taleId &&
    observed.chapterSignature === chapterSignature &&
    observed.totalLogCount === totalLogCount &&
    observed.contextWindow === contextWindow &&
    observed.maxTokens === maxTokens;

  return useMemo(() => {
    if (!storyMemory || memoryChapters.length === 0) {
      lastCountRef.current = 0;
      return 0;
    }
    if (matchesObserved && observed) {
      const clamped = Math.min(
        observed.activeChapterCount,
        memoryChapters.length,
      );
      lastCountRef.current = clamped;
      return clamped;
    }
    if (isStreaming) {
      return Math.min(lastCountRef.current, memoryChapters.length);
    }
    void contextWindow;
    void maxTokens;
    void components;
    void storyCards;
    const computed = resolveActiveMemoryChapterCount({
      log,
      oldestLoadedIndex,
      chapters: memoryChapters,
      historyBudget: estimateHistoryBudget(taleId),
    });
    lastCountRef.current = computed;
    return computed;
  }, [
    storyMemory,
    memoryChapters,
    matchesObserved,
    observed,
    isStreaming,
    components,
    storyCards,
    log,
    oldestLoadedIndex,
    taleId,
    contextWindow,
    maxTokens,
  ]);
}
