import { createCsvParser } from "../csv";

export type Site = {
  site: number;
  auth: number;
  label: number;
  ins: string;
  name: string;
  point?: number[];
  color: number;
};
export type Chain = {
  name: string;
  chain: string;
  labelChain: string;
  copy: string;
  model: number;
  residues: Site[];
  rank: number;
  trace?: [number, number][];
};
export type ResidueView = { rows: Chain[]; token: string; fitted: boolean };

const letters: Record<string, string> = {
  ALA: "A", ARG: "R", ASN: "N", ASP: "D", CYS: "C", GLU: "E", GLN: "Q", GLY: "G",
  HIS: "H", ILE: "I", LEU: "L", LYS: "K", MET: "M", PHE: "F", PRO: "P", SER: "S",
  THR: "T", TRP: "W", TYR: "Y", VAL: "V", MSE: "M", SEC: "U", DA: "A", DC: "C", DG: "G", DT: "T",
};

export function letter(name: string) {
  return name.length === 1 ? name.toUpperCase() : letters[name.toUpperCase()] ?? "X";
}

export function alignmentGrid(chains: Chain[]) {
  const rows = chains.filter(c => c.rank >= 0).sort((a, b) => a.rank - b.rank);
  if (rows.length < 2 || rows.slice(1).some(row => !row.trace)) return [];
  const n = rows[0].residues.length;
  const widths = new Uint16Array(n + 1);
  const grid = rows.map((row, i) => {
    const core: (Site | undefined)[] = [], insertions = new Map<number, Site[]>();
    if (i === 0) return { row, core: row.residues, insertions };
    for (const [reference, moving] of row.trace ?? []) {
      if (reference >= 0) core.push(row.residues[moving]);
      else {
        const slot = core.length;
        const extras = insertions.get(slot) ?? [];
        extras.push(row.residues[moving]);
        insertions.set(slot, extras);
        widths[slot] = Math.max(extras.length, widths[slot]);
      }
    }
    return { row, core, insertions };
  });
  return grid.map(({ row, core, insertions }) => {
    const cells: (Site | undefined)[] = [];
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j < widths[i]; j++) cells.push(insertions.get(i)?.[j]);
      if (i < n) cells.push(core[i]);
    }
    return { row, cells };
  });
}

export type MetricTable = ReturnType<typeof readMetrics>;

export function readMetrics(text: string) {
  const delimiter = text.split("\n", 1)[0].includes("\t") ? "\t" : ",";
  const parser = createCsvParser({ delimiter });
  const rows: string[][] = [];
  let columns: string[] = [];
  let cells = 0, separators = 0;
  const accept = (records: string[][]) => {
    for (const record of records) {
      if (record.length === 1 && !record[0].trim()) continue;
      cells += record.length;
      if (record.length > 64 || rows.length >= 200000 || cells > 1500000) {
        throw new Error("Use up to 200,000 records, 64 columns and 1.5 million fields.");
      }
      if (!columns.length) columns = record;
      else if (record.length !== columns.length) throw new Error("Inconsistent number of fields in the residue table.");
      else rows.push(record);
    }
  };
  for (let start = 0; start < text.length; start += 16384) {
    const chunk = text.slice(start, start + 16384);
    for (const c of chunk) {
      if (c === delimiter && ++separators > 1500000) throw new Error("Too many separators in the residue table.");
    }
    accept(parser.push(chunk));
  }
  accept(parser.flush());
  const column = (...names: string[]) => columns.findIndex(c => names.includes(c.trim().toLowerCase()));
  const chain = column("chain", "chain_id", "auth_asym_id", "label_asym_id");
  const position = column("residue", "position", "resnum", "resseq", "pos", "residue_number", "auth_seq_id", "label_seq_id");
  const variant = column("hgvs_pro", "mutation", "variant");
  const wt = column("wt", "resname", "wt_aa", "wild_type");
  const code = column("icode", "ins_code", "insertion_code", "pdbx_pdb_ins_code");
  if (position < 0 && variant < 0) throw new Error("Include a residue position or an hgvs_pro column.");
  const metrics = columns.map((_, i) => i).filter(i => ![position, wt, chain, code, variant].includes(i)
    && rows.some(row => row[i]?.trim() && Number.isFinite(Number(row[i]))));
  if (!metrics.length) throw new Error("Include at least one numeric measurement.");
  return { rows, columns, metrics, chain, position, variant, wt, code,
    labelChain: column("label_asym_id") === chain && chain >= 0, label: column("label_seq_id") === position && position >= 0 };
}

