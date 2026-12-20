import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pocketScript, pocketSelection, readPocketSource, readPocketResult } from "../apps/desktop/src/lib/workbench/pocket-job";

const pdb = readFileSync("tests/fixtures/pocket/control.pdb", "utf8");
const model = readPocketSource(pdb);
const selected = pocketSelection(model, "LIG B:101", 5);

test("whole residue follows a single heavy atom contact; nearby water stays fixed", () => {
  const shell = pocketSelection(model, "LIG B:101", 4);
  expect([model.ligands, shell.mobile, shell.neighbors]).toEqual([["LIG B:101"], [0,1,3,4], ["ALA A:1"]]);
  expect(pocketSelection(model, "LIG B:101", 0).mobile).toEqual([3,4]);
  expect(() => readPocketSource(pdb.replace("1.00 ", "0.50 "))).toThrow("occupancies");
  expect(() => readPocketSource(pdb + pdb)).toThrow("single PDB model");
});

test("only a matching job with finite non-increasing energy and fixed coordinates can become a copy", async () => {
  const data = JSON.parse(atob(await pocketScript(selected, "BURETTE_JOB_BASE64")));
  const report = { ...data, initial: 35, final: 15, rmsForce: 2, system: "f".repeat(64) };
  for (const i of [3,4]) report.positions[i][0] += 0.25;
  const value = await readPocketResult(selected, JSON.stringify(report));
  expect([value.drift, value.rmsd, value.pdb]).toEqual([0,0.25,pdb.replace("  2.000 ","  2.250 ").replace("  3.200 ","  3.450 ")]);
  const wrongScope = pocketSelection(model, "LIG B:101", 0);
  await expect(readPocketResult(wrongScope, JSON.stringify(report))).rejects.toThrow("does not match");
  const changed = pocketSelection(readPocketSource(pdb.replace("-8.000","-9.000")), "LIG B:101", 5);
  await expect(readPocketResult(changed, JSON.stringify(report))).rejects.toThrow("does not match");
  await expect(readPocketResult(selected, JSON.stringify({ ...report, final: 44 }))).rejects.toThrow("energy");
  report.positions[2][1] = 0.002;
  await expect(readPocketResult(selected, JSON.stringify(report))).rejects.toThrow("Frozen atoms");
});

test("OpenMM harmonic control: 0.5 Å ligand shift without frozen atom drift", async () => {
  const report = await readPocketResult(selected, readFileSync("tests/fixtures/pocket/result.json","utf8"));
  expect(report.system).toBe(new Bun.CryptoHasher("sha256").update(readFileSync("tests/fixtures/pocket/system.xml")).digest("hex"));
  expect(report.initial).toBeCloseTo(250);
  expect([report.final,report.rmsd,report.drift,report.rmsForce]).toEqual([0,0.5,0,0]);
});

test("protein side chains preserve the alpha carbon and exclude nonstandard residues", () => {
  const side = pocketSelection(model, "LIG B:101", 12, "side-chains");
  expect(side.mobile).toEqual([1,3,4]);
  const other = readPocketSource(pdb.replaceAll("ALA", "UNK"));
  expect(() => pocketSelection(other, "LIG B:101", 5, "side-chains")).toThrow("standard protein");
});
