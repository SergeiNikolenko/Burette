---
name: trajectory-review
description: "Use when reviewing molecular trajectories, frame metrics, representative structures, or trajectory result bundles in Burette."
---

# Trajectory Review

Use this workflow for MD trajectories, Desmond-like bundles, representative
frames, RMSD/RMSF/contact plots, and trajectory cleanup outputs.

## Workflow

For the native workspace, reuse the existing session. Self-contained multi-frame
XYZ/PDB files open with `control_inline_viewer` action `open_files`.
The native widget does not expose model-driven frame commands: the user steps
or plays frames with the viewer's timeline controls. Report that limitation
instead of using camera spin or procedural wiggle as trajectory playback.
Missing topology/coordinates must be reported explicitly.

1. Run preflight.
2. Identify the trajectory bundle and required companion files.
3. Open the displayable structure or bundle through `open-workspace`.
4. Validate trajectory metrics and artifacts as a bounded snapshot.
5. Render metrics and artifact provenance in a Burette side panel or adjacent
   report file.
6. When presenting MD dynamics alongside binding-site or multi-target narrative
   context, package a strided multi-model trajectory step in
   [mvs-story](../mvs-story/SKILL.md) (explored via **Loop**, **fps**, frame
   slider, and **Smooth**) and place any callout `primitives` under the
   `structure` node with MVS atom expressions (avoiding PBC-wrapping lipids) so
   leader lines track moving atoms across every frame.
7. Use Browser or Computer visual QA when trajectory controls or frame display
   must be verified.

## Supported State Labels

- `supported`: the bundle opens and observe reports trajectory-ready state.
- `partial`: metrics or representative frames are reviewable, but interactive
  trajectory controls are missing or incomplete.
- `unsupported`: required topology/coordinate files are absent or unreadable.
- `external_workflow`: cleanup or production MD must run outside Burette.
