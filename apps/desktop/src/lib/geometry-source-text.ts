/** Raw XYZ enters the renderer through UTF-8 TextDecoder, which consumes one BOM.
 * This is a display-text projection, never a source identity or a source rewrite.
 * Logical MOLX sources already retain the exact text stored in the model snapshot.
 */
export function rendererXyzText(sourceText: string) {
  return sourceText.startsWith("\uFEFF") ? sourceText.slice(1) : sourceText;
}

function xyzElementSymbols(sourceText: string): string[] | null {
  const lines = rendererXyzText(sourceText).split(/\r\n?|\n/u);
  const tokens: string[] = [];
  let index = 0;
  let frames = 0;
  while (index < lines.length) {
    while (index < lines.length && lines[index].trim() === "") index += 1;
    if (index >= lines.length) break;
    const header = lines[index].trim();
    if (!/^\d+$/u.test(header)) return null;
    const count = Number(header);
    if (!Number.isSafeInteger(count) || count < 1 || index + count + 1 >= lines.length) return null;
    tokens.push(String(count));
    for (let atom = 0; atom < count; atom += 1) {
      const symbol = lines[index + 2 + atom].trim().split(/\s+/u)[0] ?? "";
      if (!symbol) return null;
      tokens.push(symbol.toLowerCase());
    }
    index += count + 2;
    frames += 1;
  }
  return frames > 0 ? tokens : null;
}

export function sameXyzAtomIdentities(previous: string, next: string): boolean {
  const before = xyzElementSymbols(previous);
  const after = xyzElementSymbols(next);
  return Boolean(before && after && before.length === after.length && before.every((symbol, index) => symbol === after[index]));
}
