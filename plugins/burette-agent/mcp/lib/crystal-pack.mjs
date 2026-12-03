// Pack symmetric small-molecule CIF files into a deduplicated P1 unit cell.
// Mol* expands every core CIF symmetry operator without merging atoms on
// special positions (e.g. magnetite expands 56 atoms into 576 copies), so we
// apply symmetry operators, wrap fractional coordinates into [0, 1), and merge
// coincident sites while preserving original _atom_site_label names.

const MERGE_TOLERANCE = 1e-3;

function tokenizeCifLine(line) {
  const tokens = [];
  const pattern = /'([^']*)'(?=\s|$)|"([^"]*)"(?=\s|$)|(\S+)/gu;
  for (const match of line.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

export function parseCif(text) {
  const lines = String(text || "").split(/\r?\n/u);
  const tags = new Map();
  const loops = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index].trim();
    if (line.startsWith("loop_")) {
      const header = [];
      index += 1;
      while (index < lines.length && lines[index].trim().startsWith("_")) {
        header.push(lines[index].trim().split(/\s+/u)[0].toLowerCase());
        index += 1;
      }
      const values = [];
      while (index < lines.length) {
        const row = lines[index].trim();
        if (!row || row.startsWith("#")) {
          index += 1;
          continue;
        }
        if (row.startsWith("_") || row.startsWith("loop_") || row.startsWith("data_")) break;
        if (row.startsWith(";")) {
          index += 1;
          while (index < lines.length && !lines[index].startsWith(";")) index += 1;
          index += 1;
          continue;
        }
        values.push(...tokenizeCifLine(row));
        index += 1;
      }
      const rows = [];
      if (header.length > 0) {
        for (let i = 0; i + header.length <= values.length; i += header.length) {
          rows.push(values.slice(i, i + header.length));
        }
      }
      loops.push({ header, rows });
      continue;
    }
    if (line.startsWith("_")) {
      const [tag, ...rest] = tokenizeCifLine(line);
      if (tag) tags.set(tag.toLowerCase(), rest.join(" "));
    }
    index += 1;
  }
  return { tags, loops };
}

function parseCifNumber(value) {
  return Number.parseFloat(String(value ?? "").replace(/\(.*\)$/u, ""));
}

function findLoop(cif, tag) {
  return cif.loops.find((loop) => loop.header.includes(tag)) ?? null;
}

export function parseSymmetryOperator(operatorText) {
  const parts = String(operatorText || "")
    .replace(/\s+/gu, "")
    .toLowerCase()
    .split(",");
  if (parts.length !== 3) return null;
  const matrix = [];
  for (const expr of parts) {
    const row = [0, 0, 0, 0];
    for (const [, sign, body] of expr.matchAll(/([+-]?)([^+-]+)/gu)) {
      const s = sign === "-" ? -1 : 1;
      const axis = "xyz".indexOf(body.at(-1) ?? "");
      if (axis >= 0) {
        const coefText = body.length > 1 ? body.slice(0, -1).replace(/\*$/u, "") : "";
        const coef = coefText ? Number(coefText) : 1;
        if (!Number.isFinite(coef)) return null;
        row[axis] += s * coef;
      } else if (body.includes("/")) {
        const [num, den] = body.split("/").map(Number);
        if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
        row[3] += (s * num) / den;
      } else {
        const val = Number(body);
        if (!Number.isFinite(val)) return null;
        row[3] += s * val;
      }
    }
    matrix.push(row);
  }
  return matrix;
}

function wrapUnit(value) {
  const wrapped = value - Math.floor(value);
  return wrapped > 1 - MERGE_TOLERANCE ? 0 : wrapped;
}

function sameFractionalSite(a, b) {
  for (let k = 0; k < 3; k += 1) {
    let d = Math.abs(a[k] - b[k]);
    d = Math.min(d, 1 - d);
    if (d > MERGE_TOLERANCE) return false;
  }
  return true;
}

