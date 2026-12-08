import { create } from "zustand";

export const useStoryCardRequestStore = create<{
  title: string | null;
  request: (title: string) => void;
  clear: () => void;
}>()((set) => ({
  title: null,
  request: (title) => set({ title }),
  clear: () => set({ title: null }),
}));
