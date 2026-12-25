---
name: mvs-story
description: "Use when creating, validating, opening, observing, or navigating a multi-step MolViewSpec Story in Burette."
---

# MolViewSpec Story

Use Story as the primary agent-to-user explanation surface when a molecular
task benefits from a sequence: overview, target or pocket, ligand pose,
contacts, comparison, and conclusion. A Story is not a list of viewer clicks.
It is a reproducible MolViewSpec object with `kind: "multiple"` and one complete
scene tree per snapshot.

## Workflow

Keep the viewer on standard Automatic representation and preserve its chosen
Appearance (`Illustrative` flat shading applies automatically to polymers,
ligands, MVS primitives/distance measurements, and animated transition frames).

### One question per step

- Group related views, models and motion into one self-contained `.mvsx` card.
  Start with orientation, zoom to the evidence, compare in a stable camera,
  then state the takeaway and limitations. Use short titles and captions.
  Keep tables and long methods in a separate report. A single view can stay
  a regular viewer. Use native molecular representations and a stable palette
  across related steps.
- Keep comparison models independently selectable. Keep the shared receptor
  once and use separate branches for the alternatives. Match deliberate
  comparison colors to model names, even when chain IDs repeat. Check the
  comparison controls and restore visibility after isolation.
- Align related views on a verified common reference and use consistent
  framing. Use a common frame only for compatible models.
- Anchor labels to the relevant model, chain and residue. Show only contacts
  supporting the caption. Verify both endpoints on the displayed geometry,
  keep them visible and use Å once when the viewer supplies units. Describe
  proximity as such unless the interaction type is supported. Avoid fixed
  distance annotations on moving atoms. Put frame-specific findings on a
  clearly identified still. Label the features needed to answer this step’s question.

### Format the Story panel

Write step titles, 3D labels, and panel captions in the user's conversation
language (for example Russian when talking in Russian) for a domain lead who has
not read intermediate run logs or raw filenames. Never drop opaque internal IDs
(`A1q2-063`, `E1_trim_W2B_02`, `Stage-2B`) without naming what they represent
(`Циклический пептид A1q2-063`).

Lead with what to inspect. Explain only intentional color differences, never
standard element colors. Keep only essential labels visible. Put detail in
the label tooltip and use one concise caption per step. Avoid duplicate
headings and long legends. Give each short label a plain-language tooltip.
Use the parent `primitives.params.tooltip` for the explanation of a single
callout. Include method, provenance and limitations where they affect the
interpretation. Distinguish model predictions from experimental measurements.

For large ligands, distinguish verified modules such as the chelator, linker
and binder by carbon color while preserving element colors. Preserve required
atoms and meaningful source data.

Use Markdown paragraphs, bold names, lists, quotes, code and small tables with
right-aligned numeric columns. Avoid raw HTML and remote image URLs.

For a useful plot or reference view, package the actual PNG, JPEG or WebP
with the other MVSX resources and use `![Frame 6](images/frame-06.png)` in
the snapshot description. Match the archive path exactly, use simple ASCII
filenames without spaces, give meaningful alt text and put units in the
caption. Keep to four images and 512 KiB combined per step. Check the
rendered Story panel, including the image, in the active document.

### Motion within a step

When a project has real MD or dynamics results (`*.xtc`, `*.dcd`, `*.trr`, etc.),
include a bounded strided trajectory step in the Story so the user can inspect
actual motion directly instead of only static stills. Use the scrub-number FPS
field (`0.1–60 fps`) for inspection; this is a playback rate, not simulation time.
Bundle a bounded multi-frame XYZ or multi-model PDB once. In the motion
snapshot point `download` at that resource, `parse` with its matching format,
then use one `structure` with `type: "model"` and zero-based `model_index`
for the starting frame. Add the component and representation as usual.
For example, use frame 0 for an overview, the moving sequence on the next
step, and a separate single-frame resource for a fixed close-up. Keep atom
order and topology consistent. Use one moving model per step.

