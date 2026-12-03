#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { packSmallMoleculeCif, parseSymmetryOperator } from "../plugins/burette-agent/mcp/lib/crystal-pack.mjs";
import {
  applyGeometryEditToText,
  editGeometryFile,
  GeometryEditError,
  measureGeometry,
  perceiveBonds,
  readEditableStructure,
} from "../plugins/burette-agent/mcp/lib/geometry-edit.mjs";

// 1. Ethylene glycol (O0-C1-C2-O3 in anti ~180 deg) for distance, angle, dihedral, move_atom
const ETHYLENE_GLYCOL_XYZ = [
  "10",
  "ethylene glycol anti",
  "O  -1.390000  -0.620000   0.000000",
  "C  -0.750000   0.640000   0.000000",
  "C   0.750000   0.640000   0.000000",
  "O   1.390000  -0.620000   0.000000",
  "H  -2.340000  -0.480000   0.000000",
  "H  -1.080000   1.200000   0.890000",
  "H  -1.080000   1.200000  -0.890000",
  "H   1.080000   1.200000   0.890000",
  "H   1.080000   1.200000  -0.890000",
  "H   2.340000  -0.480000   0.000000",
  "",
].join("\n");

// 2. Benzene ring (6 carbons bonded in a 6-ring) for ring refusal
const BENZENE_XYZ = (() => {
  const r = 1.40;
  const lines = ["6", "benzene ring"];
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    lines.push(`C ${(r * Math.cos(a)).toFixed(6)} ${(r * Math.sin(a)).toFixed(6)} 0.000000`);
  }
  lines.push("");
  return lines.join("\n");
})();

// 3. Symmetric cubic crystal (Fm-3m-like subset with special positions at (0,0,0) and (1/2,1/2,1/2))
const SYMMETRIC_CIF = [
  "data_rocksalt_test",
  "_cell_length_a 5.640",
  "_cell_length_b 5.640",
  "_cell_length_c 5.640",
  "_cell_angle_alpha 90",
  "_cell_angle_beta 90",
  "_cell_angle_gamma 90",
  "_symmetry_space_group_name_H-M 'F m -3 m'",
  "loop_",
  "_symmetry_equiv_pos_as_xyz",
  "'x, y, z'",
  "'-x, -y, z'",
  "'-x, y, -z'",
  "'x, -y, -z'",
  "'x+1/2, y+1/2, z'",
  "'x+1/2, y, z+1/2'",
  "'x, y+1/2, z+1/2'",
  "'-x+1/2, -y+1/2, z'",
  "'-x+1/2, y+1/2, -z'",
  "'x+1/2, -y+1/2, -z'",
  "loop_",
  "_atom_site_label",
  "_atom_site_type_symbol",
  "_atom_site_fract_x",
  "_atom_site_fract_y",
  "_atom_site_fract_z",
  "_atom_site_occupancy",
  "Na1 Na 0.0000 0.0000 0.0000 1.0",
  "Cl1 Cl 0.5000 0.5000 0.5000 1.0",
  "",
].join("\n");

// Test symmetry operator parsing & CIF P1 packing
{
  const op = parseSymmetryOperator("-x+1/2, y-1/4, z");
  assert.deepEqual(op, [[-1, 0, 0, 0.5], [0, 1, 0, -0.25], [0, 0, 1, 0]]);

  const packed = packSmallMoleculeCif(SYMMETRIC_CIF);
  assert.ok(packed, "Expected symmetric CIF to pack into P1");
  assert.equal(packed.operators, 10);
  assert.equal(packed.sites, 2);
  // 4 FCC positions for Na1 + 4 FCC positions for Cl1 = 8 unique atoms (not 20 duplicates!)
  assert.equal(packed.atoms, 8);
  assert.match(packed.text, /_symmetry_space_group_name_H-M 'P 1'/);
  assert.match(packed.text, /Na1 Na/);
  assert.match(packed.text, /Cl1 Cl/);

  // Macromolecular mmCIF must pass through untouched
  const miniCif = await readFile(path.resolve("samples/mini.cif"), "utf8");
  assert.equal(packSmallMoleculeCif(miniCif), null);
}

