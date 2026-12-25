#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  HOSTED_MCP_WIDGET_MESSAGE_SOURCE,
  isHostedMcpWidgetLocation,
  isHostedMcpToolResultMessage,
  parseHostedMcpStructureMessage,
  parseHostedMcpStructureResult,
  selectHostedMcpInitialStructure,
} from "../apps/desktop/src/lib/hosted-mcp-widget.ts";
import { createSelectionContext } from "../apps/burette-public-plugin/lib/hosted-context.ts";
import {
  deleteBrowserDevVirtualTextDocument,
  openBrowserDevDockingDocumentFromPayloads,
  openBrowserDevMolstarContextDocument,
  openBrowserDevTextDocument,
  readBrowserDevVirtualTextDocument,
} from "../apps/desktop/src/lib/browser-dev-documents.ts";
import { defaultPreferences } from "../apps/desktop/src/stores/settings-store.ts";

assert.equal(isHostedMcpWidgetLocation({ search: "?mcpWidget=1" }), true);
assert.equal(isHostedMcpWidgetLocation({ search: "?mcpWidget=0" }), false);

const structure = parseHostedMcpStructureMessage({
  source: HOSTED_MCP_WIDGET_MESSAGE_SOURCE,
  type: "tool-result",
  result: {
    structuredContent: { fileName: "example.cif" },
    _meta: {
      structure: {
        data: "data_example\n#\n",
        format: "cif",
      },
    },
  },
});
assert.equal(structure?.label, "example.cif");
assert.equal(structure?.format, "mmcif");
assert.equal(structure?.data, "data_example\n#\n");

const standardMessageStructure = parseHostedMcpStructureMessage({
  jsonrpc: "2.0",
  method: "ui/notifications/tool-result",
  params: {
    structuredContent: { fileName: "nested.sdf" },
    _meta: {
      mcp_tool_result: {
        result: {
          _meta: {
            structure: { data: "molecule\n$$$$\n", format: "sd" },
          },
        },
      },
    },
  },
});
assert.equal(standardMessageStructure?.label, "nested.sdf");
assert.equal(standardMessageStructure?.format, "sdf");
assert.equal(isHostedMcpToolResultMessage({
  jsonrpc: "2.0",
  method: "ui/notifications/tool-result",
  params: { isError: true },
}), true);
assert.equal(isHostedMcpToolResultMessage({
  jsonrpc: "2.0",
  method: "ui/notifications/tool-input",
}), false);

const contextDocument = await openBrowserDevMolstarContextDocument({
  label: "inline.pdb",
  entries: [{
    role: "structure",
    label: "inline.pdb",
    format: "pdb",
    data: "ATOM      1  C   MOL A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
  }],
}, defaultPreferences);
assert.equal(
  readBrowserDevVirtualTextDocument(contextDocument.path),
  "ATOM      1  C   MOL A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
);
deleteBrowserDevVirtualTextDocument(contextDocument.path);
assert.equal(readBrowserDevVirtualTextDocument(contextDocument.path), null);

const hostedContextDocument = await openBrowserDevMolstarContextDocument({
  label: "hosted-inline.pdb",
  context: { hostedMcpWidget: true },
  entries: [{
    role: "structure",
    label: "hosted-inline.pdb",
    format: "pdb",
    data: "ATOM      1  C   MOL A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
  }],
}, defaultPreferences);
assert.match(hostedContextDocument.runtimePath, /"canvasBackground":"auto"/);
assert.doesNotMatch(hostedContextDocument.runtimePath, /"canvasBackground":"black"/);
deleteBrowserDevVirtualTextDocument(hostedContextDocument.path);

const replacementDocument = await openBrowserDevMolstarContextDocument({
  label: "inline.pdb",
  entries: [{
    role: "structure",
    label: "inline.pdb",
    format: "pdb",
    data: "ATOM      1  N   MOL A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n",
  }],
}, defaultPreferences);
assert.notEqual(replacementDocument.path, contextDocument.path);
deleteBrowserDevVirtualTextDocument(replacementDocument.path);

const hostileLabel = "</script><script>globalThis.__burette_xss_probe=1</script>.pdb";
const hostileDocument = await openBrowserDevMolstarContextDocument({
  label: hostileLabel,
  entries: [{
    role: "structure",
    label: hostileLabel,
    format: "pdb",
    data: "ATOM      1  C   MOL A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
  }],
}, defaultPreferences);
assert.equal(hostileDocument.runtimePath.includes(hostileLabel), false);
assert.equal(hostileDocument.runtimePath.includes("\\u003c/script>"), true);
deleteBrowserDevVirtualTextDocument(hostileDocument.path);

