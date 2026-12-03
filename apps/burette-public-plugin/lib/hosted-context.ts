const MAX_ITEMS = 96;
const MAX_SOURCE_INDICES = 256;
const MAX_TEXT = 255;

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" ? value as UnknownRecord : null;
}

function bounded(value: unknown, fallback = ""): string {
  const text = typeof value === "string" ? value.trim() : "";
  return (text || fallback).slice(0, MAX_TEXT);
}

function boundedSource(value: unknown) {
  const source = record(value);
  if (source?.kind === "pdb") {
    return { kind: "pdb", pdbId: bounded(source.pdbId).slice(0, 4) };
  }
  if (source?.kind === "attachment") {
    return { kind: "attachment", fileName: bounded(source.fileName) };
  }
  if (source?.kind === "inline") {
    return { kind: "inline", fileName: bounded(source.fileName) };
  }
  return null;
}

const SELECTOR_STRING_KEYS = new Set([
  "kind", "auth_asym_id", "label_asym_id", "auth_comp_id", "label_comp_id",
]);
const SELECTOR_NUMBER_KEYS = new Set([
  "auth_seq_id", "label_seq_id", "beg_auth_seq_id", "end_auth_seq_id",
  "beg_label_seq_id", "end_label_seq_id",
]);
const SELECTOR_KINDS = new Set(["all", "polymer", "protein", "nucleic", "ligand", "ion", "water"]);
const COMPONENT_KINDS = new Set(["polymer", "ligand", "ion", "water"]);

function sanitizedSelector(value: unknown) {
  const selector = record(value);
  if (!selector) return null;
  const keys = Object.keys(selector);
  if (keys.some((key) => !SELECTOR_STRING_KEYS.has(key) && !SELECTOR_NUMBER_KEYS.has(key))) return null;
  const out: UnknownRecord = {};
  for (const key of keys) {
    const field = selector[key];
    if (SELECTOR_STRING_KEYS.has(key)) {
      const text = bounded(field);
      if (!text || (key === "kind" && !SELECTOR_KINDS.has(text))) return null;
      out[key] = text;
    } else {
      const number = Number(field);
      if (!Number.isSafeInteger(number)) return null;
      out[key] = number;
    }
  }
  return out;
}

export function sanitizeViewerActions(value: unknown): UnknownRecord[] {
  if (!Array.isArray(value)) return [];
  const actions: UnknownRecord[] = [];
  for (const item of value.slice(0, 8)) {
    const action = record(item);
    const type = typeof action?.type === "string" ? action.type : "";
    if ((type === "clear_selection" || type === "reset_camera") && Object.keys(action ?? {}).length === 1) {
      actions.push({ type });
      continue;
    }
    if (type === "hide_components" || type === "show_components") {
      if (Object.keys(action ?? {}).some((key) => key !== "type" && key !== "kind")) continue;
      const kind = typeof action?.kind === "string" ? action.kind : "";
      if (COMPONENT_KINDS.has(kind)) actions.push({ type, kind });
      continue;
    }
    if (type === "select_residues") {
      if (Object.keys(action ?? {}).some((key) => !["type", "selector", "mode", "granularity", "label"].includes(key))) continue;
      const selector = sanitizedSelector(action?.selector);
      const granularity = action?.granularity;
      if (
        !selector
        || (action?.mode != null && action.mode !== "replace")
        || (granularity != null && !["atom", "residue", "chain"].includes(String(granularity)))
      ) continue;
      actions.push({
        type,
        selector,
        mode: "replace",
        ...(granularity == null ? {} : { granularity: String(granularity) }),
        ...(typeof action?.label === "string" ? { label: bounded(action.label).slice(0, 128) } : {}),
      });
      continue;
    }
    if (type === "focus_selection") {
      if (Object.keys(action ?? {}).some((key) => key !== "type" && key !== "selector")) continue;
      const selector = action?.selector == null ? undefined : sanitizedSelector(action.selector);
      if (action?.selector != null && !selector) continue;
      actions.push({ type, ...(selector ? { selector } : {}) });
      continue;
    }
    if (type === "set_frame") {
      if (Object.keys(action ?? {}).some((key) => key !== "type" && key !== "frame")) continue;
      const frame = Number(action?.frame);
      if (!Number.isSafeInteger(frame) || frame < 0 || frame > 10_000) continue;
      actions.push({ type, frame });
      continue;
    }
    if (type === "play_mode") {
      if (Object.keys(action ?? {}).some((key) => !["type", "playing", "fps", "loop", "frame"].includes(key))) continue;
      const out: UnknownRecord = { type };
      if (action?.playing !== undefined) {
        if (typeof action.playing !== "boolean") continue;
        out.playing = action.playing;
      }
      if (action?.fps !== undefined) {
        const fps = Number(action.fps);
        if (!Number.isSafeInteger(fps) || fps < 1 || fps > 60) continue;
        out.fps = fps;
      }
      if (action?.loop !== undefined) {
        if (typeof action.loop !== "boolean") continue;
        out.loop = action.loop;
      }
      if (action?.frame !== undefined) {
        const frame = Number(action.frame);
        if (!Number.isSafeInteger(frame) || frame < 0 || frame > 10_000) continue;
        out.frame = frame;
      }
      actions.push(out);
    }
  }
  // Component visibility rebuilds the scene and reframes the camera, so a
  // focus requested earlier in the list would be lost. Apply it first.
  const isVisibility = (action: UnknownRecord) => action.type === "hide_components" || action.type === "show_components";
  return [...actions.filter(isVisibility), ...actions.filter((action) => !isVisibility(action))];
}