// Test pure geometry edits: dihedral, bond length, angle, move_atom, ring refusal
{
  // Dihedral O0-C1-C2-O3 -> 60 deg
  const dih = applyGeometryEditToText(ETHYLENE_GLYCOL_XYZ, "xyz", {
    kind: "dihedral",
    atoms: [0, 1, 2, 3],
    value: 60,
  });
  assert.ok(Math.abs(dih.after - 60) < 0.01, `Expected dihedral 60, got ${dih.after}`);
  const reparsed = readEditableStructure(dih.text, "xyz");
  const checkDih = measureGeometry.dihedral(reparsed.atoms.map((a) => a.xyz), [0, 1, 2, 3]);
  assert.ok(Math.abs(checkDih - 60) < 0.01);

  // Bond length C1-C2 -> 1.65 A
  const dist = applyGeometryEditToText(ETHYLENE_GLYCOL_XYZ, "xyz", {
    kind: "distance",
    atoms: [1, 2],
    value: 1.65,
  });
  assert.ok(Math.abs(dist.after - 1.65) < 0.01);
  assert.equal(dist.movedAtoms.length, 5);

  // Valence angle O0-C1-C2 -> 120 deg
  const ang = applyGeometryEditToText(ETHYLENE_GLYCOL_XYZ, "xyz", {
    kind: "angle",
    atoms: [0, 1, 2],
    value: 120,
  });
  assert.ok(Math.abs(ang.after - 120) < 0.01);

  // Move atom by displacement
  const moved = applyGeometryEditToText(ETHYLENE_GLYCOL_XYZ, "xyz", {
    kind: "move_atom",
    atoms: [0],
    displacement: [0.5, -0.25, 0.1],
  });
  assert.deepEqual(moved.after, [-0.89, -0.87, 0.1]);
  assert.deepEqual(moved.movedAtoms, [0]);

  // Ring bond refusal
  assert.throws(
    () => applyGeometryEditToText(BENZENE_XYZ, "xyz", { kind: "distance", atoms: [0, 1], value: 1.6 }),
    (err) => err instanceof GeometryEditError && err.code === "ring_bond",
  );
  assert.throws(
    () => applyGeometryEditToText(BENZENE_XYZ, "xyz", { kind: "dihedral", atoms: [0, 1, 2, 3], value: 30 }),
    (err) => err instanceof GeometryEditError && err.code === "ring_bond",
  );

  // Multi-record V2000 SDF: editing frame 1 preserves record 0, bonds, properties, and $$$$ delimiters
  const multiSdf = [
    "rec0",
    "  test",
    "",
    "  2  1  0  0  0  0  0  0  0  0999 V2000",
    "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "    1.5000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "  1  2  1  0  0  0  0",
    "M  END",
    "> <ID>",
    "FIRST",
    "",
    "$$$$",
    "rec1",
    "  test",
    "",
    "  2  1  0  0  0  0  0  0  0  0999 V2000",
    "    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
    "    1.2000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
    "  1  2  2  0  0  0  0",
    "M  END",
    "> <ID>",
    "SECOND",
    "",
    "$$$$",
    "",
  ].join("\n");
  const sdfEdit = applyGeometryEditToText(multiSdf, "sdf", {
    kind: "distance",
    atoms: [0, 1],
    value: 1.45,
    frame: 1,
  });
  assert.ok(Math.abs(sdfEdit.after - 1.45) < 0.001);
  assert.match(sdfEdit.text, /FIRST/);
  assert.match(sdfEdit.text, /SECOND/);
  const rec0Check = readEditableStructure(sdfEdit.text, "sdf", 0);
  const rec1Check = readEditableStructure(sdfEdit.text, "sdf", 1);
  assert.ok(Math.abs(measureGeometry.distance(rec0Check.atoms.map((a) => a.xyz), [0, 1]) - 1.5) < 0.001);
  assert.ok(Math.abs(measureGeometry.distance(rec1Check.atoms.map((a) => a.xyz), [0, 1]) - 1.45) < 0.001);
  assert.throws(
    () => readEditableStructure(multiSdf, "sdf", 2),
    (err) => err instanceof GeometryEditError && err.code === "frame_out_of_range",
  );

  // Spatial-hash perceiveBonds scalability & exactness on 1,200 atoms (600 separated H2 dimers)
  const dimerAtoms = [];
  for (let i = 0; i < 600; i += 1) {
    const gx = (i % 10) * 10;
    const gy = (Math.floor(i / 10) % 10) * 10;
    const gz = Math.floor(i / 100) * 10;
    dimerAtoms.push({ element: "H", xyz: [gx, gy, gz] });
    dimerAtoms.push({ element: "H", xyz: [gx + 0.74, gy, gz] });
  }
  const t0 = performance.now();
  const adj = perceiveBonds(dimerAtoms);
  const elapsedMs = performance.now() - t0;
  assert.equal(adj.length, 1200);
  for (let i = 0; i < 600; i += 1) {
    assert.deepEqual([...adj[2 * i]], [2 * i + 1]);
    assert.deepEqual([...adj[2 * i + 1]], [2 * i]);
  }
  assert.ok(elapsedMs < 500, `Expected spatial-hash perceiveBonds to stay fast, took ${elapsedMs.toFixed(1)} ms`);
}

