import { create } from "zustand";
import type { HoveredGridRow } from "../types";

export type TrajectorySmoothingToggleRequest = {
  documentId: string;
  requestId: number;
};

type ViewerRuntimeState = {
  hoveredGridRows: Record<string, HoveredGridRow | null>;
  pendingTrajectorySmoothingToggle: TrajectorySmoothingToggleRequest | null;
  setHoveredGridRow: (documentId: string, row: HoveredGridRow | null) => void;
  requestTrajectorySmoothingToggle: (documentId: string) => void;
  consumeTrajectorySmoothingToggle: (documentId: string, requestId: number) => boolean;
};

let nextSmoothingToggleRequestId = 0;

export const useViewerRuntimeStore = create<ViewerRuntimeState>((set, get) => ({
  hoveredGridRows: {},
  pendingTrajectorySmoothingToggle: null,
  setHoveredGridRow: (documentId, row) => set((state) => {
    const current = state.hoveredGridRows[documentId] ?? null;
    if (current === row) return state;
    if (row === null) {
      if (!(documentId in state.hoveredGridRows)) return state;
      const next = { ...state.hoveredGridRows };
      delete next[documentId];
      return { hoveredGridRows: next };
    }
    return { hoveredGridRows: { ...state.hoveredGridRows, [documentId]: row } };
  }),
  requestTrajectorySmoothingToggle: (documentId) => set({
    pendingTrajectorySmoothingToggle: {
      documentId,
      requestId: ++nextSmoothingToggleRequestId,
    },
  }),
  consumeTrajectorySmoothingToggle: (documentId, requestId) => {
    const current = get().pendingTrajectorySmoothingToggle;
    if (!current || current.documentId !== documentId || current.requestId !== requestId) return false;
    set({ pendingTrajectorySmoothingToggle: null });
    return true;
  },
}));

export function useHoveredGridRow(documentId: string | null | undefined): HoveredGridRow | null {
  return useViewerRuntimeStore((state) => (documentId ? state.hoveredGridRows[documentId] ?? null : null));
}

export function usePendingTrajectorySmoothingToggle(
  documentId: string | null | undefined,
): TrajectorySmoothingToggleRequest | null {
  return useViewerRuntimeStore((state) => (
    documentId && state.pendingTrajectorySmoothingToggle?.documentId === documentId
      ? state.pendingTrajectorySmoothingToggle
      : null
  ));
}