export function mapMetrics(table: MetricTable, row: Chain, metric: number, label: boolean, offset: number, aggregate: string) {
  const sites = new Map<string, Site>();
  for (const site of row.residues) {
    const key = label ? String(site.label) : site.auth + site.ins;
    if (sites.has(key)) throw new Error("Ambiguous position " + key + ". Change the numbering scheme.");
    sites.set(key, site);
  }
  const variants = new Map<number, { substitution: string; value: number }[]>();
  let skipped = 0, mismatch = 0;
  for (const fields of table.rows) {
    const field = (index: number) => fields[index]?.trim() || "";
    const raw = field(metric);
    if ((table.chain >= 0 && field(table.chain) !== (table.labelChain ? row.labelChain : row.chain))
      || !raw || !Number.isFinite(Number(raw))) { skipped++; continue; }
    const substitution = field(table.variant);
    const change = /^(?:p\.)?([A-Za-z]{1,3})(\d+)([A-Za-z]{1,3})$/u.exec(substitution);
    if (table.variant >= 0 && (!change || ["X", "*"].includes(letter(change[3])) || letter(change[1]) === letter(change[3]))) {
      skipped++;
      continue;
    }
    if (change && ((field(table.position) && field(table.position) !== change[2])
        || (field(table.wt) && letter(field(table.wt)) !== letter(change[1])))) {
      mismatch++;
      continue;
    }
    const match = /^(-?\d+)([a-zA-Z]?)$/u.exec(change?.[2] ?? field(table.position));
    const extra = field(table.code).replace(/^[.?]$/u, "");
    if (!match || (extra && match[2] && extra !== match[2])) { skipped++; continue; }
    const site = sites.get(String(Number(match[1]) + offset) + (match[2] || extra));
    if (!site) { skipped++; continue; }
    const wild = change?.[1] ?? field(table.wt);
    if (wild && (letter(wild) === "X" || letter(wild) !== letter(site.name))) { mismatch++; continue; }
    const bucket = variants.get(site.site) ?? [];
    bucket.push({ substitution, value: Number(raw) });
    variants.set(site.site, bucket);
  }
  const scores = new Map<number, number>();
  for (const [site, bucket] of variants) {
    const v = bucket.map(item => item.value).sort((a, b) => a - b);
    const mid = Math.floor(v.length / 2);
    const value = aggregate === "Min" ? v[0] : aggregate === "Max" ? v[v.length - 1]
      : aggregate === "Median" ? v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
      : v.reduce((a, b) => a + b, 0) / v.length;
    if (!Number.isFinite(value)) throw new Error("Measurements are outside the numeric range.");
    scores.set(site, value);
  }
  return { skipped, mismatch, variants, scores };
}

export function ramp(value: number, min: number, max: number) {
  const span = Math.max(Math.abs(min), Math.abs(max));
  const signed = min < 0 && max > 0;
  const t = min === max ? 0.5 : signed ? (1 + value / span) / 2 : (value - min) / (max - min);
  const anchors = signed ? [0x0072b2, 0xf2f2f2, 0xe69f00] : [0x00224e, 0x7c7b78, 0xfee838];
  const slot = Math.round(32 * Math.max(0, Math.min(1, t))) / 16;
  const i = slot >= 1 ? 1 : 0;
  return [16, 8, 0].reduce((color, shift) => {
    const a = (anchors[i] >> shift) & 255, b = (anchors[i + 1] >> shift) & 255;
    return color * 256 + Math.round(a + (b - a) * (slot - i));
  }, 0);
}

export function localDistance(site: Site, reference?: Site) {
  if (!site.point || !reference?.point) return undefined;
  return Math.hypot(...site.point.map((value, i) => value - reference.point![i]));
}

export function alignmentCsv(grid: ReturnType<typeof alignmentGrid>, fitted: boolean) {
  const csv = ["column,row,structure,model,operator,auth_asym_id,label_asym_id,auth_seq_id,insertion_code,label_seq_id,residue,letter,gap,ca_distance_angstrom"];
  for (const [column, reference] of grid[0].cells.entries()) {
    for (const [i, { row, cells }] of grid.entries()) {
      const site = cells[column];
      const distance = site && fitted ? localDistance(site, reference) : undefined;
      csv.push([column + 1, i + 1, row.name, row.model, row.copy, row.chain, row.labelChain, site?.auth, site?.ins,
        site?.label, site?.name, site ? letter(site.name) : "-", site ? 0 : 1, distance?.toFixed(4)]
        .map(value => typeof value === "string" ? '"' + value.replaceAll('"', '""') + '"' : value).join(","));
    }
  }
  return csv.join("\n") + "\n";
}

export function restoredTarget(previous: Chain, rows: Chain[]) {
  const matches = rows.filter(row => row.name === previous.name && row.chain === previous.chain
    && row.labelChain === previous.labelChain && row.copy === previous.copy && row.model === previous.model
    && row.residues.length === previous.residues.length && row.residues.every((site, i) => {
      const old = previous.residues[i];
      return site.name === old.name && site.ins === old.ins && site.auth === old.auth && site.label === old.label;
    }));
  return matches.length === 1 ? rows.indexOf(matches[0]) : -1;
}
