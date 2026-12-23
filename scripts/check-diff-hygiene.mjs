#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PACKAGED_VIEWERS = ['plugins/burette-agent/browser-shell-dist/', 'plugins/burette-agent/preview-web/'];

const IGNORED_PATH_PATTERNS = [
  /(^|\/)dist\//,
  /(^|\/)target\//,
  /(^|\/)node_modules\//,
  /^PreviewExtension\/Web\/(molstar|mesoscale|grid-ui|sequence-panel|native-viewer-menus|viewer-react|svg-sanitizer)\.js$/,
  /^PreviewExtension\/Web\/(rdkit|rdkit-conformer|rdkit-compute|openchemlib)\//,
  /^plugins\/burette-agent\/mcp\/lib\/server-chunk-.*\.mjs$/,
  /^plugins\/burette-agent\/scripts\/mvs-schema-validator\.mjs$/,
  /^tests\/test-diff-hygiene\.test\.ts$/,
];

const CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|rs|py|swift)$/;
const TS_PROD_RE = /\.(ts|tsx)$/;
const TEST_OR_DTS_RE = /(^|\/)tests\/|\.test\.|\.spec\.|\.d\.ts$/;

export function isIgnoredPath(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  if (!CODE_EXT_RE.test(normalized) || PACKAGED_VIEWERS.some(prefix => normalized.startsWith(prefix))) return true;
  return IGNORED_PATH_PATTERNS.some((re) => re.test(normalized));
}

export function auditAddedLines(filePath, addedEntries) {
  const normalized = filePath.replaceAll('\\', '/');
  if (isIgnoredPath(normalized)) return [];
  const isTsProd = TS_PROD_RE.test(normalized) && !TEST_OR_DTS_RE.test(normalized);
  const isRust = normalized.endsWith('.rs');
  const isPy = normalized.endsWith('.py');
  const violations = [];

  for (const { lineNumber, text } of addedEntries) {
    const trimmed = text.trim();

    if (/(?:\/\/|\/\*)\s*@(?:ts-ignore|ts-nocheck)\b/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-ts-suppression',
        message: 'Do not add @ts-ignore or @ts-nocheck. Fix the type boundary or narrow the value with a runtime guard instead.',
      });
    } else if (/\/\/\s*@ts-expect-error\s*$/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-ts-suppression',
        message: 'Do not add bare @ts-expect-error. Fix the underlying type mismatch, or document a verified external contract constraint.',
      });
    }

    if (/\/\/\s*(eslint|oxlint)-disable(?:-next-line|-line)?\s*$/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-bare-lint-disable',
        message: 'Do not add bare eslint-disable or oxlint-disable. Fix the underlying issue instead of silencing all linter rules.',
      });
    }

    if (isPy && /#\s*(noqa|type:\s*ignore)\s*$/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-bare-lint-disable',
        message: 'Do not add bare # noqa or # type: ignore. Fix the root cause or scope to a specific justified code.',
      });
    }

    if (isRust && /#\[allow\((?:warnings|dead_code|clippy::all)\)\]/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-broad-rust-allow',
        message: 'Do not add broad #[allow(warnings|dead_code|clippy::all)]. Delete dead code or fix the warning directly.',
      });
    }

    if (isTsProd && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      if (/(?::\s*any\b|\bas\s+any\b|<any>)/.test(trimmed)) {
        violations.push({
          filePath: normalized,
          lineNumber,
          rule: 'no-explicit-any',
          message: 'Do not introduce explicit `any` in production TypeScript. Use `unknown` and parse/narrow at the boundary, or type the contract explicitly.',
        });
      }
    }

    const commentMatch = trimmed.match(/^(?:\/\/|#)\s*(.+)$/);
    if (commentMatch) {
      const commentBody = commentMatch[1];
      const hasIssueOrRfcLink = /https?:\/\//.test(commentBody);
      if (!hasIssueOrRfcLink && /\b(fine for now|too risky|temporary hack|quick hack|do not remove|do not touch)\b|^\s*(hack|workaround)\s*:/i.test(commentBody)) {
        violations.push({
          filePath: normalized,
          lineNumber,
          rule: 'no-workaround-comment',
          message: 'Do not justify a workaround or fragile invariant in a comment. Refactor the root cause, encode the invariant in a type/test/lint rule, or link a tracking issue/RFC URL.',
        });
      }
    }

    if (normalized.startsWith('apps/desktop/src/lib/') && /from\s+['"](?:@\/components\/|\.\.\/components\/)/.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-layer-leak',
        message: 'Do not import UI components from apps/desktop/src/lib/. Keep lib modules UI-agnostic and pass callbacks or domain types from the UI layer.',
      });
    }

    if (normalized.startsWith('packages/') && /from\s+['"][^'"]*apps\/desktop\//.test(trimmed)) {
      violations.push({
        filePath: normalized,
        lineNumber,
        rule: 'no-layer-leak',
        message: 'Do not import apps/desktop internals from shared packages/. Move shared contracts into packages/ instead.',
      });
    }
  }

  return violations;
}

