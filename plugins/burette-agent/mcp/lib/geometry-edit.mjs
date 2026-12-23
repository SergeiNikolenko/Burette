// Non-destructive 3D geometry editing for Burette MCP tools and inline views.
// Supports bond distance (2 atoms), valence angle (3 atoms), dihedral (4 atoms),
// and single-atom moves across XYZ/extxyz, PDB/PDBQT, and V2000 SDF/MOL files.
// Every edit writes a new file beside the source (name.editN.ext) without
// overwriting the original coordinates.

import { access, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_EDIT_FILE_BYTES = 16 * 1024 * 1024;

export class GeometryEditError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GeometryEditError";
    this.code = code;
  }
}

const BOND_SCALE = 1.25;

// Covalent radii in Å (Cordero et al. 2008).
const COVALENT_RADII = {
  H: 0.31, He: 0.28, Li: 1.28, Be: 0.96, B: 0.84, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Ne: 0.58,
  Na: 1.66, Mg: 1.41, Al: 1.21, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, Ar: 1.06, K: 2.03, Ca: 1.76,
  Sc: 1.70, Ti: 1.60, V: 1.53, Cr: 1.39, Mn: 1.39, Fe: 1.32, Co: 1.26, Ni: 1.24, Cu: 1.32, Zn: 1.22,
  Ga: 1.22, Ge: 1.20, As: 1.19, Se: 1.20, Br: 1.20, Kr: 1.16, Rb: 2.20, Sr: 1.95, Y: 1.90, Zr: 1.75,
  Nb: 1.64, Mo: 1.54, Tc: 1.47, Ru: 1.46, Rh: 1.42, Pd: 1.39, Ag: 1.45, Cd: 1.44, In: 1.42, Sn: 1.39,
  Sb: 1.39, Te: 1.38, I: 1.39, Xe: 1.40, Cs: 2.44, Ba: 2.15, La: 2.07, Pt: 1.36, Au: 1.36, Hg: 1.32,
  Pb: 1.46, Bi: 1.48,
};

const covalentRadius = (element) => COVALENT_RADII[element] ?? 1.5;

function normalizeElement(raw) {
  const letters = String(raw ?? "").replace(/[^A-Za-z]/gu, "");
  if (!letters) return "X";
  const two = letters.slice(0, 2);
  const candidate = two[0].toUpperCase() + (two[1] ?? "").toLowerCase();
  return COVALENT_RADII[candidate] ? candidate : letters[0].toUpperCase();
}

export function detectEditableFormat(filePath) {
  const ext = path.extname(String(filePath || "")).replace(/^\./u, "").toLowerCase();
  if (ext === "xyz" || ext === "extxyz") return "xyz";
  if (ext === "pdb" || ext === "ent") return "pdb";
  if (ext === "pdbqt") return "pdbqt";
  if (ext === "sdf" || ext === "sd") return "sdf";
  if (ext === "mol") return "mol";
  if (ext === "cif" || ext === "mmcif") {
    throw new GeometryEditError(
      "unsupported_format",
      "Geometry edits work on XYZ/extxyz, PDB/PDBQT, and V2000 SDF/MOL files, not CIF crystals.",
    );
  }
  throw new GeometryEditError(
    "unsupported_format",
    `Unsupported format for geometry edits: .${ext || "unknown"}. Use XYZ, PDB/PDBQT, or SDF/MOL.`,
  );
}

