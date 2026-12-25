---
name: bio-media
description: "Use when rendering or drawing publication-grade molecular stills, binding-site figures, pharmacophore/orbital/measurement renders, or smooth 60fps 3D molecular videos with Burette."
---

# Burette Molecular Photography & 3D Bio-Video

Produce publication-grade molecular stills and smooth 60fps 3D camera videos
using Burette's real WebGL2 `Illustrative` renderer and MolViewSpec Stories
(directly through `burette.capture_view` and `scripts/burette-agent.mjs`, or
through `cleanshot-studio bio-still` / `bio-video` when the host `media-studio`
runtime is installed). For 2D chemical sketching or XYZ/Z-matrix coordinate
editing, route to [molecular-editor](../molecular-editor/SKILL.md).

## Visual Quality Contract

Preserve authored colors and callouts in Story captures. Use the standalone
palette and typography only for standalone media. Use `--preserve-mvs` with
`burette-webkit-host` for captures of authored MVS scenes.

1. **Real Burette WebGL2 `Illustrative` rendering — never flat or plastic fallbacks:**
   - Keep Burette's native `ignoreLight: true` flat ambient shading with crisp
     ~1px black ambient-occlusion outlines (`scale ~0.88-1.0`, `threshold: 0.33`,
     `multiScale: off`) and no forced molecular surface unless requested.
   - Match light and dark scenes cleanly across framing surfaces. Keep companion
     light/dark stills on the exact same structure, camera angle, and crop.
2. **Strict `ball-and-stick` geometry for ligands and binding-site residues:**
   - Never inflate Mol* `sizeAspectRatio` above `0.52`, and never pass raw
     `sizeFactor: 0.16` onto MVS `uniform(1.0)` size themes (which shrinks
     ligands to thin hairlines).
   - In MolViewSpec (`uniform` theme): use `size_factor: 0.54` for primary
     ligands and multi-ligand poses, `0.46` for cofactors, and `0.42` for
     important pocket residues so atoms render as smooth round spheres at every
     bond junction.
   - In direct Mol* (`physical` theme): use `sizeFactor: 0.17, sizeAspectRatio: 0.50`
     for ligands and `sizeFactor: 0.14, sizeAspectRatio: 0.52` for pocket
     residues.
   - On animated multi-model trajectories (`ModelFromTrajectory` with updating
     `modelIndex`), set `tryUseImpostor: false` on animated ligand
     representations so Mol* rebuilds sphere meshes on every frame instead of
     freezing sphere impostors at frame 0.
3. **Binding pockets, ligand-vs-pocket contrast, labels, and 3D measurements:**
   - Render key binding-site residues as real `ball-and-stick` (`--pocket-style sticks`),
     never thin wire lines (`lines`).
   - **Zero dangling endpoints (hard invariant):** Every rendered contact,
     distance measurement, angle vertex, or water-bridge leg MUST terminate on
     explicitly rendered atomic geometry — the bound ligand, a `ball-and-stick`
     partner residue, or a sky-blue `#4DB6FF` bridging water — never in empty
     air or on a bare cartoon ribbon. Always include every residue referenced by
     drawn contacts, measurements, or water bridges in the sticks component even
     when it lies beyond a 4.0 A ligand cutoff (such as a water-bridged partner)
     or when `--pocket-residues key` / a custom subset is selected, and frame
     the pocket camera to keep all bridging waters and partner sticks in view.
   - **Standalone ligand and pocket contrast.** A bound ligand MUST
     NEVER share the protein or pocket carbon color (never render a green-carbon
     ligand inside a green pocket). Pair emerald/green proteins (`#2E9B74` /
     `#349E79`) and muted sage pocket side chains (`#6E998B`) with vivid warm
     ligand carbons (coral `#E05A47` or amber `#E8922D`) and steel-blue
     cofactors (`#567EB8`). Apply this standalone palette even in
     `--pocket-mode native` when creating a new standalone scene.
   - **Standalone 3D typography.**
     When `--labels` or `--contacts` / `--water-bridges` / `--measurements`
     are active, render 3D labels without opaque rectangular background boxes or
     giant tether triangles (`background: false`, `tether: false`). Use a crisp
     SDF knockout halo (`borderWidth` ~`0.28-0.30`, `borderColor` `#FFFFFF`
     in light / `#11151B` in dark, `fontQuality: 3`, `depthWrite: false`) and
     camera-facing depth lift (`offsetZ: 8.5-9.5`, `label_offset: 2.4-3.8`) so
     sticks and ribbons never slice through text. Separate distance text from
     raw `distance_measurement` midpoints and de-collide all labels in the
     camera view plane. Format pocket residues in Title Case (`Asp12`, `Pro34`,
     `His95`, `Asp69`) placed outward in open margin space (laterally for
     bottom-edge residues), keep ligand titles cleanly beside the ligand
     silhouette, and use high-contrast semantic colors for H-bonds, hydrophobic
     contacts, and water bridges.