export function parseUnifiedDiffAddedLines(diffText) {
  const files = new Map();
  let currentFile = null;
  let currentLine = 0;

  for (const rawLine of diffText.split('\n')) {
    if (rawLine.startsWith('+++ b/')) {
      currentFile = rawLine.slice(6).trim();
      if (!files.has(currentFile)) files.set(currentFile, []);
      continue;
    }
    if (rawLine.startsWith('+++ /dev/null')) {
      currentFile = null;
      continue;
    }
    const hunk = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      currentLine = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (!currentFile) continue;
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      files.get(currentFile).push({ lineNumber: currentLine, text: rawLine.slice(1) });
      currentLine += 1;
    } else if (!rawLine.startsWith('-')) {
      currentLine += 1;
    }
  }

  return files;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function resolveBaseRef(argv) {
  const idx = argv.indexOf('--base');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  if (process.env.BURETTE_PR_BASE_SHA?.trim()) return process.env.BURETTE_PR_BASE_SHA.trim();
  try {
    return git(['merge-base', 'origin/main', 'HEAD']).trim();
  } catch {
    return 'HEAD';
  }
}

function collectAddedFiles(baseRef) {
  const diffText = git(['diff', '--unified=0', '--no-color', baseRef, '--',
    ...PACKAGED_VIEWERS.map(prefix => `:(top,exclude)${prefix}`)]);
  const addedMap = parseUnifiedDiffAddedLines(diffText);
  const untrackedRaw = git(['ls-files', '--others', '--exclude-standard']).trim();
  if (untrackedRaw) {
    for (const relPath of untrackedRaw.split('\n').filter(Boolean)) {
      if (isIgnoredPath(relPath) || !existsSync(relPath)) continue;
      const lines = readFileSync(relPath, 'utf8').split('\n');
      addedMap.set(relPath, lines.map((text, index) => ({ lineNumber: index + 1, text })));
    }
  }
  return addedMap;
}

function main() {
  const baseRef = resolveBaseRef(process.argv.slice(2));
  const addedMap = collectAddedFiles(baseRef);
  const violations = [];
  for (const [filePath, entries] of addedMap.entries()) {
    violations.push(...auditAddedLines(filePath, entries));
  }
  if (violations.length > 0) {
    console.error(`Diff hygiene failed (${violations.length} issue(s)) against ${baseRef}:`);
    for (const v of violations) {
      console.error(`  ${v.filePath}:${v.lineNumber} [${v.rule}] ${v.message}`);
    }
    console.error('Fix each issue above and re-run: bun run check:hygiene');
    process.exit(1);
  }
  console.log(`check:hygiene passed (${addedMap.size} changed file(s) inspected against ${baseRef}).`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
