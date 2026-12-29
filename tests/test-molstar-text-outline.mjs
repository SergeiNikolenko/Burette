import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ValueCell } from '@molstar/core/util/value-cell';
import { Sphere3D } from '@molstar/core/math/geometry';
import { Vec3 } from '@molstar/core/math/linear-algebra';
import { Camera } from '@molstar/graphics/canvas3d/camera';
import { BlendState } from '@molstar/graphics/gl/render-state';
import { readMolstarModule, resolveMolstarModule } from '../scripts/molstar-source.mjs';
import {
  patchMolstarDrawTableTextFact,
  patchMolstarSceneTextTransparency,
  patchMolstarRendererTextPasses,
  patchMolstarDrawPassText,
  patchMolstarIlluminationText,
} from '../scripts/molstar-text-outline.mjs';

function toDataUrl(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
}

async function loadPatchedModule(specifier, patch, importOverrides = new Map()) {
  const resolvedPath = resolveMolstarModule(specifier);
  const moduleUrl = pathToFileURL(resolvedPath);
  const original = await readMolstarModule(specifier);
  const patched = patch(original);
  assert.throws(() => patch(patched), /changed/i, `${specifier} patch should fail closed on re-application`);
  assert.throws(() => patch('drifted upstream source'), /changed/i, `${specifier} patch should fail closed on drift`);
  const rewritten = patched.replace(/(from\s+|import\s+)(['"])([^'"]+)\2/gu, (_, prefix, _quote, target) => {
    if (importOverrides.has(target)) return `${prefix}'${importOverrides.get(target)}'`;
    const resolved = target.startsWith('@molstar/')
      ? pathToFileURL(resolveMolstarModule(target)).href
      : new URL(target, moduleUrl).href;
    return `${prefix}'${importOverrides.get(resolved) ?? resolved}'`;
  });
  const dataUrl = toDataUrl(rewritten);
  return { mod: await import(dataUrl), dataUrl, resolvedHref: moduleUrl.href };
}

function makeValues(geometryType, alpha = 1) {
  return {
    drawCount: ValueCell.create(6),
    uAlpha: ValueCell.create(alpha),
    transparencyAverage: ValueCell.create(0),
    markerAverage: ValueCell.create(0),
    emissiveAverage: ValueCell.create(0),
    uEmissive: ValueCell.create(0),
    dGeometryType: ValueCell.create(geometryType),
    uDoubleSided: ValueCell.create(false),
    instanceGrid: ValueCell.create({ cellSize: 0 }),
    uInstanceCount: ValueCell.create(1),
    boundingSphere: ValueCell.create(Sphere3D.create([0, 0, 0], 1)),
    uLod: ValueCell.create([0, 0]),
  };
}

const drawTable = await loadPatchedModule('@molstar/graphics/gl/draw-table', patchMolstarDrawTableTextFact);
const { DrawFact, getCheckFacts } = drawTable.mod;
assert.equal(DrawFact.Text, 16777216);
const textFacts = getCheckFacts(makeValues('text', 1));
const imageFacts = getCheckFacts(makeValues('image', 1));
const meshFacts = getCheckFacts(makeValues('mesh', 1));
assert.notEqual(textFacts & DrawFact.Text, 0);
assert.notEqual(textFacts & DrawFact.TextOrImage, 0);
assert.equal(imageFacts & DrawFact.Text, 0);
assert.notEqual(imageFacts & DrawFact.TextOrImage, 0);
assert.equal(meshFacts & DrawFact.Text, 0);

const rendererOverrides = new Map([[drawTable.resolvedHref, drawTable.dataUrl]]);
const rendererLoaded = await loadPatchedModule('@molstar/graphics/gl/renderer', patchMolstarRendererTextPasses, rendererOverrides);
const mockGlCtx = {
  stats: { drawLists: { replayed: 0, unplanned: 0, recorded: 0, chunksDirect: 0, chunksRecorded: 0, flushed: 0 } },
  pixelRatio: 2,
  capabilities: { depthTexture: true, fragDepth: true },
  getDrawingBufferSize: () => ({ width: 800, height: 600 }),
  resources: {
    texture: () => ({ define() {}, load() {}, attachFramebuffer() {}, detachFramebuffer() {} }),
    framebuffer: () => ({ destroy() {} }),
  },
  beginRenderPass() {},
  endRenderPass() {},
  createGlobalBindings: () => ({ invalidate() {}, setSolidInteriorCap() {} }),
  setViewport() {},
  setScissor() {},
  setRenderState() {},
  hasRenderPassStencil: () => false,
};
const renderer = rendererLoaded.mod.Renderer.create(mockGlCtx);
const makeRenderable = (id, geometryType, alpha, markerAverage = 0) => {
  const values = makeValues(geometryType, alpha);
  values.markerAverage = ValueCell.create(markerAverage);
  return {
    renderItem: { id },
    values,
    state: { disposed: false, visible: true, pickable: true, colorOnly: false, opaque: alpha === 1, writeDepth: true },
  };
};
const group = {
  renderables: [
    makeRenderable('mesh-opaque', 'mesh', 1, 0.5),
    makeRenderable('mesh-transparent', 'mesh', 0.5, 0),
    makeRenderable('text-opaque', 'text', 1, 0.5),
    makeRenderable('text-translucent', 'text', 0.82, 0),
  ],
};
const target = { hasStencil: false };
const ids = (pass) => renderer.collect(pass, group, target).map(req => req.item.id);
assert.deepEqual(ids({ name: 'opaqueNoText' }), ['mesh-opaque']);
assert.deepEqual(ids({ name: 'depthOpaqueNoText' }), ['mesh-opaque']);
assert.deepEqual(ids({ name: 'depthTransparentNoText' }), ['mesh-transparent']);
assert.deepEqual(ids({ name: 'blendedTransparentNoText' }), ['mesh-transparent']);
assert.deepEqual(ids({ name: 'wboitTransparent' }), ['mesh-transparent']);
assert.deepEqual(ids({ name: 'dpoitTransparent' }), ['mesh-transparent']);
renderer.setTransparentBackground(false);
const textOpaqueReqs = renderer.collect({ name: 'textOpaque' }, group, target);
assert.deepEqual(textOpaqueReqs.map(r => r.item.id), ['text-opaque']);
assert.equal(textOpaqueReqs[0].state.blend, undefined);
assert.equal(textOpaqueReqs[0].state.depth?.write, true);
const textAlphaReqs = renderer.collect({ name: 'textTransparent' }, group, target);
assert.deepEqual(textAlphaReqs.map(r => r.item.id), ['text-opaque', 'text-translucent']);
assert.deepEqual(textAlphaReqs[0].state.blend, BlendState.Alpha);
renderer.setTransparentBackground(true);
const textOpaqueBgReqs = renderer.collect({ name: 'textOpaque' }, group, target);
assert.deepEqual(textOpaqueBgReqs.map(r => r.item.id), ['text-opaque']);
assert.deepEqual(textOpaqueBgReqs[0].state.blend, BlendState.Premultiplied);
assert.equal(textOpaqueBgReqs[0].state.depth?.write, true);
const textPremulReqs = renderer.collect({ name: 'textTransparent' }, group, target);
assert.deepEqual(textPremulReqs.map(r => r.item.id), ['text-opaque', 'text-translucent']);
assert.deepEqual(textPremulReqs[0].state.blend, BlendState.Premultiplied);
assert.deepEqual(ids({ name: 'opaque' }), ['mesh-opaque', 'text-opaque']);
assert.deepEqual(ids({ name: 'blendedTransparent' }), ['mesh-transparent', 'text-opaque', 'text-translucent']);
assert.deepEqual(ids({ name: 'pick', variant: 'pick' }), ['mesh-opaque', 'mesh-transparent', 'text-opaque', 'text-translucent']);
assert.deepEqual(ids({ name: 'markingMask' }), ['mesh-opaque', 'text-opaque']);

const drawCalls = [];
const renderStates = [];
const stencilGlCtx = {
  ...mockGlCtx,
  hasRenderPassStencil: () => true,
  setRenderState: (state) => renderStates.push(state),
};
const stencilRenderer = rendererLoaded.mod.Renderer.create(stencilGlCtx);
const makeDrawable = (id, geometryType, alpha, solidInterior = false) => {
  const values = makeValues(geometryType, alpha);
  values.dSolidInterior = ValueCell.create(solidInterior);
  return {
    id,
    renderItem: { id },
    values,
    state: { disposed: false, visible: true, pickable: true, colorOnly: false, opaque: alpha === 1, writeDepth: true },
    render: (variant) => drawCalls.push(`${id}:${variant}`),
    cull() {},
    uncull() {},
    setBoundingSphere() {},
  };
};
const clippedGroup = {
  view: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]),
  position: new Float32Array([0,0,0]),
  direction: new Float32Array([0,0,-1]),
  up: new Float32Array([0,1,0]),
  renderables: [
    makeDrawable('clipped-mesh-opaque', 'mesh', 1, true),
    makeDrawable('clipped-mesh-transparent', 'mesh', 0.5, true),
    makeDrawable('label-text', 'text', 1, false),
  ],
};
const realCamera = new Camera({ position: Vec3.create(0, 0, 10), target: Vec3.create(0, 0, 0), up: Vec3.create(0, 1, 0) }, { x: 0, y: 0, width: 800, height: 600 });
realCamera.update();
const clippedTable = drawTable.mod.createDrawTable(clippedGroup.renderables);
for (const r of clippedGroup.renderables) clippedTable.add(r);
const clippedGroupWithTable = { ...clippedGroup, table: clippedTable };
stencilRenderer.setTransparentBackground(false);
stencilRenderer.renderTextOpaque(clippedGroup, realCamera);
assert.deepEqual(drawCalls, ['label-text:color'], 'renderTextOpaque must never redraw clipped mesh solid-interior caps');
assert.equal(renderStates.at(-1)?.blend, undefined);
drawCalls.length = 0;
renderStates.length = 0;
stencilRenderer.renderTextOpaque(clippedGroupWithTable, realCamera);
assert.deepEqual(drawCalls, ['label-text:color'], 'renderTextOpaque table path must never redraw clipped mesh caps');
drawCalls.length = 0;
renderStates.length = 0;
stencilRenderer.setTransparentBackground(true);
stencilRenderer.renderTextOpaque(clippedGroup, realCamera);
assert.deepEqual(drawCalls, ['label-text:color']);
assert.deepEqual(renderStates.at(-1)?.blend, BlendState.Premultiplied);
assert.equal(renderStates.at(-1)?.depth?.write, true);
drawCalls.length = 0;
stencilRenderer.renderTextTransparent(clippedGroup, realCamera);
assert.deepEqual(drawCalls, ['label-text:color'], 'renderTextTransparent must never redraw clipped mesh caps');

