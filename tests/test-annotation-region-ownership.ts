import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { annotationProjection, captureAnnotatedView, clearRegionSelection, clickTargetBox, controlAt, deliverAnnotations, describeRegion } from "../apps/desktop/src/lib/annotation-region";

const window = new Window({ url: "http://localhost/" });
Object.assign(globalThis, { window, document: window.document, HTMLIFrameElement: window.HTMLIFrameElement, HTMLCanvasElement: window.HTMLCanvasElement });
const layer = document.createElement("div");
const frames = [document.createElement("iframe"), document.createElement("iframe")];
document.body.append(layer, ...frames);
const regions: { type: string; mark?: string; point?: boolean }[] = [];
const actions: string[][] = [[], []];
for (const [index, frame] of frames.entries()) {
  frame.className = "viewer-iframe";
  frame.dataset.renderer = "molstar";
  frame.dataset.documentId = String(index);
  frame.getBoundingClientRect = () => new window.DOMRect(0, 0, 500, 400);
  const target = frame.contentWindow!;
  target.postMessage = ((message: { body: { id: string; action: { type: string } } }) => {
    regions.push(message.body.action);
    actions[index].push(message.body.action.type);
    queueMicrotask(() => window.dispatchEvent(new window.MessageEvent("message", {
      source: target,
      data: { source: "burette-agent-viewer", body: { type: "agent-action-result", id: message.body.id,
        result: { ok: true, result: message.body.action.type === "annotation_snapshot"
          ? { dataUri: "data:image/jpeg;base64,image-" + index, mimeType: "image/jpeg" }
          : { surface: "molstar", atomCount: 1 } } } },
    })));
  }) as typeof target.postMessage;
}
try {
  document.elementsFromPoint = () => [frames[0]];
  const rect = { left: 10, top: 10, width: 20, height: 20 };
  const target = await describeRegion(layer, rect, "atom", true);
  assert.equal(target?.surface, "molstar");
  // The old page is hidden and another page visible by the time cleanup runs.
  frames[0].style.display = "none";
  document.elementsFromPoint = () => [frames[1]];
  clearRegionSelection([{ id: 1, rect, pin: { x: 10, y: 10 }, comment: "Old page", target }]);
  assert.ok(regions[0].point && regions[0].mark);
  assert.equal(regions[1].mark, regions[0].mark);
  assert.deepEqual(actions, [["describe_region", "clear_selection"], []]);
  assert.deepEqual(Object.keys(target!), ["surface", "atomCount"], "Frame ownership stays out of serialized context");

  frames[0].style.display = "";
  frames[0].classList.add("page-surface");
  const expected = { data: "image-1", mimeType: "image/jpeg" };
  assert.deepEqual(await captureAnnotatedView([]), expected);
  assert.equal(await captureAnnotatedView([], "0"), null);
  frames[0].dataset.workspaceVisible = "true";
  assert.deepEqual(await captureAnnotatedView([], "1"), expected);
  frames[0].hidden = true;
  assert.deepEqual(await captureAnnotatedView([]), expected);
  const sent: unknown[] = [];
  Object.assign(window, { BuretteMcpWorkspace: { sendAnnotations: async (value: unknown) => sent.push(value) } });
  await deliverAnnotations("Visible document", [{ id: 2, rect, pin: { x: 10, y: 10 }, comment: "Page 2", target }], null, "1");
  assert.deepEqual(sent.map(message => (message as { image: unknown }).image), [expected]);
  assert.deepEqual(actions[0], ["describe_region", "clear_selection"]);
  const mark = { id: 3, rect, pin: { x: 10, y: 10 }, comment: "Old view", target, projection: annotationProjection(frames[1]) };
  frames[1].getBoundingClientRect = () => new window.DOMRect(0, 0, 350, 400);
  assert.equal(await captureAnnotatedView([mark], "1"), null);
  await deliverAnnotations("Changed view", [mark], expected, "1");
  assert.deepEqual((sent[1] as { image: unknown }).image, expected);
  await captureAnnotatedView([mark, { ...mark, id: 4, projection: annotationProjection(frames[1]) }], "1");
  assert.deepEqual((regions.at(-1) as { marks?: unknown[] }).marks, [{ index: 2, ...rect, pinX: 10, pinY: 10 }]);

  // Controls such as the Annotate button itself must never be captured or highlighted.
  const toggle = document.createElement("button");
  toggle.className = "annotate-toggle";
  toggle.setAttribute("data-annotate-ignore", "");
  const label = document.createElement("span");
  label.textContent = "Annotate";
  toggle.append(label);
  document.body.append(toggle);
  document.elementsFromPoint = () => [label, toggle];
  assert.equal(controlAt(layer, 20, 20), true);
  assert.equal(clickTargetBox(layer, 20, 20), null);
  assert.equal(await describeRegion(layer, { left: 10, top: 10, width: 20, height: 20 }, "atom"), null);
} finally {
  await window.happyDOM.close();
}
console.log("Annotation cleanup only clears the originating molecular page");