assert.equal(parseHostedMcpStructureMessage({
  source: HOSTED_MCP_WIDGET_MESSAGE_SOURCE,
  type: "tool-result",
  result: {
    _meta: { structure: { data: "unsafe", format: "html" } },
  },
}), null);

assert.equal(parseHostedMcpStructureResult({
  _meta: {
    structure: {
      data: "C".repeat(3 * 1024 * 1024 + 1),
      format: "pdb",
    },
  },
}), null);

assert.equal(parseHostedMcpStructureMessage({
  source: "untrusted",
  type: "tool-result",
  result: {
    _meta: { structure: { data: "ATOM", format: "pdb" } },
  },
}), null);

const initialStructure = selectHostedMcpInitialStructure([
  {
    structuredContent: { fileName: "older.pdb" },
    _meta: { structure: { data: "OLDER", format: "pdb" } },
  },
  {
    structuredContent: { fileName: "latest.pdb" },
    _meta: { structure: { data: "LATEST", format: "pdb" } },
  },
], {
  structuredContent: { fileName: "snapshot.pdb" },
  _meta: { structure: { data: "SNAPSHOT", format: "pdb" } },
});
assert.equal(initialStructure?.label, "latest.pdb");
assert.equal(initialStructure?.data, "LATEST");

// Codex Desktop can put the full CallToolResult envelope (with _meta) inside
// window.openai.toolOutput while leaving toolResponseMetadata null.
const wrappedCodexResult = parseHostedMcpStructureResult({
  structuredContent: {
    content: [{ type: "text", text: "1STP" }],
    structuredContent: { fileName: "1STP.pdb" },
    _meta: {
      structure: { data: "ATOM      1  N   ASP A  13\nEND\n", format: "pdb", label: "1STP.pdb" },
      scene: { source: { kind: "pdb", pdbId: "1STP" }, actions: [{ type: "hide_components", kind: "water" }] },
    },
  },
  _meta: null,
});
assert.equal(wrappedCodexResult?.label, "1STP.pdb");
assert.equal(wrappedCodexResult?.format, "pdb");
assert.equal(wrappedCodexResult?.kind, "structure");
assert.deepEqual(wrappedCodexResult?.source, { kind: "pdb", pdbId: "1STP" });
assert.equal(wrappedCodexResult?.actions.length, 1);

const gridResult = parseHostedMcpStructureResult({
  structuredContent: { fileName: "tests_sample.tsv" },
  _meta: {
    structure: {
      data: "name\tsmiles\tccd\n4mw9_2EJ\tC#Cc1cccc(CNCCCNC(=O)Nc2ccsc2)c1\t2EJ\n",
      format: "tsv",
      label: "tests_sample.tsv",
      kind: "grid",
    },
    scene: { source: { kind: "inline", fileName: "tests_sample.tsv" }, actions: [] },
  },
});
assert.equal(gridResult?.label, "tests_sample.tsv");
assert.equal(gridResult?.format, "tsv");
assert.equal(gridResult?.kind, "grid");
assert.deepEqual(gridResult?.source, { kind: "inline", fileName: "tests_sample.tsv" });

const hostedGridDoc = await openBrowserDevTextDocument(
  "tests_sample.tsv",
  "tsv",
  gridResult.data,
  { ...defaultPreferences, rendererMode: "grid2d" },
);
assert.equal(hostedGridDoc.renderer, "grid2d");
assert.match(hostedGridDoc.runtimePath, /4mw9_2EJ/);
deleteBrowserDevVirtualTextDocument(hostedGridDoc.path);

const selectionContext = createSelectionContext({
  source: "lasso",
  label: "Lasso selection: 4 visible atoms across 2 residues",
  atoms: 4,
  atomIdentities: [
    { chain: "A", sequence: 12, compId: "CYS", atomName: "CA" },
  ],
  residues: [
    { chain: "A", sequence: 12, compId: "CYS" },
    { chain: "A", sequence: 13, compId: "ARG" },
  ],
}, "document-1");
assert.equal(selectionContext?.structuredContent.burette.activeSelection.atoms, 4);
assert.deepEqual(selectionContext?.structuredContent.burette.activeSelection.residues, [
  { chain: "A", sequence: 12, compId: "CYS" },
  { chain: "A", sequence: 13, compId: "ARG" },
]);
assert.match(selectionContext?.content[0].text ?? "", /active molecular selection/);
assert.deepEqual(selectionContext?.structuredContent.burette.activeSelection.atomIdentities, [
  { chain: "A", sequence: 12, compId: "CYS", atomName: "CA" },
]);
assert.equal(createSelectionContext(null, "document-1").structuredContent.burette.activeSelection, null);

