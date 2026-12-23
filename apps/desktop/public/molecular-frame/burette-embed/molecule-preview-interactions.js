(function () {
  'use strict';

  function inside(point, polygon) {
    let hit = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i], b = polygon[j];
      if ((a.y > point.y) !== (b.y > point.y)
        && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
    }
    return hit;
  }

  function install(image, onSelect) {
    image._burettePreviewDispose?.();
    const svg = image.querySelector('svg');
    if (!svg) return;
    const abort = new AbortController();
    const signal = abort.signal;
    const initial = svg.getAttribute('viewBox').split(/\s+/).map(Number);
    const atoms = [...svg.querySelectorAll('.buret-preview-atom')];
    const button = image.parentElement.querySelector('[data-buret-molecule-preview-action="lasso"]');
    if (button) button.disabled = atoms.length === 0;
    let enabled = false;
    let points = null;
    let pointerId = null;
    let zoom = 1;
    let outline = null;
    const pointAt = event => {
      const point = svg.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      return point.matrixTransform(svg.getScreenCTM().inverse());
    };
    const cancel = () => {
      outline?.remove();
      outline = null;
      points = null;
      if (pointerId !== null && image.hasPointerCapture(pointerId)) image.releasePointerCapture(pointerId);
      pointerId = null;
    };
    const setEnabled = value => {
      cancel();
      enabled = value;
      image.classList.toggle('buret-preview-lasso-active', value);
      button?.setAttribute('aria-pressed', String(value));
    };
    image._burettePreviewDispose = () => { setEnabled(false); abort.abort(); };
    image.addEventListener('burette-toggle-lasso', () => setEnabled(!enabled), { signal });
    image.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
      if (points) return;
      const anchor = pointAt(event);
      const old = svg.viewBox.baseVal;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? image.clientHeight : 1);
      const next = Math.max(1, Math.min(8, zoom * Math.exp(-delta * 0.002)));
      if (next === 1) {
        svg.setAttribute('viewBox', initial.join(' '));
        zoom = 1;
        return;
      }
      const factor = zoom / next;
      svg.setAttribute('viewBox', [anchor.x + (old.x - anchor.x) * factor,
        anchor.y + (old.y - anchor.y) * factor, old.width * factor, old.height * factor].join(' '));
      zoom = next;
    }, { passive: false, signal });
    image.addEventListener('dblclick', event => {
      event.preventDefault();
      event.stopPropagation();
      if (enabled) return;
      svg.setAttribute('viewBox', initial.join(' '));
      zoom = 1;
    }, { signal });
    image.addEventListener('pointerdown', event => {
      if (!enabled || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      pointerId = event.pointerId;
      image.setPointerCapture(pointerId);
      points = [pointAt(event)];
      outline = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      outline.setAttribute('class', 'buret-preview-lasso-path');
      svg.appendChild(outline);
    }, { signal });
    image.addEventListener('pointermove', event => {
      if (!points || event.pointerId !== pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      if (points.length < 2048) points.push(pointAt(event));
      outline.setAttribute('d', points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ') + ' Z');
    }, { signal });
    image.addEventListener('pointerup', event => {
      if (!points || event.pointerId !== pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      points.push(pointAt(event));
      const selected = atoms.filter(atom => inside({ x: Number(atom.getAttribute('cx')), y: Number(atom.getAttribute('cy')) }, points));
      for (const atom of atoms) atom.classList.toggle('buret-preview-atom-selected', selected.includes(atom));
      const selectedIds = new Set(selected.flatMap(atom => [...atom.classList].filter(name => /^atom-\d+$/.test(name))));
      for (const path of svg.querySelectorAll('path[class*="bond-"]')) {
        const endpoints = [...path.classList].filter(name => /^atom-\d+$/.test(name));
        path.classList.toggle('buret-preview-bond-selected', endpoints.length === 2 && endpoints.every(id => selectedIds.has(id)));
      }
      cancel();
      onSelect(selected.map(atom => atom.dataset.sourcePosition?.split(',').map(Number)).filter(position => position?.length === 3 && position.every(Number.isFinite)));
    }, { signal });
    image.addEventListener('pointercancel', cancel, { signal });
    image.addEventListener('lostpointercapture', cancel, { signal });
    image.parentElement.addEventListener('keydown', event => {
      if (event.key === 'Escape' && enabled) {
        event.preventDefault();
        event.stopPropagation();
        setEnabled(false);
      }
    }, { signal });
  }

  const POINTER_TOKEN_PREFIX = 'buret-pt-v2-';
  const TRACE_ATOMS = new Set(['CA', 'P', "C4'", "C3'"]);
  const WATER_COMPS = new Set(['HOH', 'WAT', 'DOD', 'H2O', 'SOL']);
  const UI_OVERLAY_SELECTOR = '.msp-viewport-controls, .msp-viewport-top-left-controls, .msp-selection-viewport-controls, .msp-animation-viewport-controls, .msp-sequence, .buret-molstar-molecule-preview, .buret-molecule-context-menu, .buret-toolbar, .buret-floating-panel';

  function hashPieceId(seed) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(36);
  }

  function isEmptyMolstarLoci(loci) {
    if (!loci || loci.kind === 'empty-loci') return true;
    const LociApi = window.molstar?.lib?.loci?.Loci;
    if (typeof LociApi?.isEmpty === 'function') {
      try { if (LociApi.isEmpty(loci)) return true; } catch {}
    }
    if (Array.isArray(loci.elements) && loci.elements.length === 0) return true;
    if (Array.isArray(loci.bonds) && loci.bonds.length === 0) return true;
    return false;
  }

  function convexHull2D(points) {
    if (points.length <= 3) return points.slice();
    const pts = points.slice().sort((a, b) => (a.x - b.x) || (a.y - b.y));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  function simplifyConvexHull(hull, maxVertices) {
    if (hull.length <= maxVertices) return hull;
    const pts = hull.slice();
    while (pts.length > maxVertices) {
      let minArea = Infinity;
      let dropIdx = 0;
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[(i - 1 + n) % n];
        const b = pts[i];
        const c = pts[(i + 1) % n];
        const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        if (area < minArea) {
          minArea = area;
          dropIdx = i;
        }
      }
      pts.splice(dropIdx, 1);
    }
    return pts;
  }

  function findResidueTracePosition(unit, residueIdx, expectedChainIdx, out) {
    const hier = unit?.model?.atomicHierarchy;
    const resOffsets = hier?.residueAtomSegments?.offsets;
    const chainIndex = hier?.chainAtomSegments?.index;
    const atomIdCol = hier?.atoms?.label_atom_id;
    if (!resOffsets || !atomIdCol || residueIdx < 0 || residueIdx + 1 >= resOffsets.length) return false;
    const start = resOffsets[residueIdx];
    const end = resOffsets[residueIdx + 1];
    if (chainIndex && expectedChainIdx >= 0 && chainIndex[start] !== expectedChainIdx) return false;
    let fallbackIdx = -1;
    for (let a = start; a < end; a++) {
      const name = String(atomIdCol.value(a) || '');
      if (name === 'CA' || name === 'P' || name === "C4'") {
        unit.conformation.position(a, out);
        return true;
      }
      if (fallbackIdx < 0 && TRACE_ATOMS.has(name)) fallbackIdx = a;
    }
    if (fallbackIdx >= 0) {
      unit.conformation.position(fallbackIdx, out);
      return true;
    }
    return false;
  }

  function resolveRepresentationRadiusA(location, repr, kindFlags) {
    const { isCartoon, isSpacefill, isWater, isHelixOrSheet } = kindFlags;
    const sizeFn = repr?.theme?.size?.size;
    const sizeFactor = Number(repr?.props?.sizeFactor);
    const factor = Number.isFinite(sizeFactor) && sizeFactor > 0 ? sizeFactor : 1;
    let measured = NaN;
    if (typeof sizeFn === 'function') {
      try {
        const raw = Number(sizeFn(location));
        if (Number.isFinite(raw) && raw > 0) measured = raw * factor;
      } catch {}
    }
    if (isCartoon) {
      if (Number.isFinite(measured)) {
        const aspect = Number(repr?.props?.aspectRatio);
        const widthScale = isHelixOrSheet ? (Number.isFinite(aspect) && aspect > 1 ? Math.min(2.2, aspect * 0.42) : 1.35) : 0.65;
        return Math.max(0.32, Math.min(1.45, measured * widthScale));
      }
      return isHelixOrSheet ? 1.05 : 0.42;
    }
    if (isSpacefill) {
      return Number.isFinite(measured) ? Math.max(0.38, Math.min(2.4, measured)) : (isWater ? 0.85 : 1.45);
    }
    if (Number.isFinite(measured)) {
      return Math.max(0.24, Math.min(1.35, measured));
    }
    return isWater ? 0.52 : 0.42;
  }

  function projectLociToClientContour(loci, repr, camera, canvasRect) {
    if (!loci || isEmptyMolstarLoci(loci) || !camera?.project || !camera.viewport || !camera.view) return null;
    const viewport = camera.viewport;
    if (!(viewport.width > 0 && viewport.height > 0 && canvasRect.width > 0 && canvasRect.height > 0)) return null;

    const lib = window.molstar?.lib || {};
    const StructureElement = lib.structure?.StructureElement;
    const StructureProperties = lib.structure?.StructureProperties;
    const Bond = lib.structure?.Bond;
    const LociApi = lib.loci?.Loci;

    const view = camera.view;
    const rightX = view[0], rightY = view[4], rightZ = view[8];
    const scaleX = canvasRect.width / viewport.width;
    const scaleY = canvasRect.height / viewport.height;
    const world = new Float64Array(3);
    const prevWorld = new Float64Array(3);
    const nextWorld = new Float64Array(3);
    const edgeWorld = new Float64Array(3);
    const projected = new Float64Array(4);
    const edgeProjected = new Float64Array(4);

    const discs = [];
    let firstKey = '';
    const wrapPad = 2.0;

    const addDisc = (x, y, z, radiusA, minR = 4.0) => {
      world[0] = x; world[1] = y; world[2] = z;
      camera.project(projected, world);
      if (!(projected[3] > 0 && projected[2] >= 0 && projected[2] <= 1)) return;
      const cx = canvasRect.left + (projected[0] - viewport.x) * scaleX;
      const cy = canvasRect.top + (projected[1] - viewport.y) * scaleY;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;

      let rCss = minR;
      if (radiusA > 0) {
        edgeWorld[0] = x + rightX * radiusA;
        edgeWorld[1] = y + rightY * radiusA;
        edgeWorld[2] = z + rightZ * radiusA;
        camera.project(edgeProjected, edgeWorld);
        if (edgeProjected[3] > 0) {
          const dx = (edgeProjected[0] - projected[0]) * scaleX;
          const dy = (edgeProjected[1] - projected[1]) * scaleY;
          const rawR = Math.hypot(dx, dy);
          if (Number.isFinite(rawR)) rCss = Math.max(minR, Math.min(44, rawR));
        }
      }
      discs.push({ x: cx, y: cy, r: rCss + wrapPad });
    };

    const reprLabel = String(repr?.label || repr?.name || '').toLowerCase();
    const isCartoon = reprLabel.includes('cartoon') || reprLabel.includes('backbone') || reprLabel.includes('putty') || reprLabel.includes('tube');
    const isSpacefill = reprLabel.includes('spacefill') || reprLabel.includes('surface') || reprLabel.includes('gaussian');
    let totalAtoms = 0;

    if (StructureElement?.Loci?.is?.(loci) && typeof StructureElement.Loci.forEachLocation === 'function') {
      totalAtoms = Number(StructureElement.Loci.size?.(loci)) || 0;
      if (totalAtoms > 0) {
        const maxSamples = 220;
        const stride = totalAtoms > maxSamples ? Math.ceil(totalAtoms / maxSamples) : 1;
        const seenResidues = new Set();
        const heavyCandidates = [];
        const allCandidates = [];
        let seen = 0;

        StructureElement.Loci.forEachLocation(loci, location => {
          const idx = seen++;
          if (stride > 1 && (idx % stride) !== 0) return;
          const unit = location?.unit;
          const atomIdx = location?.element;
          const conf = unit?.conformation;
          if (!unit || atomIdx == null || typeof conf?.position !== 'function') return;

          const hier = unit.model?.atomicHierarchy;
          const resIdx = hier?.residueAtomSegments?.index ? hier.residueAtomSegments.index[atomIdx] : atomIdx;
          const chainIdx = hier?.chainAtomSegments?.index ? hier.chainAtomSegments.index[atomIdx] : -1;
          const compId = String(hier?.atoms?.label_comp_id?.value?.(atomIdx) || '').toUpperCase();
          const isWater = WATER_COMPS.has(compId);
          const elemSymbol = String(hier?.atoms?.type_symbol?.value?.(atomIdx) || '').toUpperCase();

          if (!firstKey) {
            firstKey = 'el:' + unit.id + ':' + (totalAtoms === 1 ? atomIdx : resIdx) + ':' + totalAtoms;
          }

          if (isCartoon && !isWater && totalAtoms > 1) {
            const rk = unit.id + ':' + resIdx;
            if (seenResidues.has(rk)) return;
            seenResidues.add(rk);
            if (!findResidueTracePosition(unit, resIdx, chainIdx, world)) return;
            let secFlags = 0;
            try {
              secFlags = Number(StructureProperties?.residue?.secondary_structure_type?.(location)) || 0;
            } catch {}
            const isHelixOrSheet = (secFlags & (2 | 4)) !== 0;
            const ribbonRadiusA = resolveRepresentationRadiusA(location, repr, {
              isCartoon: true, isSpacefill: false, isWater: false, isHelixOrSheet
            });
            const cx0 = world[0], cy0 = world[1], cz0 = world[2];
            let addedSpan = false;
            if (findResidueTracePosition(unit, resIdx - 1, chainIdx, prevWorld)) {
              const dPrev = Math.hypot(prevWorld[0] - cx0, prevWorld[1] - cy0, prevWorld[2] - cz0);
              if (dPrev > 0.5 && dPrev < 4.6) {
                addDisc((cx0 + prevWorld[0]) * 0.5, (cy0 + prevWorld[1]) * 0.5, (cz0 + prevWorld[2]) * 0.5, ribbonRadiusA, 5.0);
                addedSpan = true;
              }
            }
            addDisc(cx0, cy0, cz0, ribbonRadiusA, 5.0);
            if (findResidueTracePosition(unit, resIdx + 1, chainIdx, nextWorld)) {
              const dNext = Math.hypot(nextWorld[0] - cx0, nextWorld[1] - cy0, nextWorld[2] - cz0);
              if (dNext > 0.5 && dNext < 4.6) {
                addDisc((cx0 + nextWorld[0]) * 0.5, (cy0 + nextWorld[1]) * 0.5, (cz0 + nextWorld[2]) * 0.5, ribbonRadiusA, 5.0);
                addedSpan = true;
              }
            }
            if (!addedSpan) {
              addDisc(cx0, cy0, cz0, Math.max(0.75, ribbonRadiusA), 5.0);
            }
            return;
          }

          conf.position(atomIdx, world);
          const radiusA = resolveRepresentationRadiusA(location, repr, {
            isCartoon: false, isSpacefill, isWater, isHelixOrSheet: false
          });
          const item = { x: world[0], y: world[1], z: world[2], r: radiusA };
          allCandidates.push(item);
          if (elemSymbol !== 'H' && elemSymbol !== 'D') heavyCandidates.push(item);
        });

        if (discs.length === 0) {
          const source = heavyCandidates.length > 0 ? heavyCandidates : allCandidates;
          for (let i = 0; i < source.length; i++) {
            const p = source[i];
            addDisc(p.x, p.y, p.z, p.r, totalAtoms === 1 ? 5.0 : 4.0);
          }
        }
      }
    } else if ((Bond?.isLoci?.(loci) || loci.kind === 'bond-loci') && Array.isArray(loci.bonds)) {
      const bonds = loci.bonds;
      const stride = bonds.length > 64 ? Math.ceil(bonds.length / 64) : 1;
      for (let i = 0; i < bonds.length; i += stride) {
        const b = bonds[i];
        if (!b?.aUnit?.conformation?.position || !b?.bUnit?.conformation?.position) continue;
        const aAtom = b.aUnit.elements?.[b.aIndex];
        const bAtom = b.bUnit.elements?.[b.bIndex];
        if (aAtom == null || bAtom == null) continue;
        if (!firstKey) firstKey = 'bd:' + b.aUnit.id + ':' + aAtom + ':' + b.bUnit.id + ':' + bAtom + ':' + bonds.length;
        b.aUnit.conformation.position(aAtom, world);
        addDisc(world[0], world[1], world[2], 0.36, 4.5);
        b.bUnit.conformation.position(bAtom, world);
        addDisc(world[0], world[1], world[2], 0.36, 4.5);
      }
    } else if (typeof LociApi?.getBoundingSphere === 'function') {
      try {
        const sphere = LociApi.getBoundingSphere(loci);
        if (sphere?.center && Number.isFinite(sphere.radius)) {
          firstKey = 'sp:' + loci.kind + ':' + Math.round(sphere.center[0] * 10) + ':' + Math.round(sphere.center[1] * 10) + ':' + Math.round(sphere.center[2] * 10);
          addDisc(sphere.center[0], sphere.center[1], sphere.center[2], Math.max(0.5, sphere.radius), 5.0);
        }
      } catch {}
    }

    if (discs.length === 0) return null;

    if (discs.length === 1) {
      const d = discs[0];
      const r = Math.max(7.0, d.r);
      const minX = d.x - r, maxX = d.x + r;
      const minY = d.y - r, maxY = d.y + r;
      return {
        kind: 'c',
        minX, minY, maxX, maxY,
        width: r * 2, height: r * 2,
        pieceId: hashPieceId(firstKey || (loci.kind + ':' + Math.round(d.x) + ':' + Math.round(d.y)))
      };
    }

    const samplesPerDisc = discs.length > 40 ? 6 : 10;
    const hullInput = [];
    const cosTable = new Float64Array(samplesPerDisc);
    const sinTable = new Float64Array(samplesPerDisc);
    for (let k = 0; k < samplesPerDisc; k++) {
      const a = (Math.PI * 2 * k) / samplesPerDisc;
      cosTable[k] = Math.cos(a);
      sinTable[k] = Math.sin(a);
    }
    for (let i = 0; i < discs.length; i++) {
      const d = discs[i];
      const r = Math.max(5.5, d.r);
      for (let k = 0; k < samplesPerDisc; k++) {
        hullInput.push({ x: d.x + r * cosTable[k], y: d.y + r * sinTable[k] });
      }
    }
    let hull = convexHull2D(hullInput);
    if (hull.length < 3) return null;
    hull = simplifyConvexHull(hull, 12);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cxSum = 0, cySum = 0;
    for (let i = 0; i < hull.length; i++) {
      const p = hull[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      cxSum += p.x;
      cySum += p.y;
    }
    const width = maxX - minX;
    const height = maxY - minY;
    const midX = cxSum / hull.length;
    const midY = cySum / hull.length;

    let minDist = Infinity, maxDist = 0;
    for (let i = 0; i < hull.length; i++) {
      const dist = Math.hypot(hull[i].x - midX, hull[i].y - midY);
      if (dist < minDist) minDist = dist;
      if (dist > maxDist) maxDist = dist;
    }
    const pieceId = hashPieceId(firstKey || (loci.kind + ':' + Math.round(midX) + ':' + Math.round(midY)));

    if (minDist > 0 && (maxDist / minDist) < 1.15 && Math.max(width, height) <= 36) {
      const r = Math.max(7.0, (minDist + maxDist) * 0.5);
      return {
        kind: 'c',
        minX: midX - r, minY: midY - r, maxX: midX + r, maxY: midY + r,
        width: r * 2, height: r * 2,
        pieceId
      };
    }

    return {
      kind: 'p',
      minX, minY, maxX, maxY,
      width, height,
      hull,
      pieceId
    };
  }

  function simplifyBoundary(points, epsilon) {
    const keep = new Uint8Array(points.length);
    const pending = [[0, points.length - 1]];
    while (pending.length) {
      const [start, end] = pending.pop();
      keep[start] = keep[end] = 1;
      const a = points[start], b = points[end];
      const dx = b.x - a.x, dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      let farthest = -1, best = epsilon * epsilon;
      for (let i = start + 1; i < end; i++) {
        const x = points[i].x - a.x, y = points[i].y - a.y;
        const t = length2 ? Math.min(1, Math.max(0, (dx * x + dy * y) / length2)) : 0;
        const distance2 = (x - t * dx) ** 2 + (y - t * dy) ** 2;
        if (distance2 > best) { best = distance2; farthest = i; }
      }
      if (farthest !== -1) pending.push([start, farthest], [farthest, end]);
    }
    return points.filter((_, i) => keep[i] && i < points.length - 1);
  }

  function traceVisibleHighlight(pixels, width, height, x, y, scale) {
    const visible = i => pixels[i * 4] < 128 && pixels[i * 4 + 1] < 128
      && pixels[i * 4 + 2] >= 128 && pixels[i * 4 + 3] > 0;
    let seed = -1, best = (3.5 * scale) ** 2;
    const reach = Math.ceil(3.5 * scale);
    for (let j = Math.max(0, y - reach); j <= Math.min(height - 1, y + reach); j++) {
      for (let i = Math.max(0, x - reach); i <= Math.min(width - 1, x + reach); i++) {
        const distance = (i - x) ** 2 + (j - y) ** 2;
        if (distance <= best && visible(j * width + i)) { seed = j * width + i; best = distance; }
      }
    }
    if (seed < 0) return [];
    const stride = width + 1;
    const edges = new Map();
    const queue = new Int32Array(width * height);
    queue[0] = seed;
    let tail = 1;
    const seen = new Uint8Array(width * height);
    seen[seed] = 1;
    const visit = (i, from, to) => {
      if (i >= 0 && visible(i)) {
        if (!seen[i]) { seen[i] = 1; queue[tail++] = i; }
      } else {
        if (!edges.has(from)) edges.set(from, []);
        edges.get(from).push(to);
      }
    };
    for (let head = 0; head < tail; head++) {
      const i = queue[head], col = i % width, row = Math.floor(i / width);
      const v = row * stride + col;
      visit(row ? i - width : -1, v, v + 1);
      visit(col + 1 < width ? i + 1 : -1, v + 1, v + 1 + stride);
      visit(row + 1 < height ? i + width : -1, v + 1 + stride, v + stride);
      visit(col ? i - 1 : -1, v + stride, v);
      if (edges.size > 20000) return null;
    }
    const rings = [];
    let remaining = 512;
    while (edges.size) {
      const first = edges.keys().next().value;
      let v = first;
      const points = [];
      do {
        points.push({ x: v % stride, y: Math.floor(v / stride) });
        const next = edges.get(v);
        if (!next) return null;
        const end = next.pop();
        if (!next.length) edges.delete(v);
        v = end;
      } while (v !== first);
      points.push(points[0]);
      const ring = simplifyBoundary(points, Math.max(0.72, 0.55 * scale));
      if (ring.length < 3) continue;
      if (ring.length > remaining || rings.length >= 24) return null;
      remaining -= ring.length;
      rings.push(ring);
    }
    return rings;
  }

  async function visiblePointerToken(context, rect, host, clientX, clientY, radiusCss = 64) {
    const target = context.passes.draw.marking.maskTarget;
    if (!(rect.width > 0 && rect.height > 0 && host.width > 0 && host.height > 0)) return '';
    const sx = target.getWidth() / rect.width, sy = target.getHeight() / rect.height;
    const x = Math.floor((clientX - rect.left) * sx), y = Math.floor((clientY - rect.top) * sy);
    const scale = Math.min(sx, sy);
    const radiusX = Math.min(800, Math.ceil(radiusCss * sx));
    const radiusY = Math.min(800, Math.ceil(radiusCss * sy));
    const left = Math.max(0, x - radiusX), top = Math.max(0, y - radiusY);
    const width = Math.min(target.getWidth(), x + radiusX) - left;
    const height = Math.min(target.getHeight(), y + radiusY) - top;
    if (!(sx > 0 && sy > 0 && width > 0 && height > 0)) return '';
    const data = await context.graphics.readTextureAsync(target.texture, left, top, width, height);
    const rings = traceVisibleHighlight(data, width, height, x - left, y - top, scale);
    if (rings === null) return null;
    if (!rings.length) return '';
    if (radiusCss === 64 && rings.some(ring => ring.some(p =>
      (p.x === 0 && left > 0) || (p.y === 0 && top > 0)
      || (p.x === width && left + width < target.getWidth())
      || (p.y === height && top + height < target.getHeight())))) {
      return visiblePointerToken(context, rect, host, clientX, clientY, 360);
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of rings) {
      for (const p of ring) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    if (radiusCss === 360 && ((maxX - minX) / sx > 400 || (maxY - minY) / sy > 400)) {
      return visiblePointerToken(context, rect, host, clientX, clientY, 120);
    }
    const unit = value => Math.max(0, Math.min(10000, Math.round(value * 10000)));
    const coords = rings.map(ring => ring.flatMap(p => [
      unit((rect.left + (left + p.x) / sx - host.left) / host.width),
      unit((rect.top + (top + p.y) / sy - host.top) / host.height)
    ]).join('-')).join('_');
    return 'buret-pt-v3-' + hashPieceId(coords) + '-' + coords;
  }

  function installPointerTargets(viewer) {
    const plugin = viewer?.plugin;
    const canvas = plugin?.canvas3dContext?.canvas || document.querySelector('.msp-plugin canvas');
    if (!plugin || !(canvas instanceof HTMLCanvasElement)) return () => {};
    const host = canvas.closest('.msp-layout-main')
      || canvas.closest('.msp-viewport')
      || canvas.closest('.msp-plugin')
      || canvas.parentElement;
    if (!(host instanceof Element)) return () => {};

    let activeToken = '';
    let activePick = null;
    let pointerDown = false;
    let lastClientX = NaN;
    let lastClientY = NaN;
    let revision = 0;
    let pendingMask = false;
    let pendingRaf = 0;
    let lastView = '';
    const mac = /Mac/.test(window.navigator?.platform || '');
    const viewSignature = () => {
      const rect = canvas.getBoundingClientRect();
      return [rect.width, rect.height, ...(plugin.canvas3d?.camera?.projectionView || [])].join(',');
    };
    let disposed = false;

    const setToken = (next) => {
      if (next === activeToken) return;
      if (activeToken && next) host.classList.replace(activeToken, next);
      else if (activeToken) host.classList.remove(activeToken);
      else if (next) host.classList.add(next);
      activeToken = next || '';
    };

    const clear = () => {
      revision++;
      pendingMask = false;
      if (pendingRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingRaf);
      }
      pendingRaf = 0;
      activePick = null;
      setToken('');
    };

    const normalizeLoci = (loci, level) => {
      const LociApi = window.molstar?.lib?.loci?.Loci;
      if (typeof LociApi?.normalize !== 'function') return loci;
      try {
        const norm = LociApi.normalize(loci, level, true);
        return norm && !isEmptyMolstarLoci(norm) ? norm : loci;
      } catch (_) {
        return loci;
      }
    };

    const isAcceptableBox = (box, canvasRect) => {
      if (!box) return false;
      const maxW = Math.min(260, canvasRect.width * 0.45);
      const maxH = Math.min(260, canvasRect.height * 0.45);
      if (box.width > maxW || box.height > maxH) return false;
      if (box.maxX < canvasRect.left || box.minX > canvasRect.right || box.maxY < canvasRect.top || box.minY > canvasRect.bottom) {
        return false;
      }
      if (Number.isFinite(lastClientX) && Number.isFinite(lastClientY)) {
        const tol = 36;
        if (lastClientX < box.minX - tol || lastClientX > box.maxX + tol || lastClientY < box.minY - tol || lastClientY > box.maxY + tol) {
          return false;
        }
      }
      return true;
    };

    const publishPick = (pick) => {
      if (disposed || pointerDown || !pick?.loci || isEmptyMolstarLoci(pick.loci)) {
        setToken('');
        return;
      }
      const camera = plugin.canvas3d?.camera;
      const canvasRect = canvas.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      if (!camera || !(canvasRect.width > 16 && canvasRect.height > 16 && hostRect.width > 16 && hostRect.height > 16)) {
        setToken('');
        return;
      }

      const rawGran = String(plugin.managers?.interactivity?.props?.granularity || 'residue');
      const primaryLevel = rawGran === 'none' ? 'residue' : rawGran;
      const candidates = [];
      if (primaryLevel === 'element') {
        candidates.push(pick.loci);
      } else {
        candidates.push(normalizeLoci(pick.loci, primaryLevel));
        if (primaryLevel !== 'residue') candidates.push(normalizeLoci(pick.loci, 'residue'));
        candidates.push(pick.loci);
      }

      let contour = null;
      for (const candidate of candidates) {
        const projected = projectLociToClientContour(candidate, pick.repr, camera, canvasRect);
        if (isAcceptableBox(projected, canvasRect)) {
          contour = projected;
          break;
        }
      }
      if (!contour) {
        setToken('');
        return;
      }

      const clampUnit = (v) => Math.max(0, Math.min(10000, Math.round(v * 10000)));

      if (contour.kind === 'p' && Array.isArray(contour.hull) && contour.hull.length >= 3) {
        const coords = [];
        for (let i = 0; i < contour.hull.length; i++) {
          coords.push(clampUnit((contour.hull[i].x - hostRect.left) / hostRect.width));
          coords.push(clampUnit((contour.hull[i].y - hostRect.top) / hostRect.height));
        }
        setToken(POINTER_TOKEN_PREFIX + contour.pieceId + '-p-' + coords.join('-'));
        return;
      }

      const u0 = clampUnit((contour.minX - hostRect.left) / hostRect.width);
      const v0 = clampUnit((contour.minY - hostRect.top) / hostRect.height);
      const u1 = clampUnit((contour.maxX - hostRect.left) / hostRect.width);
      const v1 = clampUnit((contour.maxY - hostRect.top) / hostRect.height);
      if (u1 <= u0 || v1 <= v0) {
        setToken('');
        return;
      }
      setToken(POINTER_TOKEN_PREFIX + contour.pieceId + '-c-' + u0 + '-' + v0 + '-' + u1 + '-' + v1);
    };

    const flushPendingMask = () => {
      if (disposed || pointerDown || !activePick) return;
      if (viewSignature() !== lastView) { clear(); return; }
      if (!pendingMask) return;
      pendingMask = false;
      if (pendingRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingRaf);
      }
      pendingRaf = 0;
      const current = revision;
      visiblePointerToken(plugin.canvas3dContext, canvas.getBoundingClientRect(), host.getBoundingClientRect(),
        lastClientX, lastClientY).then(token => {
        if (current !== revision) return;
        if (token === null) publishPick(activePick);
        else setToken(token);
      }).catch(() => {
        if (current === revision) publishPick(activePick);
      });
    };

    const onHover = (event) => {
      if (disposed || pointerDown || Number(event?.buttons || 0) !== 0) {
        clear();
        return;
      }
      const pick = event?.current;
      if (!pick?.loci || isEmptyMolstarLoci(pick.loci)) {
        clear();
        return;
      }
      if (!Number.isFinite(lastClientX) || !Number.isFinite(lastClientY)) {
        publishPick(pick);
        return;
      }
      const context = plugin.canvas3dContext;
      const marking = plugin.canvas3d?.props?.marking;
      activePick = pick;
      lastView = viewSignature();
      revision++;
      pendingMask = !!(mac && marking?.enabled && marking.ghostEdgeStrength < 1
        && context?.passes?.draw?.marking?.maskTarget?.texture && context.graphics?.readTextureAsync);
      if (pendingRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingRaf);
        pendingRaf = 0;
      }
      if (!pendingMask) {
        publishPick(pick);
      } else {
        if (activeToken.startsWith(POINTER_TOKEN_PREFIX)) setToken('');
        if (typeof window.requestAnimationFrame === 'function') {
          const scheduledRevision = revision;
          pendingRaf = window.requestAnimationFrame(() => {
            pendingRaf = window.requestAnimationFrame(() => {
              pendingRaf = 0;
              if (scheduledRevision === revision && pendingMask) flushPendingMask();
            });
          });
        }
      }
    };

    const onPointerMove = (event) => {
      lastClientX = event.clientX;
      lastClientY = event.clientY;
      if (Number(event.buttons || 0) !== 0) {
        pointerDown = true;
        clear();
        return;
      }
      if (event.target instanceof Element && event.target.closest(UI_OVERLAY_SELECTOR)) {
        onLeave();
      }
    };
    const onPointerDown = () => { pointerDown = true; clear(); };
    const onPointerUp = () => { pointerDown = false; };
    const onWheel = () => { clear(); };
    const onLeave = () => { lastClientX = NaN; lastClientY = NaN; clear(); };

    const hoverSub = plugin.behaviors?.interaction?.hover?.subscribe?.(onHover);
    const drawSub = plugin.canvas3d?.didDraw?.subscribe?.(flushPendingMask);

    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerUp, true);
    canvas.addEventListener('wheel', onWheel, { passive: true });
    canvas.addEventListener('pointerleave', onLeave);
    window.addEventListener('blur', onLeave);

    return () => {
      disposed = true;
      clear();
      try { hoverSub?.unsubscribe?.(); } catch {}
      try { drawSub?.unsubscribe?.(); } catch {}
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('pointercancel', onPointerUp, true);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }

  window.BuretteMoleculePreviewInteractions = { install, installPointerTargets };
})();