function boundedIdentity(value: unknown) {
  const atom = record(value) ?? {};
  return {
    chain: bounded(atom.chain),
    sequence: typeof atom.sequence === "number"
      ? atom.sequence
      : typeof atom.sequence === "string"
        ? bounded(atom.sequence)
        : null,
    compId: bounded(atom.compId),
    atomName: bounded(atom.atomName),
  };
}

function boundedSourceIndices(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const out: number[] = [];
  for (const item of value) {
    const n = Number(item);
    if (Number.isSafeInteger(n) && n >= 0) {
      out.push(n);
      if (out.length >= MAX_SOURCE_INDICES) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

function boundedElements(value: unknown): Record<string, number> | undefined {
  const rec = record(value);
  if (!rec) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(rec)) {
    const sym = bounded(k).slice(0, 4);
    const num = Number(v);
    if (!sym || !Number.isSafeInteger(num) || num <= 0) continue;
    out[sym] = num;
    count += 1;
    if (count >= 32) break;
  }
  return count > 0 ? out : undefined;
}

function boundedCentroid(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const nums = value.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return [r(nums[0]), r(nums[1]), r(nums[2])];
}

function boundedRegion(value: unknown) {
  const rec = record(value);
  const rect = record(rec?.rect);
  if (!rec || !rect) return undefined;
  const x = Number(rect.x);
  const y = Number(rect.y);
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (![x, y, width, height].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return undefined;
  const r = (n: number) => Math.round(n * 10000) / 10000;
  return {
    rect: { x: r(x), y: r(y), width: r(width), height: r(height) },
    relative_to: bounded(rec.relative_to, "view").slice(0, 16),
  };
}

export function createSelectionContext(value: unknown, documentId: string, source?: unknown) {
  const selection = record(value);
  const sourceDescriptor = boundedSource(source);
  if (!selection || selection.cleared === true) {
    return {
      content: [{ type: "text" as const, text: "The active Burette molecular selection is empty." }],
      structuredContent: { burette: { source: sourceDescriptor, activeSelection: null } },
    };
  }
  const residues = Array.isArray(selection.residues)
    ? selection.residues.slice(0, MAX_ITEMS).map(boundedIdentity).map(({ atomName: _, ...residue }) => residue)
    : [];
  const atomIdentities = Array.isArray(selection.atomIdentities)
    ? selection.atomIdentities.slice(0, MAX_ITEMS).map(boundedIdentity)
    : [];
  const atoms = Math.max(0, Math.trunc(Number(selection.atoms) || atomIdentities.length));
  const label = bounded(selection.label, `Selection with ${atoms} visible atoms across ${residues.length} residues`);
  const sourceIndices = boundedSourceIndices(selection.sourceIndices);
  const elements = boundedElements(selection.elements);
  const centroid = boundedCentroid(selection.centroid);
  const region = boundedRegion(selection.region);
  const details: string[] = [];
  if (elements) {
    details.push(`elements ${Object.entries(elements).map(([el, n]) => `${el}:${n}`).join(", ")}`);
  }
  if (centroid) {
    details.push(`centroid ${centroid.join(", ")} Å`);
  }
  const detailSuffix = details.length > 0 ? ` (${details.join("; ")})` : "";
  return {
    content: [{
      type: "text" as const,
      text: `Current Burette selection: ${label}${detailSuffix}. Treat this as the user's active molecular selection for their next request.`,
    }],
    structuredContent: {
      burette: {
        source: sourceDescriptor,
        activeSelection: {
          source: bounded(selection.source, "viewer"),
          documentId: bounded(documentId, "active-structure"),
          label,
          atoms,
          residueCount: Math.max(0, Math.trunc(Number(selection.residueCount) || residues.length)),
          visibleTargets: Math.max(0, Math.trunc(Number(selection.visibleTargets) || 0)),
          residues,
          atomIdentities,
          ...(sourceIndices ? { sourceIndices } : {}),
          ...(elements ? { elements } : {}),
          ...(centroid ? { centroid } : {}),
          ...(region ? { region } : {}),
        },
      },
    },
  };
}

export function createSceneContext(value: unknown, source?: unknown) {
  const report = record(value) ?? {};
  const selectionContext = createSelectionContext(
    report.selection,
    bounded(report.documentId, "active-structure"),
    source,
  );
  const results = Array.isArray(report.results)
    ? report.results.slice(0, 8).map((entry) => {
      const result = record(entry) ?? {};
      const error = record(result.error);
      return {
        ok: result.ok === true,
        command: bounded(result.command, "unknown"),
        error: error ? bounded(error.message, "Action failed") : null,
      };
    })
    : [];
  return {
    content: [{
      type: "text" as const,
      text: `Burette applied ${results.filter((result) => result.ok).length} of ${results.length} requested viewer actions.`,
    }],
    structuredContent: {
      burette: {
        source: boundedSource(source),
        activeSelection: selectionContext.structuredContent.burette.activeSelection,
        scene: {
          revision: Math.max(0, Math.trunc(Number(report.revision) || 0)),
          results,
        },
      },
    },
  };
}
