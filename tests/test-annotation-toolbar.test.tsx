import { afterEach, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnnotationLayer, AnnotateToggle, WorkspaceAnnotationLayer, shouldCompactAnnotateToggle } from '../apps/desktop/src/components/annotation-layer';
import { useAnnotationStore } from '../apps/desktop/src/stores/annotation-store';
import { deliverAnnotations } from '../apps/desktop/src/lib/annotation-region';

const previousWindow = globalThis.window;
afterEach(() => { useAnnotationStore.getInitialState().active = false; useAnnotationStore.setState({ active: false }); globalThis.window = previousWindow; });
function workspace(addAnnotationsToChat = async (_value: unknown) => {}) {
  globalThis.window = { BuretteMcpWorkspace: { addAnnotationsToChat } } as unknown as Window & typeof globalThis;
}
test('annotation entry remains visibly labelled before activation', () => {
  workspace();
  const html = renderToStaticMarkup(<AnnotateToggle />);
  expect(html).toContain('<span>Annotate</span>');
  expect(html).toContain('aria-pressed="false"');
  // The hint and its ⌘. shortcut live in the shared floating tooltip.
  expect(html).toContain('data-tooltip-trigger=""');
});
test('annotation toggle compacts when many tabs crowd the topbar or pane is narrow', () => {
  workspace();
  expect(shouldCompactAnnotateToggle({ viewportWidth: 960, sidebarLayoutWidth: 0, tabCount: 1, nativeWorkspaceChrome: true })).toBe(false);
  expect(shouldCompactAnnotateToggle({ viewportWidth: 960, sidebarLayoutWidth: 0, tabCount: 2, nativeWorkspaceChrome: true })).toBe(false);
  expect(shouldCompactAnnotateToggle({ viewportWidth: 960, sidebarLayoutWidth: 0, tabCount: 5, nativeWorkspaceChrome: true })).toBe(true);
  expect(shouldCompactAnnotateToggle({ viewportWidth: 1440, sidebarLayoutWidth: 0, tabCount: 5, nativeWorkspaceChrome: true })).toBe(false);
  expect(shouldCompactAnnotateToggle({ viewportWidth: 1440, sidebarLayoutWidth: 260, tabCount: 6, nativeWorkspaceChrome: true })).toBe(true);
  expect(shouldCompactAnnotateToggle({ viewportWidth: 620, sidebarLayoutWidth: 0, tabCount: 1, nativeWorkspaceChrome: true })).toBe(true);
  const compactHtml = renderToStaticMarkup(<AnnotateToggle compact />);
  expect(compactHtml).toContain('data-compact="true"');
  expect(compactHtml).toContain('<span>Annotate</span>');
});
test('reference toolbar keeps its controls in order, with an explicit zero count', () => {
  workspace(); useAnnotationStore.getInitialState().active = true; useAnnotationStore.setState({ active: true });
  const html = renderToStaticMarkup(<AnnotationLayer documentTitle="1STP" picksResidues={true} />);
  const controls = ['Annotating · 0', 'Take a screenshot', 'Hide markers', 'Toggle screenshot preview', 'Hold to view original', 'Discard annotations', '>Add to chat</button>', 'Close annotations'];
  let previous = -1;
  for (const control of controls) { const index = html.indexOf(control); expect(index).toBeGreaterThan(previous); previous = index; }
  expect(html).toContain('aria-label="Select in the structure"');
  expect(html).not.toContain('>Send<');
  expect(html).not.toContain('>Cancel<');
});
test('explicit captured screenshot is attached once with molecular context', async () => {
  const calls: unknown[] = [];
  workspace(async value => { calls.push(value); });
  const image = { data: 'test-image', mimeType: 'image/jpeg' };
  expect(await deliverAnnotations('1STP', [{id: 1,rect: {left:0,top:0,width:10,height:10},pin:{x:0,y:0},comment:'Explain this atom',target:{surface:'molstar',atomCount:1,atomIdentities:[{chain:'A',sequence:300,compId:'BTN',atomName:'O1',atomIndex:9}]}}], image)).toBe('attached');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({image,text:expect.stringContaining('BTN300 O1')});
});