function quoteCifToken(value) {
  const str = String(value ?? "").trim() || "?";
  if (/\s|['"]/u.test(str)) return `'${str.replace(/'/gu, "")}'`;
  return str;
}

/**
 * Pack a symmetric small-molecule core CIF into P1.
 * Returns null when the file is macromolecular mmCIF, lacks symmetry operators,
 * already has <= 1 operator, or has no fractional atom sites.
 */
export function packSmallMoleculeCif(text) {
  const cif = parseCif(text);
  // Never touch macromolecular mmCIF files.
  if (findLoop(cif, "_atom_site.group_pdb") || findLoop(cif, "_atom_site.cartn_x")) {
    return null;
  }
  const opsLoop =
    findLoop(cif, "_symmetry_equiv_pos_as_xyz") ??
    findLoop(cif, "_space_group_symop_operation_xyz");
  const sites = findLoop(cif, "_atom_site_fract_x");
  if (!opsLoop || !sites || sites.rows.length === 0) return null;

  const opCol = opsLoop.header.findIndex(
    (h) => h === "_symmetry_equiv_pos_as_xyz" || h === "_space_group_symop_operation_xyz",
  );
  const operators = opsLoop.rows
    .map((row) => parseSymmetryOperator(row[opCol]))
    .filter(Boolean);
  if (operators.length <= 1) return null;

  const col = (name) => sites.header.indexOf(name);
  const cx = col("_atom_site_fract_x");
  const cy = col("_atom_site_fract_y");
  const cz = col("_atom_site_fract_z");
  if (cx < 0 || cy < 0 || cz < 0) return null;

  const cLabel = col("_atom_site_label");
  const cType = col("_atom_site_type_symbol");
  const cOcc = col("_atom_site_occupancy");

  const packed = [];
  for (const row of sites.rows) {
    const fx = parseCifNumber(row[cx]);
    const fy = parseCifNumber(row[cy]);
    const fz = parseCifNumber(row[cz]);
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) continue;
    const label = cLabel >= 0 ? row[cLabel] : row[cType] ?? "X";
    const type = cType >= 0 ? row[cType] : String(label).replace(/[^A-Za-z].*$/u, "") || "X";
    const occupancy = cOcc >= 0 && row[cOcc] !== undefined ? row[cOcc] : "1";
    const fract = [fx, fy, fz];
    const images = [];
    for (const op of operators) {
      const point = op.map((r) => wrapUnit(r[0] * fract[0] + r[1] * fract[1] + r[2] * fract[2] + r[3]));
      if (!images.some((existing) => sameFractionalSite(point, existing))) {
        images.push(point);
      }
    }
    for (const point of images) {
      packed.push({ label, type, fract: point, occupancy });
    }
  }

  if (packed.length === 0) return null;

  const spaceGroup =
    cif.tags.get("_symmetry_space_group_name_h-m") ??
    cif.tags.get("_space_group_name_h-m_alt") ??
    null;

  const header = [
    "data_burette_packed",
    `# Packed by Burette: ${operators.length} symmetry operators applied to ${sites.rows.length} sites,`,
    `# wrapped into [0, 1) and deduplicated: ${packed.length} atoms (P 1).`,
  ];
  for (const tag of [
    "_cell_length_a",
    "_cell_length_b",
    "_cell_length_c",
    "_cell_angle_alpha",
    "_cell_angle_beta",
    "_cell_angle_gamma",
  ]) {
    const val = cif.tags.get(tag);
    if (val !== undefined) header.push(`${tag} ${val}`);
  }
  if (spaceGroup) header.push(`# Source space group: ${spaceGroup}`);

  const lines = [
    ...header,
    "_symmetry_space_group_name_H-M 'P 1'",
    "loop_",
    "_symmetry_equiv_pos_as_xyz",
    "'x,y,z'",
    "loop_",
    "_atom_site_label",
    "_atom_site_type_symbol",
    "_atom_site_fract_x",
    "_atom_site_fract_y",
    "_atom_site_fract_z",
    "_atom_site_occupancy",
    ...packed.map(
      (a) =>
        `${quoteCifToken(a.label)} ${quoteCifToken(a.type)} ${a.fract.map((v) => v.toFixed(6)).join(" ")} ${quoteCifToken(a.occupancy)}`,
    ),
    "",
  ];

  return {
    text: lines.join("\n"),
    operators: operators.length,
    sites: sites.rows.length,
    atoms: packed.length,
    spaceGroup,
  };
}

