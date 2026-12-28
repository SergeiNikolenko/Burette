import { molstarPatchPlugin } from './molstar-source.mjs';

function replaceOnce(source, target, replacement, label) {
  if (source.split(target).length !== 2) {
    throw new Error(`Mol* text pass layout changed (${label}); review before vendoring.`);
  }
  return source.replace(target, replacement);
}

export function patchMolstarDrawTableTextFact(source) {
  source = replaceOnce(
    source,
    '  DrawFact[DrawFact["Animated"] = 8388608] = "Animated";\n})(DrawFact ||= {});',
    '  DrawFact[DrawFact["Animated"] = 8388608] = "Animated";\n  DrawFact[DrawFact["Text"] = 16777216] = "Text";\n})(DrawFact ||= {});',
    'draw-table enum',
  );
  source = replaceOnce(
    source,
    '  if (geometryType === "text" || geometryType === "image")\n    f |= 512 /* TextOrImage */;',
    '  if (geometryType === "text" || geometryType === "image")\n    f |= 512 /* TextOrImage */;\n  if (geometryType === "text")\n    f |= 16777216 /* Text */;',
    'draw-table getCheckFacts',
  );
  return source;
}

export function patchMolstarSceneTextTransparency(source) {
  source = replaceOnce(
    source,
    '        const renderable = createRenderable(ctx, o, transparency, globals);',
    '        const renderable = createRenderable(ctx, o, o.type === "text" ? "blended" : transparency, globals);',
    'scene add',
  );
  source = replaceOnce(
    source,
    '        for (let i = 0, il = renderables.length;i < il; ++i) {\n          renderables[i].setTransparency(value);\n        }',
    '        for (let i = 0, il = renderables.length;i < il; ++i) {\n          if (renderables[i].values.dGeometryType.ref.value !== "text")\n            renderables[i].setTransparency(value);\n        }',
    'scene setTransparency',
  );
  return source;
}