export function readEditableStructure(text, format, frame = 0) {
  const lines = String(text || "").split(/\r?\n/u);
  if (format === "xyz") {
    let start = 0;
    for (let f = 0; ; f += 1) {
      const count = Number.parseInt(lines[start]?.trim() ?? "", 10);
      if (!Number.isFinite(count) || count <= 0) {
        throw new GeometryEditError("frame_out_of_range", `The XYZ file has no frame ${frame}.`);
      }
      if (f === frame) {
        const atomLines = lines.slice(start + 2, start + 2 + count);
        if (atomLines.length < count) {
          throw new GeometryEditError("malformed_structure", `XYZ frame ${frame} is truncated.`);
        }
        const atoms = atomLines.map((line) => {
          const parts = line.trim().split(/\s+/u);
          const xyz = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
          if (xyz.some((v) => !Number.isFinite(v))) {
            throw new GeometryEditError("malformed_structure", `Invalid XYZ coordinate line: ${line}`);
          }
          return { element: normalizeElement(parts[0]), xyz, trailing: parts.slice(4).join(" ") };
        });
        const header = lines.slice(start, start + 2);
        return {
          atoms,
          write: (coords) =>
            [
              ...header,
              ...atoms.map((a, i) => {
                const coordStr = coords[i].map((v) => v.toFixed(6)).join(" ");
                return a.trailing ? `${a.element} ${coordStr} ${a.trailing}` : `${a.element} ${coordStr}`;
              }),
              "",
            ].join("\n"),
          note: "Only the edited frame is written.",
        };
      }
      start += count + 2;
    }
  }
  if (format === "pdb" || format === "pdbqt") {
    const rows = [];
    let models = 0;
    let inFrame = frame === 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.startsWith("MODEL")) {
        inFrame = models === frame;
        models += 1;
        continue;
      }
      if (line.startsWith("ENDMDL")) {
        if (inFrame && rows.length > 0) break;
        continue;
      }
      if (inFrame && (line.startsWith("ATOM") || line.startsWith("HETATM"))) {
        const element = line.slice(76, 78).trim() || line.slice(12, 16).trim();
        const xyz = [30, 38, 46].map((s) => Number(line.slice(s, s + 8)));
        if (xyz.some((v) => !Number.isFinite(v))) {
          throw new GeometryEditError("malformed_structure", `Invalid PDB coordinate on line ${i + 1}.`);
        }
        rows.push({ lineIndex: i, element: normalizeElement(element), xyz });
      }
    }
    if (rows.length === 0) {
      throw new GeometryEditError("frame_out_of_range", `The PDB file has no model ${frame}.`);
    }
    return {
      atoms: rows,
      write: (coords) => {
        const out = [...lines];
        rows.forEach((row, k) => {
          const line = out[row.lineIndex].padEnd(54);
          out[row.lineIndex] =
            line.slice(0, 30) +
            coords[k].map((v) => v.toFixed(3).padStart(8)).join("") +
            line.slice(54);
        });
        return out.join("\n");
      },
      note: "Only coordinates changed; CONECT and other records are preserved.",
    };
  }
  if (format === "sdf" || format === "mol") {
    const records = [];
    let recStart = 0;
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith("$$$$")) {
        records.push({ start: recStart, end: i });
        recStart = i + 1;
      }
    }
    if (recStart < lines.length && lines.slice(recStart).some((l) => l.trim().length > 0)) {
      records.push({ start: recStart, end: lines.length - 1 });
    }
    if (frame < 0 || frame >= records.length) {
      throw new GeometryEditError("frame_out_of_range", `The SDF/MOL file has no record ${frame}.`);
    }
    const rec = records[frame];
    const recLines = lines.slice(rec.start, rec.end + 1);
    const counts = recLines[3] ?? "";
    if (/V3000/u.test(counts)) {
      throw new GeometryEditError(
        "unsupported_format",
        "V3000 MOL/SDF files are not supported for geometry edits; convert to V2000 SDF/MOL or XYZ first.",
      );
    }
    const n = Number.parseInt(counts.slice(0, 3), 10);
    if (!Number.isFinite(n) || n <= 0 || recLines.length < 4 + n) {
      throw new GeometryEditError("malformed_structure", "Invalid V2000 SDF/MOL atom block.");
    }
    const rows = recLines.slice(4, 4 + n).map((line, k) => {
      const xyz = [0, 10, 20].map((s) => Number(line.slice(s, s + 10)));
      if (xyz.some((v) => !Number.isFinite(v))) {
        throw new GeometryEditError("malformed_structure", `Invalid SDF/MOL coordinate on line ${rec.start + 5 + k}.`);
      }
      return { lineIndex: 4 + k, element: normalizeElement(line.slice(31, 34)), xyz };
    });
    return {
      atoms: rows,
      write: (coords) => {
        const out = lines.slice();
        rows.forEach((row, k) => {
          const idx = rec.start + row.lineIndex;
          out[idx] =
            coords[k].map((v) => v.toFixed(4).padStart(10)).join("") + out[idx].slice(30);
        });
        return `${out.join("\n").replace(/\s*$/u, "")}\n`;
      },
      note: "Only coordinates of the edited SDF/MOL record changed; bonds, properties, and other records are preserved.",
    };
  }
  throw new GeometryEditError("unsupported_format", `Geometry edits are not supported for ${format}.`);
}

