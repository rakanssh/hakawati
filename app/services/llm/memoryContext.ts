import { create } from "zustand";
import { getPromptComponentContent } from "@/lib/prompt-components";
import {
  MEMORY_CAP_SHARE,
  type IndexedMemoryChapter,
} from "@/lib/story-memory";
import { getActiveStorytellerPrompt, INPUT_FORMAT_GUIDE } from "@/prompts";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import { PromptComponentType } from "@/types";
import {
  assembleContextMessages,
  type AssembleContextMessagesParams,
  type AssembleContextMessagesResult,
} from "./contextAssembly";
import { countTokens } from "./tokenCounter";

const observedNonHistoryTokens = new Map<string, number>();

export interface ObservedMemoryBoundary {
  taleId: string;
  activeChapterCount: number;
  chapterSignature: string;
  totalLogCount: number;
  contextWindow: number;
  maxTokens: number;
}

export function memoryChapterSignature(
  chapters: readonly Pick<IndexedMemoryChapter, "endEntryId">[],
): string {
  return chapters.map((chapter) => chapter.endEntryId).join(",");
}

export const useObservedMemoryBoundaryStore = create<{
  observed: ObservedMemoryBoundary | null;
}>()(() => ({ observed: null }));

export function storyMemoryEnabled(): boolean {
  return useSettingsStore.getState().storyMemory === true;
}

export function getLivePromptBudget(): number {
  const settings = useSettingsStore.getState();
  const narratorModel = settings.modelRoles.narrator.model;
  const contextLimit = Math.min(
    narratorModel?.contextLength ?? settings.contextWindow,
    settings.contextWindow,
  );
  return Math.max(1, contextLimit - Math.max(0, settings.maxTokens));
}

export function estimateHistoryBudget(taleId: string): number {
  const promptBudget = getLivePromptBudget();
  const observed = observedNonHistoryTokens.get(taleId);
  if (observed !== undefined) {
    return Math.max(0, promptBudget - observed);
  }
  const tale = useTaleStore.getState();
  if (tale.id !== taleId) {
    return Math.max(0, Math.floor(promptBudget * 0.8));
  }
  const aiInstructions =
    getPromptComponentContent(
      tale.components,
      PromptComponentType.AI_INSTRUCTIONS,
    ) || getActiveStorytellerPrompt();
  const plot =
    getPromptComponentContent(tale.components, PromptComponentType.PLOT) ?? "";
  const authorNote =
    getPromptComponentContent(
      tale.components,
      PromptComponentType.AUTHOR_NOTE,
    ) ?? "";
  const pinnedCards = tale.storyCards
    .filter((card) => card.isPinned)
    .map((card) => `${card.title}\n${card.content}`)
    .join("\n");
  const estimatedFixed =
    countTokens(`${aiInstructions}\n\n${INPUT_FORMAT_GUIDE}`) +
    countTokens(plot) +
    countTokens(authorNote) +
    countTokens(pinnedCards) +
    120;
  return Math.max(0, promptBudget - estimatedFixed);
}

export function assembleStoryContext(
  params: AssembleContextMessagesParams,
  source: {
    taleId: string;
    memoryChapters: readonly IndexedMemoryChapter[];
    oldestLoadedIndex: number;
    isNarrator: boolean;
  },
): AssembleContextMessagesResult {
  const effectiveParams: AssembleContextMessagesParams = {
    ...params,
    cardScanDepth: useSettingsStore.getState().storyCardScanDepth,
    ...(source.isNarrator ? { includeBreakdown: true } : {}),
  };
  if (!storyMemoryEnabled()) return assembleContextMessages(effectiveParams);

  const result = assembleContextMessages({
    ...effectiveParams,
    memory: {
      chapters: source.memoryChapters,
      share: MEMORY_CAP_SHARE,
      oldestLoadedIndex: source.oldestLoadedIndex,
    },
  });

  if (source.isNarrator && result.memory) {
    const settings = useSettingsStore.getState();
    observedNonHistoryTokens.set(
      source.taleId,
      Math.max(0, params.promptBudget - result.memory.historyBudget),
    );
    useObservedMemoryBoundaryStore.setState({
      observed: {
        taleId: source.taleId,
        activeChapterCount: result.memory.activeChapterCount,
        chapterSignature: memoryChapterSignature(source.memoryChapters),
        totalLogCount: useTaleStore.getState().totalLogCount,
        contextWindow: settings.contextWindow,
        maxTokens: settings.maxTokens,
      },
    });
  }
  return result;
}
