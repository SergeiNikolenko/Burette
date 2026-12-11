---
name: molecular-editor
description: "Use when drawing, sketching, or editing 2D chemical structures in the Burette molecular editor, converting XYZ and Z-matrix coordinates, or relaxing drawn structures into 3D."
---

# Burette Molecular Drawing & Coordinate Editing

Use this workflow when the user asks to draw, sketch, modify, or export a
chemical structure with Burette, convert between Cartesian (`XYZ`) and internal
(`Z-matrix`) coordinates, or turn a 2D sketch into a 3D conformer and render it.
For publication 3D protein/ligand figures and 60fps videos, route to
[bio-media](../bio-media/SKILL.md).

## 1. 2D Chemical Sketching (`burette.open_ketcher` / `burette.control_ketcher`)

The Burette molecular editor runs as an isolated, revision-checked workspace
surface. Never mutate source files silently.

1. Ensure an active workspace handle (`workspaceSessionId`) via
   `burette.open_workspace` (or attach to an existing session via
   `burette.get_context`).
2. Open the molecular editor surface with `burette.open_ketcher`, passing the
   `workspaceSessionId` and an optional bounded seed (`SMILES`, `MOL`, `KET`, or
   `RXN`, up to 64 KiB).
3. Read `modelContext.activeSurface` and `modelContext.chemicalEditor` from the
   response (or `burette.observe_workspace`). Confirm `activeSurface.ready` is
   `true` and `chemicalEditor.phase` is `"ready"`, and record `surfaceId` plus
   `structureRevision`.
4. Apply edits or exports with `burette.control_ketcher`:
   - Always pass `apiVersion: "burette-ketcher-agent/v1"`, `surfaceId`, and
     `expectedRevision: structureRevision`.
   - Supported operations include `set_structure`, `get_structure` (exports
     `smiles`, `mol`, `ket`, or `rxn`), `highlight_atoms`, `clear_structure`,
     and `request_persist`.
   - Refresh `expectedRevision` from the returned snapshot after every mutation.
     On `REVISION_CONFLICT` or tab switch, call `burette.observe_workspace`
     before retrying.
   - `request_persist` only opens a user-confirmation boundary
     (`status: "awaiting_user"`) and never overwrites a file on disk without
     explicit user action.

## 2. 3D Coordinate & Z-Matrix Conversion (`convert`)

For exact round-trip conversion between plain Cartesian `XYZ` and headerless
internal `Z-matrix` (including named/signed/shared variables and dummy atoms, up
to 512 rows and 1 MiB):

```bash
bun scripts/burette-agent.mjs convert --file molecule.xyz --format zmat --output molecule.zmat
bun scripts/burette-agent.mjs convert --file molecule.zmat --format xyz --output molecule.xyz
```

- Existing output paths require `--overwrite`; symlinks and identical input/output
  files are rejected.
- Read structured counts (`atomCount`, `byteCount`, `outputPath`) from the JSON
  envelope instead of streaming full coordinate files into chat context.

## 3. 2D-to-3D Relaxation & Rendering Handoff

When the user wants a drawn 2D molecule relaxed in 3D and photographed:

1. Export bounded `MOL` or `SMILES` from the molecular editor to an explicit
   working file (for example `outputs/sketch.sdf`).
2. Open it in a `browser-agent-shell` or `desktop-app` session and run typed
   workbench `prepare_3d` or `optimize` (`MMFF94`, `UFF`, or desktop `xtb:gfn2`
   / `xtb:gfnff`) via `burette.control_viewer` (`{"type":"workbench", ...}`),
   reporting `converged`, `iterations`, and energy.
3. Capture the rendered 3D view with `burette.capture_view` (or frame it via
   [bio-media](../bio-media/SKILL.md)) and inspect the returned image before
   presenting it.

## Completion Gate

- `activeSurface.ready` is `true` and `chemicalEditor.phase` is `"ready"` before
  reporting an interactive sketch;
- atom/bond counts and SMILES/formula reported to the user come from the bounded
  `chemicalEditor` or CLI envelope, never from guesswork;
- unsaved editor state is clearly distinguished from persisted files on disk.
