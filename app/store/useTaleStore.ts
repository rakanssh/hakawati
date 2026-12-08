import { GameMode, Item, LogEntry, StoryCard, StoryCardInput } from "@/types";
import { PromptComponent, PromptComponentType } from "@/types/context.type";
import {
  createPromptComponent,
  normalizePromptComponents,
  TALE_COMPONENT_TYPES,
} from "@/lib/prompt-components";
import { Stat } from "@/types/stats.type";
import { nanoid } from "nanoid";
import { v4 as uuidv4 } from "uuid";
import { getActiveStorytellerPrompt } from "@/prompts";
import {
  canApplyMemoryWrite,
  findEnclosingChapter,
  isMeaningfulTextChange,
  readMemory,
  toIndexedChapter,
  type IndexedMemoryChapter,
  type MemoryWrite,
} from "@/lib/story-memory";

import { create } from "zustand";

// Windowing
export const DEFAULT_WINDOW_SIZE = 200;
export const MAX_WINDOW_SIZE = 300;
export const MAX_UNDO_STACK = 50;

export interface TaleStoreType {
  id: string;
  loadingTaleId: string | null;
  name: string;
  stats: Stat[];
  gameMode: GameMode;
  inventory: Item[];
  log: LogEntry[];
  memoryChapters: IndexedMemoryChapter[];
  undoStack: LogEntry[];
  storyCards: StoryCard[];
  description: string;
  components: PromptComponent[];
  // Windowing
  totalLogCount: number;
  oldestLoadedIndex: number;
  logWindowSize: number;
  isLoadingOlderEntries: boolean;
  setName: (name: string) => void;
  setComponents: (components: PromptComponent[]) => void;
  addComponent: (type: PromptComponentType) => void;
  updateComponent: (id: string, content: string) => void;
  removeComponent: (id: string) => void;
  setStoryCards: (storyCards: StoryCard[]) => void;
  addStoryCard: (input: StoryCardInput) => void;
  updateStoryCard: (id: string, updates: Partial<StoryCard>) => void;
  removeStoryCard: (id: string) => void;
  clearStoryCards: () => void;
  addLog: (log: LogEntry) => void;
  restoreLogEntry: (
    log: LogEntry,
    options?: { replayActions?: boolean },
  ) => void;
  removeLastLogEntry: (options?: { undoActions?: boolean }) => void;
  updateLogEntry: (id: string, updates: Partial<LogEntry>) => void;
  setMemoryChapters: (chapters: IndexedMemoryChapter[]) => void;
  applyMemoryWrites: (
    writes: MemoryWrite[],
    resolvedIndices?: Map<string, { startIndex: number; endIndex: number }>,
  ) => void;
  modifyStat: (name: string, value: number) => void;
  addToStats: (stat: Stat) => void;
  removeFromStats: (name: string) => void;
  updateStat: (name: string, updates: Partial<Stat>) => void;
  addToInventory: (itemName: string, itemDescription?: string) => void;
  removeFromInventory: (id: string) => void;
  removeFromInventoryByName: (itemName: string) => void;
  updateItem: (id: string, updates: Partial<Item>) => void;
  clearInventory: () => void;
  clearStats: () => void;
  resetAllState: () => void;
  undo: () => void;
  redo: () => void;
  setGameMode: (gameMode: GameMode) => void;
  setId: (id: string) => void;
  trimLogWindow: () => void;
  resetLogWindow: () => void;
}

