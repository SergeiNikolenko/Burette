/** Raw XYZ enters the renderer through UTF-8 TextDecoder, which consumes one BOM.
 * This is a display-text projection, never a source identity or a source rewrite.
 * Logical MOLX sources already retain the exact text stored in the model snapshot.
 */
export function rendererXyzText(sourceText: string) {
  return sourceText.startsWith("\uFEFF") ? sourceText.slice(1) : sourceText;
}

function xyzElementSymbols(sourceText: string): string[] | null {
  const lines = rendererXyzText(sourceText).trimEnd().split(/\r\n?|\n/u);
  if (lines.length < 3 || !/^\d+$/u.test(lines[0].trim())) return null;
  const count = Number(lines[0]);
  if (!Number.isSafeInteger(count) || count < 1 || lines.length !== count + 2) return null;
  return lines.slice(2).map((line) => line.trim().split(/\s+/u)[0] ?? "");
}

export function sameXyzAtomIdentities(previous: string, next: string): boolean {
  const before = xyzElementSymbols(previous);
  const after = xyzElementSymbols(next);
  return Boolean(before && after && before.length === after.length && before.every((symbol, index) => symbol === after[index]));
}