const stubRenderObjectUrl = toDataUrl([
  'export const created = [];',
  'export function createRenderable(_ctx, o, transparency) {',
  '  const calls = [];',
  '  const r = {',
  '    id: o.id, materialId: 0, initialTransparency: transparency, transparencyCalls: calls,',
  '    values: { ...o.values },',
  '    state: { disposed: false, visible: true, pickable: true, colorOnly: false, opaque: true, writeDepth: true },',
  '    getProgram: () => ({ id: 1 }),',
  '    setTransparency(v) { calls.push(v); },',
  '    update() {}, dispose() {},',
  '  };',
  '  created.push(r);',
  '  return r;',
  '}',
  'export function transferTextures() { return true; }',
].join('\n'));
const renderObjectHref = pathToFileURL(resolveMolstarModule('@molstar/graphics/gl/render-object')).href;
const sceneOverrides = new Map([[drawTable.resolvedHref, drawTable.dataUrl], [renderObjectHref, stubRenderObjectUrl]]);
const sceneLoaded = await loadPatchedModule('@molstar/graphics/gl/scene', patchMolstarSceneTextTransparency, sceneOverrides);
const stubRenderObjectMod = await import(stubRenderObjectUrl);
const scene = sceneLoaded.mod.Scene.create(mockGlCtx, 'wboit');
scene.add({ id: 1, type: 'text', values: makeValues('text', 1) });
scene.add({ id: 2, type: 'mesh', values: makeValues('mesh', 1) });
scene.commit();
const [textR, meshR] = stubRenderObjectMod.created;
assert.equal(textR.initialTransparency, 'blended');
assert.equal(meshR.initialTransparency, 'wboit');
scene.setTransparency('dpoit');
assert.deepEqual(textR.transparencyCalls, []);
assert.deepEqual(meshR.transparencyCalls, ['dpoit']);

