import { ValueCell } from '@molstar/core/util';
import { MarkerAction } from '@molstar/core/util/marker-action';

export function pairedCallout(parts) {
  if (parts?.length !== 2) return;
  const tube = parts.find(part => part.params?.kind === 'tube')?.params;
  const label = parts.find(part => part.params?.kind === 'label')?.params;
  const anchor = label?.position;
  if (!tube || !Array.isArray(anchor) || anchor.length !== 3 || !anchor.every(Number.isFinite)) return;
  const matches = point => Array.isArray(point) && anchor.every((value, i) => value === point[i]);
  if (matches(tube.start)) return { label, tube, endpoint: 'end' };
  if (matches(tube.end)) return { label, tube, endpoint: 'start' };
}

function resolveCallout(cell) {
  const data = cell?.obj?.data;
  const ctx = data?.sourceData?.data;
  const props = data?.repr?.props;
  const values = data?.repr?.renderObjects?.[0]?.values;
  if (!props?.background || props.attachment !== 'middle-center' || props.tether
    || !ctx?.options?.label_background_color || ctx.options.instances
    || ctx.node?.custom?.molstar_label_params || values?.aTexCoord?.ref.value[0] !== 10) return;
  const pair = pairedCallout(ctx.primitives);
  if (!pair) return;
  const { label, tube, endpoint } = pair;
  const target = tube[endpoint];
  const point = Array.isArray(target) ? target : ctx.positionCache?.get(JSON.stringify(target))?.[1]?.center;
  if (!point || !(tube.radius > 0 && label.label_size > 0)) return;
  const anchor = label.position;
  return { anchor, point, label, tube, props, values };
}

function positionCallout(camera, { anchor, label, props, values }, z, nearest) {
  const { viewport, position, scale } = camera;
  if (!(z > camera.near / scale && viewport.width > 0 && viewport.height > 0)) return;

  const perspective = camera.state.mode === 'perspective';
  const range = perspective ? Math.hypot(...anchor.map((v, i) => position[i] - v)) : z;
  const base = values.aDepth.ref.value[0] * 0.95;
  const clearance = range * 0.004;
  const front = Math.max(camera.near / scale + clearance, nearest - clearance);
  const lift = Math.max(base, (z - front) * range / z);
  const factor = perspective ? (range - lift) / (range - base) : 1;
  if (!(range > base && factor > 0 && Number.isFinite(factor))) return;
  const center = camera.project([], anchor.map(v => v * scale));
  const pixel = 2 / (center[3] * viewport.width * Math.abs(camera.projection[0]) * scale)
    * (perspective ? (range - lift) / range : 1);
  const size = props.sizeFactor * factor;
  // The first four text vertices are the actual font atlas background quad.
  const mapping = values.aMapping.ref.value;
  const place = (coordinate, extent, min, max) => {
    const inset = Math.max(0, Math.min(extent * 0.02, 12, coordinate, extent - coordinate));
    const low = (inset - coordinate) * pixel - min * size * label.label_size;
    const high = (extent - inset - coordinate) * pixel - max * size * label.label_size;
    if (low > high) return 0;
    const limit = extent * 0.17 * pixel;
    return Math.max(-limit, Math.min(limit, Math.max(low, Math.min(0, high))));
  };
  ValueCell.updateIfChanged(values.uOffsetZ, lift - base);
  ValueCell.updateIfChanged(values.uSizeFactor, size);
  ValueCell.updateIfChanged(values.uOffsetX, place(center[0] - viewport.x, viewport.width, mapping[0], mapping[4]));
  ValueCell.updateIfChanged(values.uOffsetY, place(viewport.height - center[1] + viewport.y, viewport.height, mapping[3], mapping[1]));
}

export function followStoryCallouts(plugin) {
  const camera = plugin.canvas3d?.camera;
  const state = plugin.state.data;
  if (!camera?.changed || !state?.cells) return;
  const refs = [];
  const leaders = [];
  const markers = new Map();
  const syncMarkers = () => {
    for (const ref of leaders) {
      const data = state.cells.get(ref)?.obj?.data;
      const ctx = data?.sourceData?.data;
      const repr = data?.repr;
      if (!repr || !ctx?.options?.label_background_color || !pairedCallout(ctx.primitives)) continue;
      if (markers.get(ref)?.repr !== repr) markers.set(ref, { repr, markerActions: repr.state.markerActions });
      if (repr.state.markerActions !== MarkerAction.None) repr.setState({ markerActions: MarkerAction.None });
    }
  };
  for (const { transform } of state.cells.values()) {
    if (transform.transformer.id !== 'mvs.shape-representation-3d') continue;
    const kind = state.cells.get(transform.parent)?.transform.params?.kind;
    if (kind === 'labels') refs.push(transform.ref);
    if (kind === 'mesh') leaders.push(transform.ref);
  }
  if (!refs.length) return;
  const update = () => {
    const { position, view } = camera;
    const depth = p => (position[0] - p[0]) * view[2] + (position[1] - p[1]) * view[6] + (position[2] - p[2]) * view[10];
    const visible = [];
    let nearest = Infinity;
    for (const ref of refs) {
      const cell = state.cells.get(ref);
      if (cell?.state?.isHidden) continue;
      const item = resolveCallout(cell);
      if (!item) continue;
      const z = depth(item.anchor);
      const end = depth(item.point);
      if (!(z > 0 && end > 0)) continue;
      nearest = Math.min(nearest, Math.min(z, end) - item.tube.radius);
      visible.push({ item, z });
    }
    for (const { item, z } of visible) positionCallout(camera, item, z, nearest);
  };
  const refresh = () => {
    syncMarkers();
    update();
  };
  refresh();
  const view = camera.changed.subscribe(update);
  const scene = state.events.changed.subscribe(refresh);
  return () => {
    view.unsubscribe();
    scene.unsubscribe();
    for (const [ref, { repr, markerActions }] of markers) {
      if (state.cells.get(ref)?.obj?.data?.repr === repr) repr.setState({ markerActions });
    }
  };
}
