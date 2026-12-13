import { StructureElement } from '@molstar/model/model/structure';
import { PluginCommands } from '@molstar/plugin/commands';
import { getCellBoundingSphere } from '@molstar/plugin/state/manager/focus-camera/focus-object';
import { installAutomaticStoryPresentation } from './molstar-story-presentation.mjs';
import { installStoryReadout } from './molstar-story-readout.mjs';
import { describeStoryScene } from './molstar-story-tree.mjs';

export const BuretteStory = {
  describeScene: describeStoryScene,
  installReadout: installStoryReadout,
  highlight(plugin, refs) {
    return refs.length
      ? PluginCommands.Interactivity.Object.Highlight(plugin, { state: plugin.state.data, ref: refs })
      : PluginCommands.Interactivity.ClearHighlights(plugin);
  },
  install: installAutomaticStoryPresentation,
  async automatic(plugin) {
    const representations = new Map();
    for (const { transform, params } of plugin.state.data.cells.values()) {
      if (transform.transformer.id !== 'ms-plugin.structure-representation-3d' || !params?.values?.type) continue;
      if (!representations.has(transform.parent)) representations.set(transform.parent, new Set());
      representations.get(transform.parent).add(params.values.type.name);
    }
    const collectTagged = tag => {
      const matched = [];
      for (const cell of plugin.state.data.cells.values()) {
        if (!cell.transform.tags?.includes(tag) || !(cell.obj?.data?.elementCount > 0)) continue;
        if (representations.size) {
          matched.push({ component: cell.transform.ref, types: representations.get(cell.transform.ref) });
          continue;
        }
        const parent = plugin.helpers.substructureParent.get(cell.obj.data);
        if (!parent?.obj?.data) continue;
        const loci = StructureElement.Loci.remap(StructureElement.Loci.all(cell.obj.data), parent.obj.data);
        if (!StructureElement.Loci.isEmpty(loci)) matched.push({ parentRef: parent.transform.ref, loci });
      }
      return matched;
    };
    const environments = collectTagged('mvs-ref:burette-environment');
    const targets = collectTagged('mvs-ref:burette-focus-target');
    const surfaces = collectTagged('mvs-ref:burette-surface');
    if (!representations.size) {
      const provider = plugin.builders.structure.representation.resolveProvider('preset-structure-representation-auto');
      if (!provider) throw new Error('The standard Mol* Auto preset is unavailable.');
      await plugin.managers.structure.component.applyPreset(
        plugin.managers.structure.hierarchy.selection.structures, provider);
    }
    const options = plugin.managers.structure.component.state.options;
    // Render exact curated environment residues with Mol*'s click-to-focus
    // surroundings geometry and native non-covalent interactions.
    for (const [index, entry] of environments.entries()) {
      const component = entry.component ?? await plugin.builders.structure.tryCreateComponentFromExpression(
        entry.parentRef,
        StructureElement.Bundle.toExpression(StructureElement.Bundle.fromLoci(entry.loci)),
        index === 0 ? 'burette-story-environment' : `burette-story-environment-${index}`,
        { label: 'Residue environment', tags: ['burette-story-environment'] });
      if (component && !entry.types?.has('ball-and-stick')) {
        await plugin.builders.structure.representation.addRepresentation(component, {
          type: 'ball-and-stick',
          size: 'physical',
          typeParams: {
            sizeFactor: 0.16,
            excludeTypes: ['hydrogen-bond', 'metal-coordination'],
            ignoreLight: options.ignoreLight,
          },
        });
      }
      if (component) {
        await plugin.builders.structure.representation.addRepresentation(component, {
          type: 'interactions',
          typeParams: { ignoreLight: options.ignoreLight },
        });
      }
    }
    for (const [index, entry] of targets.entries()) {
      const component = entry.component ?? await plugin.builders.structure.tryCreateComponentFromExpression(
        entry.parentRef,
        StructureElement.Bundle.toExpression(StructureElement.Bundle.fromLoci(entry.loci)),
        index === 0 ? 'burette-story-focus-target' : `burette-story-focus-target-${index}`,
        { label: 'Focus target', tags: ['burette-story-focus-target'] });
      if (component && !entry.types?.has('ball-and-stick')) {
        await plugin.builders.structure.representation.addRepresentation(component, {
          type: 'ball-and-stick',
          size: 'physical',
          typeParams: {
            sizeFactor: 0.22,
            sizeAspectRatio: 0.73,
            adjustCylinderLength: true,
            excludeTypes: ['hydrogen-bond', 'metal-coordination'],
            ignoreLight: options.ignoreLight,
          },
        });
      }
    }
    for (const [index, entry] of surfaces.entries()) {
      const component = entry.component ?? await plugin.builders.structure.tryCreateComponentFromExpression(
        entry.parentRef,
        StructureElement.Bundle.toExpression(StructureElement.Bundle.fromLoci(entry.loci)),
        index === 0 ? 'burette-story-surface' : `burette-story-surface-${index}`,
        { label: 'Context surface', tags: ['burette-story-surface'] });
      if (component && !entry.types?.has('molecular-surface')) {
        await plugin.builders.structure.representation.addRepresentation(component, {
          type: 'molecular-surface',
          size: 'physical',
          typeParams: { alpha: 0.2, ignoreLight: options.ignoreLight },
        });
      }
    }
  },
  // MVS focus nodes target authored components, which Auto replaces. Freeze
  // them into explicit spheres while those components still exist; a target
  // whose cell is gone falls back to the whole scene.
  resolveCamera(plugin, camera) {
    if (!camera?.focus?.targets) return camera;
    const targets = camera.focus.targets.flatMap(target => {
      if (target.targetRef === undefined) return [target];
      const sphere = plugin.state.data.cells.has(target.targetRef)
        ? getCellBoundingSphere(plugin, target.targetRef)
        : undefined;
      if (!sphere) return [];
      return [{
        center: target.center ?? sphere.center,
        radius: target.radius ?? sphere.radius * (target.radiusFactor ?? 1) + (target.extraRadius ?? 0),
      }];
    });
    return { ...camera, focus: { ...camera.focus, targets } };
  },
  async camera(plugin, camera) {
    const durationMs = camera?.transitionStyle === 'animate' ? camera.transitionDurationInMs : 0;
    if (camera?.current) await PluginCommands.Camera.Reset(plugin, { snapshot: camera.current, durationMs });
    else if (camera?.focus) await PluginCommands.Camera.FocusObject(plugin, { ...camera.focus, durationMs });
  },
};
