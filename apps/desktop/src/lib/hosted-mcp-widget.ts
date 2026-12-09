export const HOSTED_MCP_WIDGET_QUERY = "mcpWidget";
export const HOSTED_MCP_WIDGET_MESSAGE_SOURCE = "burette-hosted-mcp-widget";
export type HostedKetcherSeed = {
  surfaceId?: string;
  format: "ket" | "mol" | "rxn" | "smiles";
  content: string;
};

const MAX_HOSTED_STRUCTURE_BYTES = 3 * 1024 * 1024;
const MAX_HOSTED_LABEL_LENGTH = 255;
const HOSTED_GRID_FORMATS = new Set(["csv", "tsv", "smiles", "dwar"]);
const HOSTED_STRUCTURE_FORMATS = new Set(["pdb", "mmcif", "sdf", "xyz", ...HOSTED_GRID_FORMATS]);
const HOSTED_KETCHER_FORMATS = new Set(["ket", "mol", "rxn", "smiles"]);

type UnknownRecord = Record<string, unknown>;

export type HostedMcpStructure = {
  data: string;
  format: string;
  label: string;
  kind: "structure" | "grid" | "docking";
  docking?: {
    poseMode: "all" | "single";
    activePose: number | null;
    ligands: Array<{ data: string; format: string; label: string }>;
  };
  source: UnknownRecord | null;
  actions: UnknownRecord[];
};

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" ? value as UnknownRecord : null;
}

function normalizedFormat(value: unknown) {
  const format = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (format === "cif" || format === "mcif") return "mmcif";
  if (format === "sd") return "sdf";
  if (format === "smi") return "smiles";
  return HOSTED_STRUCTURE_FORMATS.has(format) ? format : null;
}

function metadataFromResult(result: UnknownRecord) {
  const metadata = record(result._meta) ?? record(result.meta);
  const resolved = metadata
    ? (record(metadata._meta)
      ?? nestedResultMetadata(metadata.mcp_tool_result)
      ?? nestedResultMetadata(metadata.call_tool_result)
      ?? metadata)
    : null;
  if (resolved && (
    Object.hasOwn(resolved, "structure")
    || Object.hasOwn(resolved, "scene")
    || Object.hasOwn(resolved, "workspace")
  )) {
    return resolved;
  }
  // Codex Desktop can place the full CallToolResult envelope (with _meta) inside
  // window.openai.toolOutput while leaving toolResponseMetadata null.
  return nestedResultMetadata(result.structuredContent) ?? resolved;
}

function nestedResultMetadata(value: unknown) {
  const envelope = record(value);
  const result = record(envelope?.result);
  return record(result?._meta) ?? record(result?.meta) ?? record(envelope?._meta) ?? record(envelope?.meta);
}

export function isHostedMcpStructureFailure(value: unknown): boolean {
  const result = record(value);
  if (!result) return false;
  const metadata = metadataFromResult(result);
  const structured = record(result.structuredContent);
  const nestedStructured = record(structured?.structuredContent);
  return result.isError === true
    || structured?.isError === true
    || structured?.viewerAvailable === false
    || nestedStructured?.viewerAvailable === false
    || (metadata !== null && Object.hasOwn(metadata, "structure")
      && parseHostedMcpStructureResult(value) === null);
}

function boundedLabel(value: unknown, fallback: string) {
  const label = typeof value === "string" ? value.trim() : "";
  return (label || fallback).slice(0, MAX_HOSTED_LABEL_LENGTH);
}

export function updateHostedMcpSelectionContext(value: unknown, documentId: string) {
  if (!isHostedMcpWidget() || !window.BuretteHostedAppBridge) return false;
  void window.BuretteHostedAppBridge.updateSelection(value, documentId);
  return true;
}

export function isHostedMcpWidgetLocation(location: Pick<Location, "search">) {
  return new URLSearchParams(location.search).get(HOSTED_MCP_WIDGET_QUERY) === "1";
}

export function isHostedMcpWidget() {
  return typeof window !== "undefined" && (
    window.__BURETTE_HOSTED_MCP_WIDGET__ === true
    || isHostedMcpWidgetLocation(window.location)
  );
}

export function isHostedKetcherWidget() {
  return typeof window !== "undefined" && window.__BURETTE_HOSTED_KETCHER_WIDGET__ === true;
}