// New turns retain exact states so clamping and removed item identities are
// reversible. Older entries lack that information and retain legacy behavior.
const undoEntryActions = (
  state: TaleStoreType,
  entry: LogEntry,
): Partial<TaleStoreType> => {
  if (entry.actionState) return entry.actionState.before;
  if (!entry.actions) {
    return {};
  }

  let newStats = [...state.stats];
  let newInventory = [...state.inventory];

  for (const action of [...entry.actions].reverse()) {
    let statValue: number | undefined;
    switch (action.type) {
      case "MODIFY_STAT":
        statValue = action.payload.value;
        if (action.payload.name && statValue !== undefined) {
          newStats = newStats.map((stat) =>
            stat.name === action.payload.name
              ? {
                  ...stat,
                  value: Math.min(
                    Math.max(stat.value - statValue!, stat.range[0]),
                    stat.range[1],
                  ),
                }
              : stat,
          );
        }
        break;
      case "ADD_TO_INVENTORY":
        if (action.payload.item) {
          const item = newInventory.find((i) => i.name === action.payload.item);
          if (item) {
            newInventory = newInventory.filter((i) => i.id !== item.id);
          }
        }
        break;
      case "REMOVE_FROM_INVENTORY":
        if (action.payload.item) {
          newInventory = [
            ...newInventory,
            {
              id: nanoid(12),
              name: action.payload.item,
            },
          ];
        }
        break;
      case "ADD_TO_STATS":
        if (action.payload.name) {
          newStats = newStats.filter(
            (stat) => stat.name !== action.payload.name,
          );
        }
        break;
    }
  }
  return { stats: newStats, inventory: newInventory };
};

const redoEntryActions = (
  state: TaleStoreType,
  entry: LogEntry,
): Partial<TaleStoreType> => {
  if (entry.actionState) return entry.actionState.after;
  if (!entry.actions) {
    return {};
  }

  let newStats = [...state.stats];
  let newInventory = [...state.inventory];

  for (const action of entry.actions) {
    let modifyValue: number | undefined;
    let addValue: number | undefined;
    switch (action.type) {
      case "MODIFY_STAT":
        modifyValue = action.payload.value;
        if (action.payload.name && modifyValue !== undefined) {
          newStats = newStats.map((stat) =>
            stat.name === action.payload.name
              ? {
                  ...stat,
                  value: Math.min(
                    Math.max(stat.value + modifyValue!, stat.range[0]),
                    stat.range[1],
                  ),
                }
              : stat,
          );
        }
        break;
      case "ADD_TO_INVENTORY":
        if (action.payload.item) {
          newInventory = [
            ...newInventory,
            {
              id: nanoid(12),
              name: action.payload.item,
            },
          ];
        }
        break;
      case "REMOVE_FROM_INVENTORY":
        if (action.payload.item) {
          const item = newInventory.find((i) => i.name === action.payload.item);
          if (item) {
            newInventory = newInventory.filter((i) => i.id !== item.id);
          }
        }
        break;
      case "ADD_TO_STATS":
        addValue = action.payload.value;
        if (action.payload.name && addValue !== undefined) {
          newStats = [
            ...newStats,
            {
              name: action.payload.name,
              description: action.payload.description,
              value: addValue,
              range: [0, 100],
            },
          ];
        }
        break;
    }
  }
  return { stats: newStats, inventory: newInventory };
};

function appendLogEntry(
  state: TaleStoreType,
  log: LogEntry,
): Pick<TaleStoreType, "log" | "totalLogCount" | "oldestLoadedIndex"> {
  const newLog = [...state.log, log];
  const newTotalLogCount = state.totalLogCount + 1;

  if (newLog.length > MAX_WINDOW_SIZE) {
    const entriesToKeep = state.logWindowSize;
    const trimmed = newLog.slice(-entriesToKeep);

    return {
      log: trimmed,
      totalLogCount: newTotalLogCount,
      oldestLoadedIndex: newTotalLogCount - entriesToKeep,
    };
  }

  return {
    log: newLog,
    totalLogCount: newTotalLogCount,
    oldestLoadedIndex: Math.min(
      state.oldestLoadedIndex,
      Math.max(0, newTotalLogCount - newLog.length),
    ),
  };
}

function restoreMemoryChapterForEntry(
  memoryChapters: IndexedMemoryChapter[],
  nextLog: LogEntry[],
  oldestLoadedIndex: number,
  entry: LogEntry,
): IndexedMemoryChapter[] {
  const restoredMemory = readMemory(entry);
  if (!restoredMemory) return memoryChapters;

  const remaining = memoryChapters.filter(
    (chapter) => chapter.endEntryId !== entry.id,
  );
  const endIndex = oldestLoadedIndex + nextLog.length - 1;
  const fromOffset = nextLog.findIndex(
    (candidate) => candidate.id === restoredMemory.fromId,
  );
  const prev = remaining.at(-1);
  const startIndex =
    fromOffset >= 0
      ? oldestLoadedIndex + fromOffset
      : prev
        ? Math.min(prev.endIndex + 1, endIndex)
        : 0;
  return [
    ...remaining,
    toIndexedChapter(entry.id, endIndex, startIndex, restoredMemory),
  ].sort((a, b) => a.endIndex - b.endIndex);
}