test('Story focus keeps notes on the visible molecule, with the wheel and viewer buttons live', async () => {
  const { Window } = await import('happy-dom');
  const { act } = await import('react');
  const { useWorkspacePanesStore } = await import('../apps/desktop/src/stores/workspace-panes-store');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLIFrameElement', 'HTMLCanvasElement', 'Node', 'Event', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? browser : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }
  const { createRoot } = await import('react-dom/client');
  const host = document.createElement('div');
  const frame = document.createElement('iframe');
  frame.className = 'viewer-iframe';
  frame.dataset.renderer = 'molstar';
  frame.dataset.documentId = 'second';
  document.body.append(frame, host);
  const root = createRoot(host);
  const inner = frame.contentDocument!;
  const canvas = inner.createElement('canvas');
  const info = inner.createElement('button');
  info.setAttribute('aria-label', 'Story panel');
  const controls = inner.createElement('div');
  controls.className = 'buret-docking-poses';
  const trajectory = inner.createElement('div');
  trajectory.className = 'buret-story-trajectory';
  const slider = inner.createElement('input');
  slider.className = 'buret-docking-pose-slider';
  slider.value = '1';
  trajectory.append(slider);
  controls.append(info, trajectory);
  inner.body.append(canvas, controls);
  document.elementsFromPoint = () => [frame];
  inner.elementFromPoint = () => canvas;
  const target = frame.contentWindow!;
  const projectionView = [1, 0, 0, 1];
  let redraw = () => {};
  Object.assign(target, { BuretteViewer: { plugin: { canvas3d: {
    camera: { projectionView },
    didDraw: { subscribe(listener: () => void) {
      redraw = listener;
      return { unsubscribe() { redraw = () => {}; } };
    } },
  } } } });
  const reply = (id: string, result: object) => browser.dispatchEvent(new browser.MessageEvent('message', {
    source: target,
    data: { source: 'burette-agent-viewer', body: { type: 'agent-action-result', id, result: { ok: true, result } } },
  }));
  let hold = false;
  let pick = '';
  target.postMessage = (message) => {
    const { action, id } = message.body;
    if (hold && action.type === 'describe_region') { pick = id; return; }
    queueMicrotask(() => reply(id, action.type === 'annotation_snapshot'
      ? { dataUri: 'data:image/jpeg;base64,scene', mimeType: 'image/jpeg' }
      : { surface: 'molstar', atomCount: 1 }));
  };
  frame.getBoundingClientRect = () => new browser.DOMRect(0, 0, 500, 400);
  const tabs = ['first', 'second'].map(id => ({ id, location: { kind: 'file' as const, path: id }, back: [], forward: [] }));
  const documents = tabs.map(({ id }) => ({ id, path: id, title: id, renderer: 'molstar', extension: 'mvsx', runtimePath: id, byteCount: 2 }));
  const tool = { id: 'story', pane: 'right', location: { kind: 'tool', area: 'right', tool: 'story' } } as const;
  const previousSelection = useWorkspacePanesStore.getState().selectedTabs;
  const render = async (focus: number, stepIndex = 1, closeSecond = false) => {
    const pages = [...tabs, { ...tool, back: [], forward: [] }];
    const activeTab = pages[focus];
    if (closeSecond) pages.splice(1, 1);
    const second = { documentId: 'second', stepIndex, stepCount: 3, fileName: 'second', stage: 'Scene', summary: '', comparison: null };
    await act(async () => root.render(<WorkspaceAnnotationLayer state={{ tabs: pages, activeTab, activeTabId: activeTab.id,
      documents, activeDocument: documents[focus] ?? null, structureStories: { second } }} />));
  };
  const pointer = async (element: Element, type: string) => act(async () => {
    element.dispatchEvent(new browser.PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX: 44, clientY: 64 }));
  });
  try {
    useWorkspacePanesStore.setState({ selectedTabs: { main: 'second' } });
    useAnnotationStore.setState({ active: true });
    await render(1);
    await pointer(canvas, 'pointerdown');
    await pointer(canvas, 'pointerup');
    const input = host.querySelector('input')!;
    expect(input).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Check position');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(host.textContent).toContain('Annotating · 1');
    await render(2);
    expect(host.querySelector('.annotation-surface')).toBeNull();
    expect(host.textContent).toContain('Annotating · 1');
    let zoom = 0, toggles = 0;
    canvas.addEventListener('wheel', () => zoom++);
    info.addEventListener('pointerdown', () => toggles++);
    canvas.dispatchEvent(new browser.WheelEvent('wheel', { bubbles: true, deltaY: 10 }));
    await pointer(info, 'pointerdown');
    await pointer(info, 'pointerup');
    expect([zoom, toggles, host.querySelector('form')]).toEqual([1, 1, null]);
    const updateControls = (open: boolean, value: string) => act(async () => {
      controls.classList.toggle('buret-docking-poses-files-open', open);
      info.setAttribute('aria-expanded', String(open));
      slider.value = value;
      slider.setAttribute('aria-valuetext', 'Frame ' + value);
      await new Promise(resolve => setTimeout(resolve, 5));
    });
    await updateControls(true, '1');
    expect(host.querySelector('.annotation-layer[data-suspended]')).toBeTruthy();
    await updateControls(false, '2');
    expect(host.querySelector('.annotation-layer[data-suspended]')).toBeNull();
    expect(host.textContent).toContain('Annotating · 0');
    await updateControls(false, '1');
    expect(host.textContent).toContain('Annotating · 1');
    await render(2, 2);
    expect(host.textContent).toContain('Annotating · 0');
    await render(1);
    expect(host.textContent).toContain('Annotating · 1');
    const click = async (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
    const fill = async (text: string) => act(async () => {
      const comment = host.querySelector('input')!;
      Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')!.set!.call(comment, text);
      comment.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('[aria-label="Take a screenshot"]');
    expect(host.querySelector('img')?.src).toContain('scene');
    const originalBounds = frame.getBoundingClientRect;
    expect(host.querySelector('.annotation-region')).toBeTruthy();
    frame.getBoundingClientRect = () => new browser.DOMRect(0, 0, 350, 400);
    await act(async () => redraw());
    expect(host.querySelector('.annotation-region')).toBeNull();
    expect(host.querySelector('.annotation-pin')).toBeNull();
    expect(host.querySelector('.annotation-detached button')?.getAttribute('aria-label')).toContain('Check position');
    expect(host.querySelector('img')?.src).toContain('scene');
    frame.getBoundingClientRect = originalBounds;
    await act(async () => redraw());
    await click('.annotation-pin');
    await fill('Changed');
    projectionView[0] = 2;
    await act(async () => redraw());
    expect(host.querySelector('.annotation-region')).toBeNull();
    expect(host.querySelector('input')?.value).toBe('Changed');
    projectionView[0] = 1;
    await act(async () => redraw());
    expect(host.querySelector('.annotation-region')).toBeTruthy();
    await render(0);
    expect(host.textContent).toContain('Annotating · 0');
    expect(host.querySelector('input')).toBeNull();
    await render(1);
    expect(host.querySelector('input')?.value).toBe('Changed');
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Toggle screenshot preview"]')?.disabled).toBe(false);
    await click('.annotation-submit');
    await updateControls(false, '2');
    hold = true;
    await pointer(canvas, 'pointerdown');
    await pointer(canvas, 'pointerup');
    await fill('Slow pick');
    await click('.annotation-submit');
    await updateControls(false, '3');
    expect(pick).toBeTruthy();
    await act(async () => { reply(pick, { surface: 'molstar', atomCount: 3 }); });
    expect(host.textContent).toContain('Annotating · 0');
    await updateControls(false, '2');
    expect(host.querySelector('.annotation-pin')?.getAttribute('aria-label')).toContain('Slow pick');
    const style = document.createElement('style');
    style.textContent = await Bun.file(new URL('../apps/desktop/src/components/annotation-layer.css', import.meta.url)).text();
    document.head.append(style);
    const retries: unknown[] = [];
    Object.assign(browser, { BuretteMcpWorkspace: { addAnnotationsToChat: async (message: unknown) => {
      retries.push(message);
      throw Object.assign(new Error('This chat cannot receive the screenshot.'), {
        name: retries.length === 1 ? 'AnnotationImageUploadError' : 'Error',
      });
    } } });
    await click('.annotation-send');
    const retryButton = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(browser.getComputedStyle(retryButton).pointerEvents).toBe('auto');
    expect(retries).toHaveLength(1);
    await click('[role="alert"] button');
    expect(retries).toHaveLength(2);
    expect(retries[1]).toMatchObject({ image: null, text: expect.stringContaining('Slow pick') });
    expect(host.querySelector('[role="alert"] button')).toBeNull();
    expect(host.textContent).toContain('Annotating · 1');
    let finish = () => {};
    const sent: unknown[] = [];
    Object.assign(browser, { BuretteMcpWorkspace: { addAnnotationsToChat: (message: unknown) => {
      sent.push(message);
      return new Promise<void>(resolve => { finish = resolve; });
    } } });
    hold = false;
    await pointer(canvas, 'pointerdown');
    await pointer(canvas, 'pointerup');
    await fill('Second comment');
    await click('.annotation-submit');
    expect(sent).toHaveLength(0);
    expect(host.textContent).toContain('Annotating · 2');
    await click('.annotation-send');
    expect(sent).toHaveLength(1);
    expect((sent[0] as {text: string}).text).toMatch(/1\. Slow pick[\s\S]*2\. Second comment/);
    expect(sent[0]).toMatchObject({ image: { data: 'scene' }, text: expect.stringContaining('3 atoms') });
    await updateControls(false, '1');
    await act(async () => { finish(); });
    expect(host.querySelector('.annotation-pin')?.getAttribute('aria-label')).toContain('Changed');
    await updateControls(false, '2');
    expect(host.textContent).toContain('Annotating · 0');
    await render(0, 1, true);
    await updateControls(false, '1');
    await render(1);
    expect(host.textContent).toContain('Annotating · 0');
    hold = true;
    const picked = Array.from({ length: 96 }, (_, atomIndex) => ({
      atomIndex, chain: 'A', compId: 'BTN', sequence: 300, atomName: 'C1',
    }));
    for (let index = 1; index <= 20; index++) {
      await pointer(canvas, 'pointerdown');
      await pointer(canvas, 'pointerup');
      await act(async () => { reply(pick, { surface: 'molstar', atomCount: 96, atomIdentities: picked }); });
      await fill('Ω'.repeat(1200) + index);
      if (index < 20) await click('.annotation-submit');
    }
    const lastPick = pick;
    await pointer(canvas, 'pointerdown');
    await pointer(canvas, 'pointerup');
    expect(pick).toBe(lastPick);
    expect(host.querySelector('form')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('20 annotations');
    expect(host.querySelectorAll('.annotation-pin')).toHaveLength(20);
    await click('.annotation-send');
    expect(sent).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('too large to attach');
    expect(host.querySelectorAll('.annotation-pin')).toHaveLength(20);
    projectionView[0] = 2;
    await act(async () => redraw());
    const accessories = host.querySelector('.annotation-accessories')!;
    expect(accessories.querySelector('[role="alert"]')?.textContent).toContain('too large to attach');
    expect(accessories.querySelector('[role="radiogroup"]')?.textContent).toContain('Atoms');
    expect(accessories.querySelectorAll('.annotation-detached button')).toHaveLength(20);
    projectionView[0] = 1;
    await act(async () => redraw());
    await click('.annotation-pin');
    expect(host.querySelector('input')?.value).toBe('Ω'.repeat(1200) + 1);
  } finally {
    await act(async () => root.unmount());
    useWorkspacePanesStore.setState({ selectedTabs: previousSelection });
    await browser.happyDOM.close();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
