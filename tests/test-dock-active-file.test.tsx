import { expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act } from "react";

const browser = new Window();
for (const key of ["window", "document", "navigator", "DocumentFragment", "HTMLElement", "HTMLInputElement", "HTMLFormElement", "Element", "Node", "NodeFilter", "Event", "MessageEvent", "MouseEvent", "MutationObserver", "ResizeObserver", "getComputedStyle", "localStorage", "DOMRect", "CustomEvent", "KeyboardEvent", "PointerEvent", "FocusEvent", "requestAnimationFrame", "cancelAnimationFrame", "CSS"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? browser : browser[key] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import type { ShellActions, ShellViewState } from "../apps/desktop/src/components/types";
import type { ViewerDocument, TextFileDocument } from "../apps/desktop/src/types";
const { renderToStaticMarkup } = await import("react-dom/server");
const { DockPanel } = await import("../apps/desktop/src/components/dock-panel");
const { createRoot } = await import("react-dom/client");
const { RightDockToggle } = await import("../apps/desktop/src/components/workspace-panes/right-dock-toggle");
const { useDockLayout } = await import("../apps/desktop/src/hooks/use-dock-layout");
const { useMoleculeStore } = await import("../apps/desktop/src/stores/molecule-store");
const { useTabWorkspaceStore } = await import("../apps/desktop/src/stores/tab-workspace-store");
const { useWorkspacePanesStore } = await import("../apps/desktop/src/stores/workspace-panes-store");

const molecule = (id: string) => ({ id, title: `${id}.sdf`, path: `/${id}.sdf`, extension: "sdf", renderer: "molstar", runtimePath: "<html></html>", byteCount: 10 }) as ViewerDocument;
const a = molecule("a"), b = molecule("b");
const state = {
  documents: [a, b], textDocuments: [], activeDocument: a, activeTab: { location: { kind: "file", path: a.path, documentId: a.id } },
  rightDockTabs: [{ id: "files", kind: "files" }], bottomDockTabs: [{ id: "files", kind: "files" }],
  rightDockActiveTab: "files", bottomDockActiveTab: "files", rightDockOpen: true, bottomDockOpen: true,
  rightDockDocumentId: null, bottomDockDocumentId: null, rightDockTool: null, bottomDockTool: null,
  dockDroppedStructures: [], hoveredGridRows: {}, visibleDocuments: [a, b],
} as unknown as ShellViewState;

function render(patch: Partial<ShellViewState> = {}) {
  const shell = document.createElement("div");
  shell.innerHTML = renderToStaticMarkup(<DockPanel area="right" state={{ ...state, ...patch }} actions={{} as ShellActions} />);
  return shell;
}

test("the Story dock retains the caption and comparison without a second player", () => {
  const shell = render({
    rightDockTabs: [{ id: "story", kind: "story" }], rightDockActiveTab: "story",
    structureStory: {
      documentId: a.id, source: "mvs", stepIndex: 1, stepCount: 3, stage: "Pocket view",
      fileName: "story.mvsx", summary: "**Binding site**\n\n| A | B |\n|---|---|\n| 1 | 2 |",
      descriptionFormat: "markdown", comparison: { rmsd: 1.2, chain: "A", residueCount: 24 },
    },
  });
  const caption = shell.querySelector(".structure-story-dock");
  expect(caption?.textContent).toContain("Step 2 of 3");
  expect(caption?.textContent).toContain("Pocket view");
  expect(caption?.querySelector(".structure-story-markdown strong")?.textContent).toBe("Binding site");
  expect(caption?.querySelector(".story-table table")).toBeTruthy();
  expect(caption?.textContent).toContain("1.20 Å");
  expect(caption?.querySelector("button")).toBeNull();
});

test("closed following docks do no file reads; opening Text loads the current file", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const reads: Array<[string, string]> = [];
  const internals = {
    convertFileSrc: (path: string) => path,
    invoke: async (command: string, args: { path: string }) => {
      reads.push([command, args.path]);
      return command === "read_folding_result_bundle"
        ? { models: [], artifacts: [] }
        : { path: args.path, content: "structure source", byteCount: 16 };
    },
  };
  const actions = { setStructureDragActive: () => {} } as unknown as ShellActions;
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: internals });
  const draw = async (open: boolean, activeDocument: ViewerDocument) => {
    await act(async () => root.render(<>
      <DockPanel area="right" state={{ ...state, activeDocument, rightDockOpen: open,
        rightDockActiveTab: open ? "text" : "inspector", rightDockTabs: [{ id: "info", kind: "inspector" }, { id: "text", kind: "text" }],
      }} actions={actions} />
      <DockPanel area="bottom" state={{ ...state, activeDocument, bottomDockOpen: open,
        bottomDockActiveTab: "compare", bottomDockTabs: [{ id: "compare", kind: "compare" }],
      }} actions={actions} />
    </>));
  };
  try {
    await draw(false, a);
    await draw(false, b);
    expect(reads).toEqual([]);
    await draw(true, b);
    expect(reads).toContainEqual(["read_text_file", b.path]);
    expect(reads).toContainEqual(["read_folding_result_bundle", b.path]);
    expect(host.textContent).toContain("structure source");
    const textPanel = host.querySelector(".text-file-stage");
    expect(textPanel).not.toBeNull();
    reads.length = 0;
    await draw(false, b);
    await draw(false, a);
    expect(reads).toEqual([]);
    expect(host.querySelector(".text-file-stage")).toBe(textPanel);
    await draw(true, b);
    expect(host.querySelector(".text-file-stage")).toBe(textPanel);
    expect(reads.filter(([command]) => command === "read_text_file")).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    host.remove();
  }
});

