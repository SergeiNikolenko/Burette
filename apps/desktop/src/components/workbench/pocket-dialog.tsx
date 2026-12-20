import { useMemo, useState } from "react";
import { pickBrowserFiles } from "../../lib/browser-file-picker";
import { fileStem } from "../../lib/workbench/formats";
import { useOwnedSourceText } from "../../lib/workbench/owned-source-text";
import { readPocketSource, pocketScript, pocketSelection, readPocketResult } from "../../lib/workbench/pocket-job";
import template from "../../lib/workbench/minimize_pocket.py?raw";
import type { ViewerDocument } from "../../types";
import type { ShellActions } from "../types";
import { Button } from "../ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";

type Props = {
  document: ViewerDocument | null;
  actions: Pick<ShellActions, "openStructureRecords" | "saveKetcherExportFile">;
  isCurrent: () => boolean;
  onDone: () => void;
};
const message = (error: unknown) => error instanceof Error ? error.message : "Could not process this job.";
type Result = Awaited<ReturnType<typeof readPocketResult>>;
type Selection = ReturnType<typeof pocketSelection>;

export default function PocketDialog({ document, actions, isCurrent, onDone }: Props) {
  const source = useOwnedSourceText(document, 4_000_000, "Choose a PDB up to 4 MB.");
  const parsed = useMemo(() => {
    try { return source.text ? { model: readPocketSource(source.text) } : {}; }
    catch (error) { return { error: message(error) }; }
  }, [source.text]);
  const [choice, setChoice] = useState("");
  const [radius, setRadius] = useState(5);
  const [sideChains, setSideChains] = useState(false);
  const ligands = parsed.model?.ligands ?? [];
  const ligand = ligands.length === 1 ? ligands[0] : ligands.includes(choice) ? choice : "";
  const { selection, problem } = useMemo(() => {
    try { return parsed.model && ligand ? { selection: pocketSelection(parsed.model, ligand, radius, radius && sideChains ? "side-chains" : "whole") } : {}; }
    catch (error) { return { problem: message(error) }; }
  }, [parsed, ligand, radius, sideChains]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [outcome, setOutcome] = useState<{ selection: Selection; result: Result } | null>(null);
  const result = outcome?.selection === selection ? outcome?.result : null;
  const error = source.error || parsed.error || problem || failure;
  const run = async (task: "export" | "import" | "open") => {
    if (busy || !selection || !document || !isCurrent()) return;
    const owner = source.capture();
    if (!owner) return;
    const valid = () => owner.isCurrent() && isCurrent();
    setBusy(true);
    setFailure("");
    try {
      if (task === "export") {
        const text = await pocketScript(selection, template);
        if (!valid()) return;
        const saved = await actions.saveKetcherExportFile({ title: "minimize.py", extension: "py", text,
          beforeWrite: async () => { if (!valid()) throw new Error("Source changed. Export again."); } });
        if (saved.status === "failed") throw new Error(saved.message);
      } else if (task === "import") {
        const [file] = await pickBrowserFiles({ accept: ".json" });
        if (!file || !valid()) return;
        setOutcome(null);
        if (file.size > 4_000_000) throw new Error("Choose a result.json up to 4 MB.");
        const next = await readPocketResult(selection, await file.text());
        if (valid()) setOutcome({ selection, result: next });
      } else if (result) {
        const path = `${fileStem(document.title)}-minimized.pdb`;
        const opened = await actions.openStructureRecords([{ path, inputExtension: "pdb", text: result.pdb }],
          undefined, { newDocument: true, shouldApply: valid });
        if (valid() && opened.length) onDone();
        else if (valid()) throw new Error("Could not open the minimized copy.");
      }
    } catch (error) {
      if (valid()) setFailure(error instanceof SyntaxError ? "Choose a valid result.json." : message(error));
    } finally {
      owner.release();
      setBusy(false);
    }
  };
  return <>
    <DialogHeader>
      <DialogTitle>Minimize pocket</DialogTitle>
      <DialogDescription className="truncate">{document?.title} · External OpenMM</DialogDescription>
    </DialogHeader>
    {parsed.model ? <div className="workbench-form">
      <div className="workbench-grid">
        <label className="workbench-field">
          <span>Ligand</span>
          <NativeSelect size="sm" value={ligand} disabled={busy}
            onChange={event => { setChoice(event.target.value); setFailure(""); }}>
            {!ligand && <NativeSelectOption value="" disabled>Choose a residue</NativeSelectOption>}
            {ligands.map(id => <NativeSelectOption key={id} value={id}>{id}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className="workbench-field">
          <span>Mobile region</span>
          <NativeSelect size="sm" value={radius} disabled={busy}
            onChange={event => { setRadius(Number(event.target.value)); setFailure(""); }}>
            <NativeSelectOption value={0}>Ligand only</NativeSelectOption>
            {[2,3,4,5,6,7,8,9,10,11,12].map(r => <NativeSelectOption key={r} value={r}>Ligand + {r} Å</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </div>
      {radius > 0 && <label className="workbench-field">
        <span>Neighbor atoms</span>
        <NativeSelect size="sm" value={sideChains ? "side-chains" : "whole"} disabled={busy}
          onChange={event => { setSideChains(event.target.value === "side-chains"); setFailure(""); }}>
          <NativeSelectOption value="whole">Whole residues</NativeSelectOption>
          <NativeSelectOption value="side-chains">Protein side chains</NativeSelectOption>
        </NativeSelect>
      </label>}
      {selection && <>
        <p className="text-sm tabular-nums">Mobile atoms: {selection.mobile.length}. Frozen atoms: {parsed.model.atoms.length - selection.mobile.length}.</p>
        {radius > 0 && <p className="workbench-status">Move {sideChains ? "standard protein side chains" : "whole ATOM residues"} within {radius} Å by heavy-atom distance. Other HETATM sites stay fixed.</p>}
        {selection.neighbors.length > 0 && <p className="max-h-16 overflow-y-auto text-xs">{selection.neighbors.join(" · ")}</p>}
      </>}
    </div> : !error && <p className="workbench-status">Reading PDB…</p>}
    {selection && (result ? <div className="workbench-form text-sm tabular-nums" role="status">
      <p>Potential energy: {result.initial.toFixed(2)} → {result.final.toFixed(2)} kJ/mol</p>
      <p>Ligand RMSD {result.rmsd.toFixed(3)} Å · Max frozen drift {result.drift ? result.drift.toExponential(1) : "0"} Å</p>
      <p>Mobile RMS force {result.rmsForce.toFixed(2)} kJ/mol/nm{result.rmsForce > 10 && " · Above target"}</p>
      <p className="workbench-status" title={result.system}>Heavy atoms, no fit. Potential energy is not binding energy.</p>
    </div> : <div className="workbench-form text-sm">
      <p>Run the exported job with OpenMM 8 and your trusted, parameterized System XML. Confirm identical atom order. No periodic forces, constraints or virtual sites.</p>
      <code className="select-text break-all text-xs">python minimize.py system.xml --confirm-order</code>
      <p className="workbench-status">The script includes coordinates. Import its result.json to review changes before opening a copy.</p>
    </div>)}
    {error && <p className="workbench-error" role="alert">{error}</p>}
    <DialogFooter>
      <Button variant="ghost" onClick={onDone}>Close</Button>
      {selection && <>
        <Button variant="outline" disabled={busy} onClick={() => void run("import")}>Import result…</Button>
        {result ? <Button disabled={busy} onClick={() => void run("open")}>Open minimized copy</Button>
          : <Button disabled={busy} onClick={() => void run("export")}>Export OpenMM job…</Button>}
      </>}
    </DialogFooter>
  </>;
}