// ---- Vector math ----

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const l = norm(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [Number.NaN, Number.NaN, Number.NaN];
};
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function rotateAroundAxis(point, origin, axis, angleRad) {
  const v = sub(point, origin);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const term1 = scale(v, c);
  const term2 = scale(cross(axis, v), s);
  const term3 = scale(axis, dot(axis, v) * (1 - c));
  return add(origin, add(term1, add(term2, term3)));
}

export const measureGeometry = {
  distance(coords, [a, b]) {
    return norm(sub(coords[b], coords[a]));
  },
  angle(coords, [a, b, c]) {
    const u = unit(sub(coords[a], coords[b]));
    const v = unit(sub(coords[c], coords[b]));
    return deg(Math.acos(Math.max(-1, Math.min(1, dot(u, v)))));
  },
  dihedral(coords, [a, b, c, d]) {
    const b0 = sub(coords[a], coords[b]);
    const b1 = unit(sub(coords[c], coords[b]));
    const b2 = sub(coords[d], coords[c]);
    const v = sub(b0, scale(b1, dot(b0, b1)));
    const w = sub(b2, scale(b1, dot(b2, b1)));
    return deg(Math.atan2(dot(cross(b1, v), w), dot(v, w)));
  },
};

// ---- Connectivity and fragment splitting ----