Use the viewer toolbar for navigation and the Story panel for the caption.
Verify Space, playback at 30 fps and Smooth without pausing. The playback
rate is independent of simulation time. In Auto, verify that returning
restores the last frame and smoothing with playback paused. Verify
measurements on original frames.
Record actual source frame indices, sampling stride and time
units when known. Name modes and conformers accurately. Camera movement or
interpolation alone cannot establish trajectory evidence. For large runs
show a representative sample and retain the original separately.

### Burette Engine Refs, Cameras & Packaging

- **Click-focus residue highlight + native contacts:** Curate only the key
  interface residues (typically 6–12 residues, never the whole protein) and give
  that component `ref: "burette-environment"`. Burette renders those exact
  residues in Mol*'s click-to-focus surroundings geometry and automatically
  computes and renders native non-covalent `interactions` (H-bonds, salt
  bridges, hydrophobic contacts, π-stacking). Do not draw artificial contact
  rods when native engine interactions cover the interface. Steps without a
  curated selection must not invent one.
- **Focal accent & context surface:** Optionally tag 1–4 focal/hotspot residues
  with `ref: "burette-focus-target"` for click-focus target emphasis, and tag a
  target/receptor chain with `ref: "burette-surface"` for a translucent
  (`alpha: 0.2`) molecular surface showing steric volume.
- **Multi-structure overlays & engine animations:** Overlay independent models
  in one snapshot using multiple `download -> parse -> structure` branches that
  share a coordinate frame (each branch can carry its own `burette-environment`
  and `burette-focus-target`). For `animation` + `interpolate` tracks (such as
  `transform` translations/rotations), use bounded sampling. Authored animation
  timing is independent of the trajectory toolbar.
- **Explicit unobstructed cameras:** Prefer root-level `camera` (`position`,
  `target`, `up`) computed from 3D coordinates over default `focus` (which looks
  down `-Z` and often hides back-facing interfaces or crops asymmetric
  complexes). Check that no foreground helices block the key seam, measurement
  line, or labels.
- **Anchored measurements & readable 3D labels:** Every `distance_measurement`
  endpoint must sit on a visible atom (sticks via `burette-environment`,
  ligands, ions, or glycans — never floating mid-air next to a cartoon ribbon).
  Put `label_background_color` on the parent `primitives` node (Mol* rejects it
  on child primitives with `FormatError`) and pair dark/saturated badge fills
  with `#ffffff` text without an outline,
  fully opaque backgrounds (`label_opacity: 1`), and
  `custom.molstar_label_params: { backgroundOpacity: 1, backgroundMargin: 0.34, borderWidth: 0, fontWeight: "bold" }`
  so Mol*'s default `0.5` background opacity and black glyph border never wash
  out labels in light mode. Scale `label_size` to camera distance
  (~`0.036–0.045 × distance` in Å, e.g. `4.5–5.0` at ~`125 Å` overview vs
  `1.6–2.1` at ~`40 Å` close-up). Always place every 3D `label` outside the
  molecular silhouette on open margin space in the camera right/up plane and
  connect it to its target atom with a thin leader `tube` — never place bare
  labels directly on atom or pocket coordinates (`label_offset: 0.9–1.5` is
  only a small depth nudge toward the camera, not a margin offset).
  Check both themes, the narrow pane and a moving frame when present. Keep
  the whole badge within the camera clipping planes so no line ends in empty space.