4. **Crystallographic and MD water visibility (matches native Burette):**
   - Crystallographic waters MUST NEVER render as red oxygen spheres. Match
     native Burette (`PreviewExtension/Web/viewer.js`
     `molstarWaterPointRepresentation`): render crystallographic waters as
     translucent sky-blue circle points (`type: 'point'`, `pointStyle: 'circle'`,
     `pointSizeAttenuation: true`, `color: 'uniform'` `#4DB6FF`, `alpha: 0.50`,
     `size: 0.10` in overview / `alpha: 0.70`, `size: 0.075` for pocket bridges),
     and bonded MD solvent as translucent sky-blue lines (`#4DB6FF`, `alpha: 0.32`).
     Omit `includeTransparentOutline` on full-structure overviews without
     translucent surfaces so water droplets never receive dark rings.
   - Full protein or multi-protein overview (`--focus structure --waters`): show
     all crystallographic waters in native Burette translucent sky-blue
     (`#4DB6FF`).
   - Pocket or binding-site focus (`--focus pocket --waters` or
     `--water-bridges`): show only key interacting or bridging waters alongside
     key interacting pocket residues.
5. **Pharmacophores and volumetric orbitals:**
   - Pharmacophores (`--pharmacophores`): render clean, non-overlapping
     translucent semantic spheres **with directional vectors** — H-bond Donor
     (`#6BA8D0`) and Acceptor (`#D75A91`) arrows oriented toward polar pocket
     partners or outward along lone-pair/bond axes, Aromatic (`#E1AD54`)
     centered on real planar rings with bi-directional ring-normal arrows, and
     isotropic Hydrophobe (`#A8CE78`) spheres. Omit text labels, wireframe cages,
     and overlapping dot clutter.
   - Molecular orbitals, electron density, and NCI surfaces: load `.cube` /
     `.cub` files directly via native Mol* `ParseCube` + `VolumeFromCube` with
     `+iso` / `-iso` isosurfaces (`--orbital-mode mo|density|nci --iso <val>`).
6. **Display presets, authentic window chrome, and 16:9 60fps bio-videos:**
   - Supported Burette presets: `illustrative`, `illustrative-surface`,
     `molecular-surface`, `gaussian-surface`, `ball-and-stick`, `spacefill`,
     `line`, `mesoscale`, `realistic`.
   - Never draw fake macOS titlebars or footer banners. Keep chrome off by
     default (`--chrome none`); when desktop UI is part of the shot, capture the
     real Burette window (`--app-shell`, optionally `--open-style-menu`) or use
     a calibrated display/device frame or system wallpaper backdrop.
   - Never fake a 3D video with 2D Ken Burns pans or slideshows. Render true
     60fps 3D camera or trajectory motion (`pocket-story`, `flight`, `fly-in`,
     `diffusion`, `trajectory --smooth`, `orbit`) at native **16:9**
     (`1600x900` or `1920x1080`) with tight, balanced margins (`--padding 44`)
     when framing into 16:9 — never pillarbox a 16:10 canvas inside 16:9.
7. **Interactive MolViewSpec Stories in Burette:**
   - Use `ref: "burette-environment"` (6–12 curated interface residues) for
     click-focus geometry + native Mol* `interactions`, optional
     `ref: "burette-focus-target"` (1–4 focal residues), and optional
     `ref: "burette-surface"` (translucent `alpha: 0.2` context surface).
   - Keep `ball_and_stick` slim (`size_factor: 0.42–0.55`) and color carbons
     only (`custom: { molstar_color_theme_name: "element-symbol" }` +
     `selector: { type_symbol: "C" }`) so N/O/S/P heteroatoms keep CPK colors.
   - Compute explicit unobstructed `camera` (`position`, `target`, `up`) from 3D
     atom coordinates, anchor every distance line to visible atoms, place
     `label_background_color` on the parent `primitives` node with
     fully opaque backgrounds (`label_opacity: 1`), white text without an outline, and
     `custom.molstar_label_params: { backgroundOpacity: 1, backgroundMargin: 0.34, borderWidth: 0, fontWeight: "bold" }`,
    offset every 3D `label` outside the molecular silhouette onto open margin
    space (never place bare labels on atoms/pockets), group one thin leader
    `tube` (`>= 2 Å`) and one concise `label` per `primitives` node, match one
    endpoint exactly to `label.position`, use edge `label_attachment` extending
    away from the tube (`middle-right` on left margin, `middle-left` on right
    margin, `bottom-center` above, `top-center` below) with
    `label_offset: 0.9–1.5`, and on multi-frame MD steps
     place `primitives` under `structure` with MVS atom expressions so callouts
     track moving atoms across playback and **Smooth**.
     Check both light and dark themes and inspect a moving frame when present.
   - Write titles, 3D labels, and captions in the conversation language.
     Lead with what to inspect. Explain only intentional color differences,
     never standard element colors. Keep only essential labels visible.
     Give each label a plain-language explanation in the parent
     `primitives.params.tooltip` and use one concise caption per step.
     Avoid duplicate headings and long legends. For large ligands, distinguish
     verified modules such as the chelator, linker and binder by carbon color
     while preserving element colors. Preserve required atoms and meaningful
     source data.
   - Overlay only compatible models on a verified common reference.
     Keep comparisons independently selectable. Check the comparison
     controls and restore visibility after isolation. Use the viewer toolbar
     for navigation and the Story panel for the caption. Inspect every distinct
     layout, including narrow views. In Auto, verify that returning restores
     the last frame and smoothing with playback paused. Verify measurements on
     original frames. Update open Stories in-place with `replace_file`.