const drawLoaded = await loadPatchedModule('@molstar/graphics/canvas3d/passes/draw', patchMolstarDrawPassText);
await loadPatchedModule('@molstar/graphics/canvas3d/passes/illumination', patchMolstarIlluminationText);
const events = [];
const drawTarget = { framebuffer: 'draw-fb' };
const postTarget = { framebuffer: 'post-fb' };
const fakeDrawPass = {
  drawTarget,
  colorTarget: { framebuffer: 'color-fb' },
  packedDepth: false,
  depthTextureOpaque: {
    attachFramebuffer: (fb, slot) => events.push(`attach:${fb}:${slot}`),
    detachFramebuffer: (fb, slot) => events.push(`detach:${fb}:${slot}`),
  },
};
const fakeBuilder = {
  drawing: true,
  begin: (t, opts) => events.push(`begin:${t.framebuffer}:${opts.label}`),
  renderer: (pass, _group, fn) => { events.push(`pass:${pass.name}`); fn(); },
};
const fakeRenderer = {
  renderTextOpaque: () => events.push('draw:textOpaque'),
  renderTextTransparent: () => events.push('draw:textTransparent'),
};
drawLoaded.mod.DrawPass.prototype._renderText.call(fakeDrawPass, fakeBuilder, {
  renderer: fakeRenderer,
  camera: {},
  scene: { hasOpaque: true, opacityAverage: 0.5, primitives: { renderables: [group.renderables[0]] } },
}, postTarget, false);
assert.deepEqual(events, [], 'skips text pass when scene has no visible text renderables');
drawLoaded.mod.DrawPass.prototype._renderText.call(fakeDrawPass, fakeBuilder, {
  renderer: fakeRenderer,
  camera: {},
  scene: { hasOpaque: true, opacityAverage: 0.5, primitives: group },
}, postTarget, false);
assert.deepEqual(events, [
  'attach:post-fb:depth',
  'begin:post-fb:text',
  'pass:textOpaque',
  'draw:textOpaque',
  'pass:textTransparent',
  'draw:textTransparent',
  'detach:post-fb:depth',
]);
events.length = 0;
drawLoaded.mod.DrawPass.prototype._renderText.call(fakeDrawPass, fakeBuilder, {
  renderer: fakeRenderer,
  camera: {},
  scene: { hasOpaque: true, opacityAverage: 0.5, primitives: group },
}, postTarget, true);
assert.deepEqual(events, [
  'begin:post-fb:text',
  'pass:textOpaque',
  'draw:textOpaque',
  'pass:textTransparent',
  'draw:textTransparent',
], 'preserves existing depth attachment when depthAttached is true');