test("Files follows the active structure, while an explicit pin keeps its read-only preview", () => {
  for (const [patch, expected] of [[{}, "a"], [{ activeDocument: b }, "b"], [{ rightDockDocumentId: "a", activeDocument: b }, "a"]] as const) {
    const shell = render(patch);
    expect(shell.querySelector('iframe[data-read-only="true"]')?.getAttribute("data-document-id")).toBe(expected);
    expect(shell.querySelector('[role="tablist"][aria-label="right dock files"] [aria-selected="true"]')?.textContent).toBe(`${expected}.sdf`);
    expect(shell.querySelector('[role="tab"][aria-label="Files"]')?.getAttribute("draggable")).toBe("true");
    expect(shell.textContent).not.toContain("No file selected");
  }
});

test("Files joins the right tab group, and its selection survives hiding the group", async () => {
  const previous = useMoleculeStore.getState();
  const previousDocks = useTabWorkspaceStore.getState();
  const previousPanes = useWorkspacePanesStore.getState();
  const scene = { id: "files-source", location: { kind: "file" as const, path: a.path, documentId: a.id }, back: [], forward: [] };
  const right = { id: "files-right", location: { kind: "launcher" as const }, pane: "right" as const, back: [], forward: [] };
  useMoleculeStore.setState({ tabs: [scene, right], documents: [a], activeTabId: scene.id, activeDocumentId: a.id });
  useTabWorkspaceStore.setState({ workspaces: {} });
  useWorkspacePanesStore.setState({ selectedTabs: { main: scene.id }, closedGroups: { right: true } });
  const host = document.createElement("main"); host.className = "app-shell"; document.body.append(host);
  const root = createRoot(host);
  function Fixture() {
    const layout = useDockLayout(useMoleculeStore(store => store.activeTabId));
    return <>
      <RightDockToggle open={layout.rightDockOpen} toggle={() => layout.toggleDock("right")} />
      <button onClick={() => layout.openDockTab("right", "files")}>Open Files</button>
      <output>{layout.rightDockActiveTab}</output>
    </>;
  }
  const toggle = hostSelector('button[aria-label="Toggle right panel"]');
  function hostSelector(selector: string) {
    return async () => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  }
  try {
    await act(async () => root.render(<Fixture />));
    await toggle();
    await hostSelector("button:nth-of-type(2)")();
    const { tabs, activeTabId } = useMoleculeStore.getState();
    expect(tabs).toHaveLength(3);
    expect(tabs.find(tab => tab.id === activeTabId)).toMatchObject({ pane: "right", location: { kind: "tool", tool: "files" } });
    await toggle();
    expect(useMoleculeStore.getState().activeTabId).toBe(scene.id);
    expect(useWorkspacePanesStore.getState().closedGroups.right).toBe(true);
    await toggle();
    expect(useWorkspacePanesStore.getState().selectedTabs.right).toBe(activeTabId!);
    expect(host.querySelector("output")?.textContent).toBe("files");
    expect(useMoleculeStore.getState().tabs).toEqual(tabs);
    expect(useTabWorkspaceStore.getState().workspaces[scene.id]).toBeUndefined();
  } finally {
    await act(async () => root.unmount()); host.remove();
    useMoleculeStore.setState(previous, true);
    useTabWorkspaceStore.setState(previousDocks, true);
    useWorkspacePanesStore.setState(previousPanes, true);
  }
});

