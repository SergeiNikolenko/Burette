import { findIndexedDocument } from "../components/editor-area/document-index";
import { selectedGroupTab } from "../lib/group-selection";
import type { MoleculeTab } from "../stores/molecule-store";
import { useWorkspacePanesStore } from "../stores/workspace-panes-store";
import type { ViewerDocument } from "../types";

export function useStorySource(
  tabs: MoleculeTab[],
  activeTabId: string | null | undefined,
  documents: ViewerDocument[],
) {
  const focused = tabs.find(tab => tab.id === activeTabId)?.location;
  const story = focused?.kind === "tool" && focused.tool === "story" ? focused : null;
  const main = useWorkspacePanesStore(state => story ? state.selectedTabs.main : undefined);
  if (!story) return null;
  const tab = selectedGroupTab(tabs, activeTabId, { main }, "main");
  if (tab?.location.kind !== "file" || (story.sourcePath && story.sourcePath !== tab.location.path)) return null;
  const document = findIndexedDocument(documents, tab.location);
  return document?.renderer === "molstar" ? { tab, document } : null;
}
