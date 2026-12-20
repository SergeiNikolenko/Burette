import { lazy, Suspense, useMemo, useState } from "react";
import { useIndexedTrajectorySource } from "../../lib/workbench/indexed-trajectory-source";
import { useTrajectoryFrame } from "../../lib/workbench/source";
import { SegmentedControl, SegmentedControlItem } from "../ui/segmented-control";
import { useModelFrames, useScientificPlots } from "../../lib/workbench/plots-tool";
import type { ViewerDocument } from "../../types";
import type { ShellActions } from "../types";
const Panel = lazy(() => import("./plots-panel").then(module => ({ default: module.PlotsPanel })));
const IndexedPanel = lazy(() => import("./indexed-plots-panel").then(module => ({ default: module.IndexedPlotsPanel })));
const Matrix = lazy(() => import("./trajectory-rmsd-panel"));
const identities = new WeakMap<object, number>(); let serial = 0;

/** Each source revision owns its atom selection and units; native frame events do not remount its charts. */
export function PlotsDockContent({ document, actions }: { document: ViewerDocument | null; actions: ShellActions }) {
  const { available: scientific, science, text } = useScientificPlots(document);
  const owner = useMemo(() => ({}), [document, science, text]);
  const { available: indexed } = useIndexedTrajectorySource(scientific ? null : document);
  const models = useModelFrames(document);
  const event = useTrajectoryFrame(document?.id ?? null);
  const [view, setView] = useState("series");
  if (!document || !(scientific || indexed || models)) return null;
  let id = identities.get(owner); if (id === undefined) { id = ++serial; identities.set(owner, id); }
  const key = scientific ? id : `${document.id}:${document.runtimePath}:${document.openClaimId ?? ""}`;
  const series = scientific && science && text !== null
    ? <Panel key={key} document={document} actions={actions} science={science} sourceText={text} />
    : indexed ? <IndexedPanel key={key} document={document} actions={actions} /> : null;
  if (!event || event.frameCount < 2 || (scientific && science?.frames.length !== event.frameCount)) return <Suspense fallback={null}>{series}</Suspense>;
  const matrix = !series || view === "matrix";
  return <Suspense fallback={null}>
    {series && <div className="px-3 pt-2"><SegmentedControl value={view} onValueChange={setView} aria-label="Trajectory plot">
      <SegmentedControlItem value="series">Series</SegmentedControlItem>
      <SegmentedControlItem value="matrix">RMSD Matrix</SegmentedControlItem>
    </SegmentedControl></div>}
    {series && <div style={{ display: matrix ? "none" : "contents" }}>{series}</div>}
    {matrix && <Matrix key={`${key}:${event.segmentStartFrame}:${event.frameCount}`} document={document} event={event} actions={actions} />}
  </Suspense>;
}
