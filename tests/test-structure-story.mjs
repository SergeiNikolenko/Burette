#!/usr/bin/env node
import assert from "node:assert/strict";

const { structureStoryFromViewerMessage } = await import("../apps/desktop/src/lib/structure-story.ts");

const story = structureStoryFromViewerMessage({
  documentId: " document-1 ",
  stepIndex: 1,
  stepCount: 8,
  fileName: " 02_oriented_plusY.pdb ",
  stage: " Orientation ",
  summary: " Largest shared Cα chain remains closely aligned. ",
  comparison: {
    rmsd: 0.004,
    chain: " A ",
    residueCount: 591,
  },
});

assert.deepEqual(story, {
  documentId: "document-1",
  stepIndex: 1,
  stepCount: 8,
  fileName: "02_oriented_plusY.pdb",
  stage: "Orientation",
  summary: "Largest shared Cα chain remains closely aligned.",
  comparison: {
    rmsd: 0.004,
    chain: "A",
    residueCount: 591,
  },
});

assert.equal(structureStoryFromViewerMessage({
  stepIndex: 0,
  stepCount: 1,
  fileName: "input.pdb",
  stage: "Starting complex",
  summary: "Reference state",
}), null);

assert.equal(structureStoryFromViewerMessage({
  documentId: "document-1",
  stepIndex: 8,
  stepCount: 8,
  fileName: "input.pdb",
  stage: "Starting complex",
  summary: "Reference state",
}), null);

const storyWithoutComparison = structureStoryFromViewerMessage({
  documentId: "document-1",
  stepIndex: 0,
  stepCount: 1,
  fileName: "input.pdb",
  stage: "Starting complex",
  summary: "x".repeat(10_000),
  comparison: { rmsd: -1, chain: "A", residueCount: 591 },
});

assert.equal(storyWithoutComparison?.summary.length, 8_000);
assert.equal(storyWithoutComparison?.comparison, null);

const mvsStory = structureStoryFromViewerMessage({
  type: "mvsStoryChanged",
  documentId: "document-mvs",
  fileName: "protein-tour.mvsx",
  stepIndex: 1,
  stepCount: 3,
  isPlaying: true,
  current: {
    key: "binding-site",
    title: "Binding site",
    description: "The ligand and nearby residues.",
    descriptionFormat: "markdown",
  },
});

assert.deepEqual(mvsStory, {
  documentId: "document-mvs",
  stepIndex: 1,
  stepCount: 3,
  fileName: "protein-tour.mvsx",
  stage: "Binding site",
  summary: "The ligand and nearby residues.",
  comparison: null,
  source: "mvs",
  key: "binding-site",
  isPlaying: true,
  descriptionFormat: "markdown",
});

console.log("structure story tests passed");

assert.deepEqual(structureStoryFromViewerMessage({
  type: "openStructureStory", documentId: "mvs", fileName: "story.mvsx",
  stepIndex: 0, stepCount: 2, current: { title: "Pocket", description: "Measured contacts" },
}), {
  documentId: "mvs", fileName: "story.mvsx", stepIndex: 0, stepCount: 2,
  stage: "Pocket", summary: "Measured contacts", comparison: null,
  source: "mvs", key: null, isPlaying: false, descriptionFormat: "markdown",
});

const figure = { path: "images/plot.png", src: "data:image/png;base64,AAAA" };
const illustrated = structureStoryFromViewerMessage({
  type: "mvsStoryChanged", documentId: "sample", fileName: "sample.mvsx",
  stepIndex: 0, stepCount: 2, current: { title: "Plot", description: "![Plot](images/plot.png)" },
  images: [figure, { ...figure, src: "https://example.org/plot.png" },
    { ...figure, src: "data:image/svg+xml;base64,AAAA" }, { ...figure, src: figure.src + "A".repeat(700000) }],
});
assert.deepEqual(illustrated.images, [figure]);
