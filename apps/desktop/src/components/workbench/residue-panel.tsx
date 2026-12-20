import { useEffect, useMemo, useRef, useState } from "react";
import { activeViewerIframeForDocument, requestViewerAction } from "../../lib/viewer-bridge";
import { restoredTarget, alignmentCsv, alignmentGrid, letter, localDistance, mapMetrics, ramp, readMetrics, type Site, type Chain, type MetricTable, type ResidueView } from "../../lib/workbench/residue-data";
import type { ViewerDocument } from "../../types";
import type { ShellActions } from "../types";
import { Button } from "../ui/button";
import { NativeSelect } from "../ui/native-select";
import { Input } from "../ui/input";

const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");
function ink(color: number) {
  const [r, g, b] = [16, 8, 0].map(shift => {
    const v = ((color >> shift) & 255) / 255;
    return v < 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "black" : "white";
}
const chainTitle = (row: Chain) => row.name + " / " + (row.chain || row.labelChain);
const position = (site: Site) => site.auth + site.ins;
const errorText = (error: unknown) => error instanceof Error ? error.message : "Could not read residue data.";
const palettes = ["3D theme", "Identity", "Conservation", "Cα distance"];

function Choices({ label, options, current, change }: { label: string; options: string[]; current: number; change: (i: number) => void }) {
  return <NativeSelect aria-label={label} size="sm" value={current} onChange={event => change(Number(event.target.value))}>
    {options.map((name, i) => <option key={i} value={i}>{name}</option>)}
  </NativeSelect>;
}

export default function ResiduePanel({ document, actions }: { document: ViewerDocument; actions: ShellActions }) {
  const [view, setView] = useState<ResidueView>();
  const [error, setError] = useState("");
  const [generation, refresh] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [palette, setPalette] = useState(0);
  const [table, setTable] = useState<MetricTable>();
  const [metric, setMetric] = useState(0);
  const [aggregate, setAggregate] = useState(0);
  const [target, setTarget] = useState(0);
  const [label, setLabel] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<number>();
  const [profile, setProfile] = useState(false);
  const previousTarget = useRef<Chain | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const grid = useMemo(() => view ? alignmentGrid(view.rows) : [], [view]);
  const maxDistance = useMemo(() => {
    let max = 0;
    for (const row of grid.slice(1)) row.cells.forEach((site, i) => {
      if (site) max = Math.max(max, localDistance(site, grid[0].cells[i]) ?? 0);
    });
    return Math.max(0.01, Math.ceil(100 * max) / 100);
  }, [grid]);
  const chain = view?.rows[target];
  const measures = ["Mean", "Median", "Min", "Max"];
  const index = table?.metrics[metric];
  const mapping = useMemo(() => {
    if (!table || !chain || index == null) return null;
    try { return mapMetrics(table, chain, index, label, offset, measures[aggregate]); }
    catch (reason) { return errorText(reason); }
  }, [table, chain, index, label, offset, aggregate]);
  const data = typeof mapping === "string" ? null : mapping;
  const scores = data?.scores;
  const values = [...(scores?.values() ?? [])];
  const low = Math.min(...values), high = Math.max(...values);
  const domain = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const isProfile = profile || !grid.length;
  const id = document.id;
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setView(undefined);
    setSelected([]);
    setHover(undefined);
    setPalette(0);
    void requestViewerAction(id, { type: "residue_view", mode: "read" }, 10000, abort.signal)
      .then(result => {
        if (abort.signal.aborted) return;
        const next = result as ResidueView;
        const nextTarget = previousTarget.current ? restoredTarget(previousTarget.current, next.rows) : 0;
        if (nextTarget < 0) {
          setTable(undefined);
          setError("Target chain changed or became ambiguous. Choose a chain and reimport any measurements.");
        }
        previousTarget.current = next.rows[Math.max(0, nextTarget)];
        setTarget(Math.max(0, nextTarget));
        setView(next);
      })
      .catch(reason => { if (!abort.signal.aborted) setError(errorText(reason)); });
    return () => abort.abort();
  }, [id, generation]);

  useEffect(() => {
    if (!view) return;
    const abort = new AbortController();
    const readSelection = () => {
      void requestViewerAction(id, { type: "residue_view", token: view.token, mode: "selection" }, 5000, abort.signal)
        .then(result => setSelected(result.sites as number[])).catch(reason => { if (!abort.signal.aborted) setError(errorText(reason)); });
    };
    readSelection();
    function receive(event: MessageEvent) {
      const body = event.data?.source === "burette-viewer" ? event.data.body : null;
      if (body?.documentId !== id || event.source !== activeViewerIframeForDocument(id)?.contentWindow) return;
      if (body.type === "selectionChanged") readSelection();
      if (body.type === "openResidueView") setProfile(false);
      if (body.type === "residueViewChanged") refresh(n => n + 1);
    }
    window.addEventListener("message", receive);
    return () => { abort.abort(); window.removeEventListener("message", receive); };
  }, [id, view]);

  const refreshButton = <Button variant="ghost" size="sm" onClick={() => refresh(n => n + 1)}>Refresh</Button>;
  if (!view || !chain) return <div className="dock-content">{error || "Reading residues…"}{error && refreshButton}</div>;
  const act = (mode: string, site?: number, colors?: (number | null)[]) => {
    if (mode === "hover") setHover(site);
    let columnSites: number[] | undefined;
    if (mode === "select" && site != null) {
      columnSites = [site];
      if (!isProfile) {
        const column = grid.map(row => row.cells.findIndex(cell => cell?.site === site)).find(i => i >= 0);
        if (column != null) columnSites = grid.flatMap(({ cells }) => cells[column] ? [cells[column].site] : []);
      }
      setSelected(columnSites);
    }
    void requestViewerAction(id, { type: "residue_view", token: view.token, mode, site, colors, columnSites }).catch(reason => setError(errorText(reason)));
  };
  const read = async (input: File) => {
    if (input.size > 10 * 1024 * 1024) throw new Error("Choose a CSV or TSV up to 10 MB.");
    const next = readMetrics(await input.text());
    setMetric(Math.max(0, next.metrics.findIndex(i => next.columns[i].toLowerCase() === "score")));
    setLabel(next.label);
    setOffset(0);
    setTable(next);
    setError("");
    setProfile(true);
  };
  const rows = isProfile ? [{ row: chain, cells: chain.residues }] : grid;
  const length = rows[0].cells.length;
  const colors: (number | null)[] = [];
  const details = new Map<number, string>();
  const blocks = Math.ceil(length / 70);
  const height = (isProfile ? 110 : 26 * rows.length) + 32;
  const mode = isProfile ? table && index != null ? table.columns[index] : "Sequence" : palettes[palette];
  const summary = isProfile && values.length ? mode + "   " + low.toPrecision(3) + " to " + high.toPrecision(3)
    : mode + (mode === "Cα distance" ? "   0 – " + maxDistance + " Å" : mode === "Conservation" ? "   0 – 100%" : mode === "Identity" ? "   Blue = identical, orange = substitution" : "");
  const save = async (extension: string) => {
    const title = (isProfile ? "residue-profile." : "alignment.") + extension;
    let text = "";
    if (extension === "svg" && svg.current) {
      const clone = svg.current.cloneNode(true) as SVGSVGElement;
      clone.setAttribute("color", getComputedStyle(svg.current).color);
      clone.querySelectorAll("[tabindex]").forEach(node => node.removeAttribute("tabindex"));
      text = new XMLSerializer().serializeToString(clone);
    } else if (extension === "fasta") {
      text = rows.map(({ row, cells }) => ">" + chainTitle(row).replace(/\s+/gu, "_") + "\n" + cells.map(site => site ? letter(site.name) : "-").join("")).join("\n") + "\n";
    } else if (!isProfile) {
      text = alignmentCsv(grid, view.fitted);
    } else {
      text = "chain,position,amino_acid,value,observations\n" + chain.residues.map(s =>
        ['"' + chain.chain.replaceAll('"', '""') + '"', position(s), letter(s.name), scores?.get(s.site) ?? "", data?.variants.get(s.site)?.length ?? 0].join(",")).join("\n");
    }
    await actions.saveKetcherExportFile({ title, extension, text });
  };
  const graphic = <svg ref={svg} width={158 + Math.min(length, 70) * 14} height={blocks * height + 26}
    role="group" aria-label={isProfile ? "Residue profile" : "Sequence alignment"} fill="currentColor" fontFamily="monospace" fontSize="11">
    {((isProfile && values.length > 0) || (!isProfile && palette >= 2)) && Array.from({length:33}, (_, i) =>
      <rect key={i} x={6 + 3 * i} y="5" width="3" height="9" fill={hex(isProfile ? ramp(low + (high-low)*i/32,low,high) : ramp(i,0,32))} />)}
    <text x={((isProfile && values.length > 0) || (!isProfile && palette >= 2)) ? 113 : 6} y="14">{isProfile ? summary : "Reference sequence alignment  ·  " + summary}</text>
    {Array.from({ length: blocks }, (_, b) => <g key={b} transform={'translate(0,' + (b * height + 26) + ')'}>
      {rows.map(({ row, cells }, r) => <g key={r} transform={'translate(0,' + (r * 26 + 18) + ')'}>
        <text x="6" y="14"><title>{chainTitle(row)}</title>{chainTitle(row).slice(-19)}</text>
        {cells.slice(70 * b, 70 * b + 70).map((site, j) => {
          const col = 70 * b + j;
          const reference = grid[0]?.cells[col];
          const x = 147 + j * 14;
          if (!site) return <text key={j} x={x + 3} y="14">-</text>;
          const aa = letter(site.name), value = scores?.get(site.site);
          const distance = localDistance(site, reference);
          const conserved = grid.filter(item => item.cells[col]?.name === site.name).length / grid.length;
          const color = isProfile ? value == null ? 0xb5bac2 : ramp(value, low, high)
            : palette === 0 ? site.color : palette === 1 ? reference?.name === site.name ? 0x56b4e9 : 0xe69f00
            : palette === 2 ? ramp(conserved, 0, 1) : distance == null ? 0xb5bac2 : ramp(distance, 0, maxDistance);
          colors[site.site] = color;
          const variants = data?.variants.get(site.site) ?? [];
          const detail = (isProfile ? "" : "Column " + (col + 1) + "   ") + chainTitle(row) + " " + site.name + " " + position(site)
            + (isProfile && table ? value == null ? "   No data" : "   " + mode + " " + value.toPrecision(4)
            + (variants.length > 1 ? " (" + variants.length + " observations)" : "")
            : !isProfile && view.fitted && distance != null ? "   Cα distance " + distance.toFixed(2) + " Å" : "");
          details.set(site.site, detail);
          const bar = value == null ? 0 : Math.abs(value / domain) * 38;
          return <g key={j} transform={'translate(' + x + ',0)'} tabIndex={0} role="button"
            aria-label={detail} aria-pressed={selected.includes(site.site)} style={{ cursor: "pointer" }}
            onMouseEnter={() => act("hover", site.site)} onMouseLeave={() => act("hover")}
            onClick={() => act("select", site.site)} onDoubleClick={() => act("focus", site.site)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act("select", site.site); } }}>
            <title>{detail}</title>
            {!r && !(j % 10) && <text y="-6">{position(site)}</text>}
            <rect width="13" height="20" rx="2" fill={hex(color)} stroke={selected.includes(site.site) ? "currentColor" : "none"} strokeWidth="2" />
            <text x="6.5" y="14" textAnchor="middle" fill={ink(color)}>{aa}</text>
            {isProfile && table && <>
              <line x1="0" x2="14" y1="65" y2="65" stroke="currentColor" opacity="0.4" />
              {value != null && <rect x="1" width="11" height={Math.max(1, bar)} y={value >= 0 ? 65 - bar : 65} fill={hex(color)} />}
            </>}
          </g>;
        })}
      </g>)}
    </g>)}
  </svg>;
  const invalid = Boolean(mapping && (typeof mapping === "string" || !values.length || mapping.mismatch));
  const detailId = hover ?? selected[0];
  return <div className="dock-content" onDragOver={event => event.preventDefault()}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); const f = event.dataTransfer.files[0]; if (f) void read(f).catch(reason => setError(errorText(reason))); }}>
    <div className="workbench-row flex-wrap">
      {!!grid.length && <Choices label="Residue view" options={["Alignment", "Residue profile"]} current={Number(profile)} change={i => setProfile(Boolean(i))} />}
      {!isProfile && <Choices label="Color alignment by" options={view.fitted ? palettes : palettes.slice(0, 3)} current={palette} change={setPalette} />}
      {isProfile && <Choices label="Target chain" options={view.rows.map((row, i) => (i + 1) + ". " + chainTitle(row) + " · Model " + row.model + " · Copy " + (row.copy || "–") + " (" + row.residues.length + ")")} current={target} change={i => { previousTarget.current = view.rows[i]; setTarget(i); }} />}
      <input hidden type="file" ref={file} accept=".csv,.tsv,.txt" onChange={event => {
        const input = event.target.files?.[0]; event.target.value = "";
        if (input) void read(input).catch(reason => setError(errorText(reason)));
      }} />
      <Button size="sm" variant="secondary" onClick={() => file.current?.click()}>Import CSV/TSV…</Button>
      {isProfile && table && <>
        <Choices label="Measurement" options={table.metrics.map(i => table.columns[i])} current={metric} change={setMetric} />
        <Choices label="Numbering" options={["Author", "Label"]} current={Number(label)} change={i => setLabel(Boolean(i))} />
        <label className="flex items-center gap-2">Offset<Input className="w-20" type="number" step="1" value={offset} onChange={e => setOffset(Number(e.target.value))} /></label>
        <Choices label="Aggregate by position" options={measures} current={aggregate} change={setAggregate} />
        {data && <span>{values.length}/{chain.residues.length} matched{data.skipped ? ", " + data.skipped + " skipped" : ""}</span>}
      </>}
      {(isProfile ? table : palette > 0) && <Button size="sm" variant="secondary" disabled={isProfile && invalid} onClick={() => act("paint", undefined, colors)}>Color 3D</Button>}
      <Button size="sm" variant="ghost" onClick={() => act("clear")}>Clear colors</Button>
      <Button size="sm" variant="ghost" disabled={isProfile && invalid} onClick={() => void save("svg").catch(reason => setError(errorText(reason)))}>Export SVG</Button>
      {(!isProfile || table) && <Button size="sm" variant="ghost" disabled={isProfile && invalid} onClick={() => void save(isProfile ? "csv" : "fasta").catch(reason => setError(errorText(reason)))}>{isProfile ? "CSV" : "FASTA"}</Button>}
      {!isProfile && <Button size="sm" variant="ghost" onClick={() => void save("csv").catch(reason => setError(errorText(reason)))}>Column CSV</Button>}
      {refreshButton}
    </div>
    {error && <div role="alert">{error}</div>}
    {isProfile && invalid && <div role="alert">{typeof mapping === "string" ? mapping : data?.mismatch
      ? data.mismatch + " wild-type or position mismatches. Check chain, numbering and offset." : "No matches. Check chain, numbering and offset."}</div>}
    <div className="min-h-5 text-xs">{!isProfile && hover == null ? selected.slice(0, 8).map(id => details.get(id)).filter(Boolean).join("   ·   ") : details.get(detailId)}
      {isProfile && table && table.variant >= 0 && data?.variants.get(detailId)?.slice(0, 20).map(item => "   " + item.substitution + " " + item.value).join(" · ")}
    </div>
    <div className="overflow-auto">{graphic}</div>
  </div>;
}