function runPlanEyeMatrix({ transparencyMode, postprocessingOn, antialiasingOn, packedDepth, drawing, hasText }) {
  const depthState = new Map([
    ['draw-fb', true],
    ['color-fb', packedDepth],
    ['post-fb', false],
    ['transparent-fb', false],
    ['depth-opaque-fb', true],
    ['depth-transparent-fb', true],
  ]);
  const trace = [];
  let helperDepthAtBegin = null;
  const makeTarget = (name) => ({
    framebuffer: name,
    texture: `${name}-tex`,
    depthRenderbuffer: {
      attachFramebuffer: (fb) => { depthState.set(fb, true); trace.push(`rb-attach:${fb}`); },
      detachFramebuffer: (fb) => { depthState.set(fb, false); trace.push(`rb-detach:${fb}`); },
    },
  });
  const drawT = makeTarget('draw-fb');
  const colorT = makeTarget('color-fb');
  const postT = makeTarget('post-fb');
  const transT = makeTarget('transparent-fb');
  const dp = Object.create(drawLoaded.mod.DrawPass.prototype);
  Object.assign(dp, {
    transparencyMode,
    packedDepth,
    drawTarget: drawT,
    colorTarget: colorT,
    transparentColorTarget: transT,
    depthTargetOpaque: packedDepth ? makeTarget('depth-opaque-fb') : null,
    depthTargetTransparent: makeTarget('depth-transparent-fb'),
    depthTextureOpaque: {
      attachFramebuffer: (fb) => { depthState.set(fb, true); trace.push(`tex-attach:${fb}`); },
      detachFramebuffer: (fb) => { depthState.set(fb, false); trace.push(`tex-detach:${fb}`); },
    },
    wboit: {
      supported: !packedDepth,
      bind: () => trace.push('wboit:bind'),
      render: () => trace.push('wboit:eval'),
    },
    dpoit: {
      supported: !packedDepth,
      bind: () => ({}),
      bindDualDepthPeeling: () => ({}),
      renderBlendBack: () => {},
      render: () => trace.push('dpoit:eval'),
    },
    postprocessing: {
      target: postT,
      background: { isEnabled: () => false },
      render: () => trace.push('post:render'),
    },
    antialiasing: {
      target: makeTarget('aa-fb'),
      render: (_b, _cam, input, toBuf) => trace.push(`aa:${input}->${toBuf ? 'draw-fb' : 'aa-fb'}`),
    },
    dof: { target: makeTarget('dof-fb') },
    marking: { invalidate() {}, present() {} },
    graphics: { flush() {} },
    copyToDrawingBuffer: (_b, src) => trace.push(`copy:${src.framebuffer}->draw-fb`),
    _renderHelpers: () => {},
  });
  const builder = {
    drawing,
    begin: (t, opts) => {
      const fb = typeof t === 'string' ? t : t.framebuffer;
      trace.push(`begin:${fb}:${opts.label}`);
      if (opts.label === 'helpers') helperDepthAtBegin = depthState.get(fb);
    },
    renderer: (pass, _grp, fn) => {
      trace.push(`pass:${pass.name}`);
      if (drawing) fn();
    },
  };
  const noop = () => {};
  const mockRenderer = {
    props: { backgroundColor: 0 },
    light: {},
    ambientColor: [1, 1, 1],
    setViewport: noop, update: noop, prepareCull: noop, clear: noop, clearDepth: noop,
    renderOpaqueNoText: noop, renderDepthOpaqueNoText: noop, renderDepthTransparentNoText: noop,
    renderBlendedTransparentNoText: noop, renderWboitTransparent: noop, renderDpoitTransparent: noop,
    renderTextOpaque: noop, renderTextTransparent: noop,
  };
  const props = {
    volumeResolutionScale: 1,
    dpoitIterations: 1,
    postprocessing: {
      enabled: postprocessingOn || antialiasingOn,
      occlusion: { name: 'off', params: {} },
      shadow: { name: 'off', params: {} },
      outline: postprocessingOn ? { name: 'on', params: { includeTransparent: true } } : { name: 'off', params: {} },
      dof: { name: 'off', params: {} },
      antialiasing: antialiasingOn ? { name: 'fxaa', params: {} } : { name: 'off', params: {} },
      sharpening: { name: 'off', params: {} },
      background: { variant: { name: 'off', params: {} } },
      bloom: { name: 'off', params: {} },
    },
    marking: { enabled: false },
  };
  const mockScene = {
    hasOpaque: true,
    opacityAverage: 0.5,
    emissiveAverage: 0,
    volumes: { renderables: [] },
    primitives: { renderables: hasText ? group.renderables : [group.renderables[0]] },
  };
  dp.planEye(builder, { renderer: mockRenderer, camera: { disabled: false, viewport: { x: 0, y: 0, width: 100, height: 100 } }, scene: mockScene, frame: {} }, true, false, props, true, false);
  return { trace, helperDepthAtBegin };
}

