function referenceKey(snapshot) {
  const nodes = snapshot.data.tree.transforms;
  const structure = nodes.find(node => node.transformer === 'ms-plugin.structure-from-model');
  if (!structure) return snapshot;
  const byRef = new Map(nodes.map(node => [node.ref, node]));
  const key = [];
  let current = structure;
  while (current && current.parent !== current.ref) {
    if (current.transformer === 'ms-plugin.download') {
      if (!current.params?.url) return snapshot;
      key.push(current.params.url);
      const branch = new Set([structure.ref]);
      for (const node of nodes) {
        if (!branch.has(node.parent) || node.transformer === 'ms-plugin.structure-component') continue;
        branch.add(node.ref);
        if (node.transformer === 'ms-plugin.transform-structure-conformation') key.push(node.params);
      }
      return JSON.stringify(key);
    }
    if (current.transformer === 'ms-plugin.structure-from-model' ||
        current.transformer === 'ms-plugin.model-from-trajectory' ||
        current.transformer.startsWith('ms-plugin.trajectory-from-')) {
      key.push([current.transformer, current.params]);
    }
    current = byRef.get(current.parent);
  }
  return snapshot;
}

export function storyViews(plugin) {
  const views = new Map();
  const input = plugin.canvas3d?.input;
  let active;
  let moved = false;
  const mark = () => { if (active) moved = true; };
  const listeners = [input?.drag, input?.wheel, input?.pinch].map(event => event?.subscribe(mark));
  listeners.push(plugin.canvas3d?.camera?.stateChanged?.subscribe(change => {
    if (change?.position && change.radiusMax === undefined) mark();
  }));

  return {
    leave() {
      if (moved) {
        const camera = plugin.canvas3d?.camera?.getSnapshot();
        if (camera?.radius > 0) views.set(active, camera);
      }
      active = undefined;
      moved = false;
    },
    enter(snapshot) {
      active = referenceKey(snapshot);
      const current = views.get(active);
      return current && { current, transitionStyle: 'instant', transitionDurationInMs: 0 };
    },
    reset() {
      views.delete(active);
      moved = false;
    },
    clear() { views.clear(); },
    dispose() {
      for (const listener of listeners) listener?.unsubscribe();
      views.clear();
    },
  };
}
