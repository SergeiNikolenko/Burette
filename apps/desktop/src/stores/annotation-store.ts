import { create } from "zustand";

export const useAnnotationStore = create<{ active: boolean; setActive: (active: boolean) => void; toggle: () => void }>((set) => ({
  active: false,
  setActive: (active) => set({ active }),
  toggle: () => set((state) => ({ active: !state.active })),
}));
