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
  return changed ? { ...tree, transforms: nextTransforms } : tree;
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

export function installAutomaticStoryPresentation(plugin, presentation) {
  const state = plugin.state;
  const original = state.setSnapshot;
  const cache = new WeakMap();
  let stopCallouts;
  let queue = Promise.resolve();
  const belongsToStory = snapshot => Array.from(plugin.managers.snapshot.state.entries)
    .some(entry => entry.snapshot === snapshot);

  async function apply(snapshot) {
    stopCallouts?.();
    stopCallouts = undefined;
    const settings = presentation.settings();
    // Animated MVS tracks own additional frame trees. This adapter handles
    // ordinary Story steps; never silently flatten a scientific animation.
    if (settings.preset !== 'automatic' || !belongsToStory(snapshot) || !snapshot.data) {
      return original.call(state, snapshot);
    }
    if (snapshot.startAnimation || snapshot.transition?.frames?.length) {
      const prepared = settings.appearance === 'illustrative'
        ? withIllustrativeTransition(snapshot)
        : snapshot;
      const result = await original.call(state, prepared);
      await presentation.appearance(settings.appearance);
      return result;
    }
    const canvas = plugin.canvas3d;
    canvas?.pause(true);
    try {
      const cached = cache.get(snapshot);
      const data = cached?.appearance === settings.appearance ? cached.data : undefined;
      await original.call(state, {
        ...snapshot,
        data: data || { ...snapshot.data, tree: automaticTree(snapshot.data.tree, settings.appearance, snapshot.camera?.current?.radius) },
        canvas3d: undefined, structureComponentManager: undefined,
        structureFocus: undefined, camera: undefined,
        transition: undefined, startAnimation: false,
      });
      // Auto removes the authored components that MVS focus targets refer to.
      const camera = data ? cached.camera : presentation.resolveCamera(snapshot.camera);
      // Set component options BEFORE the standard provider creates geometry.
      await presentation.appearance(settings.appearance);
      if (!data) {
        await presentation.automatic();
        await bindTrajectoryCallouts(plugin);
        cache.set(snapshot, { appearance: settings.appearance, data: state.data.getSnapshot(), camera });
      }
      await presentation.camera(camera);
      stopCallouts = followStoryCallouts(plugin);
    } finally {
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
  return () => {
    stopCallouts?.();
    if (state.setSnapshot === wrapped) state.setSnapshot = original;
  };
}