const fxaaBlended = runPlanEyeMatrix({ transparencyMode: 'blended', postprocessingOn: false, antialiasingOn: true, packedDepth: false, drawing: true, hasText: true });
const textIdx = fxaaBlended.trace.indexOf('begin:color-fb:text');
const aaIdx = fxaaBlended.trace.indexOf('aa:color-fb-tex->draw-fb');
assert.ok(textIdx >= 0, `expected text to render into color-fb before FXAA, got ${JSON.stringify(fxaaBlended.trace)}`);
assert.ok(aaIdx > textIdx, `expected FXAA to read color-fb after text pass, got ${JSON.stringify(fxaaBlended.trace)}`);

for (const transparencyMode of ['blended', 'wboit', 'dpoit']) {
  for (const postprocessingOn of [false, true]) {
    for (const packedDepth of transparencyMode === 'blended' ? [false, true] : [false]) {
      const prep = runPlanEyeMatrix({ transparencyMode, postprocessingOn, antialiasingOn: true, packedDepth, drawing: false, hasText: false });
      const drawNoText = runPlanEyeMatrix({ transparencyMode, postprocessingOn, antialiasingOn: true, packedDepth, drawing: true, hasText: false });
      const drawWithText = runPlanEyeMatrix({ transparencyMode, postprocessingOn, antialiasingOn: true, packedDepth, drawing: true, hasText: true });
      assert.equal(prep.helperDepthAtBegin, drawNoText.helperDepthAtBegin, `prepare/draw(no-text) helper depth mismatch for ${transparencyMode} pp=${postprocessingOn} packed=${packedDepth}`);
      assert.equal(prep.helperDepthAtBegin, drawWithText.helperDepthAtBegin, `prepare/draw(with-text) helper depth mismatch for ${transparencyMode} pp=${postprocessingOn} packed=${packedDepth}`);
      if (packedDepth) {
        assert.equal(drawWithText.helperDepthAtBegin, true, `packedDepth helper depth must stay attached for pp=${postprocessingOn}`);
      }
    }
  }
}

const webBundle = readFileSync(new URL('../PreviewExtension/Web/molstar.js', import.meta.url), 'utf8');
const pluginBundle = readFileSync(new URL('../plugins/burette-agent/preview-web/molstar.js', import.meta.url), 'utf8');
assert.equal(webBundle, pluginBundle, 'plugin preview-web molstar.js must match PreviewExtension/Web/molstar.js');
for (const token of ['opaqueNoText', 'depthOpaqueNoText', 'depthTransparentNoText', 'textOpaque', 'textTransparent']) {
  assert.ok(webBundle.includes(token), `molstar.js bundle missing ${token}`);
}
console.log('Mol* text outline pass: DrawFact.Text, renderer pass split, blended Scene transparency and post-outline DrawPass passed');
