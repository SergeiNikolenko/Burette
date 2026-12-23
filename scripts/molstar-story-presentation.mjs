import { hashMurmur128o } from '@molstar/core/data/util/hash-functions';
import { storyViews } from './molstar-story-views.mjs';
import { followStoryCallouts, pairedCallout } from './molstar-story-callouts.mjs';
import { bindTrajectoryCallouts } from './molstar-story-trajectory.mjs';

// Adapt only snapshots owned by the current MVS Story. The source snapshots
// remain intact, so choosing another preset never destroys the authored data.
function styleCallout(transform) {
  const node = transform.params?.node;
  const parts = node?.children;
  if (!node?.params?.label_background_color || node.custom?.molstar_mesh_params) return transform;
  const pair = pairedCallout(parts);
  if (!pair) return transform;
  const { label, tube } = pair;
  const radius = label.label_size * 0.085;
  if (!(tube.radius > 0 && tube.radius < radius && Number.isFinite(radius))) return transform;
  const children = parts.map(part => part.params === tube ? { ...part, params: { ...tube, radius } } : part);
  return { ...transform, params: { ...transform.params, node: { ...node, children } } };
}

function styleTree(tree, illustrative, cameraRadius) {
  const transforms = tree?.transforms;
  if (!Array.isArray(transforms)) return tree;
  const minBondRadius = illustrative && Number.isFinite(cameraRadius) ? Math.min(cameraRadius / 250, 0.13) : 0;
  const litPrimitiveParents = new Set();
  for (const transform of transforms) {
    if (transform?.transformer === 'mvs.mvs-build-primitive-shape'
      && (transform.params?.kind === 'mesh' || transform.params?.kind === 'lines')) {
      litPrimitiveParents.add(transform.ref);
    }
  }
  let changed = false;
  const nextTransforms = transforms.map(transform => {
    if (transform?.transformer === 'mvs.mvs-inline-primitive-data') {
      const styled = styleCallout(transform);
      if (styled !== transform) changed = true;
      return styled;
    }
    if (transform?.transformer === 'ms-plugin.structure-representation-3d'
      && transform.params?.type && transform.params.type.name !== 'label') {
      const { type, sizeTheme } = transform.params;
      const mvsSticks = type.name === 'ball-and-stick' && type.params?.sizeFactor === 0.5
        && sizeTheme?.name === 'uniform';
      const scale = sizeTheme?.params?.value;
      const slim = mvsSticks && scale === 1;
      const bondRatio = mvsSticks && type.params.sizeAspectRatio === 0.5 && scale > 0 && scale < 1
        ? Math.min(2 / 3, minBondRadius / (scale * type.params.sizeFactor)) : 0;
      const flat = illustrative && type.params?.ignoreLight !== true;
      if (!slim && !flat && bondRatio <= 0.5) return transform;
      changed = true;
      return {
        ...transform,
        params: {
          ...transform.params,
          type: { ...type, params: {
            ...type.params, ...(flat && { ignoreLight: true }),
            ...(slim && { sizeFactor: 0.27, sizeAspectRatio: 0.42 }),
            ...(bondRatio > 0.5 && { sizeAspectRatio: bondRatio }),
          } },
        },
      };
    }
    if (illustrative && String(transform?.transformer || '').endsWith('shape-representation-3d') && litPrimitiveParents.has(transform.parent)) {
      if (transform.params?.ignoreLight === true) return transform;
      changed = true;
      return { ...transform, params: { ...(transform.params || {}), ignoreLight: true } };
    }
    return transform;
  });
  if (!changed) return tree;
  for (const [index, node] of nextTransforms.entries()) {
    if (node !== transforms[index] && node.version) node.version = hashMurmur128o(node.params);
  }
  return { ...tree, transforms: nextTransforms };
}