## Workflow

1. Decide whether the request needs an interactive workspace snapshot
   (`burette.capture_view`), a reproducible MolViewSpec Story
   ([mvs-story](../mvs-story/SKILL.md)), or an offline framed still / 60fps
   video (`cleanshot-studio bio-still` / `bio-video`).
2. **Self-contained Burette plugin capture (works everywhere without external skills):**
   Follow [index](../index/SKILL.md)
   preflight, configure the scene with [molstar-scene](../molstar-scene/SKILL.md)
   or [mvs-story](../mvs-story/SKILL.md), preserve the authored Story styling,
   and capture via `burette.capture_view` or CLI:

```bash
bun scripts/burette-agent.mjs capture \
  --session-dir <session> --output outputs/pocket_figure.png \
  --width 1920 --height 1200 --auto-crop
```

3. **Offline Metal WebGL2 stills & 60fps 3D videos (`cleanshot-studio`):**
   When `cleanshot-studio` is available, render framed stills and 60fps videos with pharmacophore vectors,
   3D measurements, `.cube` orbitals, or trajectory smoothing:

```bash
# Pocket still with ball-and-stick residues, cavity, 3D distances & angles
cleanshot-studio bio-still \
  --input complex.pdb -o outputs/pocket_measurements.png \
  --theme light --width 1800 --height 1150 \
  --preset illustrative --focus pocket --pocket-style sticks \
  --surface pocket --waters --measurements --labels \
  --style burette-light

# Clean pharmacophores with directional vectors (no labels)
cleanshot-studio bio-still \
  --input complex.pdb -o outputs/pharmacophores.png \
  --theme light --width 1800 --height 1150 \
  --preset illustrative --focus pocket --pocket-style sticks \
  --pharmacophores --no-labels --no-contacts \
  --style burette-light

# Smooth 60fps 16:9 3D flight video with balanced margins and contact sheet
cleanshot-studio bio-video \
  --input complex.pdb -o outputs/complex_flight_60fps.mp4 \
  --theme light --width 1600 --height 900 --fps 60 --duration 7 \
  --preset illustrative --choreography flight \
  --aspect 16:9 --padding 44 --style landscape-auto \
  --sheet work/complex_flight_sheet.png
```

## Completion Gate

For native cards verify the mounted viewer and step changes with
`observe_inline_viewer`. For browser workspaces use `observe_story`.
For Story captures, compare the image with the displayed step. Preserve
authored colors and callouts. Check that labels and endpoints are visible.

For standalone media only, inspect every output still and video `--sheet`
contact sheet to confirm:

- crisp Burette `Illustrative` outlines and round atom spheres at every ligand
  and pocket bond vertex (including mid-trajectory video frames);
- zero dangling dashed lines: every rendered contact, water-bridge leg, and
  measurement endpoint terminates on an explicit ligand atom, `ball-and-stick`
  partner residue, or sky-blue `#4DB6FF` water inside the frame (never empty air
  or a bare cartoon ribbon);
- clear carbon-color contrast between bound ligands (`#E05A47` / `#E8922D`),
  cofactors (`#567EB8`), and protein/pocket residues, with translucent sky-blue
  waters (`#4DB6FF`) and zero red oxygen water spheres;
- clean box-free halo-outlined 3D labels with zero overlapping numbers, zero
  sticks slicing through text, zero tether spikes over ligand rings, balanced
  margins with zero wide empty sidebars, and zero stray hover highlights;
- pharmacophore vectors point cleanly along H-bond / ring-normal axes with no
  text clutter, and water visibility matches the structure vs. pocket rule.
