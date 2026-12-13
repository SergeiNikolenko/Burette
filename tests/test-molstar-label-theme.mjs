import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { DefaultRegistry } from '@molstar/plugin/default-registry';
import { PluginContext } from '@molstar/plugin';
import { StructureElement } from '@molstar/model/model/structure';
import { OrderedSet } from '@molstar/core/data/int';
import { setCanvasModule } from '@molstar/graphics/geo/geometry/text/font-atlas';
import { codexThemeColors } from '../apps/desktop/src/lib/codex-theme.ts';

// State integration only; real text rasterization is checked in the browser.
setCanvasModule({ createCanvas: () => ({ getContext: () => ({
  measureText: () => ({ width: 12 }), clearRect() {}, fillText() {},
  getImageData: (_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
}) }) });

const dom = new Window();
const previousDocument = globalThis.document;
globalThis.document = dom.document;
const plugin = new PluginContext({ registry: DefaultRegistry, behaviors: [] });
const source = readFileSync(new URL('../PreviewExtension/Web/viewer.js', import.meta.url), 'utf8');
const helper = ['themeTokensFor', 'resolvedCanvasBackground', 'themeCanvasHex', 'canvasBackgroundCSS',
  'canvasBackgroundColor', 'viewerHasLightBackground', 'cameraAxesParams', 'applyCameraAxesStyle',
  'isWhiteMvsColorValue', 'normalizeMolstarMvsLabels', 'applyViewerBackground']
  .map(name => source.match(new RegExp(`\\n  function ${name}\\([\\s\\S]*?\\n  \\}`, 'u'))[0]).join('');
const errors = [];
try {
  await plugin.init();
  const data = await plugin.builders.data.rawData({ data: readFileSync(new URL('../samples/mini.cif', import.meta.url), 'utf8') });
  const trajectory = await plugin.builders.structure.parseTrajectory(data, 'mmcif');
  const model = await plugin.builders.structure.createModel(trajectory);
  const structure = await plugin.builders.structure.createStructure(model);
  const loci = [0, 1, 2, 3].map(i => StructureElement.Loci(structure.data, [{ unit: structure.data.units[0], indices: OrderedSet.ofSingleton(i) }]));
  const manager = plugin.managers.structure.measurement;
  const labels = [
    await manager.addDistance(loci[0], loci[1]),
    await manager.addAngle(...loci.slice(0, 3)),
    await manager.addDihedral(...loci),
    await manager.addLabel(loci[0], { labelParams: { customText: 'CA' } }),
  ];
  const original = labels.map(label => ({ ...label.representation.cell.transform.params }));
  const structureData = structure.data;
  // Await the actual manager update launched by the synchronous background hook.
  let pending;
  let updates = 0;
  const setOptions = manager.setOptions.bind(manager);
  manager.setOptions = options => { updates++; return (pending = setOptions(options)); };
  const apply = async (background, theme, themeBackground) => {
    const transparent = background === 'transparent';
    const canvasUpdates = [];
    const bindings = {
      applyDocumentBackground() {}, applyStaticRendererTheme() {},
      activeConfig: { themeTokens: { [theme]: { background: themeBackground } } },
      canvasBackground: background,
      transparentBackground: transparent, resolveViewerTheme: () => theme,
      window: { BuretteConfig: {}, BuretteNativeViewerMenus: { themeColors: codexThemeColors } },
      debug: error => errors.push(error),
    };
    const run = new Function(...Object.keys(bindings), `${helper}; return applyViewerBackground;`)(...Object.values(bindings));
    run({ plugin: { managers: plugin.managers, canvas3d: {
      props: { camera: { helper: { axes: { name: 'off' } } } },
      setProps: props => canvasUpdates.push(props), requestDraw() {},
    } } });
    await pending;
    return canvasUpdates;
  };
  for (const [background, theme, themeBackground, canvas, color] of [
    ['graphite', 'dark', undefined, 0x111111, 0xfcfcfc],
    ['white', 'light', undefined, 0xffffff, 0x0d0d0d],
    ['black', 'light', undefined, 0x000000, 0xfcfcfc],
    ['transparent', 'light', undefined, null, 0x0d0d0d],
    ['transparent', 'dark', undefined, null, 0xfcfcfc],
    ['auto', 'light', '#000000', 0x000000, 0xfcfcfc],
    ['auto', 'dark', '#ffffff', 0xffffff, 0x0d0d0d],
    ['auto', 'dark', '#111111', 0x181818, 0xfcfcfc],
    ['auto', 'dark', undefined, 0x181818, 0xfcfcfc],
    ['auto', 'dark', '#eab308', 0xeab308, 0x0d0d0d],
    ['auto', 'light', '#0000ff', 0x0000ff, 0xfcfcfc],
    ['transparent', 'light', '#000000', null, 0xfcfcfc],
    ['transparent', 'dark', '#ffffff', null, 0x0d0d0d],
    ['white', 'dark', '#000000', 0xffffff, 0x0d0d0d],
    ['graphite', 'light', '#ffffff', 0x111111, 0xfcfcfc],
  ]) {
    const canvasUpdates = await apply(background, theme, themeBackground);
    assert.deepEqual(canvasUpdates, canvas === null
      ? [{ transparentBackground: true }]
      : [{ transparentBackground: false, renderer: { backgroundColor: canvas } }]);
    assert.deepEqual(labels.map(label => label.representation.cell.transform.params), original.map(params => ({ ...params, textColor: color })));
    const added = await manager.addDistance(loci[1], loci[2]);
    assert.equal(added.representation.cell.transform.params.textColor, color, 'new measurements inherit the current theme');
    assert.equal(structure.data, structureData, 'theme changes preserve the loaded structure');
    const previousUpdates = updates;
    await apply(background, theme, themeBackground);
    assert.equal(updates, previousUpdates, 'repeated background refreshes do not feed back into Story state updates');
  }
  assert.deepEqual(errors, []);

  const makeMvsHarness = (light) => {
    const cellMap = new Map([
      ['lbl-bg-builder', { transform: { ref: 'lbl-bg-builder', transformer: { id: 'mvs.mvs-build-primitive-shape' }, params: { kind: 'labels' } } }],
      ['lbl-bg-shape', {
        transform: { ref: 'lbl-bg-shape', parent: 'lbl-bg-builder', transformer: { id: 'mvs.shape-representation-3d' }, params: {} },
        obj: { data: {
          repr: { props: { sizeFactor: 1, background: true, backgroundOpacity: 0.5, backgroundMargin: 0.2, borderWidth: 0.15, borderColor: 0, fontWeight: 'normal' } },
          sourceData: { data: { options: { label_background_color: '#1d4ed8' }, primitives: [{ params: { kind: 'label', text: 'ECL1' } }], node: { custom: {} } } },
        } },
      }],
      ['lbl-custom-builder', { transform: { ref: 'lbl-custom-builder', transformer: { id: 'mvs.mvs-build-primitive-shape' }, params: { kind: 'labels' } } }],
      ['lbl-custom-shape', {
        transform: { ref: 'lbl-custom-shape', parent: 'lbl-custom-builder', transformer: { id: 'mvs.shape-representation-3d' }, params: {} },
        obj: { data: {
          repr: { props: { background: true, backgroundOpacity: 0.88, backgroundMargin: 0.34, borderWidth: 0, borderColor: 0, fontWeight: 'bold' } },
          sourceData: { data: { options: { label_background_color: '#0f766e' }, primitives: [{ params: { kind: 'label', text: 'DOTAM' } }], node: { custom: { molstar_label_params: { backgroundOpacity: 0.88, backgroundMargin: 0.34, borderWidth: 0, fontWeight: 'bold' } } } } },
        } },
      }],
      ['lbl-bare-builder', { transform: { ref: 'lbl-bare-builder', transformer: { id: 'mvs.mvs-build-primitive-shape' }, params: { kind: 'labels' } } }],
      ['lbl-bare-shape', {
        transform: { ref: 'lbl-bare-shape', parent: 'lbl-bare-builder', transformer: { id: 'mvs.shape-representation-3d' }, params: {} },
        obj: { data: {
          repr: { props: { background: false, backgroundOpacity: 0.5, borderWidth: 0.15, borderColor: 0, fontWeight: 'normal' } },
          sourceData: { data: { options: {}, primitives: [{ params: { kind: 'label', text: 'Zn2+' } }], node: { custom: {} } } },
        } },
      }],
      ['tree-lbl', {
        transform: {
          ref: 'tree-lbl',
          transformer: { id: 'ms-plugin.structure-representation-3d' },
          params: { colorTheme: { name: 'uniform', params: { value: 0xffffff } }, type: { name: 'mvs-custom-label', params: { background: false, borderWidth: 0.15 } } },
        },
      }],
      ['tree-colored-lbl', {
        transform: {
          ref: 'tree-colored-lbl',
          transformer: { id: 'ms-plugin.structure-representation-3d' },
          params: { colorTheme: { name: 'uniform', params: { value: 0x3b82f6 } }, type: { name: 'mvs-custom-label', params: { background: false, borderWidth: 0.15, borderColor: 0 } } },
        },
      }],
    ]);
    let commits = 0;
    const mockPlugin = {
      state: { data: {
        cells: cellMap,
        build: () => {
          const ops = [];
          const api = {
            to: ref => ({ update: fn => { ops.push([ref, fn]); return api; } }),
            commit: async () => {
              commits += 1;
              for (const [ref, fn] of ops) {
                const c = cellMap.get(ref);
                c.transform.params = fn(c.transform.params);
                if (c.obj?.data?.repr?.props) c.obj.data.repr.props = { ...c.obj.data.repr.props, ...c.transform.params };
              }
            },
          };
          return api;
        },
      } },
    };
    const runNormalize = (isLight) => {
      const bindings = {
        activeViewer: { plugin: mockPlugin },
        applyDocumentBackground() {}, applyStaticRendererTheme() {},
        activeConfig: {}, canvasBackground: isLight ? 'white' : 'black',
        transparentBackground: false, resolveViewerTheme: () => (isLight ? 'light' : 'dark'),
        window: { BuretteConfig: {}, BuretteNativeViewerMenus: { themeColors: codexThemeColors } },
        debug: error => errors.push(error),
      };
      return new Function(...Object.keys(bindings), `${helper}; return normalizeMolstarMvsLabels;`)(...Object.values(bindings))({ plugin: mockPlugin });
    };
    return { cellMap, runNormalize, getCommits: () => commits };
  };

  const mvs = makeMvsHarness(true);
  await mvs.runNormalize(true);
  assert.equal(mvs.getCommits(), 1);
  assert.equal(mvs.cellMap.get('lbl-bg-shape').obj.data.repr.props.backgroundOpacity, 1);
  assert.equal(mvs.cellMap.get('lbl-bg-shape').obj.data.repr.props.borderWidth, 0);
  assert.equal(mvs.cellMap.get('lbl-bg-shape').obj.data.repr.props.fontWeight, 'normal');
  assert.equal(mvs.cellMap.get('lbl-bg-shape').obj.data.repr.props.sizeFactor, 1.1);
  assert.equal(mvs.cellMap.get('lbl-custom-shape').transform.params.backgroundOpacity, undefined, 'explicit molstar_label_params stays untouched');
  assert.equal(mvs.cellMap.get('lbl-bare-shape').obj.data.repr.props.background, true, 'bare white MVS label gets opaque dark pill on light background');
  assert.equal(mvs.cellMap.get('tree-lbl').transform.params.type.params.background, true, 'white mvs-custom-label gets opaque dark pill on light background');
  assert.equal(mvs.cellMap.get('tree-colored-lbl').transform.params.type.params.borderColor, 0xffffff, 'colored mvs-custom-label gets white knockout halo on light background');
  await mvs.runNormalize(true);
  assert.equal(mvs.getCommits(), 1, 'idempotent on repeated refresh');
  await mvs.runNormalize(false);
  assert.equal(mvs.cellMap.get('lbl-bare-shape').obj.data.repr.props.background, false, 'auto light pill reverts cleanly in dark mode');
  assert.equal(mvs.cellMap.get('tree-lbl').transform.params.type.params.background, false, 'mvs-custom-label auto pill reverts cleanly in dark mode');
  assert.equal(mvs.cellMap.get('tree-colored-lbl').transform.params.type.params.borderColor, 0x0f172a, 'colored mvs-custom-label gets dark knockout halo in dark mode');
  const legacy = makeMvsHarness(false);
  const callout = legacy.cellMap.get('lbl-bg-shape').obj.data;
  Object.assign(callout.repr.props, { backgroundOpacity: 0.96, alpha: 0.98, borderWidth: 0 });
  callout.sourceData.data.options.label_opacity = 0.98;
  for (const light of [false, true, false]) {
    await legacy.runNormalize(light);
    const { alpha, backgroundOpacity, borderWidth } = callout.repr.props;
    assert.deepEqual({ alpha, backgroundOpacity, borderWidth }, { alpha: 1, backgroundOpacity: 1, borderWidth: 0 },
      'Illustrative must outline the opaque callout, not individual letter strokes on a translucent background');
  }
  assert.deepEqual(errors, []);
  console.log('Mol* label theme: existing/new distance, angle, dihedral and atom labels passed');
} finally {
  plugin.dispose();
  globalThis.document = previousDocument;
  await dom.happyDOM.close();
}