function withIllustrativeTransition(snapshot) {
  const frames = snapshot.transition?.frames;
  let changed = false;
  const radius = snapshot.camera?.current?.radius;
  const nextTree = snapshot.data?.tree ? styleTree(snapshot.data.tree, true, radius) : snapshot.data?.tree;
  const nextData = nextTree !== snapshot.data?.tree ? (changed = true, { ...snapshot.data, tree: nextTree }) : snapshot.data;
  let nextTransition = snapshot.transition;
  if (Array.isArray(frames) && frames.length) {
    let framesChanged = false;
    const nextFrames = frames.map(frame => {
      const tree = frame?.data?.tree;
      if (!tree) return frame;
      const updatedTree = styleTree(tree, true, radius);
      if (updatedTree === tree) return frame;
      framesChanged = true;
      return { ...frame, data: { ...frame.data, tree: updatedTree } };
    });
    if (framesChanged) {
      changed = true;
      nextTransition = { ...snapshot.transition, frames: nextFrames };
    }
  }
  return changed ? { ...snapshot, data: nextData, transition: nextTransition } : snapshot;
}

function hasAuthoredStyle(transform) {
  if (transform.transformer !== 'ms-plugin.structure-representation-3d') return false;
  const { colorTheme, type } = transform.params ?? {};
  if (type?.name === 'mvs-custom-label' || type?.params?.alpha < 1) return true;
  if (colorTheme?.name === 'uniform') {
    // MolViewSpec compiles an omitted color to uniform white.
    return Number.isFinite(colorTheme.params?.value) && colorTheme.params.value !== 0xffffff;
  }
  return colorTheme?.name?.startsWith('mvs-') === true;
}

function automaticTree(tree, appearance, radius) {
  if (tree.transforms.some(hasAuthoredStyle)) {
    return styleTree(tree, appearance === 'illustrative', radius);
  }
  const removed = new Set();
  const transforms = tree.transforms.filter(transform => {
    if (transform.transformer === 'ms-plugin.structure-representation-3d' || removed.has(transform.parent)) {
      removed.add(transform.ref);
      return false;
    }
    return true;
  });
  return styleTree({ ...tree, transforms }, appearance === 'illustrative');
}

function sameScene(a, b, appearance) {
  if (!a?.camera?.current || !b.camera?.current) return false;
  const left = a.data.tree.transforms;
  const right = b.data.tree.transforms;
  return left.length === right.length && left.every((t, i) => {
    const next = right[i];
    if (appearance === 'illustrative' && t.params?.type?.name === 'ball-and-stick'
      && t.params.sizeTheme?.params?.value < 1 && a.camera.current.radius !== b.camera.current.radius) return false;
    return t.version && t.version === next.version && t.ref === next.ref
      && t.parent === next.parent && t.transformer === next.transformer
      && JSON.stringify([t.tags, t.state, t.dependsOn]) === JSON.stringify([next.tags, next.state, next.dependsOn]);
  });
}

