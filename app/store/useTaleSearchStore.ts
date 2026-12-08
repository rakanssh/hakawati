import { create } from "zustand";

interface TaleSearchStoreType {
  open: boolean;
  focusRequest: number;
  openSearch: () => void;
  close: () => void;
}

export const useTaleSearchStore = create<TaleSearchStoreType>()((set) => ({
  open: false,
  focusRequest: 0,
  openSearch: () =>
    set((state) => ({ open: true, focusRequest: state.focusRequest + 1 })),
  close: () => set({ open: false }),
}));
