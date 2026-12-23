import { useCallback, useEffect, useMemo, useRef } from "react";
import { defaultKeymap, history, historyField, historyKeymap } from "@codemirror/commands";
import { json, jsonLanguage } from "@codemirror/lang-json";
import { jsonDisplayContent } from "./text-file-viewer/json-display";
import { tags } from "@lezer/highlight";
import { markdown } from "@codemirror/lang-markdown";
import { bracketMatching, HighlightStyle, defaultHighlightStyle, foldGutter, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { formatBytes } from "./format";
import type { TextFileDocument } from "../types";
import { textStructureSelectionFromRange, textStructureSelectionFromSelectedText, type TextStructureSelection } from "../lib/text-structure-selection";
import { MarkdownRichViewer } from "./text-file-viewer/markdown-rich-viewer";
import { MaestroOutlineViewer } from "./text-file-viewer/maestro-outline-viewer";
import type { MarkdownOpenPaths } from "./text-file-viewer/markdown-link-navigation";
import { hasStructureTextHighlighting, structureTextHighlighting, textNumberHighlighting } from "./text-file-viewer/structure-text-highlighting";
import { Button } from "./ui/button";
import { Search } from "./ui/app-icons";
import { ShortcutTooltip } from "./shortcut-tooltip";
import { defaultShortcutLabel } from "../lib/keyboard-shortcuts";
import { createTextSearchPanel, toggleTextSearch } from "./text-file-viewer/text-search-panel";
import { registerTextFind } from "../lib/text-find";
import { classifySourceEditEligibility, classifySourceShape, sourceNotEditableMessage } from "../lib/source-editing/policy";
import { requestContextualGuide } from "./onboarding/request";
import { registerSourceEditor, restoreSourceEditorView, type SourceEditorViewState } from "../lib/source-editing/view-state";

const AGENT_SHELL_BUILD = import.meta.env.VITE_BURETTE_AGENT_SHELL === "1";

// A draft keeps Undo across dock tabs only within its actual editing session.
// Exact text also prevents an older keystroke from overwriting a newer source edit.
const parkedHistories = new Map<string, unknown>();
const PARKED_HISTORY_LIMIT = 16;

export function TextFileViewer({
  document,
  openPaths,
  onStructureSelection,
  sourceEditing,
  bareStage = false,
}: {
  document: TextFileDocument;
  openPaths?: MarkdownOpenPaths;
  onStructureSelection?: (document: TextFileDocument, selection: TextStructureSelection | null) => void;
  bareStage?: boolean;
  sourceEditing?: {
    sessionId?: string;
    viewState?: SourceEditorViewState;
    editable: boolean;
    content: string;
    status: string;
    dirty: boolean;
    saving: boolean;
    diagnostic?: string | null;
    saveDisabledReason?: string | null;
    saveLabel?: "Save" | "Save copy";
    showApplyPreview?: boolean;
    onBeginEditing?: () => void;
    onChange?: (content: string) => void;
    onSave?: () => void | Promise<void>;
    onApplyPreview?: () => void | Promise<void>;
  };
}) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const applyPreviewRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      // Hand focus to the editor before removing the completed action.
      if (button.ownerDocument.activeElement === button) viewRef.current?.focus();
    };
  }, []);
  const selectionTimeoutRef = useRef<number | null>(null);
  const onStructureSelectionRef = useRef(onStructureSelection);
  const onContentChangeRef = useRef(sourceEditing?.onChange);
  const saveSourceRef = useRef(sourceEditing?.onSave);
  const documentRef = useRef(document);
  const syncingContentRef = useRef(false);
  const lastStructureSelectionKeyRef = useRef<string | null>(null);
  const lineDragStartRef = useRef<{ from: number; to: number } | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const editRequestedRef = useRef(false);
  const restoredViewRef = useRef<SourceEditorViewState | undefined>(undefined);
  const languageCompartment = useMemo(() => new Compartment(), [document.id]);
  const historySessionId = sourceEditing?.sessionId;
  const historyCompartment = useMemo(() => new Compartment(), [document.id]);
  const markdownDocument = isMarkdown(document);
  const maestroDocument = isMaestroText(document);
  const imageDocument = isImageDocument(document);
  const nonEditorDocument = markdownDocument || maestroDocument || imageDocument;
  const editable = Boolean(sourceEditing?.editable);
  const rawContent = sourceEditing?.content ?? document.content;
  const formattedJson = useMemo(() => jsonDisplayContent(rawContent), [rawContent]);
  const editorContent = editable ? rawContent : formattedJson ?? rawContent;
  const editDisabledReason = useMemo(() => {
    const eligibility = classifySourceEditEligibility({
      extension: document.extension,
      byteCount: document.byteCount,
      truncated: document.truncated,
      shape: classifySourceShape(document.extension, document.content),
    });
    return eligibility.editable ? null : sourceNotEditableMessage(eligibility.reason);
  }, [document]);

  useEffect(() => {
    onStructureSelectionRef.current = onStructureSelection;
  }, [onStructureSelection]);

  useEffect(() => {
    onContentChangeRef.current = sourceEditing?.onChange;
    saveSourceRef.current = sourceEditing?.onSave;
    documentRef.current = document;
  }, [document, sourceEditing?.onChange, sourceEditing?.onSave]);

  useEffect(() => {
    if (nonEditorDocument) return undefined;
    const parent = parentRef.current;
    if (!parent) return undefined;

    const emitStructureSelection = (resolve: () => TextStructureSelection | null) => {
      if (selectionTimeoutRef.current !== null) window.clearTimeout(selectionTimeoutRef.current);
      selectionTimeoutRef.current = window.setTimeout(() => {
        selectionTimeoutRef.current = null;
        const selection = resolve();
        const selectionKey = selection ? JSON.stringify([selection.granularity, selection.selector, selection.lineCount, selection.record]) : "";
        if (selectionKey === lastStructureSelectionKeyRef.current) return;
        lastStructureSelectionKeyRef.current = selectionKey;
        onStructureSelectionRef.current?.(documentRef.current, selection);
      }, 120);
    };

    const extensions = [
      historyCompartment.of(editable ? history() : []),
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      foldGutter(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({
        top: true,
        literal: true,
        createPanel: createTextSearchPanel,
        scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: "center" }),
      }),
      EditorView.contentAttributes.of({ tabindex: "0", "aria-label": `${document.title} text` }),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      syntaxHighlighting(jsonHighlightStyle),
      ...(editable
        ? [EditorState.readOnly.of(false), EditorView.editable.of(true)]
        : [EditorState.readOnly.of(true), EditorView.editable.of(false)]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !syncingContentRef.current) {
          onContentChangeRef.current?.(update.state.doc.toString());
        }
        if (!update.selectionSet) return;
        const range = update.state.selection.main;
        // A collapsed caret releases highlights that only mirror the text.
        if (range.empty) {
          emitStructureSelection(() => null);
          return;
        }
        emitStructureSelection(() => textStructureSelectionFromRange(documentRef.current, range.from, range.to));
      }),
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            if (!saveSourceRef.current) return false;
            void saveSourceRef.current();
            return true;
          },
        },
        { key: "Mod-f", run: toggleTextSearch, preventDefault: true },
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      textViewerTheme,
      languageCompartment.of(baseLanguageSupport(document)),
    ];
    const parked = editable && historySessionId ? parkedHistories.get(historySessionId) as { doc?: unknown } | undefined : undefined;
    if (historySessionId) parkedHistories.delete(historySessionId);
    const view = new EditorView({
      parent,
      state: parked?.doc === editorContent
        ? EditorState.fromJSON(parked, { extensions }, { history: historyField })
        : EditorState.create({ doc: editorContent, extensions }),
    });
    viewRef.current = view;
    const unregisterFind = registerTextFind(view.dom, () => { toggleTextSearch(view); });
    const unregisterSource = editable ? registerSourceEditor(document.path, view) : () => {};
    const lineRangeFromElement = (lineElement: HTMLElement) => {
      const line = view.state.doc.lineAt(view.posAtDOM(lineElement, 0));
      return { from: line.from, to: line.to };
    };
    const lineElementFromEvent = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(".cm-line") : null;
      return target && parent.contains(target) ? target : null;
    };
    const emitStructureRange = (from: number, to: number) => {
      emitStructureSelection(() => textStructureSelectionFromRange(documentRef.current, from, to));
    };
    const emitLineDragStructureSelection = (lineElement: HTMLElement) => {
      try {
        const line = lineRangeFromElement(lineElement);
        const start = lineDragStartRef.current ?? line;
        emitStructureRange(Math.min(start.from, line.from), Math.max(start.to, line.to));
      } catch (_) {
        // CodeMirror can recycle virtualized line nodes while a pointer drag is settling.
      }
    };
    const emitNativeStructureSelection = () => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
      if (!selection.anchorNode || !parent.contains(selection.anchorNode)) return;
      if (!selection.focusNode || !parent.contains(selection.focusNode)) return;
      const selectedTextStructureSelection = textStructureSelectionFromSelectedText(documentRef.current, selection.toString());
      if (selectedTextStructureSelection) {
        emitStructureSelection(() => selectedTextStructureSelection);
        return;
      }
      const range = selection.getRangeAt(0);
      const selectedDocumentLines: Array<{ from: number; to: number }> = [];
      for (const lineElement of parent.querySelectorAll<HTMLElement>(".cm-line")) {
        try {
          if (!range.intersectsNode(lineElement)) continue;
          const line = view.state.doc.lineAt(view.posAtDOM(lineElement, 0));
          selectedDocumentLines.push({ from: line.from, to: line.to });
        } catch (_) {
          // CodeMirror can recycle virtualized line nodes while a native selection is settling.
        }
      }
      if (selectedDocumentLines.length === 0) return;
      const from = Math.min(...selectedDocumentLines.map((line) => line.from));
      const to = Math.max(...selectedDocumentLines.map((line) => line.to));
      emitStructureSelection(() => textStructureSelectionFromRange(documentRef.current, from, to));
    };
    window.document.addEventListener("selectionchange", emitNativeStructureSelection);
    parent.addEventListener("mouseup", emitNativeStructureSelection);
    parent.addEventListener("keyup", emitNativeStructureSelection);
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = lineElementFromEvent(event);
      if (!target) return;
      try {
        lineDragStartRef.current = lineRangeFromElement(target);
        emitLineDragStructureSelection(target);
      } catch (_) {
        lineDragStartRef.current = null;
      }
    };
    const onPointerMove = (event: PointerEvent) => {
      const target = lineElementFromEvent(event);
      if (lineDragStartRef.current) {
        if ((event.buttons & 1) !== 1) {
          lineDragStartRef.current = null;
        } else if (target) {
          emitLineDragStructureSelection(target);
        }
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      const target = lineElementFromEvent(event);
      if (lineDragStartRef.current && target) emitLineDragStructureSelection(target);
      lineDragStartRef.current = null;
      emitNativeStructureSelection();
    };
    const onPointerCancel = () => {
      lineDragStartRef.current = null;
    };
    const onPointerLeave = () => {
      lineDragStartRef.current = null;
    };
    parent.addEventListener("pointerdown", onPointerDown);
    parent.addEventListener("pointermove", onPointerMove);
    parent.addEventListener("pointerup", onPointerUp);
    parent.addEventListener("pointercancel", onPointerCancel);
    parent.addEventListener("pointerleave", onPointerLeave);
    return () => {
      if (selectionTimeoutRef.current !== null) {
        window.clearTimeout(selectionTimeoutRef.current);
        selectionTimeoutRef.current = null;
      }
      lineDragStartRef.current = null;
      window.document.removeEventListener("selectionchange", emitNativeStructureSelection);
      parent.removeEventListener("mouseup", emitNativeStructureSelection);
      parent.removeEventListener("keyup", emitNativeStructureSelection);
      parent.removeEventListener("pointerdown", onPointerDown);
      parent.removeEventListener("pointermove", onPointerMove);
      parent.removeEventListener("pointerup", onPointerUp);
      parent.removeEventListener("pointercancel", onPointerCancel);
      parent.removeEventListener("pointerleave", onPointerLeave);
      if (editable && historySessionId) {
        parkedHistories.set(historySessionId, view.state.toJSON({ history: historyField }));
        for (const path of parkedHistories.keys()) if (parkedHistories.size > PARKED_HISTORY_LIMIT) parkedHistories.delete(path);
      }
      view.destroy();
      unregisterFind();
      unregisterSource();
      viewRef.current = null;
    };
  }, [document.id, editable, historySessionId, historyCompartment, languageCompartment, nonEditorDocument]);

  useEffect(() => {
    if (nonEditorDocument) return;
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === editorContent) return;
    // Text changed elsewhere, such as a Geometry edit, ends this editor's undo history:
    // undoing an earlier keystroke must never write over the newer source.
    syncingContentRef.current = true;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: editorContent },
      effects: historyCompartment.reconfigure([]),
    });
    if (editable) view.dispatch({ effects: historyCompartment.reconfigure(history()) });
    syncingContentRef.current = false;
  }, [editable, editorContent, historyCompartment, nonEditorDocument]);

  useEffect(() => {
    const state = sourceEditing?.viewState;
    const view = viewRef.current;
    if (!state || !view || !editable || restoredViewRef.current === state) return;
    restoreSourceEditorView(view, state);
    restoredViewRef.current = state;
  }, [editable, editorContent, sourceEditing?.viewState]);

  useEffect(() => {
    if (nonEditorDocument) return undefined;
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return undefined;
    void resolveLanguageSupport(document).then((support) => {
      if (cancelled || !viewRef.current) return;
      view.dispatch({
        effects: languageCompartment.reconfigure(support),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [document, languageCompartment, nonEditorDocument]);

  // Explain editing once the session the user asked for has actually opened.
  useEffect(() => {
    if (!editable || !editRequestedRef.current) return;
    editRequestedRef.current = false;
    requestContextualGuide("source-edit", toolbarRef.current);
  }, [editable]);

  const stageContent = (
    <>
      <div className="min-w-0">
      <div className="text-file-toolbar" ref={toolbarRef}>
        <div className="text-file-title">
          <span title={document.title}>{document.title}</span>
          {document.truncated && <span className="text-file-badge">Truncated</span>}
        </div>
        <div className="text-file-meta">
          {sourceEditing && (sourceEditing.editable || sourceEditing.dirty) && (
            <span className="source-edit-status" aria-live="polite">
              {sourceEditing.dirty && <span className="source-edit-dirty" aria-label="Unsaved changes">●</span>}
              {sourceEditing.status}
            </span>
          )}
          {!nonEditorDocument && (
            <ShortcutTooltip label="Find in text" shortcut={defaultShortcutLabel("edit.find")}>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Find in text" onClick={() => { if (viewRef.current) toggleTextSearch(viewRef.current); }}>
                <Search />
              </Button>
            </ShortcutTooltip>
          )}
          {sourceEditing?.onBeginEditing && !sourceEditing.editable && (
            editDisabledReason ? (
              <ShortcutTooltip label={editDisabledReason}>
                <span className="inline-flex">
                  <Button type="button" variant="secondary" size="toolbar" disabled onClick={sourceEditing.onBeginEditing}>Edit source</Button>
                </span>
              </ShortcutTooltip>
            ) : (
              <Button type="button" variant="secondary" size="toolbar" onClick={() => { editRequestedRef.current = true; sourceEditing.onBeginEditing?.(); }}>Edit source</Button>
            )
          )}
          {sourceEditing?.showApplyPreview && sourceEditing.editable && (
            <Button ref={applyPreviewRef} type="button" variant="secondary" size="xs" onClick={() => void sourceEditing.onApplyPreview?.()}>Apply Preview</Button>
          )}
          {sourceEditing?.editable && (
            <ShortcutTooltip
              label={sourceEditing.saveDisabledReason ?? sourceEditing.saveLabel ?? "Save source"}
              shortcut={sourceEditing.saveDisabledReason ? undefined : defaultShortcutLabel("file.save")}
            >
              <span className="inline-flex">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={sourceEditing.saving || Boolean(sourceEditing.saveDisabledReason) || !sourceEditing.dirty}
                  onClick={() => void sourceEditing.onSave?.()}
                >
                  {sourceEditing.saveLabel ?? "Save"}
                </Button>
              </span>
            </ShortcutTooltip>
          )}
        </div>
      </div>
      {sourceEditing?.diagnostic && (
        <div className="source-edit-diagnostic" role="status">{sourceEditing.diagnostic.startsWith("[web] Burette web renderer failed to load this file.")
          ? "Check the structure text for incomplete atom or bond records. The last valid preview is still shown."
          : sourceEditing.diagnostic}</div>
      )}
      </div>
      {markdownDocument ? (
        <MarkdownRichViewer document={document} openPaths={openPaths} />
      ) : maestroDocument ? (
        <MaestroOutlineViewer document={document} />
      ) : imageDocument ? (
        <ImageFilePreview document={document} />
      ) : (
        <div ref={parentRef} className="text-file-editor" />
      )}
    </>
  );
  return bareStage ? stageContent : <div className="text-file-stage">{stageContent}</div>;
}

function baseLanguageSupport(document: TextFileDocument): Extension {
  if (jsonDisplayContent(document.content) !== null) return json();
  if (isMarkdown(document)) {
    return markdown();
  }
  if (!hasStructureTextHighlighting(document.extension)) return textNumberHighlighting();
  return structureTextHighlighting(document.extension);
}

async function resolveLanguageSupport(document: TextFileDocument): Promise<Extension> {
  if (jsonDisplayContent(document.content) !== null) return json();
  const languages = await loadCodeLanguages();
  if (isMarkdown(document)) return markdown({ codeLanguages: languages });
  if (hasStructureTextHighlighting(document.extension)) return structureTextHighlighting(document.extension);
  const description = LanguageDescription.matchFilename(languages, document.title) ?? matchLanguageName(document.language, languages);
  const numberHighlighting = textNumberHighlighting();
  if (!description) return numberHighlighting;
  return [await description.load(), numberHighlighting];
}

async function loadCodeLanguages(): Promise<LanguageDescription[]> {
  if (AGENT_SHELL_BUILD) return [];
  return (await import("@codemirror/language-data")).languages;
}

function matchLanguageName(language: string, languages: readonly LanguageDescription[]) {
  const normalized = language.toLowerCase();
  return languages.find((description) => (
    description.name.toLowerCase() === normalized ||
    description.alias.some((alias) => alias.toLowerCase() === normalized)
  )) ?? null;
}

function isMarkdown(document: TextFileDocument) {
  return document.language === "markdown" || ["md", "markdown", "mdx"].includes(document.extension);
}

function isMaestroText(document: TextFileDocument) {
  return document.language === "maestro" || ["mae", "maegz", "cms"].includes(document.extension.toLowerCase());
}

function isImageDocument(document: TextFileDocument) {
  return document.language === "image"
    || ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(document.extension.toLowerCase());
}

function ImageFilePreview({ document }: { document: TextFileDocument }) {
  if (!document.content) {
    const exceedsFileLimit = document.byteCount > 24 * 1024 * 1024;
    return (
      <div className="image-file-preview-empty" role="status">
        <strong>{exceedsFileLimit ? "Image preview is limited to 24 MB" : "Image preview was not loaded with this batch"}</strong>
        <span>{formatBytes(document.byteCount)} · open the file with its default application for the full image.</span>
      </div>
    );
  }
  return (
    <div className="image-file-preview">
      <img src={document.content} alt={document.title} draggable={false} />
    </div>
  );
}

const jsonHighlightStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--text-primary)" },
  { tag: tags.string, color: "var(--pm-syntax-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--pm-syntax-atom)" },
], { scope: jsonLanguage });

const textViewerTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--text-primary)",
    backgroundColor: "transparent",
    fontSize: "13px",
  },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    lineHeight: "1.55",
    fontVariantNumeric: "tabular-nums",
    fontFeatureSettings: "\"tnum\" 1, \"kern\" 0, \"liga\" 0, \"calt\" 0",
    fontKerning: "none",
    overflowX: "auto",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--text-primary)",
  },
  ".cm-panels": {
    backgroundColor: "var(--shadcn-background)",
    color: "var(--text-primary)",
    borderColor: "var(--line-subtler)",
  },
  ".cm-content": {
    cursor: "text",
    padding: "16px 0 32px",
    minHeight: "100%",
    minWidth: "100%",
    width: "max-content",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontWeight: "400",
  },
  ".cm-line": {
    padding: "0 18px",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontWeight: "400",
    whiteSpace: "pre",
  },
  ".cm-line span": {
    fontFamily: "inherit",
    fontWeight: "400",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--text-dim)",
    border: "0",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--surface-hover) 58%, transparent)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--editor-selection-bg)",
  },
  ".cm-structure-record": {
    color: "color-mix(in srgb, var(--accent) 82%, var(--text-primary))",
  },
  ".cm-structure-keyword": {
    color: "var(--text-secondary)",
  },
  ".cm-structure-comment": {
    color: "var(--text-muted)",
  },
  ".cm-structure-atom": {
    color: "#168A6F",
  },
  ".cm-structure-residue": {
    color: "#9B5A00",
  },
  ".cm-structure-chain": {
    color: "#2563EB",
  },
  ".cm-structure-number, .cm-structure-number *": {
    color: "#6F5CC2",
  },
  ".cm-structure-property": {
    color: "#B0476B",
  },
  "&.cm-focused": {
    outline: "none",
  },
});