- **Legible sticks, CPK heteroatoms & offset callouts:** Keep `ball_and_stick`
  slim (`size_factor: 0.42–0.55`) and apply thematic colors to carbons only by
  layering `{ "kind": "color", "params": { "color": "white" }, "custom": { "molstar_color_theme_name": "element-symbol" } }`
  with `{ "kind": "color", "params": { "color": "#...", "selector": { "type_symbol": "C" } } }`
  so N/O/S/P/halogens/metals preserve native CPK colors. **Every** 3D `label`
  primitive must be an offset margin callout (never use component-level `label`
  nodes or batch bare `label` primitives on atoms without leaders): group one
  thin leader `tube` (length `>= 2 Å`) and one concise `label` (1–3 words; put
  details in `primitives.params.tooltip`) in the same `primitives` node per
  callout. Match one tube endpoint exactly to `label.position`, spread badges
  along the free margins so neither labels nor distance readouts collide, and
  use an edge `label_attachment` that extends *away* from the leader (`middle-right`
  on the left margin, `middle-left` on the right margin, `bottom-center` above,
  `top-center` below) so lines terminate at the badge border instead of crossing
  through text. On
  multi-frame MD/trajectory steps, never freeze callout tubes at Frame-0
  `[x, y, z]` coordinates: place `primitives` directly under the `structure`
  node using MVS atom expressions (`label_asym_id`, `label_seq_id`,
  `label_atom_id`) for moving endpoints (and pick non-PBC-wrapping residues or
  lipids) so callouts track atoms across every frame and during **Smooth**.
- **Compact archives & in-place updates:** Strip hydrogens when not required and
  package binder-only overlay files instead of duplicating the receptor PDB so
  `.mvsx` archives stay small and open fast. When iterating on a Story that is
  already open in the native Burette pane, replace it in-place with
  `burette.control_inline_viewer` `action: { type: "replace_file", path }`
  instead of opening a new viewer card every time.

1. Call `burette.list_story_templates`. Reuse the closest installed scaffold
   when its scientific purpose matches; otherwise write a short storyboard
   before generating JSON. Give every step one scientific purpose and one
   user-facing conclusion.
2. For a matching scaffold, call `burette.create_story_from_template` with all
   required variables and local resources. Treat the result as a starting
   point: replace generic prose with observed evidence and preserve its
   scientific caveats.
3. For nodes or features not already demonstrated by the template, read
   [the bundled authoring reference](references/molviewspec-authoring.md), then
   call `burette.get_mvs_authoring_reference` for the scene or animation
   overview and each unfamiliar node. This returns the exact contract from the
   Mol* version installed with Burette instead of relying on recalled syntax.
4. Build or customize a complete `root` scene for every snapshot. Keep selectors,
   representations, colors, labels, primitives, and camera settings inside the
   snapshot so any step can be loaded independently.
5. Give every snapshot a unique stable `key`, concise `title`, markdown
   `description`, `linger_duration_ms`, and `transition_duration_ms`.
6. When authoring without a template, call `burette.create_story` with the Story and an output ending in `.mvsj`
   or `.mvsx`. For local or relative resources, pass a `resources` mapping and
   use `.mvsx`; do not hand off a broken standalone `.mvsj`.
7. Call `burette.validate_story` on the resulting file.
8. In the native plugin open once with `burette.open_viewer`. Reuse the
   returned session. Wait for `observe_inline_viewer` to show a mounted,
   ready 3D view with the intended file and step before issuing controls.
   Recheck after a replacement or tab switch. In a mounted workspace the
   Story tool tab may own focus while the molecule remains visible. If so,
   use `activate_tab` with the observed file tab ID and observe again before
   capturing or controlling the scene. If still `awaiting_mount`,
   report the visual check as pending. Avoid duplicate cards and blind retries.
9. Use `control_inline_viewer` with `type: "story_control"` and operation
   `next`, then `previous`. Confirm the displayed step after each change.
   In a Browser workspace use `open_workspace`, `observe_story` and
   `control_story` on its own handle instead.
10. In **Auto**, inspect every distinct layout, including narrow views.
    Compare the rendered frame with its caption. Check framing, labels,
    contact endpoints, colors, controls and hover explanations. For repeated
    layouts inspect the first and last steps and the densest example. In the
    Codex workspace inspect the mounted widget and toolbar. For ChatGPT use
    the hosted plugin harness. A waiting session is not visual confirmation.

## Documentation boundary

The bundled reference covers every main upstream MolViewSpec documentation
area and links to the official pages. The reference tool is the version-matched
source of truth for supported nodes and parameters. Upstream tutorials and
demos remain external and should be consulted only when the task needs their
prose or runnable examples; do not inject the full website into every agent
turn.