test("a missing explicit pin never falls back to another open structure", () => {
  const shell = render({ rightDockDocumentId: "removed" });
  expect(shell.querySelector("iframe")).toBeNull();
  expect(shell.textContent).toContain("No file selected");
  expect(shell.querySelector('[role="tab"][aria-label="Files"]')?.getAttribute("draggable")).toBe("false");
});


test("hidden automatic previews do not mount another renderer; pinned previews keep their state", () => {
  expect(render({ rightDockOpen: false }).querySelector("iframe")).toBeNull();
  expect(render({ rightDockOpen: false, rightDockDocumentId: "b" }).querySelector("iframe")?.getAttribute("data-document-id")).toBe("b");
});

test("Files follows active text and respects an explicit text pin", () => {
  const text: TextFileDocument = { id: "notes", title: "notes.txt", path: "/notes.txt", extension: "txt", language: "text", byteCount: 5, content: "notes", truncated: false };
  for (const pin of [false, true]) {
    const shell = render({ textDocuments: [text], activeDocument: pin ? a : null,
      rightDockDocumentId: pin ? text.id : null,
      activeTab: { location: pin ? { kind: "file", path: a.path, documentId: a.id } : { kind: "text-file", path: text.path, documentId: text.id } } as ShellViewState["activeTab"],
    });
    expect(shell.querySelector("iframe")).toBeNull();
    expect(shell.querySelector(".text-file-title")?.textContent).toBe(text.title);
    expect(shell.querySelector('[role="tablist"][aria-label="right dock files"] [aria-selected="true"]')?.textContent).toBe(text.title);
  }
});

test("Info follows active text and preserves an explicit text pin instead of showing an empty structure panel", () => {
  const text: TextFileDocument = { id: "report", title: "report.md", path: "/report.md", extension: "md", language: "markdown", byteCount: 1024, content: "# Report", truncated: false };
  for (const pinned of [false, true]) {
    const shell = render({ textDocuments: [text], activeDocument: pinned ? a : null,
      rightDockTabs: [{ id: "info", kind: "inspector" }], rightDockActiveTab: "inspector",
      rightDockDocumentId: pinned ? text.id : null,
      activeTab: { location: pinned ? { kind: "file", path: a.path, documentId: a.id } : { kind: "text-file", path: text.path, documentId: text.id } } as ShellViewState["activeTab"],
    });
    expect(shell.querySelector('[aria-label="File information"] h3')?.textContent).toBe(text.title);
    expect(Array.from(shell.querySelectorAll('[aria-label="File information"] button'), el => el.textContent)).toEqual(["Show metadata", "Reveal file", "Copy path"]);
    expect(shell.textContent).not.toContain("No structure selected");
  }
});

test("Info recognizes document pages without inventing metadata or overriding a pinned text file", () => {
  for (const extension of ["md", "pdf", "docx", "xlsx"]) {
    const shell = render({ activeDocument: null, rightDockTabs: [{ id: "info", kind: "inspector" }], rightDockActiveTab: "inspector",
      activeTab: { location: { kind: "document", path: `/reports/Report.${extension}` } } as ShellViewState["activeTab"],
    });
    const info = shell.querySelector('[aria-label="File information"]')!;
    expect(info.querySelector("h3")?.textContent).toBe(`Report.${extension}`);
    expect(info.querySelector('[data-slot="badge"]')?.textContent).toBe(extension.toUpperCase());
    expect(Array.from(info.querySelectorAll("button"), el => el.textContent)).toEqual(["Reveal file", "Copy path"]);
    expect(info.querySelector("dl")).toBeNull();
    expect(shell.textContent).not.toContain("No structure selected");
  }
  const text: TextFileDocument = { id: "notes", title: "Notes.txt", path: "/notes.txt", extension: "txt", language: "text", byteCount: 5, content: "notes", truncated: false };
  const pinned = render({ textDocuments: [text], rightDockDocumentId: text.id, activeDocument: null,
    rightDockTabs: [{ id: "info", kind: "inspector" }], rightDockActiveTab: "inspector",
    activeTab: { location: { kind: "document", path: "/Report.pdf" } } as ShellViewState["activeTab"],
  });
  expect(pinned.querySelector('[aria-label="File information"] h3')?.textContent).toBe("Notes.txt");
});