export function patchMolstarRendererTextPasses(source) {
  source = replaceOnce(
    source,
    [
      '  const BlendedTransparentBackgroundState = {',
      '    blend: BlendState.Premultiplied,',
      '    depth: DepthNearerReadOnly',
      '  };',
    ].join('\n'),
    [
      '  const BlendedTransparentBackgroundState = {',
      '    blend: BlendState.Premultiplied,',
      '    depth: DepthNearerReadOnly',
      '  };',
      '  const TextOpaqueBackgroundState = {',
      '    blend: BlendState.Premultiplied,',
      '    depth: DepthNearer',
      '  };',
    ].join('\n'),
    'renderer TextOpaqueBackgroundState',
  );
  source = replaceOnce(
    source,
    '  const isDirectVolume = (f) => (f & DrawFact.DirectVolume) !== 0;',
    '  const isDirectVolume = (f) => (f & DrawFact.DirectVolume) !== 0;\n  const isText = (f) => (f & DrawFact.Text) !== 0;\n  const notText = (f) => (f & DrawFact.Text) === 0;',
    'renderer text predicates',
  );
  source = replaceOnce(
    source,
    [
      '    wboitTransparent: simplePassDraws("color", checkTransparent, WboitState, {',
      '      check: checkTransparentCap,',
      '      mode: "oit"',
      '    }),',
      '    dpoitTransparent: simplePassDraws("color", checkTransparent, DpoitState, {',
      '      check: checkTransparentCap,',
      '      mode: "oit"',
      '    })',
    ].join('\n'),
    [
      '    depthOpaqueNoText: { ...simplePassDraws("depth", checkOpaque, OpaqueState, { mode: "opaque" }), select: notText },',
      '    depthTransparentNoText: { ...simplePassDraws("depth", checkTransparent, OpaqueState, { check: checkTransparentCap, mode: "opaque" }), select: notText },',
      '    opaqueNoText: { ...simplePassDraws("color", checkOpaque, OpaqueState, { mode: "opaque" }), select: notText },',
      '    blendedTransparentNoText: { ...createBlendedTransparentPassDraws(false), select: notText },',
      '    blendedTransparentBackgroundNoText: { ...createBlendedTransparentPassDraws(true), select: notText },',
      '    textOpaque: { variant: "color", select: isText, check: checkOpaque, draws: singleDraw(OpaqueState) },',
      '    textOpaqueBackground: { variant: "color", select: isText, check: checkOpaque, draws: singleDraw(TextOpaqueBackgroundState) },',
      '    textTransparent: { variant: "color", select: isText, check: checkTransparent, draws: singleDraw(BlendedTransparentState) },',
      '    textTransparentBackground: { variant: "color", select: isText, check: checkTransparent, draws: singleDraw(BlendedTransparentBackgroundState) },',
      '    wboitTransparent: { ...simplePassDraws("color", checkTransparent, WboitState, {',
      '      check: checkTransparentCap,',
      '      mode: "oit"',
      '    }), select: notText },',
      '    dpoitTransparent: { ...simplePassDraws("color", checkTransparent, DpoitState, {',
      '      check: checkTransparentCap,',
      '      mode: "oit"',
      '    }), select: notText }',
    ].join('\n'),
    'renderer PassDraws text split',
  );
  source = replaceOnce(
    source,
    '      case "blendedTransparent":\n        return transparentBackground ? PassDraws.blendedTransparentBackground : PassDraws.blendedTransparent;',
    [
      '      case "blendedTransparent":',
      '        return transparentBackground ? PassDraws.blendedTransparentBackground : PassDraws.blendedTransparent;',
      '      case "blendedTransparentNoText":',
      '        return transparentBackground ? PassDraws.blendedTransparentBackgroundNoText : PassDraws.blendedTransparentNoText;',
      '      case "textOpaque":',
      '        return transparentBackground ? PassDraws.textOpaqueBackground : PassDraws.textOpaque;',
      '      case "textTransparent":',
      '        return transparentBackground ? PassDraws.textTransparentBackground : PassDraws.textTransparent;',
    ].join('\n'),
    'renderer getPassDraws',
  );
  source = replaceOnce(
    source,
    '    const renderOpaque = (group, camera) => {\n      updateInternal(group, camera, null, null, 1 /* Opaque */, false);\n      drawPass(PassDraws.opaque, group);\n    };',
    [
      '    const renderOpaque = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 1 /* Opaque */, false);',
      '      drawPass(PassDraws.opaque, group);',
      '    };',
      '    const renderOpaqueNoText = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 1 /* Opaque */, false);',
      '      drawPass(PassDraws.opaqueNoText, group);',
      '    };',
      '    const renderDepthOpaqueNoText = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 1 /* Opaque */, false);',
      '      drawPass(PassDraws.depthOpaqueNoText, group);',
      '    };',
      '    const renderDepthTransparentNoText = (group, camera, depthTexture) => {',
      '      updateInternal(group, camera, depthTexture, null, 2 /* Transparent */, false);',
      '      drawPass(PassDraws.depthTransparentNoText, group);',
      '    };',
      '    const renderBlendedTransparentNoText = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 2 /* Transparent */, false);',
      '      drawPass(transparentBackground ? PassDraws.blendedTransparentBackgroundNoText : PassDraws.blendedTransparentNoText, group);',
      '    };',
      '    const renderTextOpaque = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 1 /* Opaque */, false);',
      '      drawPass(transparentBackground ? PassDraws.textOpaqueBackground : PassDraws.textOpaque, group);',
      '    };',
      '    const renderTextTransparent = (group, camera) => {',
      '      updateInternal(group, camera, null, null, 2 /* Transparent */, false);',
      '      drawPass(transparentBackground ? PassDraws.textTransparentBackground : PassDraws.textTransparent, group);',
      '    };',
    ].join('\n'),
    'renderer text methods',
  );
  source = replaceOnce(
    source,
    '      renderOpaque,\n      renderBlendedTransparent,',
    '      renderOpaque,\n      renderOpaqueNoText,\n      renderDepthOpaqueNoText,\n      renderDepthTransparentNoText,\n      renderBlendedTransparent,\n      renderBlendedTransparentNoText,\n      renderTextOpaque,\n      renderTextTransparent,',
    'renderer return object',
  );
  return source;
}

