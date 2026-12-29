import type { FepNetworkData } from "../../../lib/fep-graphml";

type Size = { width: number; height: number };
type Point = { x: number; y: number };

export function compactNetwork(data: FepNetworkData, stage: Size, card: Size) {
  const { nodes, edges } = data;
  const count = nodes.length;
  if (count < 6 || count > 36 || edges.length > count * 3) return null;
  const stepX = card.width * 1.29;
  const stepY = card.height * 1.28;
  let columns = 1;
  let scale = 0;
  for (let n = 1; n <= count; n++) {
    const sx = (stage.width - 24) / (card.width + (n - 1) * stepX);
    const sy = (stage.height - 24) / (card.height + (Math.ceil(count / n) - 1) * stepY);
    if (Math.min(sx, sy) > scale) {
      scale = Math.min(sx, sy);
      columns = n;
    }
  }
  const rows = Math.ceil(count / columns);
  const slots = Array.from({ length: columns * rows }, (_, i) => ({ x: i % columns, y: Math.floor(i / columns) }));
  const ids = new Map(nodes.map((node, i) => [node.id, i]));
  const links = edges.flatMap(edge => {
    const a = ids.get(edge.source);
    const b = ids.get(edge.target);
    return a === undefined || b === undefined || a === b ? [] : [{ a, b }];
  });
  const costs = slots.map(a => slots.map(b => {
    const dx = Math.abs(a.x - b.x);
    const dy = Math.abs(a.y - b.y);
    const span = Math.max(dx, dy);
    return span < 2 ? dx + dy : 6 * (span - 1) ** 2 + (Math.min(dx, dy) === 1 ? 0 : 8);
  }));
  const diagonals = new Int8Array(slots.length);
  function penalty() {
    diagonals.fill(0);
    let total = 0;
    for (const { a, b } of links) {
      const start = slots[order[a]];
      const end = slots[order[b]];
      total += costs[order[a]][order[b]];
      if (Math.abs(start.x - end.x) === 1 && Math.abs(start.y - end.y) === 1) {
        const corner = Math.min(start.x, end.x) + columns * Math.min(start.y, end.y);
        const direction = (start.x - end.x) * (start.y - end.y);
        if (diagonals[corner] === -direction) total += 4;
        diagonals[corner] = direction;
      }
    }
    return total;
  }
  const order = slots.map((_, i) => i);
  let seed = 17;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  let score = penalty();
  let best = order.slice();
  let minimum = score;
  const iterations = 320 * count;
  for (let i = 0; i < iterations; i++) {
    const a = Math.floor(random() * count);
    const b = Math.floor(random() * order.length);
    if (a === b) continue;
    [order[a], order[b]] = [order[b], order[a]];
    const next = penalty();
    const temperature = 9 * (1 - i / iterations) ** 3;
    if (next > score && random() > Math.exp((score - next) / temperature)) {
      [order[a], order[b]] = [order[b], order[a]];
      continue;
    }
    score = next;
    if (score < minimum) {
      minimum = score;
      best = order.slice();
    }
  }
  return Object.fromEntries(nodes.map(({ id }, i) => {
    const slot = slots[best[i]];
    return [id, { x: slot.x * stepX, y: slot.y * stepY }];
  }));
}

export function networkBends(a: Point, b: Point, card: Size): Point[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal = Math.abs(dx) > Math.abs(dy);
  const major = horizontal ? dx : dy;
  const minor = horizontal ? dy : dx;
  const length = horizontal ? card.width : card.height;
  const width = horizontal ? card.height : card.width;
  if (Math.abs(major) < 2 * length || Math.abs(minor) > 1.6 * width) return [];
  const offset = Math.abs(minor) >= width ? minor / 2 : (a.x === 0 || a.y === 0 ? 0.62 : -0.62) * width;
  const lead = Math.sign(major) * length * 0.4;
  return horizontal
    ? [{ x: a.x + lead, y: a.y + offset }, { x: b.x - lead, y: a.y + offset }]
    : [{ x: a.x + offset, y: a.y + lead }, { x: a.x + offset, y: b.y - lead }];
}
