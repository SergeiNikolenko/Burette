import { sha256Hex } from "../source-editing/source-identity";

type Point = [number, number, number];
type Atom = { line: number; position: Point; heavy: boolean; residue: string; hetero: boolean };
type Source = { lines: string[]; atoms: Atom[]; ligands: string[] };
const distance2 = (a: Point, b: Point) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;

export function readPocketSource(text: string): Source {
  const lines = text.split(/\r?\n/u);
  const atoms: Atom[] = [], ligands = new Set<string>(), names = new Set<string>();
  let models = 0, ended = false;
  for (const [line, raw] of lines.entries()) {
    const record = raw.slice(0, 6).trim();
    if (record === "MODEL" && (++models > 1 || atoms.length)) throw new Error("Choose a single PDB model.");
    if (record === "ENDMDL" || record === "END") ended = true;
    if (record !== "ATOM" && record !== "HETATM") continue;
    if (ended) throw new Error("Choose a single PDB model.");
    if (atoms.length >= 25000) throw new Error("Choose a prepared complex with at most 25,000 atoms.");
    const component = raw.slice(17,20).trim(), number = raw.slice(22,27).trim();
    const residue = `${component} ${raw[21]?.trim() || "–"}:${number}`;
    const key = `${residue} ${raw.slice(12,16).trim()}`;
    const element = raw.slice(76,78).trim().toUpperCase();
    const position = [30,38,46].map(start => {
      const value = raw.slice(start,start+8).trim();
      return /^-?\d+(?:\.\d+)?$/u.test(value) ? Number(value) : NaN;
    }) as Point;
    if (!component || !number || !/^[A-Z]{1,2}$/u.test(element) || !position.every(Number.isFinite)) {
      throw new Error(`Check the residue, coordinates and element on PDB line ${line+1}.`);
    }
    if (raw[16] !== " " || names.has(key) || Number(raw.slice(54,60)) !== 1) {
      throw new Error(`Resolve alternate sites, duplicate atom names and partial occupancies before export (line ${line+1}).`);
    }
    names.add(key);
    const heavy = !["H","D","T"].includes(element), hetero = record === "HETATM";
    atoms.push({ line, position, heavy, residue, hetero });
    if (heavy && hetero && !["HOH","WAT","DOD"].includes(component)) ligands.add(residue);
  }
  if (!ligands.size) throw new Error("Open a prepared PDB with a non-water HETATM residue.");
  return { atoms, lines, ligands: [...ligands] };
}

const standardResidues = new Set("ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL".split(" "));
const backbone = /^(?:CA|C|N|O|OXT|OT[12]|[123]?[HDT](?:N|A)?[123]?|[HDT]XT)$/u;

export function pocketSelection(source: Source, ligand: string, radius: number, scope: "whole" | "side-chains" = "whole") {
  const { atoms } = source;
  const heavy = atoms.flatMap((atom,i) => atom.hetero && atom.heavy && atom.residue === ligand ? [i] : []);
  if (!heavy.length || heavy.length > 256 || !Number.isInteger(radius) || radius < 0 || radius > 12) {
    throw new Error("Choose one ligand with up to 256 heavy atoms and a radius up to 12 Å.");
  }
  const neighbors = new Set<string>();
  if (radius) for (const atom of atoms) {
    if (!atom.hetero && atom.heavy && !neighbors.has(atom.residue)
      && heavy.some(i => distance2(atom.position, atoms[i].position) <= radius**2)) neighbors.add(atom.residue);
  }
  const mobile = atoms.flatMap((atom,i) => {
    if (atom.hetero) return atom.residue === ligand ? [i] : [];
    if (!neighbors.has(atom.residue)) return [];
    if (scope === "side-chains") {
      if (!standardResidues.has(atom.residue.split(" ")[0])) throw new Error("Side chains require standard protein residues. Choose whole residues or reduce the radius.");
      if (backbone.test(source.lines[atom.line].slice(12,16).trim())) return [];
    }
    return [i];
  });
  if (mobile.length === atoms.length) throw new Error("No atoms would remain frozen. Reduce the radius or use a larger complex.");
  return { source, ligand, radius, mobile, heavy, neighbors: [...neighbors] };
}

type Selection = ReturnType<typeof pocketSelection>;

async function pocketId({ source, ligand, radius, mobile }: Selection) {
  return sha256Hex(JSON.stringify(["pocket-v1",source.lines,ligand,radius,mobile]));
}

export async function pocketScript(selection: Selection, template: string) {
  const data = { job: await pocketId(selection), mobile: selection.mobile,
    positions: selection.source.atoms.map(atom => atom.position) };
  return template.replace("BURETTE_JOB_BASE64", btoa(JSON.stringify(data)));
}

export async function readPocketResult(selection: Selection, text: string) {
  const { source, mobile, heavy } = selection;
  const data = JSON.parse(text);
  if (data?.job !== await pocketId(selection)) throw new Error("Result does not match the current PDB, ligand and radius.");
  const { initial, final, positions, system, rmsForce } = data;
  if (!Array.isArray(positions) || positions.length !== source.atoms.length || typeof system !== "string"
    || !/^[0-9a-f]{64}$/u.test(system) || ![initial, final, rmsForce].every(Number.isFinite) || rmsForce < 0 || final > initial) {
    throw new Error("Invalid OpenMM result or increased potential energy.");
  }
  const lines = [...source.lines], moving = new Set(mobile);
  let drift = 0;
  for (const [i,atom] of source.atoms.entries()) {
    const point = positions[i];
    if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)
      || point.some(n => n < -999.999 || n > 9999.999)) throw new Error("Invalid or out-of-range PDB coordinates.");
    if (!moving.has(i)) {
      drift = Math.max(drift, Math.sqrt(distance2(atom.position, point as Point)));
      continue;
    }
    const line = lines[atom.line];
    lines[atom.line] = line.slice(0,30) + point.map(n => n.toFixed(3).padStart(8)).join("") + line.slice(54);
  }
  if (drift > 1e-6) throw new Error("Frozen atoms moved. This result cannot be applied.");
  const rmsd = Math.sqrt(heavy.reduce((sum,i) => sum + distance2(source.atoms[i].position, positions[i]), 0) / heavy.length);
  return { initial: Number(initial), final: Number(final), rmsForce: Number(rmsForce), system, rmsd, drift, pdb: lines.join("\n") };
}
