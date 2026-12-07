import { create } from "zustand";
import type { LogEntry } from "@/types/log.type";

export const MAX_PASSAGE_TAKES = 20;

export interface ActivePassageTakes {
  taleId: string;
  /** "turn" swaps [playerEntry, take] via retryTurn; "entry" swaps take via retryEntry. */
  kind: "turn" | "entry";
  playerEntry?: LogEntry;
  takes: LogEntry[];
  activeIndex: number;
}

interface PassageTakesStoreType {
  active: ActivePassageTakes | null;
  setTakes: (next: ActivePassageTakes | null) => void;
  setActiveIndex: (index: number) => void;
  updateActiveTake: (entryId: string, patch: Partial<LogEntry>) => void;
  clearTakes: () => void;
}

/**
 * In-memory alternate takes for the latest retried GM passage during an active Play session.
 * Never persisted to SQLite, localStorage, or cloud sync.
 */
export const usePassageTakesStore = create<PassageTakesStoreType>()((set) => ({
  active: null,
  setTakes: (next) =>
    set(() => {
      if (!next || next.takes.length <= 1) return { active: null };
      const takes =
        next.takes.length > MAX_PASSAGE_TAKES
          ? next.takes.slice(-MAX_PASSAGE_TAKES)
          : next.takes;
      const offset = next.takes.length - takes.length;
      const activeIndex = Math.max(
        0,
        Math.min(takes.length - 1, next.activeIndex - offset),
      );
      return { active: { ...next, takes, activeIndex } };
    }),
  setActiveIndex: (index) =>
    set((state) => {
      if (
        !state.active ||
        index < 0 ||
        index >= state.active.takes.length ||
        index === state.active.activeIndex
      ) {
        return state;
      }
      return { active: { ...state.active, activeIndex: index } };
    }),
  updateActiveTake: (entryId, patch) =>
    set((state) => {
      if (!state.active) return state;
      const idx = state.active.takes.findIndex((entry) => entry.id === entryId);
      if (idx < 0) return state;
      const takes = state.active.takes.map((entry, i) =>
        i === idx ? { ...entry, ...patch } : entry,
      );
      return { active: { ...state.active, takes } };
    }),
  clearTakes: () => set((state) => (state.active ? { active: null } : state)),
}));