export function perceiveBonds(atoms) {
  const neighbours = Array.from({ length: atoms.length }, () => new Set());
  if (atoms.length < 2) return neighbours;
  // O(N) 3D spatial hash grid: max possible bond cutoff is 2 * 2.44 * 1.25 = 6.10 Å.
  const CELL_SIZE = 6.2;
  const invCell = 1 / CELL_SIZE;
  const grid = new Map();
  const radii = atoms.map((a) => covalentRadius(a.element));
  const cellCoords = new Array(atoms.length);
  for (let i = 0; i < atoms.length; i += 1) {
    const [x, y, z] = atoms[i].xyz;
    const cx = Math.floor(x * invCell);
    const cy = Math.floor(y * invCell);
    const cz = Math.floor(z * invCell);
    cellCoords[i] = [cx, cy, cz];
    const key = `${cx},${cy},${cz}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }
  for (let i = 0; i < atoms.length; i += 1) {
    const [cx, cy, cz] = cellCoords[i];
    const ri = radii[i];
    const pi = atoms[i].xyz;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const j = bucket[k];
            if (j <= i) continue;
            const cutoff = (ri + radii[j]) * BOND_SCALE;
            const pj = atoms[j].xyz;
            const ddx = pj[0] - pi[0];
            const ddy = pj[1] - pi[1];
            const ddz = pj[2] - pi[2];
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 > 0.01 && d2 <= cutoff * cutoff) {
              neighbours[i].add(j);
              neighbours[j].add(i);
            }
          }
        }
      }
    }
  }
  return neighbours;
}

function componentWithoutEdge(neighbours, start, edgeA, edgeB) {
  const visited = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const next of neighbours[current]) {
      if (
        (current === edgeA && next === edgeB) ||
        (current === edgeB && next === edgeA) ||
        visited.has(next)
      ) {
        continue;
      }
      visited.add(next);
      queue.push(next);
    }
  }
  return visited;
}

function requireBond(atoms, neighbours, a, b) {
  if (!neighbours[a].has(b)) {
    throw new GeometryEditError(
      "not_bonded",
      `Atoms ${atoms[a].element}${a} and ${atoms[b].element}${b} are not bonded (covalent radii × ${BOND_SCALE}).`,
    );
  }
}

function splitAtBond(atoms, neighbours, a, b, label) {
  requireBond(atoms, neighbours, a, b);
  const sideA = componentWithoutEdge(neighbours, a, a, b);
  if (sideA.has(b)) {
    throw new GeometryEditError(
      "ring_bond",
      `Bond ${atoms[a].element}${a}-${atoms[b].element}${b} is inside a ring; changing its ${label} requires ring deformation.`,
    );
  }
  const sideB = componentWithoutEdge(neighbours, b, a, b);
  if (sideA.size < sideB.size) {
    return { moving: sideA, movingEnd: a, fixedEnd: b };
  }
  return { moving: sideB, movingEnd: b, fixedEnd: a };
}

function validateIndices(atoms, indices, expectedCount) {
  if (!Array.isArray(indices) || indices.length !== expectedCount) {
    throw new GeometryEditError(
      "atoms_invalid",
      `Expected exactly ${expectedCount} 0-based atom indices.`,
    );
  }
  const seen = new Set();
  for (const idx of indices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= atoms.length) {
      throw new GeometryEditError(
        "atom_out_of_range",
        `Atom index ${idx} is out of range (0..${atoms.length - 1}).`,
      );
    }
    if (seen.has(idx)) {
      throw new GeometryEditError("duplicate_atoms", `Atom index ${idx} was listed more than once.`);
    }
    seen.add(idx);
  }
}

export function applyGeometryEdit(atoms, edit) {
  const coords = atoms.map((a) => [...a.xyz]);
  const { kind, atoms: indices, value, position, displacement } = edit;

  if (kind === "move_atom") {
    validateIndices(atoms, indices, 1);
    const [i] = indices;
    const before = [...coords[i]];
    if (Array.isArray(position) && position.length === 3 && position.every((v) => Number.isFinite(Number(v)))) {
      coords[i] = position.map(Number);
    } else if (Array.isArray(displacement) && displacement.length === 3 && displacement.every((v) => Number.isFinite(Number(v)))) {
      coords[i] = add(coords[i], displacement.map(Number));
    } else {
      throw new GeometryEditError("move_target_missing", "Provide a 3D position [x,y,z] or displacement [dx,dy,dz] in Å.");
    }
    return { coords, before, after: [...coords[i]], moved: [i] };
  }

  const count = { distance: 2, angle: 3, dihedral: 4 }[kind];
  if (!count) {
    throw new GeometryEditError("kind_unknown", "kind must be distance, angle, dihedral, or move_atom.");
  }
  validateIndices(atoms, indices, count);
  const target = Number(value);
  if (!Number.isFinite(target)) {
    throw new GeometryEditError("value_missing", `Provide a numeric target value for ${kind}.`);
  }

  const neighbours = perceiveBonds(atoms);
  for (let k = 0; k + 1 < count; k += 1) {
    requireBond(atoms, neighbours, indices[k], indices[k + 1]);
  }
  const before = measureGeometry[kind](coords, indices);
  let moving;

  if (kind === "distance") {
    if (target <= 0.1) {
      throw new GeometryEditError("value_invalid", "A bond length must be greater than 0.1 Å.");
    }
    const [a, b] = indices;
    const split = splitAtBond(atoms, neighbours, a, b, "length");
    moving = split.moving;
    const direction = unit(sub(coords[split.movingEnd], coords[split.fixedEnd]));
    const shift = scale(direction, target - before);
    for (const m of moving) coords[m] = add(coords[m], shift);
  } else if (kind === "angle") {
    if (target <= 0 || target >= 180) {
      throw new GeometryEditError("value_invalid", "A valence angle must be strictly between 0 and 180 degrees.");
    }
    const [a, b, c] = indices;
    const options = [];
    let refusal = null;
    for (const end of [c, a]) {
      try {
        const split = splitAtBond(atoms, neighbours, b, end, "angle");
        if (split.movingEnd === end) options.push(split);
      } catch (err) {
        refusal = err;
      }
    }
    if (options.length === 0) {
      throw (
        refusal ??
        new GeometryEditError(
          "vertex_fragment",
          "Both ends are larger than the vertex side; cannot rotate one end cleanly.",
        )
      );
    }
    options.sort((x, y) => x.moving.size - y.moving.size);
    const chosen = options[0];
    const useC = chosen.movingEnd === c;
    moving = chosen.moving;
    const axis = unit(cross(sub(coords[a], coords[b]), sub(coords[c], coords[b])));
    if (!Number.isFinite(axis[0])) {
      throw new GeometryEditError("linear", "The three atoms are colinear; the rotation plane is undefined.");
    }
    const turn = (ang) => {
      for (const m of moving) coords[m] = rotateAroundAxis(coords[m], coords[b], axis, ang);
    };
    const delta = rad(target - before) * (useC ? 1 : -1);
    turn(delta);
    if (Math.abs(measureGeometry.angle(coords, indices) - target) > 1e-3) turn(-2 * delta);
  } else {
    const [a, b, c, d] = indices;
    const split = splitAtBond(atoms, neighbours, b, c, "dihedral");
    moving = split.moving;
    const axis = unit(sub(coords[c], coords[b]));
    const wrapDeg = (x) => ((x + 540) % 360) - 180;
    const delta = rad(wrapDeg(target - before));
    const turn = (ang) => {
      for (const m of moving) coords[m] = rotateAroundAxis(coords[m], coords[b], axis, ang);
    };
    turn(delta);
    if (Math.abs(wrapDeg(measureGeometry.dihedral(coords, indices) - target)) > 1e-3) turn(-2 * delta);
  }

  return {
    coords,
    before,
    after: measureGeometry[kind](coords, indices),
    moved: [...moving].sort((x, y) => x - y),
  };
}

const round3 = (v) =>
  Array.isArray(v) ? v.map((x) => Math.round(x * 1000) / 1000) : Math.round(v * 1000) / 1000;

export function applyGeometryEditToText(text, format, edit) {
  const frame = Number.isInteger(edit.frame) ? edit.frame : 0;
  const structure = readEditableStructure(text, format, frame);
  const result = applyGeometryEdit(structure.atoms, edit);
  return {
    text: structure.write(result.coords),
    frame,
    before: round3(result.before),
    after: round3(result.after),
    movedAtoms: result.moved,
    note: structure.note,
  };
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function nextEditPath(sourcePath) {
  const dir = path.dirname(sourcePath);
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext).replace(/\.edit\d+$/u, "");
  for (let n = 1; n < 10000; n += 1) {
    const candidate = path.join(dir, `${stem}.edit${n}${ext}`);
    if (!(await pathExists(candidate))) return candidate;
  }
  throw new GeometryEditError("no_free_name", "No free edit filename available next to source.");
}

export async function editGeometryFile(sourcePath, edit) {
  const resolvedSource = path.resolve(String(sourcePath || ""));
  const format = detectEditableFormat(resolvedSource);
  const info = await stat(resolvedSource);
  if (!info.isFile()) {
    throw new GeometryEditError("not_a_file", `Not a regular file: ${resolvedSource}`);
  }
  if (info.size > MAX_EDIT_FILE_BYTES) {
    throw new GeometryEditError("file_too_large", `Structure file exceeds ${MAX_EDIT_FILE_BYTES} bytes: ${resolvedSource}`);
  }
  const text = await readFile(resolvedSource, "utf8");
  const applied = applyGeometryEditToText(text, format, edit);

  let editedPath = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = await nextEditPath(resolvedSource);
    try {
      await writeFile(candidate, applied.text, { flag: "wx" });
      editedPath = candidate;
      break;
    } catch (err) {
      if (err && err.code === "EEXIST") continue;
      throw err;
    }
  }
  if (!editedPath) {
    throw new GeometryEditError("no_free_name", "Could not atomically allocate an edit filename.");
  }

  return {
    sourcePath: resolvedSource,
    editedPath,
    format,
    kind: edit.kind,
    atoms: edit.atoms,
    frame: applied.frame,
    before: applied.before,
    after: applied.after,
    movedAtoms: applied.movedAtoms,
    note: applied.note,
  };
}