// Test non-destructive file writing (edit1, edit2) + PDB CONECT preservation + MCP stdio tools
const tempDir = await mkdtemp(path.join(tmpdir(), "burette-geom-crystal-"));
try {
  const glycolPath = path.join(tempDir, "glycol.xyz");
  await writeFile(glycolPath, ETHYLENE_GLYCOL_XYZ, "utf8");
  const edit1 = await editGeometryFile(glycolPath, { kind: "dihedral", atoms: [0, 1, 2, 3], value: 60 });
  assert.equal(path.basename(edit1.editedPath), "glycol.edit1.xyz");
  const edit2 = await editGeometryFile(edit1.editedPath, { kind: "distance", atoms: [1, 2], value: 1.6 });
  assert.equal(path.basename(edit2.editedPath), "glycol.edit2.xyz");
  // Original file untouched
  assert.equal(await readFile(glycolPath, "utf8"), ETHYLENE_GLYCOL_XYZ);

  // PDB record preservation
  const pdbPath = path.join(tempDir, "mini.pdb");
  const pdbText = [
    "REMARK   1 KEEP THIS HEADER",
    "ATOM      1  C1  MOL A   1       0.000   0.000   0.000  1.00  0.00           C",
    "ATOM      2  C2  MOL A   1       1.500   0.000   0.000  1.00  0.00           C",
    "CONECT    1    2",
    "END",
    "",
  ].join("\n");
  await writeFile(pdbPath, pdbText, "utf8");
  const pdbEdit = await editGeometryFile(pdbPath, { kind: "distance", atoms: [0, 1], value: 1.75 });
  const editedPdbText = await readFile(pdbEdit.editedPath, "utf8");
  assert.match(editedPdbText, /REMARK   1 KEEP THIS HEADER/);
  assert.match(editedPdbText, /CONECT    1    2/);
  assert.ok(Math.abs(pdbEdit.after - 1.75) < 0.01);

  // CIF file for MCP stdio test
  const cifPath = path.join(tempDir, "rocksalt.cif");
  await writeFile(cifPath, SYMMETRIC_CIF, "utf8");

  // Test MCP stdio server with the new tools
  const child = spawn(process.execPath, ["plugins/burette-agent/mcp/server.mjs", "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  let buf = "";
  let nextId = 1;
  const pending = new Map();
  child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
  child.stdout.on("data", (c) => {
    buf += c.toString("utf8");
    while (buf.includes("\n")) {
      const i = buf.indexOf("\n");
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    }
  });
  const req = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout ${method}: ${stderr}`)); }, 8000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  try {
    await req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

    const list = await req("tools/list");
    const names = list.tools.map((t) => t.name);
    assert.ok(names.includes("burette.set_geometry"));
    assert.ok(names.includes("burette.move_atom"));
    assert.ok(names.includes("burette.pack_crystal_cif"));

    const geomRes = await req("tools/call", {
      name: "burette.set_geometry",
      arguments: { file: glycolPath, atoms: [0, 1, 2, 3], value: 65 },
    });
    assert.equal(geomRes.isError, undefined);
    assert.equal(geomRes.structuredContent.ok, true);
    assert.ok(Math.abs(geomRes.structuredContent.edit.after - 65) < 0.01);

    const moveRes = await req("tools/call", {
      name: "burette.move_atom",
      arguments: { file: glycolPath, atom: 0, displacement: [0, 0, 0.25] },
    });
    assert.equal(moveRes.isError, undefined);
    assert.equal(moveRes.structuredContent.ok, true);

    const cifRes = await req("tools/call", {
      name: "burette.pack_crystal_cif",
      arguments: { file: cifPath, writeFile: true },
    });
    assert.equal(cifRes.isError, undefined);
    assert.equal(cifRes.structuredContent.ok, true);
    assert.equal(cifRes.structuredContent.packed, true);
    assert.equal(cifRes.structuredContent.atoms, 8);
    assert.equal(path.basename(cifRes.structuredContent.outputPath), "rocksalt.p1.cif");
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  console.log("geometry-edit and crystal-pack tests passed");
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

