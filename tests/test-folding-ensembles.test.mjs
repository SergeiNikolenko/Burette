import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerBrowserDevFoldingResultRoute } from "../apps/desktop/vite/browser-dev/folding-results";
import { parseAlphaFoldQuery } from "../apps/desktop/src/lib/structure-fetch";

async function loadBundle(path, files) {
  const root = mkdtempSync(join(tmpdir(), "burette-ensemble-"));
  try {
    for (const [name, value] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), JSON.stringify(value));
    }
    const routes = new Map();
    registerBrowserDevFoldingResultRoute(
      { middlewares: { use: (url, route) => routes.set(url, route) } },
      { isDevFileReadAllowed: target => target.startsWith(root) },
    );
    let bundle;
    await routes.get("/__burette/folding-result")(
      { method: "GET", url: "?path=" + encodeURIComponent(join(root, path)) },
      { setHeader() {}, end(text) { bundle = JSON.parse(text); } },
    );
    return bundle;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("AlphaFold accepts UniProt accessions and explicit fragments, never arbitrary paths", () => {
  expect(parseAlphaFoldQuery("af p69905")).toEqual({ accession: "P69905", fragment: 1 });
  expect(parseAlphaFoldQuery("AF-A0A024RBG1-F12")).toEqual({ accession: "A0A024RBG1", fragment: 12 });
  for (const text of ["af ../P69905", "AF-P69905-F0", "1HTB", "af AAAAAA"]) expect(parseAlphaFoldQuery(text)).toBeNull();
});

test("AlphaFold DB pairs the same version of pLDDT and PAE only", async () => {
  const model = "AF-P69905-F1-model_v6.cif";
  const bundle = await loadBundle(model, {
    [model]: "",
    "AF-P69905-F1-confidence_v5.json": { confidenceScore: [3, 5] },
    "AF-P69905-F1-confidence_v6.json": { confidenceScore: [91, 87] },
    "AF-P69905-F1-predicted_aligned_error_v6.json": [{ predicted_aligned_error: [[0, 4], [3, 0]] }],
  });
  expect(bundle.models[0]).toMatchObject({
    backend: "AlphaFold DB",
    plddtProfile: { values: [91, 87] },
    matrixPreview: { values: [[0, 4], [3, 0]] },
  });
});

test("OpenFold 3 keeps each seed and sample separate and selects the opened structure", async () => {
  const files = {};
  for (const [seed, sample, score] of [[1,1,85],[2,1,92],[2,10,73]]) {
    const stem = "test_seed_" + seed + "_sample_" + sample;
    files[stem + "_model.cif"] = "";
    files[stem + "_confidences_aggregated.json"] = { sample_ranking_score: score / 100 };
    files[stem + "_confidences.json"] = { plddt: [score, score] };
  }
  const bundle = await loadBundle("test_seed_2_sample_1_model.cif", files);
  expect(bundle.models).toHaveLength(3);
  expect(bundle.models[0]).toMatchObject({
    backend: "OpenFold 3", seed: 2, modelIndex: 1,
    plddtProfile: { values: [92, 92] },
  });
  expect(bundle.models[0].metrics).toContainEqual(expect.objectContaining({ key: "sample_ranking_score", value: 0.92 }));
});

test("CofoldKit v2 honors report membership, active seed and unknown engines", async () => {
  const samples = [
    { cif: "boltz/run.cif", seed: 1, engine: "boltz", rank: 1 },
    { cif: "future/run.cif", seed: 0, engine: "future", score: 0.79 },
    { cif: "../untrusted.cif", engine: "missing" },
  ];
  const bundle = await loadBundle("future/run.cif", {
    "report.json": { schema: "cofolding-report-v2", status: "partial", samples },
    "boltz/run.cif": "", "future/run.cif": "", "unrelated.cif": "",
  });
  expect(bundle.source).toBe("CofoldKit");
  expect(bundle.models.map(({ backend, seed }) => [backend, seed])).toEqual([["future", 0], ["boltz", 1]]);
  expect(bundle.models[0].metrics[0].value).toBe(0.79);
  expect(bundle.warnings[0]).toContain("Partial");
});

test("AlphaFold DB structures remain inspectable if both optional downloads fail", async () => {
  const model = "AF-P69905-F1-model_v6.cif";
  const bundle = await loadBundle(model, { [model]: "" });
  expect(bundle.models[0]).toMatchObject({ backend: "AlphaFold DB", plddtProfile: null, matrixPreview: null });
});

test("shared name prefix alone is not a matching sidecar", async () => {
  const bundle = await loadBundle("ab_model.cif", {
    "ab_model.cif": "", "abc_model.cif": "", "abc_scores.json": { plddt: [81, 90] },
  });
  expect(bundle.models).toHaveLength(0);
});

test("unrelated and backup model scores never attach to the target", async () => {
  const target = "target_model.cif";
  const files = { [target]: "", "unrelated_scores.json": { ptm: 0.5 } };
  expect((await loadBundle(target, files)).models).toHaveLength(0);
  const backup = "target_backup_model.cif";
  const together = { ...files, [backup]: "", "target_backup_scores.json": { ptm: 0.82 } };
  expect((await loadBundle(target, together)).models).toHaveLength(0);
  expect((await loadBundle(backup, together)).models[0].metrics[0].value).toBe(0.82);
});

test("AlphaFold DB confidence is already in percent and rejects out-of-range values", async () => {
  const model = "AF-P69905-F1-model_v6.cif";
  for (const confidenceScore of [[0.4, 1], [100.1], [-0.1]]) {
    const bundle = await loadBundle(model, {
      [model]: "", "AF-P69905-F1-confidence_v6.json": { confidenceScore },
      "AF-P69905-F1-backup-confidence_v6.json": { confidenceScore: [75] },
    });
    expect(bundle.models[0].plddtProfile?.values ?? null).toEqual(confidenceScore.length === 2 ? confidenceScore : null);
  }
});
