import assert from "node:assert/strict";
import { compactNetwork, networkBends } from "../apps/desktop/src/components/editor-area/page-kinds/fep-network-layout.ts";

const nodes = Array.from({ length: 16 }, (_, index) => ({ id: String(index) }));
const edges = nodes.slice(1).map(({ id }, i) => ({ source: nodes[i].id, target: id }));
const data = { nodes, edges };
const card = { width: 232, height: 220 };

for (const stage of [{ width: 510, height: 500 }, { width: 1200, height: 450 }]) {
  const positions = compactNetwork(data, stage, card);
  assert.deepEqual(positions, compactNetwork(data, stage, card));
  const points = nodes.map(node => positions[node.id]);
  for (const [i, a] of points.entries()) {
    for (const b of points.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= card.width || Math.abs(a.y - b.y) >= card.height, "cards must not overlap");
    }
  }
  const columns = new Set(points.map(p => p.x)).size;
  const rows = new Set(points.map(p => p.y)).size;
  if (stage.width === 510) assert.deepEqual([columns, rows], [4, 4]);
  else assert.ok(columns > rows);
}

const bends = networkBends({ x: 0, y: 0 }, { x: 600, y: 0 }, card);
assert.equal(bends.length, 2);
assert.ok(bends.every(p => p.y > card.height / 2 && p.y < 282 - card.height / 2), "route through the gutter");