test("shared empty panels expose the existing open action without an explanatory caption", async () => {
  const { createRoot } = await import("react-dom/client");
  const { PanelEmptyState } = await import("../apps/desktop/src/components/ui/panel-empty-state");
  const mount = document.createElement("div"); document.body.append(mount); const root = createRoot(mount);
  let opened = 0;
  try {
    await act(async () => root.render(<PanelEmptyState title="No file selected" icon={<span />} action={{ label: "Open file", run: () => opened++ }} />));
    expect(mount.querySelector('[data-slot="empty-description"]')).toBeNull();
    await act(async () => mount.querySelector('button')!.click());
    expect(opened).toBe(1);
    await act(async () => root.render(<PanelEmptyState title="Sketch source" icon={<span />} description="Use Export to view the sketch source." />));
    expect(mount.querySelector("button")).toBeNull();
    expect(mount.querySelector('[data-slot="empty-description"]')?.textContent).toBe("Use Export to view the sketch source.");
  } finally { await act(async () => root.unmount()); mount.remove(); }
});

test("hiding a chemical-space dock retains its running calculation until the source changes visibly", async () => {
  const compute = { ...await import("../apps/desktop/src/lib/browser-dev-compute") };
  const folding = { ...await import("../apps/desktop/src/lib/folding-results") };
  const cluster = { ...await import("../apps/desktop/src/lib/compute-cluster") };
  const bridge = { ...await import("../apps/desktop/src/lib/viewer-bridge") };
  const signals: AbortSignal[] = [];
  const host = document.createElement("div");
  const grid = document.createElement("iframe");
  document.body.append(host, grid);
  const root = createRoot(host);
  const gridWindow = grid.contentWindow!;
  Object.defineProperty(gridWindow, "postMessage", { value: (payload: { body: Record<string, unknown> }) => {
    const request = payload.body;
    let body: Record<string, unknown> | undefined;
    if (request.type === "chemicalSpaceRequestIndexState") {
      body = { ...request, type: "chemicalSpaceIndexState", recordsIndexed: 2, recordsTotal: 2, indexReady: true };
    } else if (request.type === "chemicalSpaceRequestColumns") {
      body = { ...request, type: "chemicalSpaceColumns", columns: [] };
    } else if (request.type === "chemicalSpaceRequestRecords") {
      body = { ...request, type: "chemicalSpaceRecords", records: [
        { sourceRecordId: 0, moleculeContentSha256: "first", format: "smiles", input: "C" },
        { sourceRecordId: 1, moleculeContentSha256: "second", format: "smiles", input: "CC" },
      ] };
    }
    if (body) queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", {
      data: { source: "burette-grid", body }, source: gridWindow as unknown as Window,
    })));
  } });
  mock.module("../apps/desktop/src/lib/browser-dev-compute", () => ({ ...compute,
    runBrowserDevChemicalSpace: async (_records: unknown, _options: unknown, _progress: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => {});
    },
  }));
  mock.module("../apps/desktop/src/lib/folding-results", () => ({ ...folding,
    readFoldingResultBundle: async () => ({ rootPath: "/fixture", models: [], artifacts: [], warnings: [] }),
  }));
  mock.module("../apps/desktop/src/lib/compute-cluster", () => ({ ...cluster,
    fetchChemicalSpaceModelRuntimeStatus: async () => ({ installed: false }),
  }));
  mock.module("../apps/desktop/src/lib/viewer-bridge", () => ({ ...bridge,
    activeViewerIframeForDocument: () => grid,
    isKnownViewerMessageSource: (source: MessageEventSource | null) => source === gridWindow,
  }));
  const first = { ...a, id: "map-first", extension: "csv", renderer: "grid2d", runtimePath: "first.html" } as ViewerDocument;
  const second = { ...first, id: "map-second", runtimePath: "second.html" };
  const actions = { setStructureDragActive: () => {} } as unknown as ShellActions;
  const draw = (open: boolean, activeDocument = first) => act(async () => root.render(<DockPanel area="bottom" state={{
    ...state, documents: [first, second], activeDocument, bottomDockOpen: open,
    bottomDockActiveTab: "chemical-space", bottomDockTabs: [{ id: "map", kind: "chemical-space" }],
  }} actions={actions} />));
  const waitForStarts = async (count: number) => {
    for (let attempt = 0; signals.length < count && attempt < 50; attempt++) {
      await act(async () => { await new Promise(done => setTimeout(done, 10)); });
    }
    expect(signals.length).toBe(count);
  };
  try {
    await draw(false);
    expect(signals).toEqual([]);
    await draw(true);
    await waitForStarts(1);
    await draw(false);
    await draw(true);
    expect(signals.map(signal => signal.aborted)).toEqual([false]);
    await draw(false, second);
    expect(signals.map(signal => signal.aborted)).toEqual([false]);
    await draw(true, second);
    await waitForStarts(2);
    expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
  } finally {
    await act(async () => root.unmount());
    host.remove(); grid.remove();
    mock.module("../apps/desktop/src/lib/browser-dev-compute", () => compute);
    mock.module("../apps/desktop/src/lib/folding-results", () => folding);
    mock.module("../apps/desktop/src/lib/compute-cluster", () => cluster);
    mock.module("../apps/desktop/src/lib/viewer-bridge", () => bridge);
  }
});

