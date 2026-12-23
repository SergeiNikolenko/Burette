import { useState } from "react";
import { loadRDKitModule } from "../../lib/rdkit-module";
import { smartsMatchAtoms } from "../../lib/molecular-workbench/smarts-match";
import { closeWorkbenchDialog } from "../../lib/workbench/dialog-store";
import { selectSourceAtoms } from "../../lib/workbench/select-commands";
import type { ViewerDocument } from "../../types";
import type { ShellActions } from "../types";
import { Button } from "../ui/button";
import { DialogFooter } from "../ui/dialog";
import { Input } from "../ui/input";
import { useGraphDraft } from "./use-graph-draft";

export function SmartsForm({ document, actions, onError }: { document: ViewerDocument; actions: ShellActions; onError: (error: unknown, prefix: string) => void }) {
  // The draft is the scene the viewer shows, so its atom order is the scene's source order.
  const draft = useGraphDraft(document);
  const [pattern, setPattern] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const molfile = draft.history?.current.structure.molfile ?? null;
  const select = async () => {
    if (!molfile) return;
    setBusy(true); setError(null);
    try {
      const atoms = smartsMatchAtoms(await loadRDKitModule(), molfile, pattern);
      if (!atoms.length) { setError("No atoms match this pattern."); return; }
      // While the modal is open the scene is aria-hidden and its selection reports are
      // ignored, so the dialog closes first, as the command palette does.
      closeWorkbenchDialog();
      void Promise.resolve(selectSourceAtoms(actions, document, atoms)).catch((caught: unknown) => onError(caught, "Select by SMARTS failed"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  };
  return (
    <form className="workbench-form" onSubmit={(event) => { event.preventDefault(); void select(); }}>
      <label className="workbench-field"><span>SMARTS</span>
        <Input variant="compact" value={pattern} placeholder="[OX2H]" aria-label="SMARTS" spellCheck={false} autoComplete="off" autoFocus
          onChange={(event) => { setPattern(event.target.value); setError(null); }} />
      </label>
      {error ?? draft.error ? <p role="alert" className="text-sm text-destructive">{error ?? draft.error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={closeWorkbenchDialog}>Cancel</Button>
        <Button type="submit" disabled={busy || !molfile || !pattern.trim()}>Select</Button>
      </DialogFooter>
    </form>
  );
}