export const useTaleStore = create<TaleStoreType>()((set) => ({
  id: uuidv4(),
  loadingTaleId: null,
  gameMode: GameMode.STORY_TELLER,
  name: "",
  description: "",
  components: [],
  storyCards: [],
  totalLogCount: 0,
  oldestLoadedIndex: 0,
  logWindowSize: DEFAULT_WINDOW_SIZE,
  isLoadingOlderEntries: false,
  setId: (id: string) => set({ id }),
  setName: (name: string) => set({ name }),
  setComponents: (components: PromptComponent[]) =>
    set({
      components: normalizePromptComponents(components, TALE_COMPONENT_TYPES),
    }),
  addComponent: (type: PromptComponentType) =>
    set((state) => {
      if (
        !(TALE_COMPONENT_TYPES as readonly PromptComponentType[]).includes(
          type,
        ) ||
        state.components.some((component) => component.type === type)
      ) {
        return {};
      }
      const content =
        type === PromptComponentType.AI_INSTRUCTIONS
          ? getActiveStorytellerPrompt()
          : "";
      return {
        components: [...state.components, createPromptComponent(type, content)],
      };
    }),
  updateComponent: (id: string, content: string) =>
    set((state) => ({
      components: state.components.map((component) =>
        component.id === id
          ? { ...component, content, updatedAt: Date.now() }
          : component,
      ),
    })),
  removeComponent: (id: string) =>
    set((state) => ({
      components: state.components.filter((component) => component.id !== id),
    })),
  setStoryCards: (storyCards: StoryCard[]) => set({ storyCards }),
  addStoryCard: (input: StoryCardInput) =>
    set((state) => {
      const now = Date.now();
      return {
        storyCards: [
          ...state.storyCards,
          {
            ...input,
            id: nanoid(12),
            createdAt: now,
            updatedAt: now,
          },
        ],
      };
    }),
  updateStoryCard: (id: string, updates: Partial<StoryCard>) =>
    set((state) => ({
      storyCards: state.storyCards.map((card) =>
        card.id === id ? { ...card, ...updates, updatedAt: Date.now() } : card,
      ),
    })),
  removeStoryCard: (id: string) =>
    set((state) => ({
      storyCards: state.storyCards.filter((card) => card.id !== id),
    })),
  clearStoryCards: () => set({ storyCards: [] }),
  setGameMode: (gameMode: GameMode) => set({ gameMode }),
  stats: [
    {
      name: "HP",
      value: 100,
      range: [0, 100],
    },
  ],
  inventory: [],
  log: [],
  memoryChapters: [],
  undoStack: [],
  addLog: (log: LogEntry) =>
    set((state) => {
      return {
        ...appendLogEntry(state, log),
        undoStack: [],
      };
    }),
  restoreLogEntry: (log: LogEntry, options?: { replayActions?: boolean }) =>
    set((state) => {
      const stateChanges =
        options?.replayActions === false ? {} : redoEntryActions(state, log);
      const appended = appendLogEntry(state, log);
      const memoryChapters = restoreMemoryChapterForEntry(
        state.memoryChapters,
        appended.log,
        appended.oldestLoadedIndex,
        log,
      );

      return {
        ...stateChanges,
        ...appended,
        memoryChapters,
        undoStack: [],
      };
    }),
  removeLastLogEntry: (options?: { undoActions?: boolean }) =>
    set((state) => {
      const lastEntry = state.log.at(-1);
      if (!lastEntry) return {};
      const stateChanges =
        options?.undoActions === false
          ? {}
          : undoEntryActions(state, lastEntry);

      const newTotalLogCount = state.totalLogCount - 1;

      const newOldestLoadedIndex = Math.min(
        state.oldestLoadedIndex,
        Math.max(0, newTotalLogCount - (state.log.length - 1)),
      );

      return {
        ...stateChanges,
        log: state.log.slice(0, -1),
        memoryChapters: state.memoryChapters.filter(
          (chapter) => chapter.endEntryId !== lastEntry.id,
        ),
        totalLogCount: newTotalLogCount,
        oldestLoadedIndex: newOldestLoadedIndex,
        undoStack: [],
      };
    }),
  updateLogEntry: (id, updates) =>
    set((state) => {
      const targetOffset = state.log.findIndex((entry) => entry.id === id);
      if (targetOffset < 0) return {};
      const previousEntry = state.log[targetOffset];
      const textChanged = isMeaningfulTextChange(
        previousEntry.text,
        updates.text,
      );
      const enclosing =
        textChanged && !("memory" in updates)
          ? findEnclosingChapter(
              state.memoryChapters,
              state.oldestLoadedIndex + targetOffset,
            )
          : undefined;
      const markStaleId =
        enclosing && !enclosing.stale ? enclosing.endEntryId : null;

      const log = state.log.map((entry) => {
        let next =
          entry.id === id
            ? { ...entry, ...updates, _tokenCount: undefined }
            : entry;
        if (markStaleId && next.id === markStaleId) {
          const memory = readMemory(next);
          if (memory && !memory.stale) {
            next = { ...next, memory: { ...memory, stale: true } };
          }
        }
        return next;
      });

      const memoryChapters = markStaleId
        ? state.memoryChapters.map((chapter) =>
            chapter.endEntryId === markStaleId
              ? { ...chapter, stale: true }
              : chapter,
          )
        : state.memoryChapters;

      return { log, memoryChapters };
    }),
  setMemoryChapters: (memoryChapters) => set({ memoryChapters }),
  applyMemoryWrites: (writes, resolvedIndices) =>
    set((state) => {
      if (writes.length === 0) return {};
      const byId = new Map(writes.map((write) => [write.entryId, write]));
      const loadedIndexById = new Map<string, number>();
      state.log.forEach((entry, offset) =>
        loadedIndexById.set(entry.id, state.oldestLoadedIndex + offset),
      );
      const existingByEndId = new Map(
        state.memoryChapters.map((chapter) => [chapter.endEntryId, chapter]),
      );

      let logChanged = false;
      const log = state.log.map((entry) => {
        const write = byId.get(entry.id);
        if (!write || !canApplyMemoryWrite(entry, write)) return entry;
        logChanged = true;
        if (write.next === undefined) {
          const { memory: _omit, ...rest } = entry;
          return rest;
        }
        return { ...entry, memory: write.next };
      });

      const nextChapterMap = new Map(existingByEndId);
      let chaptersChanged = false;
      for (const write of writes) {
        const loadedEntry = state.log.find(
          (entry) => entry.id === write.entryId,
        );
        if (loadedEntry && !canApplyMemoryWrite(loadedEntry, write)) {
          continue;
        }
        if (write.next === undefined) {
          if (nextChapterMap.delete(write.entryId)) chaptersChanged = true;
          continue;
        }
        const existing = existingByEndId.get(write.entryId);
        const hint = resolvedIndices?.get(write.entryId);
        const endIndex =
          hint?.endIndex ??
          loadedIndexById.get(write.entryId) ??
          existing?.endIndex;
        if (endIndex === undefined) continue;
        const startIndex =
          hint?.startIndex ??
          loadedIndexById.get(write.next.fromId) ??
          existing?.startIndex ??
          endIndex;
        nextChapterMap.set(
          write.entryId,
          toIndexedChapter(write.entryId, endIndex, startIndex, write.next),
        );
        chaptersChanged = true;
      }

      if (!logChanged && !chaptersChanged) return {};
      const memoryChapters = [...nextChapterMap.values()].sort(
        (a, b) => a.endIndex - b.endIndex,
      );
      return {
        ...(logChanged ? { log } : {}),
        ...(chaptersChanged ? { memoryChapters } : {}),
      };
    }),
  modifyStat: (name: string, value: number) =>
    set((state) => ({
      stats: state.stats.map((stat) =>
        stat.name === name
          ? {
              ...stat,
              value: Math.min(
                Math.max(stat.value + value, stat.range[0]),
                stat.range[1],
              ),
            }
          : stat,
      ),
    })),
  addToStats: (stat: Stat) =>
    set((state) => ({ stats: [...state.stats, stat] })),
  removeFromStats: (name: string) =>
    set((state) => ({
      stats: state.stats.filter((stat) => stat.name !== name),
    })),
  updateStat: (name: string, updates: Partial<Stat>) =>
    set((state) => ({
      stats: state.stats.map((stat) =>
        stat.name === name ? { ...stat, ...updates } : stat,
      ),
    })),
  addToInventory: (itemName: string, itemDescription?: string) =>
    set((state) => ({
      inventory: [
        ...state.inventory,
        {
          id: nanoid(12),
          name: itemName,
          description: itemDescription,
        },
      ],
    })),
  removeFromInventoryByName: (itemName: string) =>
    set((state) => {
      const index = state.inventory.map((i) => i.name).lastIndexOf(itemName);
      if (index === -1) return {};
      return {
        inventory: state.inventory.filter((_, i) => i !== index),
      };
    }),
  removeFromInventory: (id: string) =>
    set((state) => ({
      inventory: state.inventory.filter((i) => i.id !== id),
    })),
  updateItem: (id: string, updates: Partial<Item>) =>
    set((state) => ({
      inventory: state.inventory.map((i) =>
        i.id === id ? { ...i, ...updates } : i,
      ),
    })),
  clearInventory: () => set({ inventory: [], undoStack: [] }),
  clearStats: () => set({ stats: [], undoStack: [] }),
  resetAllState: () =>
    set({
      stats: [
        {
          name: "HP",
          value: 100,
          range: [0, 100],
        },
      ],
      inventory: [],
      log: [],
      memoryChapters: [],
      undoStack: [],
    }),
  undo: () => {
    set((state) => {
      const lastLog = state.log[state.log.length - 1];
      if (!lastLog) return {};
      const stateChanges = undoEntryActions(state, lastLog);

      const newUndoStack = [...state.undoStack, lastLog];
      const limitedUndoStack = newUndoStack.slice(-MAX_UNDO_STACK);
      const nextLog = state.log.slice(0, -1);
      const newTotalLogCount = Math.max(0, state.totalLogCount - 1);

      return {
        ...stateChanges,
        log: nextLog,
        memoryChapters: state.memoryChapters.filter(
          (chapter) => chapter.endEntryId !== lastLog.id,
        ),
        totalLogCount: newTotalLogCount,
        oldestLoadedIndex: Math.min(
          state.oldestLoadedIndex,
          Math.max(0, newTotalLogCount - nextLog.length),
        ),
        undoStack: limitedUndoStack,
      };
    });
  },
  redo: () => {
    set((state) => {
      const lastUndone = state.undoStack[state.undoStack.length - 1];
      if (!lastUndone) return {};
      const stateChanges = redoEntryActions(state, lastUndone);
      const nextLog = [...state.log, lastUndone];
      const newTotalLogCount = state.totalLogCount + 1;
      const newOldestLoadedIndex = Math.min(
        state.oldestLoadedIndex,
        Math.max(0, newTotalLogCount - nextLog.length),
      );
      const memoryChapters = restoreMemoryChapterForEntry(
        state.memoryChapters,
        nextLog,
        newOldestLoadedIndex,
        lastUndone,
      );

      return {
        ...stateChanges,
        log: nextLog,
        memoryChapters,
        totalLogCount: newTotalLogCount,
        oldestLoadedIndex: newOldestLoadedIndex,
        undoStack: state.undoStack.slice(0, -1),
      };
    });
  },
  trimLogWindow: () => {
    set((state) => {
      if (state.log.length <= MAX_WINDOW_SIZE) {
        return {};
      }

      const entriesToKeep = state.logWindowSize;
      const trimmed = state.log.slice(-entriesToKeep);
      const newOldestLoadedIndex = state.totalLogCount - entriesToKeep;

      return {
        log: trimmed,
        oldestLoadedIndex: newOldestLoadedIndex,
      };
    });
  },
  resetLogWindow: () => {
    set({
      totalLogCount: 0,
      oldestLoadedIndex: 0,
      logWindowSize: DEFAULT_WINDOW_SIZE,
      isLoadingOlderEntries: false,
    });
  },
}));
