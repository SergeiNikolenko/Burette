import { Suspense, lazy } from "react";
import { closeWorkbenchDialog, useWorkbenchDialogRequest } from "../../lib/workbench/dialog-store";
import { structureEditAvailable } from "../../lib/workbench/graph-draft";
import type { ShellActions } from "../types";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog";

const SmartsForm = lazy(() => import("./smarts-select-form").then((module) => ({
  default: module.SmartsForm,
})));

/** Select by SMARTS, from the 3D context menu's Select section or the command palette. */
export function SmartsSelectDialogHost({ actions, onError }: { actions: ShellActions; onError: (error: unknown, prefix: string) => void }) {
  const request = useWorkbenchDialogRequest();
  const document = request?.kind === "smarts" ? request.document : null;
  return (
    <Dialog open={Boolean(document)} onOpenChange={(open) => { if (!open && document) closeWorkbenchDialog(); }}>
      {document ? <DialogContent aria-describedby={undefined} variant="form" size="narrow">
        <DialogHeader><DialogTitle>Select by SMARTS</DialogTitle></DialogHeader>
        {structureEditAvailable(document) ? (
          <Suspense fallback={null}>
            <SmartsForm key={document.id} document={document} actions={actions} onError={onError} />
          </Suspense>
        )
          : <p role="alert" className="text-sm text-destructive">SMARTS selection needs a MOL or SDF structure.</p>}
      </DialogContent> : null}
    </Dialog>
  );
}