## Installed Templates

- `structure-overview`: global fold to ligand context.
- `binding-site-tour`: overview, pocket focus, and evidence-qualified interpretation.
- `docking-pose-comparison`: receptor, two poses with required computed key-interaction
  primitive layers, matching endpoint-residue annotations, compact default-colored
  ball-and-stick ligands, and a consistently encoded overlay.
- `aligned-structure-comparison`: reference, candidate, and overlay; inputs must
  already share a coordinate frame.

The template catalog declares variables, storyboard purpose/evidence, and
caveats. Templates do not compute contacts, docking confidence, affinity,
alignment, RMSD, or trajectory metrics. The docking comparison refuses to
package without explicit interaction resources, endpoint-residue annotations,
and evidence summaries for both poses, but those inputs still must come from a
named calculation with method status, units, and uncertainty in the step text.

## Authoring Shape

`burette.create_story` accepts either a standard MolViewSpec multi-state object
or a compact authoring object:

```json
{
  "title": "Binding-site tour",
  "description": "Protein-ligand interaction walkthrough",
  "steps": [
    {
      "key": "overview",
      "title": "Complex overview",
      "description": "Locate the ligand at the center of the pocket.",
      "root": {
        "kind": "root",
        "children": []
      },
      "lingerDurationMs": 8000,
      "transitionDurationMs": 1000
    }
  ]
}
```

The tool normalizes this into:

```json
{
  "kind": "multiple",
  "metadata": {
    "title": "Binding-site tour",
    "timestamp": "...",
    "version": "1"
  },
  "snapshots": []
}
```

## Resource Rules

- Use only absolute HTTP(S) or data URLs in portable `.mvsj` files.
- Prefer `.mvsx` for local PDB, mmCIF, SDF, volume, annotation, or other
  sidecar resources.
- Resource keys in `resources` must exactly match relative `download.url`
  values in the scene trees; a leading `./` is normalized for compatibility
  with Mol* exports.
- External resources may use HTTP(S) or bounded data URLs. `file:` URLs and
  absolute filesystem paths are rejected; package those files in MVSX.
- Archive paths cannot be absolute, empty, contain backslashes, or traverse
  with `.` or `..`.
- Creation refuses to overwrite an existing output unless the user explicitly
  requests replacement.

## Story Controls

For native cards verify the mounted viewer and step changes with
`observe_inline_viewer`. Use `control_inline_viewer` with `type: "story_control"`.
For browser workspaces use `burette.observe_story` and `burette.control_story` with:

- `next` or `previous`;
- `goto` plus `index`, `key`, or snapshot `id`;
- `play` with optional `restart`;
- `pause`.

Preserve authored colors and callouts in Story captures. Use the standalone
palette and typography only for standalone media.

## Completion Gate

Complete only when:

- validation returns `ok: true` and all presentation `warnings` (`STATIC_PRIMITIVES_ON_TRAJECTORY_STEP`, `TUBE_CROSSES_CENTERED_LABEL`, `UNOFFSET_3D_LABEL`, `OVERLAPPING_3D_LABELS`, `LOW_CONTRAST_PRIMITIVE_LABEL`, `MONOCHROME_BALL_AND_STICK`, `FAT_BALL_AND_STICK`, `EXCESSIVE_GEOMETRIC_PRIMITIVES`, `CHECK_STORY_COLORS`, `DUPLICATE_DISTANCE_UNIT`) are resolved;
- every relative resource is present in MVSX;
- the workspace and viewer report ready;
- the native card reports a mounted viewer via `observe_inline_viewer` or the
  browser workspace reports `observe_story.available`, with the expected steps;
- next/previous returns the expected step metadata;
- Browser or `capture_scene` confirms readable high-contrast labels, zero detached or text-crossing leader lines, and on MD trajectory steps intact atom tracking across Frame 1 and a mid-trajectory frame (including **Smooth**) in light and dark themes.
