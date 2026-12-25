import { existsSync } from 'node:fs';
import { mkdir, open as openFile, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { validateOfficialMvs } from './mvs-schema-validator.mjs';

const MAX_STEPS = 256;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_ASSET_BYTES = 32 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 128 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 1024;
const MAX_ARCHIVE_PATH_BYTES = 4096;
const MAX_COMPRESSION_RATIO = 1000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function buildMvsStory(spec, { now = new Date() } = {}) {
  if (isObject(spec) && spec.kind === 'multiple') return normalizeStory(spec, { now });
  const title = boundedRequiredString(spec?.title, 'Story title', 512);
  const description = boundedOptionalString(spec?.description, 16_384);
  const snapshots = Array.isArray(spec?.snapshots) ? spec.snapshots : Array.isArray(spec?.steps) ? spec.steps : [];
  if (snapshots.length === 0) throw storyError('STORY_EMPTY', 'MolViewSpec Story requires at least one snapshot.');
  return normalizeStory({
    kind: 'multiple',
    metadata: {
      title,
      ...(description ? { description } : {}),
      ...(spec?.description_format === 'plaintext' ? { description_format: 'plaintext' } : {}),
      timestamp: now.toISOString(),
      version: '1.0',
    },
    snapshots: snapshots.map((snapshot, index) => ({
      root: snapshot?.root ?? snapshot?.scene?.root ?? snapshot?.scene,
      metadata: {
        key: snapshot?.metadata?.key ?? snapshot?.key ?? `step-${index + 1}`,
        title: snapshot?.metadata?.title ?? snapshot?.title ?? `Step ${index + 1}`,
        description: snapshot?.metadata?.description ?? snapshot?.description ?? '',
        description_format: snapshot?.metadata?.description_format ?? snapshot?.description_format ?? 'markdown',
        linger_duration_ms: snapshot?.metadata?.linger_duration_ms ?? snapshot?.linger_duration_ms ?? snapshot?.lingerDurationMs ?? 8000,
        transition_duration_ms: snapshot?.metadata?.transition_duration_ms ?? snapshot?.transition_duration_ms ?? snapshot?.transitionDurationMs ?? 1000,
      },
      ...(snapshot?.animation ? { animation: snapshot.animation } : {}),
    })),
  }, { now });
}

export function validateMvsStory(input, { resourceNames = null, requireBundledResources = false, disallowRelativeResources = false, assetEntries = null } = {}) {
  const issues = [];
  const warnings = [];
  let story;
  try {
    story = normalizeStory(input);
  } catch (error) {
    return { ok: false, issues: [storyIssue(error?.code || 'INVALID_STORY', error?.message || String(error))], warnings, summary: null, story: null };
  }
  const documentValidation = validateMvsDocument(story, { resourceNames, requireBundledResources, disallowRelativeResources });
  issues.push(...documentValidation.issues);
  warnings.push(...documentValidation.warnings);
  if (!issues.length) warnings.push(...storyPresentationWarnings(story.snapshots, assetEntries));
  const resources = documentValidation.resources;
  return {
    ok: issues.length === 0,
    issues,
    warnings,
    summary: storySummary(story, resources),
    story,
  };
}

export function validateMvsDocument(input, { resourceNames = null, requireBundledResources = false, disallowRelativeResources = false } = {}) {
  const issues = validateOfficialMvs(input).map(message => storyIssue('MVS_SCHEMA_INVALID', message));
  const warnings = [];
  const resources = collectMvsResources(input);
  const available = resourceNames ? new Set(resourceNames.map(normalizeArchivePath)) : null;
  for (const resource of resources) {
    if (resource.length > 4096) {
      issues.push(storyIssue('RESOURCE_URL_TOO_LONG', 'Story resource URL exceeds 4096 characters.'));
      continue;
    }
    if (isAllowedExternalResource(resource)) continue;
    if (hasResourceScheme(resource) || resource.startsWith('/')) {
      issues.push(storyIssue('UNSAFE_RESOURCE_URL', `Story resource URL is not allowed: ${boundedResourceLabel(resource)}`));
      continue;
    }
    if (unsafeArchivePath(resource)) {
      issues.push(storyIssue('UNSAFE_RESOURCE_PATH', `Story resource path is unsafe: ${boundedResourceLabel(resource)}`, { resource: boundedResourceLabel(resource) }));
    } else if (disallowRelativeResources) {
      issues.push(storyIssue('RELATIVE_RESOURCE_REQUIRES_MVSX', `Relative Story resources require MVSX packaging: ${resource}`, { resource }));
    } else if (available && !available.has(normalizeArchivePath(resource))) {
      const issue = storyIssue('MISSING_RESOURCE', `Story resource is not present in the bundle: ${resource}`, { resource });
      if (requireBundledResources) issues.push(issue);
      else warnings.push(issue);
    }
  }
  return { ok: issues.length === 0, issues, warnings, resources, story: input };
}

export async function readMvsStoryFile(filePath) {
  const path = resolve(filePath);
  const extension = extname(path).toLowerCase();
  const bytes = await readBoundedFile(path, MAX_BUNDLE_BYTES);
  if (extension === '.mvsj') {
    if (bytes.length > MAX_JSON_BYTES) throw storyError('STORY_TOO_LARGE', `MVSJ exceeds ${MAX_JSON_BYTES} bytes.`);
    return { path, format: 'mvsj', resourceNames: [], story: JSON.parse(textDecoder.decode(bytes)) };
  }
  if (extension !== '.mvsx') throw storyError('UNSUPPORTED_FORMAT', 'Story file must use .mvsj or .mvsx.');
  const entries = unzipEntries(bytes);
  const index = entries.get('index.mvsj');
  if (!index) throw storyError('MISSING_INDEX', 'MVSX archive does not contain index.mvsj.');
  if (index.length > MAX_JSON_BYTES) throw storyError('STORY_TOO_LARGE', `MVSX index.mvsj exceeds ${MAX_JSON_BYTES} bytes.`);
  return {
    path,
    format: 'mvsx',
    resourceNames: [...entries.keys()].filter(name => name !== 'index.mvsj'),
    story: JSON.parse(textDecoder.decode(index)),
  };
}

export async function validateMvsStoryFile(filePath) {
  try {
    const resolvedPath = resolve(filePath);
    const extension = extname(resolvedPath).toLowerCase();
    const loaded = await readMvsStoryFile(resolvedPath);
    let assetEntries = null;
    if (extension === '.mvsx') {
      const entries = unzipEntries(await readBoundedFile(resolvedPath, MAX_BUNDLE_BYTES));
      entries.delete('index.mvsj');
      assetEntries = entries;
    }
    const validation = validateMvsStory(loaded.story, {
      resourceNames: loaded.resourceNames,
      requireBundledResources: loaded.format === 'mvsx',
      disallowRelativeResources: loaded.format === 'mvsj',
      assetEntries,
    });
    return { ...validation, path: loaded.path, format: loaded.format, resourceNames: loaded.resourceNames };
  } catch (error) {
    return {
      ok: false,
      path: resolve(filePath),
      format: extname(filePath).toLowerCase().slice(1) || null,
      resourceNames: [],
      story: null,
      summary: null,
      warnings: [],
      issues: [storyIssue(error?.code || 'INVALID_STORY_FILE', error?.message || String(error))],
    };
  }
}

export async function validateMvsDocumentFile(filePath) {
  try {
    const loaded = await readMvsStoryFile(filePath);
    const validation = validateMvsDocument(loaded.story, {
      resourceNames: loaded.resourceNames,
      requireBundledResources: loaded.format === 'mvsx',
      disallowRelativeResources: loaded.format === 'mvsj',
    });
    return {
      ...validation,
      summary: loaded.story?.kind === 'multiple'
        ? storySummary(loaded.story, validation.resources)
        : { kind: loaded.story?.kind || null, resourceCount: validation.resources.length, resources: validation.resources.slice(0, 50).map(resource => boundedResourceLabel(resource, 512)), resourcesTruncated: validation.resources.length > 50 },
      path: loaded.path,
      format: loaded.format,
      resourceNames: loaded.resourceNames,
    };
  } catch (error) {
    return {
      ok: false,
      path: resolve(filePath),
      format: extname(filePath).toLowerCase().slice(1) || null,
      resourceNames: [],
      story: null,
      summary: null,
      warnings: [],
      issues: [storyIssue(error?.code || 'INVALID_MVS_FILE', error?.message || String(error))],
      resources: [],
    };
  }
}

export async function writeMvsStoryFile({ story: input, outputPath, assets = {}, overwrite = false }) {
  const story = buildMvsStory(input);
  const path = resolve(outputPath);
  const extension = extname(path).toLowerCase();
  if (!['.mvsj', '.mvsx'].includes(extension)) throw storyError('UNSUPPORTED_FORMAT', 'Story output must use .mvsj or .mvsx.');
  if (!overwrite && existsSync(path)) throw storyError('OUTPUT_EXISTS', `Refusing to overwrite existing Story file: ${path}`);
  const assetEntries = new Map();
  const canonicalAssetPaths = new Set();
  let assetBytes = 0;
  const assetMappings = Object.entries(assets || {});
  if (extension === '.mvsj' && assetMappings.length > 0) throw storyError('ASSETS_REQUIRE_MVSX', 'Story assets can only be packaged in an .mvsx output.');
  if (assetMappings.length >= MAX_ARCHIVE_ENTRIES) throw storyError('TOO_MANY_ENTRIES', `MVSX supports at most ${MAX_ARCHIVE_ENTRIES - 1} asset entries plus index.mvsj.`);
  for (const [archivePath, sourcePath] of assetMappings) {
    assertSafeArchivePath(archivePath);
    if (normalizeArchivePath(archivePath) === 'index.mvsj') throw storyError('UNSAFE_RESOURCE_PATH', 'MVSX assets cannot replace index.mvsj.');
    const canonicalPath = normalizeArchivePath(archivePath);
    if (canonicalAssetPaths.has(canonicalPath)) throw storyError('DUPLICATE_ENTRY', `Duplicate MVSX asset path: ${archivePath}`);
    canonicalAssetPaths.add(canonicalPath);
    const bytes = await readBoundedFile(resolve(sourcePath), MAX_ASSET_BYTES);
    assetBytes += bytes.length;
    if (assetBytes > MAX_BUNDLE_BYTES) throw storyError('BUNDLE_TOO_LARGE', `MVSX assets exceed ${MAX_BUNDLE_BYTES} bytes.`);
    assetEntries.set(canonicalPath, bytes);
  }
  validateBundledJsonResources(story, assetEntries);
  const validation = validateMvsStory(story, {
    resourceNames: [...assetEntries.keys()],
    requireBundledResources: extension === '.mvsx',
    disallowRelativeResources: extension === '.mvsj',
    assetEntries,
  });
  if (!validation.ok) {
    const issues = validation.issues.slice(0, 50);
    throw storyError('INVALID_STORY', issues.map(issue => issue.message).join('; ').slice(0, 16_384), {
      issues,
      total: validation.issues.length,
      truncated: validation.issues.length > issues.length,
    });
  }
  const json = `${JSON.stringify(story, null, 2)}\n`;
  const jsonBytes = textEncoder.encode(json);
  if (jsonBytes.length > MAX_JSON_BYTES) throw storyError('STORY_TOO_LARGE', `Story JSON exceeds ${MAX_JSON_BYTES} bytes.`);
  if (jsonBytes.length + assetBytes > MAX_BUNDLE_BYTES) throw storyError('BUNDLE_TOO_LARGE', `Expanded MVSX exceeds ${MAX_BUNDLE_BYTES} bytes.`);
  await mkdir(dirname(path), { recursive: true });
  if (extension === '.mvsj') {
    await writeFile(path, json, { flag: overwrite ? 'w' : 'wx' });
    return { ok: true, path, format: 'mvsj', byteCount: jsonBytes.length, summary: validation.summary, warnings: validation.warnings };
  } else {
    const archive = zipStored(new Map([['index.mvsj', jsonBytes], ...assetEntries]));
    if (archive.length > MAX_BUNDLE_BYTES) throw storyError('BUNDLE_TOO_LARGE', `MVSX archive exceeds ${MAX_BUNDLE_BYTES} bytes.`);
    unzipEntries(archive);
    await writeFile(path, archive, { flag: overwrite ? 'w' : 'wx' });
    return { ok: true, path, format: 'mvsx', byteCount: archive.length, summary: validation.summary, warnings: validation.warnings };
  }
}

function validateBundledJsonResources(story, assetEntries) {
  const visit = value => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isObject(value)) return;
    if (value.kind === 'primitives_from_uri' && typeof value.params?.uri === 'string') {
      const uri = value.params.uri.trim();
      if (!isAllowedExternalResource(uri) && !hasResourceScheme(uri) && !uri.startsWith('/') && !unsafeArchivePath(uri)) {
        const resource = normalizeArchivePath(uri);
        const primitives = parseBundledJsonResource(assetEntries, resource, 'INVALID_PRIMITIVE_RESOURCE', 'primitive');
        if (primitives) {
          const hasPrimitive = primitives?.kind === 'primitives'
            && Array.isArray(primitives.children)
            && primitives.children.some(child => child?.kind === 'primitive');
          if (!hasPrimitive) {
            throw storyError('INVALID_PRIMITIVE_RESOURCE', `MVS primitive resource must contain at least one visible primitive: ${resource}`, { resource });
          }
        }
      }
    }
    if (value.kind === 'component_from_uri' && value.params?.format === 'json' && typeof value.params.uri === 'string') {
      const uri = value.params.uri.trim();
      if (!isAllowedExternalResource(uri) && !hasResourceScheme(uri) && !uri.startsWith('/') && !unsafeArchivePath(uri)) {
        const resource = normalizeArchivePath(uri);
        const rows = parseBundledJsonResource(assetEntries, resource, 'INVALID_ANNOTATION_RESOURCE', 'annotation');
        if (rows) {
          if (!Array.isArray(rows) || rows.length === 0 || !rows.every(isObject)) {
            throw storyError('INVALID_ANNOTATION_RESOURCE', `MVS annotation resource must contain at least one selector row: ${resource}`, { resource });
          }
        }
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(story);
}

function parseBundledJsonResource(assetEntries, resource, code, label) {
  const bytes = assetEntries.get(resource);
  if (!bytes) return null;
  try {
    return JSON.parse(textDecoder.decode(bytes));
  } catch (_) {
    throw storyError(code, `MVS ${label} resource is not valid JSON: ${resource}`, { resource });
  }
}

function normalizeStory(input, { now = new Date() } = {}) {
  if (!isObject(input)) throw storyError('INVALID_STORY', 'MolViewSpec Story must be an object.');
  if (input.kind !== 'multiple') throw storyError('INVALID_KIND', 'MolViewSpec Story must use kind: "multiple".');
  if (!Array.isArray(input.snapshots) || input.snapshots.length === 0) throw storyError('STORY_EMPTY', 'MolViewSpec Story requires at least one snapshot.');
  if (input.snapshots.length > MAX_STEPS) throw storyError('TOO_MANY_STEPS', `MolViewSpec Story supports at most ${MAX_STEPS} snapshots.`);
  const keys = new Set();
  const snapshots = input.snapshots.map((snapshot, index) => {
    if (!isObject(snapshot?.root) || snapshot.root.kind !== 'root') throw storyError('INVALID_ROOT', `Snapshot ${index + 1} must contain root.kind = "root".`);
    const metadata = isObject(snapshot.metadata) ? snapshot.metadata : {};
    const key = boundedRequiredString(metadata.key ?? `step-${index + 1}`, `Snapshot ${index + 1} key`, 256);
    if (keys.has(key)) throw storyError('DUPLICATE_KEY', `Snapshot key is duplicated: ${key}`);
    keys.add(key);
    return {
      root: snapshot.root,
      metadata: {
        key,
        title: boundedRequiredString(metadata.title ?? `Step ${index + 1}`, `Snapshot ${index + 1} title`, 512),
        description: boundedOptionalString(metadata.description, 64 * 1024),
        description_format: metadata.description_format === 'plaintext' ? 'plaintext' : 'markdown',
        linger_duration_ms: boundedDuration(metadata.linger_duration_ms, 8000),
        transition_duration_ms: boundedDuration(metadata.transition_duration_ms, 1000),
      },
      ...(snapshot.animation ? { animation: snapshot.animation } : {}),
    };
  });
  const metadata = isObject(input.metadata) ? input.metadata : {};
  const description = boundedOptionalString(metadata.description, 64 * 1024);
  return {
    kind: 'multiple',
    metadata: {
      title: boundedRequiredString(metadata.title ?? 'Molecular Story', 'Story title', 512),
      ...(description ? { description } : {}),
      ...(metadata.description_format === 'plaintext' ? { description_format: 'plaintext' } : {}),
      timestamp: typeof metadata.timestamp === 'string' && metadata.timestamp.trim() ? metadata.timestamp.trim() : now.toISOString(),
      version: typeof metadata.version === 'string' && metadata.version.trim() ? metadata.version.trim() : '1.0',
    },
    snapshots,
  };
}

function detectMultiFrameResources(assetEntries) {
  const multiFrame = new Set();
  if (!(assetEntries instanceof Map)) return multiFrame;
  for (const [name, bytes] of assetEntries.entries()) {
    const lower = name.toLowerCase();
    if (lower.endsWith('.pdb') || lower.endsWith('.ent')) {
      const text = textDecoder.decode(bytes);
      let models = 0;
      for (const match of text.matchAll(/^MODEL(?:\s|$)/gmu)) {
        models += 1;
        if (models > 1) { multiFrame.add(normalizeArchivePath(name)); break; }
      }
    } else if (lower.endsWith('.xyz') || lower.endsWith('.extxyz')) {
      const lines = textDecoder.decode(bytes).split(/\r?\n/u);
      const atomCount = Number.parseInt((lines[0] || '').trim(), 10);
      if (Number.isInteger(atomCount) && atomCount > 0 && lines.length > atomCount + 3) {
        const secondHeader = Number.parseInt((lines[atomCount + 2] || '').trim(), 10);
        if (secondHeader === atomCount) multiFrame.add(normalizeArchivePath(name));
      }
    }
  }
  return multiFrame;
}

function isWhiteMvsAuthorColor(value) {
  if (value === undefined || value === null) return true;
  const normalized = String(value).trim().toLowerCase();
  return !normalized || normalized === 'white' || normalized === '#fff' || normalized === '#ffffff';
}

function isVec3Array(value) {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

function vec3Distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function buildCameraBasis(camera) {
  if (!camera || !isVec3Array(camera.position) || !isVec3Array(camera.target)) return null;
  const upInput = isVec3Array(camera.up) ? camera.up : [0, 1, 0];
  const fx = camera.target[0] - camera.position[0];
  const fy = camera.target[1] - camera.position[1];
  const fz = camera.target[2] - camera.position[2];
  const fl = Math.hypot(fx, fy, fz);
  if (!(fl > 1e-6)) return null;
  const forward = [fx / fl, fy / fl, fz / fl];
  const rx = forward[1] * upInput[2] - forward[2] * upInput[1];
  const ry = forward[2] * upInput[0] - forward[0] * upInput[2];
  const rz = forward[0] * upInput[1] - forward[1] * upInput[0];
  const rl = Math.hypot(rx, ry, rz);
  if (!(rl > 1e-6)) return null;
  const right = [rx / rl, ry / rl, rz / rl];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return { position: camera.position, forward, right, up };
}

function projectedLabelBox(basis, item) {
  const vx = item.pos[0] - basis.position[0];
  const vy = item.pos[1] - basis.position[1];
  const vz = item.pos[2] - basis.position[2];
  const depth = vx * basis.forward[0] + vy * basis.forward[1] + vz * basis.forward[2];
  if (!(depth > 0.1)) return null;
  const x = (vx * basis.right[0] + vy * basis.right[1] + vz * basis.right[2]) / depth;
  const y = (vx * basis.up[0] + vy * basis.up[1] + vz * basis.up[2]) / depth;
  const h = (item.size * 1.1) / depth;
  const w = (item.size * Math.max(1.5, Math.min(item.text.length, 48) * 0.45)) / depth;
  const attachment = item.attachment || 'middle-center';
  const [x0, x1] = attachment.endsWith('-left') ? [x, x + w]
    : attachment.endsWith('-right') ? [x - w, x]
    : [x - w / 2, x + w / 2];
  const [y0, y1] = attachment.startsWith('top-') ? [y - h, y]
    : attachment.startsWith('bottom-') ? [y, y + h]
    : [y - h / 2, y + h / 2];
  return { x0, x1, y0, y1 };
}

function boxesOverlap(a, b) {
  return Boolean(a && b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1);
}

function hasPairedLeader(labelPos, localLeaders) {
  if (!isVec3Array(labelPos)) return false;
  return localLeaders.some(leader => {
    const start = leader.start;
    const end = leader.end;
    if (isVec3Array(start) && vec3Distance(start, labelPos) <= 0.35) {
      return !isVec3Array(end) || vec3Distance(end, labelPos) >= 1.5;
    }
    if (isVec3Array(end) && vec3Distance(end, labelPos) <= 0.35) {
      return !isVec3Array(start) || vec3Distance(start, labelPos) >= 1.5;
    }
    return false;
  });
}

function storyPresentationWarnings(snapshots, assetEntries = null) {
  const missingPalette = [];
  const repeatedUnit = [];
  const staticOnTrajectory = [];
  const tubeCrossesLabel = [];
  const unoffsetLabel = [];
  const overlappingLabels = [];
  const lowContrastBadge = [];
  const monochromeSticks = [];
  const fatSticks = [];
  const excessivePrimitives = [];
  const multiFrameResources = detectMultiFrameResources(assetEntries);
  const colorWord = /(?<![\p{L}\d])(?:#[\da-f]{6}|blue|red|green|orange|purple|violet|amber|cyan|yellow|magenta|teal|pink|gr[ae]y|(красн|син|зел[её]н|голуб|фиолетов|янтарн|оранжев|ж[её]лт|бирюзов|розов|сер)(?:ый|ой|ий|яя|ая|ое|ее|ые|ие|ым|им|ую|юю|ого|его|ом|ем))(?![\p{L}\d])/giu;
  for (const [index, snapshot] of snapshots.entries()) {
    let hasRepresentation = false;
    let hasPalette = false;
    let duplicateUnit = false;
    let hasMultiFrameModel = false;
    let hasFrozenTrajectoryPrimitive = false;
    let hasLowContrastBadge = false;
    let hasUnoffsetLabel = false;
    let hasOverlappingLabels = false;
    let hasMonochromeSticks = false;
    let hasFatSticks = false;
    let geometricPrimitiveCount = 0;
    let snapshotCamera = null;
    const tubeEndpoints = [];
    const centeredLabelPositions = [];
    const placedLabels = [];
    const distanceMidpoints = [];
    const visit = node => {
      if (node.kind === 'camera' && isObject(node.params)) {
        snapshotCamera = node.params;
      }
      if (node.kind === 'label') {
        hasUnoffsetLabel = true;
      }
      if (node.kind === 'download' && typeof node.params?.url === 'string') {
        const normalized = normalizeArchivePath(node.params.url);
        if (multiFrameResources.has(normalized)) hasMultiFrameModel = true;
      }
      if (node.kind === 'structure' && Number(node.params?.model_index) > 0) {
        hasMultiFrameModel = true;
      }
      if (node.kind === 'representation') {
        hasRepresentation = true;
        const colorChildren = (node.children || []).filter(child => child.kind === 'color' || child.kind === 'color_from_uri' || child.kind === 'color_from_source');
        if (colorChildren.length > 0) hasPalette = true;
        if (node.params?.type === 'ball_and_stick') {
          if (Number(node.params?.size_factor) > 0.72) hasFatSticks = true;
          const hasElementTheme = colorChildren.some(child => child.kind !== 'color'
            || child.custom?.molstar_color_theme_name
            || child.custom?.molstar_use_default_coloring
            || (isObject(child.params?.selector) && ('type_symbol' in child.params.selector || 'atom_name' in child.params.selector)));
          const hasWholeNonWhite = colorChildren.some(child => child.kind === 'color'
            && (!child.params?.selector || child.params.selector === 'all')
            && !child.custom?.molstar_color_theme_name
            && !child.custom?.molstar_use_default_coloring
            && !isWhiteMvsAuthorColor(child.params?.color));
          if (hasWholeNonWhite && !hasElementTheme) hasMonochromeSticks = true;
        }
      }
      if (node.kind === 'primitives') {
        const attachment = node.params?.label_attachment;
        const centered = !attachment || attachment === 'middle-center';
        const hasBg = node.params?.label_background_color !== undefined && node.params?.label_background_color !== null;
        const bgOpacity = node.custom?.molstar_label_params?.backgroundOpacity;
        const children = Array.isArray(node.children) ? node.children : [];
        const hasLabelBearingChild = children.some(child => child?.kind === 'primitive'
          && ['label', 'distance_measurement', 'angle_measurement'].includes(child.params?.kind));
        if (hasBg && hasLabelBearingChild && (bgOpacity !== 1 || (node.params?.label_opacity ?? 1) < 1)) {
          hasLowContrastBadge = true;
        }
        const localLeaders = children
          .filter(child => child?.kind === 'primitive' && (child.params?.kind === 'tube' || child.params?.kind === 'arrow'))
          .map(child => child.params);
        for (const child of children) {
          if (child?.kind !== 'primitive') continue;
          const pk = child.params?.kind;
          if (['tube', 'arrow', 'ellipsoid', 'box', 'lines', 'mesh'].includes(pk)) geometricPrimitiveCount += 1;
          if (pk === 'tube' || pk === 'arrow') {
            if (isVec3Array(child.params?.start)) tubeEndpoints.push(child.params.start);
            if (isVec3Array(child.params?.end)) tubeEndpoints.push(child.params.end);
            if (isVec3Array(child.params?.start) && isVec3Array(child.params?.end)) {
              hasFrozenTrajectoryPrimitive = true;
            }
          } else if (pk === 'distance_measurement') {
            if (isVec3Array(child.params?.start) || isVec3Array(child.params?.end)) {
              hasFrozenTrajectoryPrimitive = true;
            }
            if (isVec3Array(child.params?.start) && isVec3Array(child.params?.end)) {
              const s = child.params.start;
              const e = child.params.end;
              distanceMidpoints.push({
                pos: [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2, (s[2] + e[2]) / 2],
                size: Number(child.params?.label_size) > 0 ? Number(child.params.label_size) : 0.7,
                text: '3.00 Å',
                attachment: attachment || 'middle-center',
              });
            }
          } else if (pk === 'label') {
            if (!hasPairedLeader(child.params?.position, localLeaders)) {
              hasUnoffsetLabel = true;
            }
            if (centered && isVec3Array(child.params?.position)) {
              centeredLabelPositions.push(child.params.position);
            }
            if (isVec3Array(child.params?.position)) {
              placedLabels.push({
                pos: child.params.position,
                size: Number(child.params?.label_size) > 0 ? Number(child.params.label_size) : 1,
                text: String(child.params?.text || ''),
                attachment: attachment || 'middle-center',
              });
            }
          }
        }
      }
      if (node.kind === 'primitive' && node.params?.kind === 'distance_measurement'
        && /\{\{distance\}\}\s*Å/u.test(node.params.label_template)) duplicateUnit = true;
      node.children?.forEach(visit);
    };
    visit(snapshot.root);
    if (duplicateUnit) repeatedUnit.push(index + 1);
    if (hasMultiFrameModel && hasFrozenTrajectoryPrimitive) staticOnTrajectory.push(index + 1);
    if (centeredLabelPositions.some(pos => tubeEndpoints.some(tip => Math.hypot(pos[0] - tip[0], pos[1] - tip[1], pos[2] - tip[2]) <= 0.25))) {
      tubeCrossesLabel.push(index + 1);
    }
    if (hasUnoffsetLabel) unoffsetLabel.push(index + 1);
    if (placedLabels.length > 0) {
      const basis = buildCameraBasis(snapshotCamera);
      const labelBoxes = basis ? placedLabels.map(item => projectedLabelBox(basis, item)) : null;
      const distBoxes = basis ? distanceMidpoints.map(item => projectedLabelBox(basis, item)) : null;
      for (let i = 0; i < placedLabels.length && !hasOverlappingLabels; i += 1) {
        for (let j = i + 1; j < placedLabels.length; j += 1) {
          const overlap = basis
            ? boxesOverlap(labelBoxes[i], labelBoxes[j])
            : vec3Distance(placedLabels[i].pos, placedLabels[j].pos) < Math.max(1.5, 1.5 * Math.max(placedLabels[i].size, placedLabels[j].size));
          if (overlap) { hasOverlappingLabels = true; break; }
        }
        if (hasOverlappingLabels) break;
        for (let j = 0; j < distanceMidpoints.length; j += 1) {
          const overlap = basis
            ? boxesOverlap(labelBoxes[i], distBoxes[j])
            : vec3Distance(placedLabels[i].pos, distanceMidpoints[j].pos) < Math.max(1.2, 1.2 * Math.max(placedLabels[i].size, distanceMidpoints[j].size));
          if (overlap) { hasOverlappingLabels = true; break; }
        }
      }
    }
    if (hasOverlappingLabels) overlappingLabels.push(index + 1);
    if (hasLowContrastBadge) lowContrastBadge.push(index + 1);
    if (hasMonochromeSticks) monochromeSticks.push(index + 1);
    if (hasFatSticks) fatSticks.push(index + 1);
    if (geometricPrimitiveCount > 80) excessivePrimitives.push(index + 1);
    if (hasRepresentation && !hasPalette) {
      const text = [snapshot.metadata.title, snapshot.metadata.description].join(' ').toLowerCase();
      const colors = new Set();
      for (const match of text.matchAll(colorWord)) {
        colors.add(match[1] ?? match[0]);
        if (colors.size > 1) {
          missingPalette.push(index + 1);
          break;
        }
      }
    }
  }
  const warnings = [];
  if (missingPalette.length) warnings.push(storyIssue('CHECK_STORY_COLORS',
    'Several colors are mentioned without explicit model coloring. Check the rendered legend or assign model colors.',
    { steps: missingPalette }));
  if (repeatedUnit.length) warnings.push(storyIssue('DUPLICATE_DISTANCE_UNIT',
    'Mol* includes Å in {{distance}}. Remove the extra Å from the label template.',
    { steps: repeatedUnit }));
  if (staticOnTrajectory.length) warnings.push(storyIssue('STATIC_PRIMITIVES_ON_TRAJECTORY_STEP',
    'Multi-frame trajectory steps contain static [x, y, z] tube or measurement endpoints that detach during playback or Smooth. Place primitives under the structure node and anchor moving ends with MVS atom expressions (label_asym_id, label_seq_id, label_atom_id).',
    { steps: staticOnTrajectory }));
  if (tubeCrossesLabel.length) warnings.push(storyIssue('TUBE_CROSSES_CENTERED_LABEL',
    'A leader tube terminates at the center of a middle-center label and slices through the text. Group one tube and one label in the same primitives node. Match one endpoint to the label position and use an edge label_attachment (middle-left, middle-right, bottom-center, top-center) and label_offset.',
    { steps: tubeCrossesLabel }));
  if (unoffsetLabel.length) warnings.push(storyIssue('UNOFFSET_3D_LABEL',
    '3D label is placed directly on the structure without an offset margin callout. Move every 3D label outside the molecular silhouette onto open margin space in the camera right/up plane, group one thin leader tube (length >= 2 Å) and one concise label in the same primitives node per callout, match one tube endpoint to label.position, and set an edge label_attachment extending away from the tube (middle-right on left margin, middle-left on right margin, bottom-center above, top-center below) with label_offset: 0.9-1.5.',
    { steps: unoffsetLabel }));
  if (overlappingLabels.length) warnings.push(storyIssue('OVERLAPPING_3D_LABELS',
    '3D callout labels overlap each other or a distance readout in the camera view. Spread callout positions cleanly along the left/right or top/bottom margins outside the pocket and keep badge text concise (1-3 words, details in primitives.params.tooltip).',
    { steps: overlappingLabels }));
  if (lowContrastBadge.length) warnings.push(storyIssue('LOW_CONTRAST_PRIMITIVE_LABEL',
    'Use label_opacity: 1, white text and a fully opaque colored background. Set custom.molstar_label_params: { backgroundOpacity: 1, backgroundMargin: 0.34, borderWidth: 0, fontWeight: "bold" } on the primitives node.',
    { steps: lowContrastBadge }));
  if (monochromeSticks.length) warnings.push(storyIssue('MONOCHROME_BALL_AND_STICK',
    'A ball_and_stick representation paints all atoms one uniform color, hiding N/O/S/P heteroatoms. Pair a base CPK layer ({ kind: "color", params: { color: "white" }, custom: { molstar_color_theme_name: "element-symbol" } }) with a carbon-only color ({ kind: "color", params: { color: "#...", selector: { type_symbol: "C" } } }).',
    { steps: monochromeSticks }));
  if (fatSticks.length) warnings.push(storyIssue('FAT_BALL_AND_STICK',
    'A ball_and_stick representation uses size_factor > 0.72, producing bloated atoms and bonds. Keep size_factor between 0.38 and 0.55.',
    { steps: fatSticks }));
  if (excessivePrimitives.length) warnings.push(storyIssue('EXCESSIVE_GEOMETRIC_PRIMITIVES',
    'Over 80 raw geometric primitives are drawn in one step. Use real molecular representations (ball_and_stick, cartoon, spacefill) instead of substituting raw tubes or spheres for atoms and bonds.',
    { steps: excessivePrimitives }));
  return warnings;
}

function collectMvsResources(document) {
  const resources = new Set();
  const visit = value => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isObject(value)) return;
    if (typeof value.params?.url === 'string') resources.add(value.params.url.trim());
    if (typeof value.params?.uri === 'string') resources.add(value.params.uri.trim());
    Object.values(value).forEach(visit);
  };
  visit(document);
  for (const step of Array.isArray(document.snapshots) ? document.snapshots : []) {
    if (!step || step.metadata?.description_format === 'plaintext') continue;
    const text = String(step.metadata?.description || '');
    for (const match of text.matchAll(/!\[[^\]\n]*\]\(((?:[\w.-]+\/)*[\w.-]+\.(?:png|jpe?g|webp))\)/giu)) {
      resources.add(match[1]);
    }
  }
  return [...resources].filter(Boolean);
}

function storySummary(story, resources) {
  return {
    title: story.metadata.title,
    stepCount: story.snapshots.length,
    steps: story.snapshots.map((snapshot, index) => ({ index, key: snapshot.metadata.key, title: snapshot.metadata.title, descriptionFormat: snapshot.metadata.description_format })),
    resourceCount: resources.length,
    resources: resources.slice(0, 50).map(resource => boundedResourceLabel(resource, 512)),
    resourcesTruncated: resources.length > 50,
  };
}

function zipStored(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const nameBytes = textEncoder.encode(name);
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + nameBytes.length + data.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    Buffer.from(nameBytes).copy(local, 30); Buffer.from(data).copy(local, 30 + nameBytes.length); locals.push(local);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    Buffer.from(nameBytes).copy(central, 46); centrals.push(central); offset += local.length;
  }
  const centralSize = centrals.reduce((sum, entry) => sum + entry.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.size, 8); end.writeUInt16LE(entries.size, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function unzipEntries(bytes) {
  const buffer = Buffer.from(bytes);
  const end = findSignature(buffer, 0x06054b50, Math.max(0, buffer.length - 65_557));
  if (end < 0) throw storyError('INVALID_ARCHIVE', 'MVSX central directory was not found.');
  const count = buffer.readUInt16LE(end + 10);
  if (count > MAX_ARCHIVE_ENTRIES) throw storyError('TOO_MANY_ENTRIES', `MVSX contains more than ${MAX_ARCHIVE_ENTRIES} archive entries.`);
  let cursor = buffer.readUInt32LE(end + 16);
  const output = new Map();
  const canonicalPaths = new Set();
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw storyError('INVALID_ARCHIVE', 'Invalid MVSX central directory entry.');
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    assertSafeArchivePath(name);
    const canonicalPath = normalizeArchivePath(name);
    if (canonicalPaths.has(canonicalPath)) throw storyError('DUPLICATE_ENTRY', `Duplicate path in MVSX archive: ${name}`);
    canonicalPaths.add(canonicalPath);
    const entryLimit = canonicalPath === 'index.mvsj' ? MAX_JSON_BYTES : MAX_ASSET_BYTES;
    if (size > entryLimit) throw storyError('ARCHIVE_ENTRY_TOO_LARGE', `Expanded MVSX entry exceeds ${entryLimit} bytes: ${name}`);
    if (size > MAX_BUNDLE_BYTES - total) throw storyError('BUNDLE_TOO_LARGE', `Expanded MVSX exceeds ${MAX_BUNDLE_BYTES} bytes.`);
    if (method === 8 && size > 0 && (compressedSize === 0 || size / compressedSize > MAX_COMPRESSION_RATIO)) {
      throw storyError('SUSPICIOUS_COMPRESSION_RATIO', `MVSX entry has an unsafe compression ratio: ${name}`);
    }
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw storyError('INVALID_ARCHIVE', `Invalid local entry for ${name}.`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    if (start > buffer.length || compressedSize > buffer.length - start) throw storyError('INVALID_ARCHIVE', `Truncated MVSX entry: ${name}`);
    const compressed = buffer.subarray(start, start + compressedSize);
    const data = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed, { maxOutputLength: entryLimit }) : null;
    if (!data || data.length !== size) throw storyError('INVALID_ARCHIVE', `Unsupported or corrupt MVSX entry: ${name}`);
    if (crc32(data) !== expectedCrc) throw storyError('INVALID_ARCHIVE', `CRC mismatch for MVSX entry: ${name}`);
    total += data.length;
    if (total > MAX_BUNDLE_BYTES) throw storyError('BUNDLE_TOO_LARGE', `Expanded MVSX exceeds ${MAX_BUNDLE_BYTES} bytes.`);
    output.set(canonicalPath, new Uint8Array(data));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return output;
}

function findSignature(buffer, signature, minimum) {
  for (let index = buffer.length - 22; index >= minimum; index -= 1) if (buffer.readUInt32LE(index) === signature) return index;
  return -1;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function readBoundedFile(path, limit) {
  const handle = await openFile(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw storyError('INVALID_RESOURCE_FILE', `${basename(path)} is not a regular file.`);
    if (info.size > limit) throw storyError('FILE_TOO_LARGE', `${basename(path)} exceeds ${limit} bytes.`);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const extra = Buffer.alloc(1);
    const { bytesRead: extraBytesRead } = await handle.read(extra, 0, 1, offset);
    if (extraBytesRead > 0) throw storyError('FILE_TOO_LARGE', `${basename(path)} exceeds ${limit} bytes.`);
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function boundedDuration(value, fallback) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < 0 || number > 3_600_000) throw storyError('INVALID_DURATION', 'Story durations must be between 0 and 3600000 ms.');
  return Math.round(number);
}

function boundedRequiredString(value, label, limit) {
  const string = typeof value === 'string' ? value.trim() : '';
  if (!string) throw storyError('INVALID_TEXT', `${label} is required.`);
  if (string.length > limit) throw storyError('INVALID_TEXT', `${label} exceeds ${limit} characters.`);
  return string;
}

function boundedOptionalString(value, limit) {
  const string = typeof value === 'string' ? value.trim() : '';
  if (string.length > limit) throw storyError('INVALID_TEXT', `Story text exceeds ${limit} characters.`);
  return string;
}

function hasResourceScheme(value) { return /^[a-z][a-z0-9+.-]*:/iu.test(value); }
function isAllowedExternalResource(value) { return /^(?:https?|data):/iu.test(value); }
function normalizeArchivePath(value) {
  let normalized = String(value || '').trim();
  try {
    for (let pass = 0; pass < 4; pass += 1) {
      const decoded = decodeURIComponent(normalized);
      if (decoded === normalized) break;
      normalized = decoded;
    }
  } catch (_) {
    return '';
  }
  return normalized.normalize('NFC').replace(/^(?:\.\/)+/u, '');
}
function unsafeArchivePath(value) {
  const normalized = normalizeArchivePath(value);
  return !normalized
    || normalized.startsWith('/')
    || hasResourceScheme(normalized)
    || normalized.includes('\\')
    || normalized.includes('?')
    || normalized.includes('#')
    || /[\u0000-\u001f\u007f]/u.test(normalized)
    || normalized.split('/').some(part => !part || part === '.' || part === '..');
}
function assertSafeArchivePath(value) {
  if (unsafeArchivePath(value)) throw storyError('UNSAFE_RESOURCE_PATH', `Unsafe path in MVSX archive: ${boundedResourceLabel(value)}`);
  if (textEncoder.encode(normalizeArchivePath(value)).length > MAX_ARCHIVE_PATH_BYTES) {
    throw storyError('RESOURCE_PATH_TOO_LONG', `MVSX archive path exceeds ${MAX_ARCHIVE_PATH_BYTES} bytes.`);
  }
}
function boundedResourceLabel(value, limit = 2048) {
  const string = String(value || '');
  if (string.startsWith('data:')) return `[data URL: ${string.length} characters]`;
  return string.length > limit ? `${string.slice(0, limit)}…` : string;
}
function isObject(value) { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function storyIssue(code, message, details = null) { return { code, message, ...(details ? { details } : {}) }; }
function storyError(code, message, details = null) { const error = new Error(message); error.code = code; error.details = details; return error; }
