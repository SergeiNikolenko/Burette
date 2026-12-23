#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);

async function json(relativePath) {
  return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
}

function extensionForPath(filePath) {
  return path.extname(filePath).slice(1).toLowerCase();
}

const registry = await json("config/preview-formats.json");
const manifest = await json("tests/fixtures/quicklook-compatibility/manifest.json");
const platformDir = path.join(root, "PreviewExtension", "Platform");
const platformFiles = (await readdir(platformDir)).filter((name) => name.endsWith(".swift")).sort();
const previewController = (
  await Promise.all(platformFiles.map((name) => readFile(path.join(platformDir, name), "utf8")))
).join("\n");

assert.equal(manifest.schemaVersion, 1);

for (const fixture of manifest.cases) {
  await readFile(path.join(root, fixture.path));

  const extension = extensionForPath(fixture.path);
  const format = registry.formats.find((candidate) => candidate.extensions?.includes(extension));
  assert.ok(format, `${fixture.path} must have a registered preview format`);
  assert.equal(format.id, fixture.formatId, `${fixture.path} must resolve to ${fixture.formatId}`);

  const acceptedContentTypes = new Set([
    format.contentType,
    ...(format.contentTypeAliases ?? []),
    ...(format.quickLookContentTypeAliases ?? []),
  ]);
  assert.ok(
    acceptedContentTypes.has(fixture.observedContentType),
    `${fixture.path} must accept observed content type ${fixture.observedContentType}`,
  );
  assert.ok(
    registry.quickLook.contentTypes.includes(fixture.observedContentType),
    `${fixture.observedContentType} must be routed to the Quick Look extension`,
  );
}

assert.match(previewController, /case "mol", "mdl":/);
assert.match(previewController, /"autoFocusStructure": true/);

// A file that exceeds the Quick Look size limit must say so. It used to fall into
// the raw-text fallback, which rendered the first megabyte of atom lines as if
// that were the preview - the reported symptom for a 1 GB SDF against a 25 MiB
// limit.
assert.match(
  previewController,
  /if Self\.deservesExplicitPreviewError\(error\)(?:\s*\|\|\s*Self\.shouldAllowSystemFallback\(for: error, fileExtension: Self\.structurePathExtension\(for: url\)\))?\s*\{\s*throw error\s*\}/u,
);
assert.match(
  previewController,
  /(?:private )?static func deservesExplicitPreviewError\(_ error: Error\) -> Bool \{[\s\S]*?case \.fileTooLarge, \.couldNotExtractBoundedMaestroPreview(?:, \.ubiquitousFileNotDownloaded)?:[\s\S]*?return true/u,
);

// A collection too large to read in full is previewed from a bounded prefix cut
// back to the last whole record, and the grid says so rather than presenting the
// sample as the entire file.
assert.match(previewController, /private static let collectionPreviewReadLimit = 8 \* 1024 \* 1024/u);
assert.match(previewController, /usesBoundedCollectionPreview = structureSize > sizeLimit/u);
assert.match(previewController, /truncatedToWholeRecords\(/u);
assert.match(previewController, /guard let end = sdfRecordBoundaryOffset\(in: data\) else \{ return Data\(\) \}/u);
assert.match(previewController, /isExactSDFRecordBoundaryLine/u);
assert.match(
  previewController,
  /if usesBoundedCollectionPreview && structureData\.isEmpty \{[\s\S]*?throw PreviewError\.fileTooLarge/u,
  "a prefix without a complete record must render the explicit large-file card",
);
assert.doesNotMatch(
  previewController,
  /data\.range\(of: terminatorData, options: \.backwards\)/u,
  "an embedded $$$$ property substring must not be accepted as an SDF record boundary",
);
assert.match(previewController, /boundedSample: usesBoundedCollectionPreview/u);

console.log("Quick Look compatibility fixture tests passed");