test("file switching retains iframe identity, pauses hidden files, and bounds retained previews", async () => {
  const { DockFileViews } = await import("../apps/desktop/src/components/dock-file-views");
  const docs = Array.from({ length: 7 }, (_, index) => molecule(`pane-${index}`));
  const entries = docs.map(doc => ({ key: `document:${doc.id}`, kind: "document" as const, documentId: doc.id, title: doc.title, detail: "", path: doc.path }));
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const draw = async (index: number, visible = true) => act(async () => root.render(<DockFileViews entries={entries} activeKey={entries[index].key}
    textViews={{}} state={{ ...state, documents: docs }} actions={{} as ShellActions} renderText={() => null} visible={visible} />));
  try {
    await draw(0);
    const first = host.querySelector<HTMLIFrameElement>("iframe")!;
    const messages: unknown[] = [];
    first.contentWindow!.postMessage = (payload: unknown) => { messages.push(payload); };
    await draw(1);
    expect(host.querySelector('iframe[data-document-id="pane-0"]')).toBe(first);
    expect(messages).toContainEqual({ source: "burette-host", body: { type: "viewerVisibilityChanged", documentId: "pane-0", visible: false } });
    await draw(0);
    expect(host.querySelector('iframe[data-document-id="pane-0"]')).toBe(first);
    expect(messages.at(-1)).toEqual({ source: "burette-host", body: { type: "viewerVisibilityChanged", documentId: "pane-0", visible: true } });
    await draw(0, false);
    expect(messages.at(-1)).toEqual({ source: "burette-host", body: { type: "viewerVisibilityChanged", documentId: "pane-0", visible: false } });
    for (let index = 2; index < docs.length; index++) { await draw(index); expect(host.querySelectorAll("iframe").length).toBeLessThanOrEqual(4); }
    expect(host.querySelector('iframe[data-document-id="pane-0"]')).toBeNull();
    expect(host.querySelectorAll('[data-dock-file]:not([hidden])')).toHaveLength(1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("the same document in two workspace panels has separate iframe ownership", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const actions = { setStructureDragActive() {}, setDockOpen() {} } as unknown as ShellActions;
  const draw = async (workspaceId: string, open = true) => act(async () => root.render(<DockPanel area="right" state={{
    ...state, activeTab: { ...state.activeTab!, id: workspaceId }, rightDockOpen: open, rightDockDocumentId: open ? a.id : null,
  }} actions={actions} />));
  try {
    await draw("workspace-a");
    const sourceA = host.querySelector("iframe")!;
    expect(sourceA.closest<HTMLElement>(".dock-panel")?.dataset.workspaceId).toBe("workspace-a");
    await draw("workspace-b", false);
    expect(host.querySelector("iframe")).toBe(sourceA);
    expect(sourceA.closest<HTMLElement>(".dock-panel")?.dataset.workspaceId).toBe("workspace-a");
    await draw("workspace-b");
    const sourceB = host.querySelector("iframe")!;
    expect(sourceB.dataset.documentId).toBe(sourceA.dataset.documentId);
    expect(sourceB).not.toBe(sourceA);
    expect(sourceA.isConnected).toBe(false);
    expect(sourceB.closest<HTMLElement>(".dock-panel")?.dataset.workspaceId).toBe("workspace-b");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