export function installAutomaticStoryPresentation(plugin, presentation) {
  const state = plugin.state;
  const original = state.setSnapshot;
  const cache = new WeakMap();
  const views = storyViews(plugin);
  let active;
  let first;
  const flags = state.data.events?.cell?.stateUpdated?.subscribe(() => {
    if (active) active.edited = true;
  });
  let stopCallouts;
  let disposed = false;
  let queue = Promise.resolve();
  const belongsToStory = snapshot => Array.from(plugin.managers.snapshot.state.entries)
    .some(entry => entry.snapshot === snapshot);

  async function apply(snapshot) {
    if (disposed) return;
    const settings = presentation.settings();
    let previous = active;
    active = undefined;
    views.leave();
    const entries = plugin.managers.snapshot.state.entries;
    const root = entries.first?.()?.snapshot ?? entries[0]?.snapshot;
    if (first !== root) {
      first = root;
      previous = undefined;
      views.clear();
    }
    stopCallouts?.();
    stopCallouts = undefined;
    if (!snapshot.data?.tree || !belongsToStory(snapshot)) return original.call(state, snapshot);
    if (previous && settings.preset === 'automatic' && previous.scene.appearance === settings.appearance
      && !presentation.changingPreset?.() && (previous.edited || previous.tree !== state.data.tree)) {
      previous.scene.data = state.data.getSnapshot();
    }
    const animated = snapshot.startAnimation || snapshot.transition?.frames?.length;
    const saved = !animated && views.enter(snapshot);
    if (settings.preset !== 'automatic') {
      return original.call(state, saved ? { ...snapshot, camera: saved } : snapshot);
    }
    if (animated) {
      const prepared = settings.appearance === 'illustrative'
        ? withIllustrativeTransition(snapshot)
        : snapshot;
      const result = await original.call(state, prepared);
      if (disposed) return result;
      await presentation.appearance(settings.appearance);
      return result;
    }
    const canvas = plugin.canvas3d;
    const holdView = saved && canvas?.props?.camera?.manualReset === false;
    canvas?.pause(true);
    try {
      if (holdView) canvas.setProps({ camera: { manualReset: true } }, true);
      const { appearance } = settings;
      const cached = cache.get(snapshot);
      const shared = previous?.scene.appearance === appearance && sameScene(previous.snapshot, snapshot, appearance);
      let scene = cached?.scene.appearance === appearance ? cached.scene : shared ? previous.scene : undefined;
      const reuse = scene && scene === previous?.scene && previous.snapshot !== snapshot
        && !snapshot.custom && !snapshot.onLoadMarkdownCommands && !snapshot.behaviour
        && !snapshot.structureSelection && !snapshot.interactivity && !snapshot.animation
        && !snapshot.canvas3dContext && !state.animation?.isAnimating && !presentation.changingPreset?.();
      if (!reuse) {
        await original.call(state, {
          ...snapshot,
          data: scene?.data ?? { ...snapshot.data, tree: automaticTree(snapshot.data.tree, appearance, snapshot.camera?.current?.radius) },
          canvas3d: undefined, structureComponentManager: undefined,
          structureFocus: undefined, camera: undefined,
          transition: undefined, startAnimation: false,
        });
      }
      if (disposed) return;
      const camera = cached && cached.scene === scene ? cached.camera : presentation.resolveCamera(snapshot.camera);
      if (!reuse) await presentation.appearance(appearance);
      if (disposed) return;
      if (!scene) {
        await presentation.automatic();
        if (disposed) return;
        await bindTrajectoryCallouts(plugin);
        if (disposed) return;
        scene = { appearance, data: state.data.getSnapshot() };
      }
      cache.set(snapshot, { scene, camera });
      const target = saved || (camera && snapshot.camera?.transitionStyle && camera !== snapshot.camera
        ? { ...camera, transitionStyle: snapshot.camera.transitionStyle, transitionDurationInMs: snapshot.camera.transitionDurationInMs }
        : camera);
      if (!reuse || !saved) await presentation.camera(target);
      if (disposed) return;
      if (saved && !reuse) {
        canvas?.commit?.(true);
        canvas?.camera?.transition?.complete();
      }
      active = { snapshot, scene, tree: state.data.tree };
      stopCallouts = followStoryCallouts(plugin);
    } finally {
      if (holdView) canvas.setProps({ camera: { manualReset: false } }, true);
      canvas?.resume();
      canvas?.requestDraw();
    }
  }

  const wrapped = snapshot => {
    const task = queue.then(() => apply(snapshot));
    queue = task.catch(() => {});
    return task;
  };
  state.setSnapshot = wrapped;
  const dispose = () => {
    disposed = true;
    stopCallouts?.();
    stopCallouts = undefined;
    flags?.unsubscribe();
    views.dispose();
    if (state.setSnapshot === wrapped) state.setSnapshot = original;
  };
  dispose.resetView = views.reset;
  return dispose;
}