export function patchMolstarDrawPassText(source) {
  const opaqueCall = 'b.renderer({ name: "opaque" }, scene.primitives, () => renderer.renderOpaque(scene.primitives, camera));';
  if (source.split(opaqueCall).length !== 4) {
    throw new Error('Mol* DrawPass opaque call count changed; review before vendoring.');
  }
  source = source.replaceAll(
    opaqueCall,
    'b.renderer({ name: "opaqueNoText" }, scene.primitives, () => renderer.renderOpaqueNoText(scene.primitives, camera));',
  );
  const depthTransparentCall = 'b.renderer({ name: "depthTransparent" }, scene.primitives, () => renderer.renderDepthTransparent(scene.primitives, camera, this.depthTextureOpaque));';
  if (source.split(depthTransparentCall).length !== 4) {
    throw new Error('Mol* DrawPass depthTransparent call count changed; review before vendoring.');
  }
  source = source.replaceAll(
    depthTransparentCall,
    'b.renderer({ name: "depthTransparentNoText" }, scene.primitives, () => renderer.renderDepthTransparentNoText(scene.primitives, camera, this.depthTextureOpaque));',
  );
  source = replaceOnce(
    source,
    'b.renderer({ name: "depthOpaque" }, scene.primitives, () => renderer.renderDepthOpaque(scene.primitives, camera));',
    'b.renderer({ name: "depthOpaqueNoText" }, scene.primitives, () => renderer.renderDepthOpaqueNoText(scene.primitives, camera));',
    'draw depthOpaque',
  );
  const blendedCall = 'b.renderer({ name: "blendedTransparent" }, scene.primitives, () => renderer.renderBlendedTransparent(scene.primitives, camera));';
  if (source.split(blendedCall).length !== 3) {
    throw new Error('Mol* DrawPass blendedTransparent call count changed; review before vendoring.');
  }
  source = source.replaceAll(
    blendedCall,
    'b.renderer({ name: "blendedTransparentNoText" }, scene.primitives, () => renderer.renderBlendedTransparentNoText(scene.primitives, camera));',
  );
  source = replaceOnce(
    source,
    [
      '    const target = postprocessingEnabled ? this.postprocessing.target : offscreen || volumeRendering || oitEnabled || dofEnabled ? this.colorTarget : this.drawTarget;',
      '    b.begin(target, { label: "helpers" });',
      '    this._renderHelpers(b, ctx, target);',
    ].join('\n'),
    [
      '    const target = postprocessingEnabled ? this.postprocessing.target : offscreen || volumeRendering || oitEnabled || dofEnabled || antialiasingEnabled ? this.colorTarget : this.drawTarget;',
      '    const textDepthAttached = target === this.drawTarget || this.packedDepth || !oitEnabled || this.transparencyMode === "wboit" && this.wboit.supported && !postprocessingEnabled;',
      '    this._renderText(b, ctx, target, textDepthAttached);',
      '    b.begin(target, { label: "helpers" });',
      '    this._renderHelpers(b, ctx, target);',
    ].join('\n'),
    'draw planEye',
  );
  source = replaceOnce(
    source,
    '  _renderHelpers(b, ctx, target) {',
    [
      '  _renderText(b, ctx, target, depthAttached) {',
      '    const { renderer, camera, scene } = ctx;',
      '    if (b.drawing && !scene.primitives.renderables.some(r => !r.state.disposed && r.state.visible && r.values.dGeometryType.ref.value === "text")) return;',
      '    if (!depthAttached) {',
      '      this.depthTextureOpaque.attachFramebuffer(target.framebuffer, "depth");',
      '    }',
      '    b.begin(target, { label: "text" });',
      '    if (scene.hasOpaque) {',
      '      b.renderer({ name: "textOpaque" }, scene.primitives, () => renderer.renderTextOpaque(scene.primitives, camera));',
      '    }',
      '    if (scene.opacityAverage < 1) {',
      '      b.renderer({ name: "textTransparent" }, scene.primitives, () => renderer.renderTextTransparent(scene.primitives, camera));',
      '    }',
      '    if (!depthAttached) {',
      '      this.depthTextureOpaque.detachFramebuffer(target.framebuffer, "depth");',
      '    }',
      '  }',
      '  _renderHelpers(b, ctx, target) {',
    ].join('\n'),
    'draw _renderText',
  );
  return source;
}

export function patchMolstarIlluminationText(source) {
  return replaceOnce(
    source,
    [
      '        b.renderer({ name: "blendedTransparent" }, scene.primitives, () => renderer.renderBlendedTransparent(scene.primitives, camera));',
      '        depthOpaque.detachFramebuffer(this.transparentTarget.framebuffer, "depth");',
      '      }',
      '      if (outlineEnabled || dofEnabled || ssaoEnabled || bloomEnabled) {',
    ].join('\n'),
    [
      '        b.renderer({ name: "blendedTransparent" }, scene.primitives, () => renderer.renderBlendedTransparent(scene.primitives, camera));',
      '        depthOpaque.detachFramebuffer(this.transparentTarget.framebuffer, "depth");',
      '      }',
      '      if (this.drawPass.transparency !== "blended" && scene.opacityAverage < 1) {',
      '        depthOpaque.attachFramebuffer(this.transparentTarget.framebuffer, "depth");',
      '        b.begin(this.transparentTarget, { label: "text" });',
      '        b.renderer({ name: "textTransparent" }, scene.primitives, () => renderer.renderTextTransparent(scene.primitives, camera));',
      '        depthOpaque.detachFramebuffer(this.transparentTarget.framebuffer, "depth");',
      '      }',
      '      if (outlineEnabled || dofEnabled || ssaoEnabled || bloomEnabled) {',
    ].join('\n'),
    'illumination text transparent',
  );
}

export const molstarTextOutlinePlugins = [
  molstarPatchPlugin('molstar-text-draw-table', '@molstar/graphics/gl/draw-table', patchMolstarDrawTableTextFact),
  molstarPatchPlugin('molstar-text-scene', '@molstar/graphics/gl/scene', patchMolstarSceneTextTransparency),
  molstarPatchPlugin('molstar-text-renderer', '@molstar/graphics/gl/renderer', patchMolstarRendererTextPasses),
  molstarPatchPlugin('molstar-text-draw-pass', '@molstar/graphics/canvas3d/passes/draw', patchMolstarDrawPassText),
  molstarPatchPlugin('molstar-text-illumination', '@molstar/graphics/canvas3d/passes/illumination', patchMolstarIlluminationText),
];