export function hostedKetcherSeedFromWindow(): HostedKetcherSeed | null {
  if (!isHostedKetcherWidget()) return null;
  const seed = window.__BURETTE_HOSTED_KETCHER_SEED__;
  if (!seed || typeof seed.content !== "string" || !HOSTED_KETCHER_FORMATS.has(seed.format)) return null;
  let content = seed.content.slice(0, 65536);
  while (new TextEncoder().encode(content).byteLength > 65536) content = content.slice(0, -1);
  return {
    ...(typeof seed.surfaceId === "string" ? { surfaceId: seed.surfaceId.slice(0, 160) } : {}),
    format: seed.format as HostedKetcherSeed["format"],
    content,
  };
}

export function parseHostedMcpStructureResult(value: unknown): HostedMcpStructure | null {
  const result = record(value);
  if (!result) return null;
  const metadata = metadataFromResult(result);
  const structure = record(metadata?.structure);
  const scene = record(metadata?.scene);
  const data = typeof structure?.data === "string" ? structure.data : "";
  const byteCount = new TextEncoder().encode(data).length;
  const format = normalizedFormat(structure?.format);
  if (!data || byteCount > MAX_HOSTED_STRUCTURE_BYTES || !format) return null;

  const structuredContent = record(result.structuredContent);
  const nestedStructuredContent = record(structuredContent?.structuredContent);
  const label = boundedLabel(
    structure?.label,
    boundedLabel(structuredContent?.fileName ?? nestedStructuredContent?.fileName, "Molecular structure"),
  );
  if (structure?.kind === "docking") {
    const docking = record(structure.docking);
    const rawLigands = Array.isArray(docking?.ligands) ? docking.ligands.slice(0, 8) : [];
    let totalBytes = byteCount;
    const ligands: Array<{ data: string; format: string; label: string }> = [];
    for (const [index, entry] of rawLigands.entries()) {
      const item = record(entry);
      const ligData = typeof item?.data === "string" ? item.data : "";
      const ligFormat = normalizedFormat(item?.format) ?? (typeof item?.format === "string" && ["mol", "mol2", "pdbqt"].includes(item.format.trim().toLowerCase()) ? item.format.trim().toLowerCase() : null);
      if (!ligData || !ligFormat) return null;
      totalBytes += new TextEncoder().encode(ligData).length;
      if (totalBytes > MAX_HOSTED_STRUCTURE_BYTES) return null;
      ligands.push({ data: ligData, format: ligFormat, label: boundedLabel(item?.label, `Ligand ${index + 1}`) });
    }
    if (ligands.length === 0) return null;
    const poseMode = docking?.poseMode === "single" ? "single" : "all";
    const rawPose = docking?.activePose;
    const activePose = typeof rawPose === "number" && Number.isInteger(rawPose) && rawPose >= 0 ? rawPose : null;
    return {
      data,
      format,
      label,
      kind: "docking",
      docking: { poseMode, activePose, ligands },
      source: record(scene?.source),
      actions: Array.isArray(scene?.actions)
        ? scene.actions.slice(0, 8).map(record).filter((action): action is UnknownRecord => action !== null)
        : [],
    };
  }
  const kind = structure?.kind === "grid" || HOSTED_GRID_FORMATS.has(format) ? "grid" : "structure";
  return {
    data,
    format,
    label,
    kind,
    source: record(scene?.source),
    actions: Array.isArray(scene?.actions)
      ? scene.actions.slice(0, 8).map(record).filter((action): action is UnknownRecord => action !== null)
      : [],
  };
}

export function parseHostedMcpStructureMessage(value: unknown): HostedMcpStructure | null {
  const message = record(value);
  if (!message) return null;
  if (
    message.source === HOSTED_MCP_WIDGET_MESSAGE_SOURCE
    && message.type === "tool-result"
  ) return parseHostedMcpStructureResult(message.result);
  if (
    message.jsonrpc === "2.0"
    && message.method === "ui/notifications/tool-result"
  ) return parseHostedMcpStructureResult(message.params);
  return null;
}

export function isHostedMcpToolResultMessage(value: unknown): boolean {
  const message = record(value);
  if (!message) return false;
  return (
    message.source === HOSTED_MCP_WIDGET_MESSAGE_SOURCE
    && message.type === "tool-result"
  ) || (
    message.jsonrpc === "2.0"
    && message.method === "ui/notifications/tool-result"
  );
}

export function selectHostedMcpInitialStructure(
  queuedResults: readonly unknown[],
  openAiResult?: unknown,
): HostedMcpStructure | null {
  for (let i = queuedResults.length - 1; i >= 0; i -= 1) {
    if (isHostedMcpStructureFailure(queuedResults[i])) return null;
    const structure = parseHostedMcpStructureResult(queuedResults[i]);
    if (structure) return structure;
  }
  return isHostedMcpStructureFailure(openAiResult) ? null : parseHostedMcpStructureResult(openAiResult);
}
