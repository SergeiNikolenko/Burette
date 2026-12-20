import { expect, test } from "bun:test";
import {
  alignmentGrid,
  alignmentCsv,
  restoredTarget,
  letter,
  localDistance,
  mapMetrics,
  readMetrics,
  type Chain,
} from "../apps/desktop/src/lib/workbench/residue-data";

const chain: Chain = {
  name: "sample",
  chain: "A",
  labelChain: "X",
  copy: "1",
  model: 1,
  rank: 0,
  residues: ["ALA", "SER", "THR"].map((name, site) => ({
    name,
    site,
    auth: site ? 11 : 10,
    label: site + 1,
    ins: site === 2 ? "A" : "",
    color: 0,
    point: [site * 3, site * 4, 0],
  })),
};

test("aligns gaps and insertions across a shared reference without shifting Cα pairs", () => {
  const rows = alignmentGrid([
    chain,
    {
      ...chain,
      rank: 1,
      trace: [
        [-1, 0],
        [0, 1],
        [1, -1],
        [2, 2],
      ],
    },
    {
      ...chain,
      rank: 2,
      trace: [
        [0, 0],
        [1, 1],
        [2, -1],
        [-1, 2],
      ],
    },
  ]);
  expect(rows.map(({ cells }) => cells.map((s) => (s ? letter(s.name) : "-")).join(""))).toEqual([
    "-AST-",
    "AS-T-",
    "-AS-T",
  ]);
  expect(localDistance(rows[1].cells[1]!, rows[0].cells[1])).toBe(5);
  expect(localDistance(rows[1].cells[0]!, rows[0].cells[0])).toBeUndefined();
});

test("uses chain, author number and insertion code, not row order", () => {
  const table = readMetrics(
    "chain,position,wt,value\nA,11A,THR,4\nB,10,A,99\nA,11,S,0\nA,10,A,NA\nA,10,G,-2",
  );
  const { skipped, mismatch, scores } = mapMetrics(
    table,
    chain,
    table.metrics[0],
    false,
    0,
    "Mean",
  );
  expect({ skipped, mismatch, scores }).toEqual({
    skipped: 2,
    mismatch: 1,
    scores: new Map([
      [2, 4],
      [1, 0],
    ]),
  });
});

test("label IDs match independently of author insertion codes and support explicit offsets", () => {
  const table = readMetrics("label_asym_id\tlabel_seq_id\twt\tscore\nX\t2\tT\t-7");
  expect(mapMetrics(table, chain, 3, table.label, 0, "Mean").mismatch).toBe(1);
  expect(mapMetrics(table, chain, 3, table.label, 1, "Mean").scores).toEqual(new Map([[2, -7]]));
});

test("MaveDB protein substitutions exclude synonymous, complex, stops and incompatible residues", () => {
  const table = readMetrics(
    "hgvs_pro,score\np.Ala10Val,-1\np.Ala10Tyr,3\np.Ala10Gly,2\np.Ala10Ala,3\np.Ala10Ter,0\np.[Ala10Val;Ser11Trp],0\np.Gly11Val,0",
  );
  const { scores, skipped, mismatch } = mapMetrics(table, chain, 1, false, 0, "Median");
  expect({ scores, skipped, mismatch }).toEqual({
    scores: new Map([[0, 2]]),
    skipped: 3,
    mismatch: 1,
  });
});

test("a variant with conflicting explicit fields never colors a site", () => {
  const table = readMetrics("position,wt,hgvs_pro,score\n11,A,p.Ala10Gly,1\n10,C,p.Ala10Val,2");
  const { scores, mismatch } = mapMetrics(table, chain, 3, false, 0, "Mean");
  expect({ scores, mismatch }).toEqual({ scores: new Map(), mismatch: 2 });
});

test("column CSV distinguishes gaps from insertion codes", () => {
  const grid = alignmentGrid([
    chain,
    {
      ...chain,
      rank: 1,
      trace: [
        [0, 0],
        [1, -1],
        [2, 2],
      ],
    },
  ]);
  const csv = alignmentCsv(grid, true).split("\n");
  expect(csv[4]).toEndWith(',,,,"-",1,');
  expect(csv[5]).toContain('11,"A",3,"THR","T",0,"0.0000"');
});

test("refresh preserves chain identity and rejects ambiguous copies", () => {
  const other = { ...chain, copy: "2" };
  expect(restoredTarget(other, [chain, other])).toBe(1);
  expect(restoredTarget(other, [other, chain])).toBe(0);
  expect(restoredTarget(other, [chain, other, other])).toBe(-1);
  expect(restoredTarget(other, [chain])).toBe(-1);
});

test("rejects a ragged wide record without normalizing earlier rows", () => {
  expect(() => readMetrics("position,score\n" + "1,0\n".repeat(5000) + ",".repeat(20000))).toThrow(
    "64 columns",
  );
  expect(() => readMetrics("position,score\n1,0,9")).toThrow("Inconsistent");
});
