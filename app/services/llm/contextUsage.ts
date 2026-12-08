import { create } from "zustand";
import type { GameMode } from "@/types";
import type { ChatMessage } from "./schema";

export interface ContextUsageCardItem {
  id: string;
  title: string;
  isPinned: boolean;
  tokens: number;
}

export interface ContextUsageChapterItem {
  endEntryId: string;
  partNumber: number;
  folded: boolean;
  stale: boolean;
  tokens: number;
}

export interface NarratorContextSnapshot {
  taleId: string;
  sentAt: number;
  modelId: string;
  modelName?: string;
  gameMode: GameMode;
  contextLimit: number;
  contextWindow: number;
  maxTokens: number;
  promptBudget: number;
  usedTokens: number;
  sections: {
    instructionsTokens: number;
    aiInstructionsTokens: number;
    gmPromptTokens: number;
    authorNoteTokens: number;
    continueNoteTokens: number;
    steerNoteTokens?: number;
    plotTokens: number;
    storyCardsTokens: number;
    memoryTokens: number;
    historyTokens: number;
    currentTurnTokens: number;
    gameStateTokens: number;
  };
  includedCards: ContextUsageCardItem[];
  includedChapters: ContextUsageChapterItem[];
  totalChapterCount: number;
  expandedChapterCount: number;
  droppedChapterCount: number;
  verbatimMessageCount: number;
  trimmedHistory: boolean;
  storyMemoryEnabled: boolean;
  messages: ChatMessage[];
}

interface ContextUsageStoreState {
  snapshot: NarratorContextSnapshot | null;
  recordSnapshot: (snapshot: NarratorContextSnapshot) => void;
  clearSnapshot: (taleId?: string) => void;
}

export const useContextUsageStore = create<ContextUsageStoreState>()((set) => ({
  snapshot: null,
  recordSnapshot: (snapshot) => set({ snapshot }),
  clearSnapshot: (taleId) =>
    set((state) => {
      if (!taleId || state.snapshot?.taleId === taleId) {
        return { snapshot: null };
      }
      return state;
    }),
}));

export type ContextFractionKey =
  | "instructions"
  | "plot"
  | "storyCards"
  | "memory"
  | "history"
  | "currentTurn";

export interface ContextFractionSlice {
  key: ContextFractionKey;
  tokens: number;
  ratio: number;
  promptRatio: number;
}

export function buildContextFractionSlices(
  snapshot: NarratorContextSnapshot,
): ContextFractionSlice[] {
  const windowTotal = Math.max(1, snapshot.contextLimit);
  const promptTotal = Math.max(1, snapshot.promptBudget);
  const raw: Array<{ key: ContextFractionKey; tokens: number }> = [
    { key: "instructions", tokens: snapshot.sections.instructionsTokens },
    { key: "plot", tokens: snapshot.sections.plotTokens },
    { key: "storyCards", tokens: snapshot.sections.storyCardsTokens },
    { key: "memory", tokens: snapshot.sections.memoryTokens },
    { key: "history", tokens: snapshot.sections.historyTokens },
    { key: "currentTurn", tokens: snapshot.sections.currentTurnTokens },
  ];
  return raw
    .filter((item) => item.tokens > 0)
    .map((item) => ({
      ...item,
      ratio: item.tokens / windowTotal,
      promptRatio: item.tokens / promptTotal,
    }));
}