const dockingStructure = parseHostedMcpStructureResult({
  structuredContent: { fileName: "8BOM docking" },
  _meta: {
    structure: {
      kind: "docking",
      format: "pdb",
      label: "8BOM docking",
      data: "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n",
      docking: {
        poseMode: "all",
        activePose: 0,
        ligands: [{
          label: "poses.sdf",
          format: "sdf",
          data: "pose1\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    1.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n",
        }],
      },
    },
  },
});
assert.equal(dockingStructure?.kind, "docking");
assert.equal(dockingStructure?.docking?.poseMode, "all");
const hostedDockingDoc = await openBrowserDevDockingDocumentFromPayloads(
  { label: dockingStructure.label, format: dockingStructure.format, data: dockingStructure.data },
  dockingStructure.docking.ligands,
  defaultPreferences,
  { label: dockingStructure.label, poseMode: dockingStructure.docking.poseMode, activePose: dockingStructure.docking.activePose, hostedMcpWidget: true },
);
assert.equal(hostedDockingDoc.extension, "docking");
assert.equal(hostedDockingDoc.dockingRequest?.poseMode, "all");
assert.match(hostedDockingDoc.runtimePath, /"poseMode":"all"/);
assert.equal((hostedDockingDoc.runtimePath.match(/<script(?![^>]*(?:src=|type="application\/json"))/g) || []).length, 0);
assert.equal(hostedDockingDoc.runtimePath.includes("<base "), false);
const hostedDockingConfig = JSON.parse(hostedDockingDoc.runtimePath.match(/id="burette-runtime-config" type="application\/json">([^<]*)<\/script>/)[1]);
const hostedDockingPayloads = JSON.parse(hostedDockingDoc.runtimePath.match(/id="burette-docking-payloads" type="application\/json">([^<]*)<\/script>/)[1]);
assert.equal(hostedDockingConfig.hostedMcpWidgetBootstrap, true);
assert.equal(hostedDockingConfig.sdfGridPath, null);
assert.equal(hostedDockingPayloads.ligands.length, 1);
assert.ok(hostedDockingDoc.runtimePath.indexOf('id="burette-docking-payloads"') < hostedDockingDoc.runtimePath.indexOf("viewer-bootstrap.js"));
const dockingBootWindow = { parent: { postMessage() {} } };
const dockingBootElements = {
  "burette-runtime-config": hostedDockingConfig,
  "burette-runtime-data": "Cg==",
  "burette-docking-payloads": hostedDockingPayloads,
};
runInNewContext(readFileSync("PreviewExtension/Web/viewer-bootstrap.js", "utf8"), {
  window: dockingBootWindow,
  document: { getElementById: (id) => dockingBootElements[id] ? { textContent: JSON.stringify(dockingBootElements[id]) } : null },
});
assert.deepEqual(JSON.parse(JSON.stringify(dockingBootWindow.BuretteDockingPayloads)), hostedDockingPayloads);

const hostedMultiContextDoc = await openBrowserDevMolstarContextDocument({
  label: "8BOM context overlay",
  context: { hostedMcpWidget: true },
  entries: [
    { role: "receptor", label: "8BOM.pdb", format: "pdb", data: dockingStructure.data },
    { role: "ligand", label: "poses.sdf", format: "sdf", data: dockingStructure.docking.ligands[0].data },
  ],
}, defaultPreferences);
assert.equal((hostedMultiContextDoc.runtimePath.match(/<script(?![^>]*(?:src=|type="application\/json"))/g) || []).length, 0);
assert.equal(hostedMultiContextDoc.runtimePath.includes("<base "), false);
assert.match(hostedMultiContextDoc.runtimePath, /id="burette-docking-payloads" type="application\/json"/);

console.log("Hosted MCP widget contract tests passed");
await import('./test-hosted-scene-actions.mjs');
