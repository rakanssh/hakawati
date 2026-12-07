import { create } from "zustand";
import type { LogEntry } from "@/types/log.type";

export const MAX_PASSAGE_TAKES = 20;

export interface ActivePassageTakes {
  taleId: string;
  takes: LogEntry[];
  activeIndex: number;
}

interface PassageTakesStoreType {
  active: ActivePassageTakes | null;
  setTakes: (next: ActivePassageTakes | null) => void;
  setActiveIndex: (index: number) => void;
  replaceTake: (index: number, entry: LogEntry) => void;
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
      return { active: { taleId: next.taleId, takes, activeIndex } };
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
  replaceTake: (index, entry) =>
    set((state) => {
      if (!state.active || index < 0 || index >= state.active.takes.length) {
        return state;
      }
      const takes = state.active.takes.map((take, i) =>
        i === index ? entry : take,
      );
      return { active: { ...state.active, takes } };
    }),
  clearTakes: () => set((state) => (state.active ? { active: null } : state)),
}));
