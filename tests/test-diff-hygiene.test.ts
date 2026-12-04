import { describe, expect, test } from 'bun:test';
import { auditAddedLines, parseUnifiedDiffAddedLines } from '../scripts/check-diff-hygiene.mjs';

describe('check-diff-hygiene', () => {
  test('flags ts suppressions, bare lint disables, explicit any, workaround comments, and layer leaks', () => {
    const tsViolations = auditAddedLines('apps/desktop/src/lib/sample.ts', [
      { lineNumber: 1, text: "import { Foo } from '@/components/Foo';" },
      { lineNumber: 2, text: '// @ts-ignore' },
      { lineNumber: 3, text: '// eslint-disable-next-line' },
      { lineNumber: 4, text: 'export function run(input: any) { return input as any; }' },
      { lineNumber: 5, text: '// fine for now until we rewrite the parser' },
    ]);
    expect(tsViolations.map((v) => v.rule)).toEqual([
      'no-layer-leak',
      'no-ts-suppression',
      'no-bare-lint-disable',
      'no-explicit-any',
      'no-workaround-comment',
    ]);

    const rustViolations = auditAddedLines('apps/desktop/src-tauri/src/sample.rs', [
      { lineNumber: 10, text: '#[allow(dead_code)]' },
    ]);
    expect(rustViolations.map((v) => v.rule)).toEqual(['no-broad-rust-allow']);
  });

  test('allows clean code, JSDoc, issue links, and scoped lint rules', () => {
    const ok = auditAddedLines('apps/desktop/src/lib/sample.ts', [
      { lineNumber: 1, text: '/** Parses coordinate records from an untyped payload. */' },
      { lineNumber: 2, text: '// Workaround for upstream bug: https://github.com/org/repo/issues/123' },
      { lineNumber: 3, text: '// @ts-expect-error upstream WebGPU types omit optional field' },
      { lineNumber: 4, text: 'export function parse(input: unknown): string { return String(input); }' },
    ]);
    expect(ok).toEqual([]);
  });

  test('parses unified diff added lines accurately', () => {
    const diff = [
      'diff --git a/apps/desktop/src/lib/a.ts b/apps/desktop/src/lib/a.ts',
      '+++ b/apps/desktop/src/lib/a.ts',
      '@@ -10,0 +11,2 @@',
      '+const x = 1;',
      '+const y = 2;',
    ].join('\n');
    const parsed = parseUnifiedDiffAddedLines(diff);
    expect(parsed.get('apps/desktop/src/lib/a.ts')).toEqual([
      { lineNumber: 11, text: 'const x = 1;' },
      { lineNumber: 12, text: 'const y = 2;' },
    ]);
  });
});
