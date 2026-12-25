# MolViewSpec authoring reference

Use this reference when a Story needs more than an installed template. It is a
routing index, not a frozen copy of the upstream documentation. MolViewSpec and
Mol* can evolve, so use `burette.get_mvs_authoring_reference` as the execution
contract for the Mol* version bundled with Burette.

## Progressive lookup

1. Call `burette.get_mvs_authoring_reference` without `nodeKind` and choose
   `schema: "scene"` or `schema: "animation"`.
2. Request one unfamiliar node at a time, for example `component`, `focus`,
   `primitive`, `volume_representation`, or `interpolate`.
3. Follow the returned parent constraints, parameter types, defaults, and
   descriptions exactly.
4. Validate the complete MVSJ or MVSX with `burette.validate_story`.
5. Open the result and perform visual QA; schema validity does not prove that a
   selector matches atoms or that a camera communicates the intended evidence.

The scene overview reports the installed MolViewSpec version and these node
families:

- source and parsing: `download`, `parse`, `coordinates`;
- molecular structure: `structure`, `transform`, `instance`, `component`,
  annotation-derived components;
- visual encodings: `representation`, `color`, `opacity`, `clip` and
  annotation-derived colors;
- explanation: `label`, `tooltip`, `focus`, `camera`, `canvas`;
- spatial evidence: `primitives`, `primitive`, URI-backed primitives;
- density and other grids: `volume`, `volume_representation`;
- animation: `animation`, `interpolate` in the separate animation schema.

## Official documentation map

- [Introduction](https://molstar.org/mol-view-spec-docs/): concepts, MVSJ,
  MVSX, multi-state files, and builder examples.
- [Tree Schema](https://molstar.org/mol-view-spec-docs/tree-schema/): valid
  parent-child relationships and node parameters.
- [Selectors](https://molstar.org/mol-view-spec-docs/selectors/): static
  selectors, residue or atom expressions, unions, and numbering systems.
- [Annotations](https://molstar.org/mol-view-spec-docs/annotations/): external
  CIF/JSON annotations for components, colors, labels, and tooltips.
- [Camera Settings](https://molstar.org/mol-view-spec-docs/camera-settings/):
  explicit camera vectors, focus, and reproducible framing.
- [Primitives](https://molstar.org/mol-view-spec-docs/primitives/): meshes,
  tubes, arrows, distance lines, labels, and other explanatory geometry.
- [Volumetric Data](https://molstar.org/mol-view-spec-docs/volumetric-data/):
  density and grid sources, isosurfaces, colors, and opacity.
- [Animations](https://molstar.org/mol-view-spec-docs/animations/):
  interpolation targets and animation authoring.
- [Mol* MVS Extension and demos](https://molstar.org/mol-view-spec-docs/mvs-extension/):
  integration examples and runnable demonstrations.
- [OpenAPI JSON schema](https://molstar.org/mol-view-spec-docs/tree-schema/openapi.json):
  upstream machine-readable schema. Prefer the Burette reference tool when the
  upstream schema and installed Mol* version differ.

## Authoring choices

### MVSJ versus MVSX

- Use MVSJ when every resource has a stable HTTP(S) URL or accompanies the file
  with the same relative layout.
- Use MVSX when local coordinates, volumes, annotations, primitive data, or
  other sidecars must travel with the Story.
- A multi-state Story contains a complete root scene for each snapshot. Do not
  rely on click history or state inherited from the previous snapshot.

### Selectors and annotations

- Prefer `label_*` identifiers for stable mmCIF semantics. Use `auth_*` when the
  scientific question explicitly uses author or PDB numbering.
- Confirm that a selector matches the intended atoms in the rendered structure.
  An empty but syntactically valid component is not useful evidence.
- Use annotation-backed nodes for repeated, data-driven categories rather than
  generating a large number of handwritten components.
- Record the annotation source, field, units, category meaning, and missing-data
  handling in the Story description or accompanying report.

### Camera, focus, primitives, and volume

- Prefer explicit root-level `camera` (`position`, `target`, `up`) computed from
  3D atom geometry over default `focus` (`direction: [0,0,-1]`) so back-facing
  interfaces, glycans, and measurements are unobstructed and uncropped.
- Use Burette component refs in Automatic mode rather than custom per-step
  representation styles:
  - `ref: "burette-environment"` renders curated key residues (typically 6–12)
    in click-focus surroundings geometry plus native Mol* non-covalent
    `interactions`.
  - `ref: "burette-focus-target"` adds click-focus target emphasis to 1–4
    focal/hotspot residues.
  - `ref: "burette-surface"` adds a translucent (`alpha: 0.2`) molecular context
    surface to a target chain.
- Put `label_background_color` and `tooltip` on the parent `primitives` node, never on child
  `distance_measurement` or `label` primitives (Mol* raises `FormatError`).
- Anchor every `distance_measurement` endpoint on a visibly rendered atom
  (`burette-environment` sticks, ligand, ion, or glycan). Scale `label_size` to
  camera distance (~`0.035–0.045 × distance`). Always place every 3D `label`
  outside the molecular silhouette on open margin space in the camera right/up
  plane — never directly on raw atom/pocket coordinates (`label_offset` alone
  is only a camera-ray depth nudge). Pair one thin leader `tube` (length
  `>= 2 Å`) and one concise `label` (1–3 words; details in parent
  `primitives.params.tooltip`) in the same `primitives` node per callout, match
  one tube endpoint to `label.position`, and set an edge `label_attachment`
  extending away from the tube (`middle-right` on left margin, `middle-left` on
  right margin, `bottom-center` above, `top-center` below).
- For MVS `animation` tracks (`interpolate` on `transform` etc.), pass
  `frame_time_ms: 50` (20 FPS) to keep frame counts compact (~30–50 frames) and
  load times fast. Burette preserves flat Illustrative shading across mesh
  primitives and every animated transition frame.
- Use primitives for explanation, measurement, and spatial context. Do not draw
  an interaction or distance that was not calculated from the loaded model.
- When revising an already-open Story in the native Burette viewer, update it
  in-place via `burette.control_inline_viewer` `{ type: "replace_file", path }`
  instead of opening duplicate viewer cards.
- State contour level, units, sign convention, and source for volume
  representations. A visually persuasive isosurface is not by itself a
  quantitative conclusion.

### Scientific and visual QA

- Keep compared structures, poses, maps, or frames in a documented common
  coordinate system before overlaying them.
- Use a consistent color mapping across snapshots and a colorblind-safe palette
  when colors encode categories.
- Put method status, units, uncertainty, and limitations next to quantitative
  claims. Templates do not calculate contacts, affinity, alignment, RMSD, or
  confidence.
- Inspect the first step and at least one transition on the real Burette canvas.
  Confirm nonblank geometry, readable labels, intended selections, and camera
  continuity.
