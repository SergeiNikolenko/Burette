import { ValueCell } from '@molstar/core/util';
import { MarkerAction } from '@molstar/core/util/marker-action';

const calloutBounds = new WeakMap();

export function pickStoryCallout(plugin, page) {
  if (!Number.isFinite(page?.[0]) || !Number.isFinite(page[1])) return;
  const ratio = plugin.canvas3d?.input?.pixelRatio || 1;
  const x = page[0] * ratio;
  const y = page[1] * ratio;
  for (const box of calloutBounds.get(plugin) || []) {
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
    const repr = box.repr;
    const object = repr.renderObjects[0];
    if (!object?.state.visible) continue;
    return repr.getLoci({ objectId: object.id, groupId: object.values.aGroup.ref.value[0], instanceId: 0 });
  }
}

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
  if (!props?.background || !ctx?.options?.label_background_color || ctx.options.instances
    || values?.aTexCoord?.ref.value[0] !== 10 || props.alpha === 0) return;
  const pair = pairedCallout(ctx.primitives);
  if (!pair || props.attachment !== 'middle-center' || props.tether || ctx.node?.custom?.molstar_label_params) {
    const label = pair?.label ?? (ctx.primitives.length === 1 && ctx.primitives[0].params);
    if (label?.kind !== 'label' || !(label.label_size > 0)) return;
    const anchor = Array.from(values.aPosition.ref.value.subarray(0, 3));
    return { anchor, label, props, values, repr: data.repr };
  }
  const { label, tube, endpoint } = pair;
  const target = tube[endpoint];
  const point = Array.isArray(target) ? target : ctx.positionCache?.get(JSON.stringify(target))?.[1]?.center;
  if (!point || !(tube.radius > 0 && label.label_size > 0)) return;
  const anchor = label.position;
  return { anchor, point, label, tube, props, values, repr: data.repr };
}

function positionCallout(camera, { anchor, label, props, values, repr, tube }, z, nearest) {
  const { viewport, position, scale } = camera;
  if (!(z > camera.near / scale && viewport.width > 0 && viewport.height > 0)) return;

  const perspective = camera.state.mode === 'perspective';
  const range = perspective ? Math.hypot(...anchor.map((v, i) => position[i] - v)) : z;
  const base = values.aDepth.ref.value[0] * 0.95;
  const clearance = range * 0.004;
  const front = Math.max(camera.near / scale + clearance, nearest - clearance);
  const lift = tube ? Math.max(base, (z - front) * range / z) : base + values.uOffsetZ.ref.value;
  const factor = perspective && tube ? (range - lift) / (range - base) : 1;
  if (!(range > base && factor > 0 && Number.isFinite(factor))) return;
  const center = camera.project([], anchor.map(v => v * scale));
  const pixel = 2 / (center[3] * viewport.width * Math.abs(camera.projection[0]) * scale)
    * (perspective ? (range - lift) / range : 1);
  const size = tube ? props.sizeFactor * factor : values.uSizeFactor.ref.value;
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
  if (tube) {
    ValueCell.updateIfChanged(values.uOffsetZ, lift - base);
    ValueCell.updateIfChanged(values.uSizeFactor, size);
    ValueCell.updateIfChanged(values.uOffsetX, place(center[0] - viewport.x, viewport.width, mapping[0], mapping[4]));
    ValueCell.updateIfChanged(values.uOffsetY, place(viewport.height - center[1] + viewport.y, viewport.height, mapping[3], mapping[1]));
  }
  const dx = values.uOffsetX.ref.value;
  const dy = values.uOffsetY.ref.value;
  const extent = size * label.label_size;
  return {
    repr,
    left: center[0] + (dx + mapping[0] * extent) / pixel,
    right: center[0] + (dx + mapping[4] * extent) / pixel,
    top: center[1] - (dy + mapping[1] * extent) / pixel,
    bottom: center[1] - (dy + mapping[3] * extent) / pixel,
  };
}

export function followStoryCallouts(plugin) {
  const camera = plugin.canvas3d?.camera;
  const state = plugin.state.data;
  if (!camera?.changed || !state?.cells) return;
  const refs = new Set();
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
    if (kind === 'labels') refs.add(transform.ref);
    if (kind === 'mesh') leaders.push(transform.ref);
  }
  if (!refs.size) return;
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
      if (item.tube) {
        const end = depth(item.point);
        if (!(z > 0 && end > 0)) continue;
        nearest = Math.min(nearest, Math.min(z, end) - item.tube.radius);
      }
      visible.push({ item, z });
    }
    const bounds = [];
    for (const { item, z } of visible) {
      const box = positionCallout(camera, item, z, nearest);
      if (box) bounds.push(box);
    }
    calloutBounds.set(plugin, bounds);
  };
  const refresh = () => {
    syncMarkers();
    update();
  };
  refresh();
  const view = camera.changed.subscribe(update);
  const scene = state.events.changed.subscribe(refresh);
  let pending = false;
  const visibility = state.events.cell?.stateUpdated?.subscribe(({ ref }) => {
    if (pending || !refs.has(ref)) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (!visibility.closed) update();
    });
  });
  return () => {
    calloutBounds.delete(plugin);
    visibility?.unsubscribe();
    view.unsubscribe();
    scene.unsubscribe();
    for (const [ref, { repr, markerActions }] of markers) {
      if (state.cells.get(ref)?.obj?.data?.repr === repr) repr.setState({ markerActions });
    }
  };
}
