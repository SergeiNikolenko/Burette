# Agent Platform

Burette exposes molecular workspace control through a layered agent platform.
The goal is to let agents open structures, observe workspace state, act on the
active viewer, and render bounded side panels without treating screenshots as
the source of truth.

The separately packaged native widget is pinned by `config/native-widget.json`.
Ordinary molecular requests use its `burette.open_viewer` tool inside the host;
Browser/desktop workspaces are explicit alternatives. Native and hosted widgets
omit compute tools and Jobs/Chemical Space/folding panels. Browser agent shells
with a compute backend retain those capabilities. Unsaved sketches have no
filesystem application actions. Annotation batches belong to one page/document
and are cleared when it is replaced or the user returns to Recent files.
In Annotate mode, click an atom or drag a region to comment. The wheel zooms
the structure, and holding Space temporarily returns the canvas to camera
controls. Use the information button to open or close Story. Notes and captured
images stay with the current Story step and trajectory frame. Closing Annotate
keeps pending notes on the open page. The trash button discards the current
view's notes after confirmation. Add to chat adds this view to the draft.
When the camera or viewport changes, the old region disappears from the
canvas. Its note remains available under Other views. A saved screenshot
keeps the original framing. Each view holds up to 20 notes. If text and
structured selections exceed 256 KiB, reduce the selection or shorten notes
before adding them. The draft remains editable.

Use Left and Right on the viewer to move between Story steps. Before you move
the camera each step uses its authored view. Once you rotate, pan or zoom,
steps with the same reference model and coordinate transform share that
view until you reset the camera or close the Story. Other models keep independent views.
The destination step still controls its own labels, contacts and colors.
Animated tracks retain their authored camera motion.

In Story, click an atom, bond, ribbon residue or linked label to inspect it
without moving the camera. The details panel includes any explanations supplied
for the pick. Press Escape, choose × or click empty space to close it.
For bonds, the panel lists both endpoints. A ribbon pick shows the residue.

In a Story, open Scene to see the current step and its structures and annotations.
Hover over a component or its callout to highlight the pair. Double-click to
focus the camera. A single unambiguous label can name a component, with its
original chain or residue ID retained. Ambiguous selections keep their source
names. On a single untransformed multi-model trajectory starting at frame one,
Auto can follow a callout with a unique atom at its original endpoint. Author
moving callouts with explicit atom selectors whenever possible.

Workspace navigation uses a sidebar toggle, or an icon menu in compact cards;
it has no redundant product-title button. File and molecular toolbar text share
the same typography when they occupy one header band.

## Layers

Desktop process launches route files and their agent session to the same normal
workspace window: the focused workspace, then the last active workspace, then
the main or another existing workspace. Preview windows are not implicit launch
destinations. This also applies when startup restores a workspace without a
`main` window. Agent attachments are queued by window label; a targeted
`agent-session` notification tells the registered listener to drain
`startup_agent_session`. The command consumes the pending attachment once,
so another window cannot claim it and a listener that mounts late can still
receive it.

Ordinary external file opens (Finder, Dock, or process launch without an agent
session) reuse a live normal workspace that already owns the normalized source
path. Multi-file requests are grouped by existing owner; unopened files go to
the last active workspace, and the first requested file determines which window
is focused. Explicit agent-session launches keep their whole file batch in one
workspace so session observation and actions do not span unrelated windows.
Explicit new-view and window-transfer commands keep their own destinations.

| Layer | Path | Responsibility |
| --- | --- | --- |
| Hosted public plugin | `apps/burette-public-plugin` | Public HTTPS MCP tools for one authorized attachment or public PDB entry, plus the sandboxed Burette workspace. |
| Repository CLI | `scripts/burette-agent.mjs` | Source-of-truth execution contract for open, observe, act, capture, and render-panel workflows. |
| Browser preview server | `scripts/agent-preview.mjs` | Tokenized preview surface for typed browser agent sessions. |
| Browser shell session | `apps/desktop/vite/browser-dev/agent-session.ts`, `apps/desktop/src/hooks/use-agent-session.ts` | Browser-dev shell observe/action files and event delivery. |
| Desktop app session | `apps/desktop/src/hooks/use-agent-session.ts`, `apps/desktop/src/lib/ketcher-agent.ts`, Tauri agent session commands | Desktop file-session observe/action bridge for Mol* and the Ketcher chemical editor. |
| Plugin skills | `plugins/burette-agent/skills/*/SKILL.md` | Workflow routing, preflight, task-specific instructions, and completion gates. |
| MCP registrations | `plugins/burette-agent/mcp/registrations/*` | Stable tools wrapping the CLI and bounded artifact validation. |

Repository-local maintenance skills under `.codex/skills` are not part of the
packaged Burette agent plugin. Use them for development-time PR review, release
readiness, contract checks, and PR body drafting.

## Hosted Public Plugin

The hosted plugin is a separate runtime boundary from the local desktop bridge:

- Plugin documentation: <https://burette-landing.vercel.app/docs/plugin>
- Production MCP: <https://burette-plugin.vercel.app/mcp>
- `preview_molecular_file` accepts one OpenAI-authorized PDB, ENT, PDBQT, CIF,
  mmCIF, SDF, SD, XYZ, or extended XYZ attachment.
- `preview_pdb_structure` accepts one four-character public PDB ID.
- `open_ketcher` and `control_ketcher` expose an isolated revision-checked
  chemical editor surface with bounded inline structures and exports.
  Successful control results include app-only initial drawing metadata so a
  newly mounted result card is not blank. An already initialized card ignores
  this initial drawing; reads do not overwrite its current sketch.
- The model receives bounded structured composition data. Raw structure text is
  placed only in result `_meta` for the sandboxed Burette workspace.
- Downloads are capped at 3 MiB and 200,000 lines, redirects are revalidated,
  and HTTPS connections are pinned to DNS addresses already checked as public.
- The 15-second download deadline spans DNS, redirects and body reading. Rejected
  oversized responses close their sockets immediately. System DNS work may finish
  after the caller times out, but cannot start a late HTTP request.
- Attachments are processed in memory and are not written to Burette
  application storage.

The MCP widget mounts the production build of the real Burette browser shell
directly and passes the tool result into its existing inline-document path. The
root deployment URL redirects to the public plugin documentation; it is not a
second standalone product or a persistent web workspace. The local desktop app
remains the primary Burette workspace, while each hosted widget receives only
the current MCP tool result inside the user's chat. The packaged local plugin
continues to use the local MCP and CLI bridge for local files and installed-app
control on the same Mac. The bundle, submission metadata, review tests, and
directory skill live together under `apps/burette-public-plugin`; the main
repository remains the source of truth.

## CLI And Skill Map

The CLI owns execution. Skills decide which workflow to run and how to hand the
result back to the user.

| Surface | Path | Use |
| --- | --- | --- |
| Coordinate converter | `bun scripts/burette-agent.mjs convert` | Converts bounded XYZ/ZMAT with absolute coordinates and full definitions. |
| Workspace opener | `bun scripts/burette-agent.mjs open` | Opens browser preview, browser agent shell, or desktop app sessions. |
| Workspace observer | `bun scripts/burette-agent.mjs observe` | Reads typed state from a session directory. |
| Browser server shutdown | `bun scripts/burette-agent.mjs close --session-dir <session>` | Stops the CLI-owned server and its descendants; repeated close is safe. |
| Workspace action | `bun scripts/burette-agent.mjs act` | Sends typed shell or Mol* actions and waits for completion. |
| Viewer capture | `bun scripts/burette-agent.mjs capture` | Renders the active Mol* view to a PNG/JPEG/WebP file and prints its path, MIME type, size, and dimensions. |
| 3D model export | `bun scripts/burette-agent.mjs export-model` | Writes the visible scene as glTF binary (default), PLY, OBJ, X3D, VRML or POV-Ray in scene coordinates (Å), up to 16 MiB, and prints its path, size, vertex and face counts. |
| Workspace facade tools | `burette.get_context` / `burette.open_workspace` / `burette.observe_workspace` / `burette.control_viewer` / `burette.capture_view` / `burette.render_panel` | Short MCP facade over the CLI for external agents, routed by the `external-agent-contract` skill. |
| Ketcher surface | `burette.open_ketcher` / `burette.control_ketcher` | Opens and controls the active chemical editor with bounded, revision-checked actions. |
| MolViewSpec Story | `story-schema` / `story-template-list` / `story-template-create` / `story-create` / `story-validate`; `burette.get_mvs_authoring_reference` / `burette.list_story_templates` / `burette.create_story_from_template` / `burette.create_story` / `burette.validate_story` / `burette.observe_story` / `burette.control_story` | Discovers the version-matched MVS schema, lists reusable scientific scaffolds, authors schema-valid multi-state MVSJ/MVSX, verifies resources, and exposes typed Story state and playback. |
| Panel renderer | `bun scripts/burette-agent.mjs render-panel` | Opens bounded markdown/table/chart output in a docked panel. |
| Tokenized preview | `bun scripts/agent-preview.mjs` | Starts typed browser preview sessions for direct observe/act checks. |
| Router skill | `plugins/burette-agent/skills/index/SKILL.md` | Routes molecular workspace requests to the right focused skill. |
| External agent contract | `plugins/burette-agent/skills/external-agent-contract/SKILL.md` | Operates the workspace through the short `burette.*` tool facade. |
| User context | `plugins/burette-agent/skills/user-context/SKILL.md` | Performs scoped preflight and capability checks. |
| Open workspace | `plugins/burette-agent/skills/open-workspace/SKILL.md` | Opens files in Browser, browser-shell, or desktop surfaces. |
| Mol* scene | `plugins/burette-agent/skills/molstar-scene/SKILL.md` | Applies or reviews Mol* scene actions and MVS-like operations. |
| MolViewSpec Story | `plugins/burette-agent/skills/mvs-story/SKILL.md` | Builds and verifies an ordered molecular explanation with complete scenes per step. |
| Molecular editor | `plugins/burette-agent/skills/molecular-editor/SKILL.md` | Sketches and edits 2D molecules, converts XYZ/Z-matrix coordinates, and hands off to 3D optimization/rendering. |
| Bio media | `plugins/burette-agent/skills/bio-media/SKILL.md` | Produces publication-grade molecular stills and 60fps 3D bio-videos with contrasting ligand palettes and native sky-blue waters. |
| Molecule collection | `plugins/burette-agent/skills/molecule-collection/SKILL.md` | Handles SDF, SMILES, CSV, TSV, and grid workflows. |
| Trajectory review | `plugins/burette-agent/skills/trajectory-review/SKILL.md` | Reviews trajectory or result-bundle artifacts. |
| Workflow results | `plugins/burette-agent/skills/workflow-results/SKILL.md` | Intakes external workflow artifacts and maps them to Burette surfaces. |
| Molecular report | `plugins/burette-agent/skills/molecular-report/SKILL.md` | Builds bounded notes, charts, tables, and report artifacts. |
| Visual QA | `plugins/burette-agent/skills/visual-qa/SKILL.md` | Uses Browser or Computer verification after typed state checks. |

Do not add a new MCP tool or skill until the repository CLI contract is clear.
The Ketcher facade is intentionally separate from Mol* scene actions because a
chemical-editor mutation has different revision, payload, export, and
user-persistence rules. Reuse the workspace session and action-file transport;
do not invent a second local session protocol.

## Coordinate Conversion

```bash
bun scripts/burette-agent.mjs convert --file molecule.xyz --format zmat --output molecule.zmat
bun scripts/burette-agent.mjs convert --file molecule.zmat --format xyz --output molecule.xyz
```

Conversion accepts one plain XYZ frame or a headerless ZMAT. The shared
[interchange contract](coordinate-interchange.md) preserves exact absolute
Cartesian coordinates and the full definition, including signed/shared/unused
variables and dummy references, through one versioned comment marker. XYZ body
coordinates and ZMAT body definitions are authoritative; conflicting markers
are rejected. Human comments and import tokens survive the roundtrip.

Input and final output are each bounded to 1 MiB; UTF-8 decoding is fatal.
The 512-row limit includes dummy rows. Validation finishes before the output
is opened. Its parent must exist. Existing outputs require `--overwrite`;
output symlinks and input/output identity, including hard links, are rejected
before truncation. Success follows `burette-agent-cli/v1`, with `result` fields
`inputPath`, `outputPath`, `inputFormat`, `format`, `atomCount` and `byteCount`.
Structure content stays in the output file. Conversion does not open the app,
infer bonds, optimize structures or add an MCP tool.

Run `vp run test:coordinate-cli` and `vp run test:coordinate-cli-packaged`.
The latter copies the generated plugin scripts outside the repository and runs
both subprocess suites there without module-path fallbacks. Ordinary browser
Copy/export/reopen remains a separate acceptance surface.

## Scene serialization

Runtime `exportSession` returns `BUSY` while native trajectory comparisons are
being created or removed; retry after that operation finishes. Host
`workspace_scene_snapshot` also refuses during this transaction, whether or not
it carries scientific data. Comparison mutations refuse while any of these
serializations is in progress. Plain scene snapshots retain existing attachments;
bounded agent session exports still refuse unadopted scientific attachments.

## Surfaces

| Mode | Use When | Notes |
| --- | --- | --- |
| `auto` | Default. The CLI picks the best available surface. | Used by the plugin skills unless a task pins a surface. |
| `browser-agent-shell` | The user needs the normal app UI in the Browser: sidebar, tabs, docks, command palette, or shell workflows. | Starts a local browser-dev shell with agent-session endpoints. `browser-dev-shell` is accepted as a legacy alias and normalized to this mode. |
| `browser-preview` | The user needs tokenized typed observe/act against a preview surface. | Prints the session URL; the Browser plugin navigates it. |
| `desktop-app` | The user explicitly asks for packaged/native app behavior. | Requires the installed app and a desktop agent session. `--no-launch` skips launching the app when it is already running. |

Tokenized previews route `.cube` and `.cub` through Mol*'s native Cube volume
provider, retaining its atom structure and dataset controls. Cube payloads remain
text; CCP4/MRC and MTZ payloads remain binary. Run `vp run test:cube-preview-route`
for the actual HTTP-to-viewer/native-provider startup check. This route is separate
from the workbench scientific importer and does not add native dataset Undo UI.

Browser means the in-app Browser plugin unless the user explicitly asks for an
external browser. Computer/native UI control is a QA fallback, not the primary
state channel.

## Browser Server Lifetime

CLI browser launches return a supervisor `processId`, `sessionDir`, `close`
command, and `idleTimeoutMs`. Use `close --session-dir` after a check; SIGTERM
to the returned supervisor also stops its Vite/Node descendants. Failed or
cancelled startup is cleaned up before fallback or exit. Session files remain
available for inspection. Control uses a private authenticated Unix socket
recorded in `server.json`, never a saved PID that could belong to another process.

Managed servers stop after ten minutes without client activity. An open SSE
response, WebSocket, or unfinished request prevents idle shutdown; `/healthz`
probes do not renew the timeout. `open --idle-timeout-ms <positive-integer>`
changes the grace period. Manual foreground servers and desktop-app sessions
are unaffected. Existing servers launched before this lifecycle need their
original manual cleanup. Separate session directories remain isolated; a live
session cannot be overwritten by another `open`.

Run `node tests/test-agent-server-lifecycle.mjs` for real process-tree and idle
shutdown coverage, plus `node tests/test-burette-agent-cli.mjs` for CLI coverage.

## Static Browser Shell Authorization

The prebuilt browser agent shell binds to loopback and requires the initialized
session token for its app, file, compute, and session routes. The CLI returns a
URL with `shellToken`; opening that URL sets an HttpOnly, SameSite=Strict session
cookie for subsequent same-origin assets, fetches, and event streams. HTTP clients
can instead send `Authorization: Bearer <session token>`. Keep the returned URL
private. `/healthz` exposes only readiness and does not require a token.

The server rejects mismatched Host and Origin headers even when a token is
present. File allowlists compare canonical paths, and file reads validate the
opened descriptor against the allowed canonical object before reading. Directory
walks exclude symlink escapes and repeated canonical directories. The Amber
preview subprocess receives validated input descriptors rather than reopening
user-provided path names.

Run `node tests/test-agent-shell-security.mjs` for positive and negative HTTP
coverage, and `node tests/test-burette-agent-cli.mjs` for CLI startup and runtime
asset integration. These checks exercise the prebuilt static transport; Vite
browser-dev and native app validation remain separate surfaces.

## Observe And Act Contract

- `observe` is the machine-readable state source for active document, open
  documents, panels, viewer readiness, scene selection, and last action result.
- `act` queues a typed action and waits for the shell or active Mol* viewer to
  report completion or a structured failure.
- `render-panel` opens bounded markdown, table, or chart artifacts in a dock
  panel through the normal text-document path.
- `capture` queues a `screenshot` action, waits up to `--wait-ms` (default
  15000), and writes the image to `--output` or, by default, to
  `<session>/captures/` (the system temp directory for tokenized previews).
  It refuses an existing `--output` without `--overwrite`, accepts
  `--width`/`--height` only together, and replaces the data URI in
  `actions.json` with the written path. `--auto-crop` trims the background
  around the scene with Mol*'s 10% padding.
- `burette.capture_view` wraps `capture` and returns the image as an MCP
  `image` content block so the model can inspect it. Files above 1 MiB are
  returned as a JPEG preview (long edge 1280 px) written next to the capture;
  `result.inlineImage` names the file that was inlined. The capture works in
  a hidden Browser tab, so an agent-owned shell needs no visible window.
- `set_camera_projection` (`mode`: `perspective` or `orthographic`) and
  `view_axis` (`axis`: `+x`, `-x`, `+y`, `-y`, `+z`, `-z`) are the 3D
  toolbar's projection switch and axis views; `observe` reports the camera
  `mode`.
- Screenshot interpretation must not replace typed `observe`, validation
  output, or CLI/MCP errors.
- Session `act` rejects action types that neither the shell nor the Mol* viewer
  implements with `UNSUPPORTED_ACTION` before queueing; `details.supportedTypes`
  lists the accepted types.
- Browser agent shells record `allowedRoots` in `session.json` (the opened
  file's directory, or `BURETTE_DEV_FS_ALLOW`, plus the generated-files root and
  the session directory). `act` fails with `PATH_NOT_ALLOWED` for `open_files`,
  `manage_tabs open_file`, `render_panel`, or `open_docking_view` paths outside
  them, instead of queueing a read the shell server would answer with HTTP 403.
- For grid documents, `observe.grid` carries bounded read-only grid state: sort
  key and direction, search query (256 characters) and whether it runs as
  SMARTS, up to 20 active filters, the selection count with up to 50 selected
  source row indexes, and total and visible row counts.
- MCP `structureSummary` follows the observed active document. In-memory
  documents such as `burette-ketcher://…` report `VIRTUAL_DOCUMENT_UNSUPPORTED`
  because they have no file on disk.

Mol* ligand results include `structureId`, the current viewer structure reference.
Use it as `selector.structure` to distinguish identical residue addresses across
CIF data blocks. `focusLigand` retains that reference when resolving an index or
saving a selection, and scopes both selection and camera focus to that structure.
References are local to the loaded scene; refresh them after reloading a file.

## Native workspace navigation

The native plugin start page contains recent files and Ketcher. Chat prompts,
PDB search and demo cards belong outside this page. Expanded workspaces show
Recent files, Ketcher and open documents in a sidebar at widths of 760 px and
above; compact cards use the Burette menu in the existing file toolbar.
Recent files selects an existing start page or creates one without closing
documents. Ketcher selects the existing editor when open, preserving its sketch.
The host owns chat, placement and theme; switching placement preserves the workspace.

## Widget compute availability

Native MCP workspaces and hosted ChatGPT widgets do not expose the desktop
Metal compute transport. Their Ketcher/Mol* surfaces therefore omit Compute
actions; viewing a sketch in Mol* is not 3D conformer generation. Desktop and
browser-agent-shell compute remain separate, backend-dependent workflows.

## Annotate Mode

Annotation controls, their overlay, and Cmd+. are available only in a plugin
workspace with `BuretteMcpWorkspace`. The desktop app and ordinary browser-dev
workspace do not expose this tool. In the plugin, Cmd+. or the header Annotate
button covers the workspace with an annotation layer. A drag marks a region;
a click marks the element under the pointer. Each
annotation carries a comment and a bounded description of its target:

- The host asks the viewer frame with the `describe_region` agent action
  (`rect` in frame client pixels, `granularity` `atom` or `residue`,
  `select: true`). Mol* answers with atom and residue identities (at most 96
  atoms) and adds the covered atoms, widened to whole residues when the bar's
  Residues toggle is on, to the viewer selection; xyzrender answers with
  1-based atoms per structure; the grid answers with zero-based source indexes
  and up to eight row texts. A click in xyzrender or the grid also returns the
  atom or row `box`, which only lays out the outline.
- Outside viewer frames, the layer reads visible text (at most 1200 characters).
- Controls stay live: over buttons, menus, toolbars and other ARIA controls,
  in the page or inside a same-origin viewer frame, the layer lets the pointer
  through, so only the scene and plain content take annotations.

Enter saves a numbered comment on the structure. **Add to chat** attaches the
current set of comments to the composer through `updateModelContext`. Users
can add more sets from other views and remove the combined draft from the
annotation toolbar. Only the chat composer submits a turn. The card retains the
document, numbered comments and structured targets for each view. Hosts with
image support also receive a marked frame (up to 1 MiB per capture). Explicit
captures that cannot be attached offer a text-only retry. Hosts without draft
support offer **Copy** for the numbered summary.

## MolViewSpec Story Contract

A Story is standard MolViewSpec multi-state data: `kind: "multiple"`, global
metadata, and ordered snapshots. Each snapshot contains a complete MVS root plus
a unique key, title, markdown or plain-text description, linger duration, and
transition duration. Burette treats Story as the primary agent-to-user surface
for ordered explanations such as overview, binding site, ligand pose,
interactions, comparison, and conclusion.

The Story panel owns the visible caption for the matching document. It moves
below the scene in tall or narrow workspaces if the lower group is free.
Closing the panel restores previews in the step list. The preview uses the
space below the list when that offers more room than its right edge.

Use the left and right arrow keys to navigate when the viewer has focus.
Story uses the authored view until the reader moves the camera. During that
session, steps that share the same reference resource, model, assembly and
placement follow the last manual view, including when a ligand changes.
Use the same reference resource across steps to preserve that continuity.
Reset the camera to return to authored views for that reference.

To include motion in a step, bundle one multi-frame XYZ or multi-model PDB
resource in the archive, parse it in that snapshot and set the structure's
zero-based `model_index` to the starting frame. Keep a consistent atom order.
When exactly one multi-frame model is available, **Loop** and a
one-based slider control it independently of **Play Story**. Press Space
with the viewer focused to start or pause the trajectory. Playback starts
at 30 fps by default and accepts 0.1 to 60 fps. **Smooth** starts enabled
on compatible in-memory Story trajectories up to 32 MiB of coordinates.
Toggle it without pausing. Use original frames for measurements. In Auto,
returning restores the frame, smoothing and speed with playback paused. Story views keep their rendering resolution
during rotation and zoom. Auto uses slimmer default MVS ball-and-stick
geometry and respects non-default size factors.

The Story panel accepts Markdown lists, quotes, code and tables. Add a bundled
figure with `![Frame 6](images/frame-06.png)`. Match the path in the MVSX assets,
use ASCII names without spaces and include up to four PNG, JPEG or WebP files
per step within 512 KiB total. The viewer only reads archive images, omits raw
HTML and falls back to alt text for unavailable images. Only the displayed step
sends image data to its panel. Tool observations remain text-only.

Pause the Story to inspect frames. Leaving the step stops playback. In Auto, returning
to that step restores the last selected frame and its Smooth setting without restarting Loop.
Other steps keep their own Smooth settings. For a fixed reference, include a single-frame
resource. Use a bounded sample from long runs and give the original frame
indices and sampling interval in its caption.

`story-create` normalizes a compact storyboard or accepts the standard shape,
validates every scene through the Mol* MVS schema, validates unique keys and
bounds, and refuses implicit overwrite. `.mvsx` is the required handoff for
local sidecars: every relative `download.url` must have a matching archive
resource. `.mvsj` may reference only accessible HTTP(S) or data resources;
relative resources require `.mvsx` because the embedded viewer has no portable
filesystem base URL.
Mol*'s standard `./assets/...` paths are normalized safely. `file:` URLs and
absolute filesystem paths are rejected rather than leaking host paths into a
browser scene.

`story-template-list` exposes the installed catalog with declared inputs,
step-by-step scientific purpose, evidence expectations, and caveats.
`story-template-create` performs bounded string substitution, rejects missing
or unknown variables, then follows the same validation and safe-write path as
`story-create`. The source descriptors live in `templates/mvs-story/` and are
packaged under `assets/mvs-story-templates/`. They are starting points, not
analysis engines: contacts, scores, alignment metrics, and biological claims
must be supplied from explicit calculations or observations. In particular,
the docking comparison requires one computed interaction-primitives resource,
one matching receptor-residue annotation, and one evidence-qualified summary
for each pose. Packaged docking Stories therefore cannot silently omit either
the key-contact lines or the endpoint residues those lines refer to.

`story-schema` exposes progressive MolViewSpec authoring help from the same
installed Mol* runtime used by Story validation. Without `--node` it returns a
bounded scene or animation overview, supported node kinds, the MVS spec version,
and official documentation links. With `--node`, it adds that node's exact
parents, parameters, types, defaults, and descriptions. MCP exposes the same
contract as `burette.get_mvs_authoring_reference`. This avoids injecting a full
upstream documentation snapshot into every prompt while preventing agents from
guessing version-sensitive syntax.

After opening, `observe_story` reports the current snapshot and ordered bounded
metadata from Mol*'s snapshot manager. `control_story` supports next, previous,
goto by index/key/id, play, and pause. The Story dock follows the current
step. The viewer toolbar owns step navigation, playback and hover previews.
Use one label per primitives group and put its explanation in
`primitives.params.tooltip`. Hover previews it in the lower right and
clicking pins the details. For static comparisons, select an individual
pose against its receptor or use **All** to inspect the overlay. Scene
can isolate a structure with its annotations and restore prior visibility.
Alignment is available for compatible structure comparisons. Check
measurements in the original authored frame. Trajectory steps use frame
controls. Completion requires schema/resource
validation, ready workspace state, typed next/previous checks, and Browser
verification of two nonblank steps. When the explanation names colors, compare
the visible models against the legend on the initial step, after navigation,
and on return. A successful metadata response cannot confirm the palette.

In Auto, a Story step with a non-white uniform color, an MVS color theme,
reduced opacity or custom labels keeps its authored representations. Other
ordinary steps use the standard Auto provider. Mol* encodes omitted color and
uniform white identically. A white-only step without other styling therefore
uses Auto. For overlays, give each model its own representation and color.
A shared chain ID does not identify a model. Multiple structures in one Story
step stay under Story navigation.

Story validation flags steps that mention multiple common English or Russian
colors or hex codes without any molecular color nodes. This advisory can also
match descriptions of colored annotations. It does not match colors to models
or guarantee that a selection is visible. A separate warning identifies
distance templates with an extra Å after `{{distance}}`, which includes its own
unit. Additional presentation warnings report static `[x, y, z]` callout or
measurement endpoints on multi-frame trajectory steps, leader tubes terminating
at the center of `middle-center` labels, unoffset 3D labels placed on the
structure without a paired leader callout, overlapping 3D labels or label-vs-
distance collisions in the camera view, low-opacity primitive label badges,
monochrome `ball_and_stick` representations that paint over CPK heteroatoms,
oversized `ball_and_stick` geometry (`size_factor > 0.72`), and excessive raw
geometric primitives. All warnings report one-based step numbers, surface in
MCP `create_story` / `validate_story` text output, and leave the file
unchanged. At runtime, Burette also normalizes MVS label badge opacity and
light/dark contrast automatically when explicit `molstar_label_params`
overrides are absent.

## Ketcher Agent Contract

The Ketcher surface uses API version `burette-ketcher-agent/v1`. The desktop
controller is registered per tab and reports it through `observe.json` as:

```json
{
  "activeSurface": {
    "kind": "ketcher",
    "tabId": "tab-1",
    "surfaceId": "desktop-ketcher:tab-1",
    "phase": "ready",
    "ready": true
  },
  "chemicalEditor": {
    "surfaceId": "desktop-ketcher:tab-1",
    "structureRevision": 3,
    "interactionRevision": 4,
    "persistedRevision": 2,
    "dirty": true
  }
}
```

`burette.control_ketcher` accepts `set_structure`, `clear_structure`,
`highlight_atoms`, `get_structure`, and `request_persist`. Every action carries
an idempotent `actionId`, the target `surfaceId`, and `expectedRevision`.
Structural edits advance `structureRevision`; highlight/selection changes only
advance `interactionRevision`. A revision mismatch, stale tab, oversized
structure, unsupported format, or unresolved `contentRef` is a typed failure.
Inline content is bounded to 64 KiB, atom-index lists to 256 entries, and
inline exports to 64 KiB. Format names accept `smi` as an alias for `smiles`
(the name `burette_open_viewer` uses); results always report `smiles`.
Command fields sit at the top level of the action, next to `type` and
`command`. Validation errors name the field and the shape the command accepts.

- `set_structure` takes either inline `content` or a `contentRef`, for example
  `{"type":"control_ketcher","command":"set_structure","surfaceId":"desktop-ketcher:tab-2","actionId":"set-aspirin-1","expectedRevision":1,"format":"smiles","content":"CC(=O)Oc1ccccc1C(=O)O"}`.
  Every result snapshot reports the new `structure.smiles`. On the
  desktop surface `contentRef` is an absolute local path or `file://` URL to a
  `.mol`/`.sdf`/`.sd`/`.mdl` (`mol`), `.rxn` (`rxn`), or `.ket` (`ket`) file of
  at most 1 MiB, read through the workspace's authorized file reader. The
  browser shells also enforce their dev read roots, so paths outside them fail
  with `INVALID_INPUT`. Referenced SMILES is not accepted. To seed Ketcher from
  a file, call `burette.open_ketcher` and then `set_structure` with
  `contentRef`.
- `get_structure` takes `formats`, an array of one to seven output formats,
  for example `"formats": ["smiles"]`; a single `format` is accepted as
  shorthand. Inline results are under `result.formats.<format>`.
  It supports `delivery: "inline"` only on the desktop surface;
  `artifact` and `download` fail with `TRANSPORT_UNAVAILABLE` instead of
  returning mislabeled inline data. Use `request_persist` to write a file.
- `request_persist` returns `status: "awaiting_user"` and shows a save prompt
  in the Ketcher tab with the suggested file name and format. The agent cannot
  confirm it. The snapshot's `persistRequest` reports `awaiting_user`, `saving`,
  `saved` (with `persistedRevision` and `savedPath`), `cancelled`, or `failed`.
  A saved request advances `persistedRevision` and clears `dirty` when the saved
  revision is still current.
- `REVISION_CONFLICT` messages state whether `expectedRevision` is stale or
  ahead of the current `structureRevision`.

The hosted public plugin mirrors the same action schema through
`open_ketcher`/`control_ketcher` and the resource
`ui://burette/ketcher-editor-v1.html`. Its relay is process-local and ephemeral:
it is suitable for the current MCP widget turn, not a durable shared workspace;
reference-backed content fails closed until an authenticated artifact relay is
added.

## Preview Response And CLI Output Bounds

Tokenized preview observation JSON is capped at 256 KiB. Action results up to
4 KiB retain their existing inline shape. Larger results return
`{ ok, truncated: true, artifact: { url, byteCount } }`. Every completed action
also carries `resultArtifact` with the raw result JSON location, including small
results. URLs are relative to the preview origin and require the same session
token or cookie. They never contain the token themselves.

The preview retains the most recent 100 completions in memory; `completed` and
`failed` counts describe this retained history. Queued and dispatched actions are
preserved. Completed input payloads are released, retaining panel metadata where
needed. A repeated result for a retained completed action returns HTTP 409.
Raw result artifacts remain available after history eviction for the lifetime of
the preview session. They reside in its private temporary directory and are
removed on SIGINT/SIGTERM; disk usage grows with recorded results during that
session. Export needed artifacts before stopping it.

When scene or panel metadata makes the entire observation exceed 256 KiB, the
response sets `truncated: true` and supplies an `artifact` URL for an immutable
full observation snapshot. Basic document identity, scene readiness, endpoints,
and bounded action summaries remain inline; fallback action results use artifact
references. Identical observations reuse a content-hashed artifact, so polling
does not duplicate disk snapshots. Consumers must inspect this marker
and fetch the artifact explicitly when they need the omitted detail.

The MCP CLI bridge limits combined stdout/stderr to 4 MiB, terminates a child
that exceeds the limit, and reports `CLI_OUTPUT_LIMIT` without forwarding partial
output. UTF-8 output is decoded after collection to preserve split characters.
Timeouts terminate the child gracefully, force termination after one second if
needed, and wait for its exit before returning. Signal termination is a failure.

The local MCP `fetch` tool accepts public HTTP(S) URLs without credentials.
It checks every DNS answer and redirect against non-public address ranges and
connects directly to a validated address, preserving the original HTTP host and
TLS hostname. At most three redirects and 1,000,000 response bytes are read;
the timeout includes DNS resolution and body reading. A byte-limited response
sets `truncated: true`, even when no further retained text can be paged through.

## Agent RCA

| Symptom | Likely cause | Where to look first |
| --- | --- | --- |
| Skill opens the wrong surface | Router chose `browser-preview`, `browser-agent-shell`, or `desktop-app` incorrectly. | `plugins/burette-agent/skills/index/SKILL.md`, CLI `open` arguments |
| MCP tool succeeds but the panel is empty | Widget snapshot is unbounded, malformed, or missing the expected artifact shape. | MCP registration output, `plugins/burette-agent/mcp/registrations/*/register.mjs`, `render-panel` payload |
| `observe` returns no active document | Wrong session directory, closed Browser tab, or desktop session not attached. | CLI `sessionDir`, shell logs, `apps/desktop/src/hooks/use-agent-session.ts` |
| `act` times out | Action was sent to the shell when the active Mol* viewer was not ready, or the action contract changed. | Last `observe` result, `apps/desktop/src/hooks/use-agent-session.ts`, viewer bridge tests |
| Story opens but has no steps | The input is a single-state MVS document, an old runtime is active, or Mol* did not install snapshots. | Run `story-validate`, then `observe_story`; confirm `kind: "multiple"` and restart after plugin updates. |
| Story validation reports a missing resource | A relative `download.url` is absent from MVSX or was used in standalone MVSJ. | Pass the exact archive path through `--asset` / `resources`, then recreate the MVSX. |
| `control_ketcher` returns `REVISION_CONFLICT` | Another edit, selection change, or tab switch advanced the editor state. | Refresh `burette.observe_workspace` and use the returned `surfaceId`/`structureRevision`. |
| `control_ketcher` returns `STALE_TARGET` | The requested surface is no longer the active Ketcher tab or was unmounted. | Reopen Ketcher with `burette.open_ketcher`; do not reuse the old surface id. |
| Plugin preflight fails | Packaged plugin paths, CLI availability, or local runtime capabilities are out of sync. | `plugins/burette-agent/scripts/burette_agent_preflight.mjs`, `plugins/burette-agent/AGENTS.md` |
| Browser screenshot disagrees with typed state | Visual QA inspected the wrong tab or stale runtime while `observe` targeted another session. | Browser URL, CLI JSON metadata, `observe` output |

## Plugin Contract

Settings → Agents provides a copyable installer command for the detected,
ready local bundle, a local stdio MCP configuration, and the hosted ChatGPT
MCP URL. The installer registers the bundled Codex plugin; copying a generic
MCP configuration only connects tools and does not install that plugin.
The setup dialogs never execute the installer or change client settings.
Local setup requires a ready detected bundle; hosted setup remains available
on static browser surfaces without local integration status.

- Run `node plugins/burette-agent/scripts/burette_agent_preflight.mjs` before
  plugin workflows that open files, render panels, or act on Mol*.
- Skills route workflows. MCP registrations expose tools. The CLI does app
  control. Keep those responsibilities separate.
- Validate molecular artifacts before surfacing reports, tables, trajectories,
  or workspace payloads.

## Validation

For CLI/session changes:

```bash
bun tests/test-burette-agent-cli.mjs
bun tests/test-agent-preview-server.mjs
bun tests/test-burette-agent.mjs
bun tests/test-mvs-story.mjs
```

For plugin changes:

```bash
bun tests/test-burette-agent-plugin.mjs
bun run test:agent
```

For the hosted public plugin:

```bash
cd apps/burette-public-plugin
bun run test
bun run typecheck
bun run build
```

For app-side shell action/session changes:

```bash
bun tests/test-ui-shell-contract.mjs
bun tests/test-viewer-bridge-message-contract.mjs
```

### Inspector context operations

Composition right-clicks send `open_components_menu` with an exact `query`,
`componentLabel`, `kind`, and finite viewer-local `x`/`y` coordinates. The desktop
bridge translates the pointer position into the active iframe. The viewer opens
the same scene-tree editor (Type, Opacity, Theme, palette and Advanced), clamped
inside the viewport. Partial components are separated with their existing style,
visibility and selection preserved; that separation can be undone. Rows spanning
multiple representations expose an Object selector so the edited target is explicit.
Opening an already separate component does not add an undo step.

The desktop inspector uses `edit_components` with `query` (exact PyMOL, maximum
4096 characters), `componentLabel`, `kind`, and a discriminated `edit`:
`{ operation: "representation", value: string }`, `{ operation: "opacity",
value: number }` (0–1), or `{ operation: "color", value: "#rrggbb" }`. The viewer
validates the supported representations, splits intersecting components, preserves
sibling appearance and visibility, and records the operation in scene undo history.

The viewport menu's **Show & pin surroundings (5 Å)** uses Mol*'s active Focus
behavior and preserves its native target, surroundings and interaction transforms
with their current representation parameters. Pinned copies remain after focus or
selection changes and can be hidden or removed in Scene. Separate receptor and
ligand structures use their current scene coordinates; this does not dock or align
them. Repeating the action replaces the same pinned neighborhood without duplicates.
Interaction display follows Mol*'s computed model and its structure boundaries.

Distance, angle and dihedral picking temporarily use atom granularity and clear
prior selection. Completion or Escape restores the previous selection and picking
level.

The Mol* toolbar and ligand 2D preview share the **H** display toggle within
one viewer document. It hides or shows existing explicit hydrogens and retains
the choice across pose changes. Only representation parameters and disposable
RDKit depiction copies change; source structures, Copy SMILES and save/edit
inputs remain unchanged. This display choice is not a chemistry edit or a global
preference.

The grid's **H** control also drives the inspector's 2D and 3D previews. The
`gridRowHover` row carries `hydrogenDisplay` (`none` or `all`) and a bounded
`highlightSmarts` query for re-matching after depiction-only H removal. The
inspector channel forwards the display choice with each molecule update, without
reloading its iframe or resetting the camera for a visibility-only update.

Selecting atom lines in an SDF/MOL text view also marks them in the grid. The
host sends `gridSourceAtomSelection` with the 0-based `record` and the record's
file atom indices (at most 256). The grid selects and reveals that card and
highlights those atoms and the bonds between them; with H hidden, file indices
map to the drawn heavy atoms and selected H lines are skipped. The inspector
receives the same highlight. A collapsed caret sends an empty list, which
clears the highlight. Mol* receives text selections only from the first record.

The ligand 2D preview keeps a square drawing area. Mouse-wheel zoom stays inside
the drawing and does not move the 3D camera. Its lasso uses RDKit atom locations
and retained source coordinates to select the same atoms in Mol*, without
expanding to residues. Escape leaves lasso mode. Zoom is bounded to 1–8× (the initial fit is the minimum) and
lasso paths to 2,048 sampled points.

The desktop-only `popup_macos_context_menu` command accepts tagged item, submenu,
separator, slider and colours entries, an optional logical window position, an
optional session string and an optional `presentation` of `context` (default) or
`dropdown`. A `context` menu opens as an AppKit context menu, so macOS 27 adds its
system "Ask Siri" row on top; a `dropdown` menu, used for buttons and choice
pickers, stays a plain command list. It returns a selected ID or cancellation; callbacks remain
in the frontend. Slider and colour changes are emitted to the requesting window as
`native-context-menu-value` events (`{ session, id, value }`) while the menu is
open. The request is limited to 512 entries (submenu rows included), three submenu levels, unique IDs of at
most 160 bytes, labels and subtitles of at most 1024 bytes, finite slider bounds,
at most 64 `#rrggbb` colours per carousel, and finite coordinates. SF Symbol names
are resolved by AppKit.

## macOS navigation links

The desktop app registers `burette://` through its packaged Info.plist.
`burette://pdb/1HTB` fetches the PDB structure; `burette://open?path=<encoded absolute path>`
opens a file (including saved MVSX scenes); `burette://project?path=<encoded absolute path>`
opens a folder through the existing project workflow. Use the CLI to encode paths:

```bash
bun scripts/burette-agent.mjs link pdb 1HTB
bun scripts/burette-agent.mjs link open /absolute/path/structure.pdb
bun scripts/burette-agent.mjs link project /absolute/path/project
bun scripts/burette-agent.mjs link --session-dir /absolute/path/session
```

Desktop `open` returns `result.deepLink`. `burette.create_link` exposes generation
to MCP callers; session links take an existing desktop `workspaceSessionId`.
`burette://session/<uuid>` resolves a private registration under
`~/Library/Application Support/<app identifier>/deep-links/`. It checks the
original session token and mode, opens initial paths, then attaches the existing
agent transport. Deleting the registration revokes the link. Removing or
reinitializing the session invalidates it. No token or session path is in the URL.
These links are local navigation, not cloud sharing or persistent scene snapshots.
Use saved MVSX for scene transfer; unsaved state is not serialized into links.

The parser rejects unknown routes/parameters, credentials, fragments, invalid
PDB IDs and relative paths. Limits: URLs 8 KiB, paths 4 KiB, session metadata
64 KiB, initial paths 32, pending links 32 per window. Only locally registered
sessions can attach an agent. URLs cannot execute commands or viewer actions.
An attached desktop session has one owning window; following its link focuses
that window and a second window cannot claim the same agent transport. Earlier
sessions remain leased to that window until it closes, protecting late writes
when switching sessions. Switching waits for the current agent action to finish.
Events are queued per target window and drained after the frontend subscribes,
covering cold launch, warm launch and recreated windows. Errors appear in the
existing app status surface. Files and projects reuse normal opening behavior.

Development bundles register `burette-<normalized flavor>://`. Set matching
`BURETTE_DEV_FLAVOR` when generating links. The production registration and
registry remain separate. Browser and iOS runtimes do not register this protocol.

Focused checks: `bun tests/test-burette-deep-links.mjs` and
`cargo test --lib deep_links` from `apps/desktop/src-tauri`; packaged validation
must additionally open a link with the app closed and running.

### Derived component files

Agent component extraction and fragment editing write each result into a private
random directory below `BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT` (by default
`~/.cache/burette/generated-files`). Files are created exclusively with owner-only
permissions. This root is already included in browser workspace file grants, so
subsequent results can open as tabs without authorizing arbitrary temporary files.
The generated root must be owned by the current user and not writable by others.


## Orbital Cube jobs through the browser shell

The repository CLI exposes `orbital_cube` in
`browser-agent-shell` and `desktop-app` sessions. Import an FCHK or Molden file into a single final
geometry document through the scientific importer. Its generated XYZ document
retains the original Gaussian basis and orbitals. The shell's raw-file allowlist
is unchanged; this command does not open raw FCHK/Molden files itself.

```bash
node scripts/burette-agent.mjs workbench --session-dir "$SESSION" '{"operation":"capabilities"}'
node scripts/burette-agent.mjs workbench --session-dir "$SESSION" '{"operation":"observe"}'
node scripts/burette-agent.mjs workbench --session-dir "$SESSION" '{"operation":"orbitals","offset":0,"limit":20}'
```

Copy `sourceRevision` from `observe`, and use an application-owned `operationId`
for idempotent submission. Orbital indices are zero-based array positions; the
paged list also reports the source's orbital number and spin.

```json
{"operation":"submit","operationId":"orbital-1","expectedSourceRevision":"sha256-<64 hex from observe>","job":{"kind":"orbital_cube","params":{"field":"orbital","orbitalIndex":0,"spacingAngstrom":0.3,"paddingAngstrom":3}}}
```

Pass the request as the command's JSON argument, through `--stdin`, or with
`--action-file`. Poll `{"operation":"status","operationId":"orbital-1"}` until
terminal. `jobs` is paginated; `cancel` takes a `jobId`. Export a succeeded job:

```bash
node scripts/burette-agent.mjs workbench --session-dir "$SESSION" '{"operation":"export","jobId":"<jobId>","artifact":"cube"}' --output result.cube
```

`field` also accepts `density` and `spin-density`, without `orbitalIndex`.
`spacingAngstrom` is 0.1–1 Å and `paddingAngstrom` 0–10 Å around the atoms.
Instead of both, `grid` takes an explicit, possibly rotated or sheared lattice
in Å, `{"origin":[x,y,z],"axes":[a,b,c],"dimensions":[na,nb,nc]}`, evaluated at
`origin + i·a + j·b + k·c` in Cube order (the last axis fastest); it holds at most
one million points and each voxel encloses at least 0.001 Å³. The job summary
reports the grid's `dimensions`, `origin` and `axes`.
`sourceRevision` hashes the source text digest, the full immutable scientific
payload and the bounded chemical graph, including its source atom order. The
quantum worker separately projects only its calculation input. `sourceTextSha256` separately
identifies the exact text. Unsaved drafts are visible when the host supplies its
source editor accessor. Changing the text or attached calculation data makes old
results stale; `allowStale:true` explicitly exports the earlier result. Closing or
replacing the source releases results. Permanent page exit terminates workers.
Jobs never modify an open document.

The existing registry allows two running workers, eight queued jobs and 32 retained
terminal jobs. Requests are limited to 256 KiB, ordinary responses to 64 KiB, source
text to 12 MiB, captured scientific data to the existing 20 MiB scene budget,
and each artifact to 16 MiB. Capturing a chemical graph does not advertise a new
job kind. Numerical inputs and grid work also have
the accepted quantum-worker limits. The field worker has a 60-second deadline;
Cube serialization uses the 120-second worker deadline. Artifact publication
verifies bytes and SHA-256, uses an atomic file write, and refuses an existing file
unless `--overwrite` is explicit. CLI output and the completed action log contain
artifact paths, sizes and digests, without inline Cube contents.

Validation: `vp run test:orbital-agent` exercises the actual compiled host hook,
HTTP session server, CLI subprocess, reader/quantum/Cube workers, numerical values,
byte integrity, cancellation and stale/closed/error outcomes. This proves the
source implementation in the browser shell; it does not prove a rebuilt packaged
plugin, a live Browser user session, native app or hosted deployment. Optimization,
3D preparation, conformer, frame-batch, metadata and pair-distribution jobs, plus the
Python client, are described in
[Optimization, conformers and frame batches](#optimization-conformers-and-frame-batches).


### Crystal and molecular symmetry jobs

The same `workbench` contract runs the Crystal and Symmetry panels' calculations
in `browser-agent-shell` and `desktop-app` sessions. `observe` reports `crystal` (format, atom count
and lattice vectors) for a small-molecule CIF, a POSCAR/CONTCAR or an extended XYZ
with a `Lattice`, and the availability of each job:

| Kind | Params (defaults) | Artifacts |
| --- | --- | --- |
| `point_group` | `tolerance`: `tight`, `normal`, `loose`, `very-loose` (`normal`) | `symmetrized` (XYZ in chemical-graph atom order) |
| `space_group` | `toleranceAngstrom` 0.0001–0.5 (0.01) | none; the summary carries the group, Hall number, sites and standard cells |
| `powder_xrd` | `wavelengthAngstrom` 0.1–5 (Cu Kα1), `twoThetaMinDegrees`/`twoThetaMaxDegrees` 0–170 (10, 90), `profile` `gaussian`, `lorentzian` or `null` (sticks only), `fwhmDegrees` 0.001–5 (0.1) with a profile | `peaks` (CSV), `pattern` (JSON, with the broadened profile when one is set) |
| `spectrum` | `kind` (`vcd`, `mcd`, `nmr`, `electronic`, `ecd`, `dos`), `source` (`file`, `frame`, `companion`), explicit `frameIndex` for frame/companion; NMR `atomicNumber`; optional `scale`, `offset`, `fwhm`, `axisStart`, `axisEnd` | `source` (JSON), `source_csv`, `display` (CSV), `settings` (JSON) |
| `pair_distribution` | `rMax` 1–100 Å (10), `binWidth` 0.001–1 Å (0.1), `centre`, `neighbour` element or `null` | `distribution` (JSON), `csv`; runs on the full cell (CIF symmetry expanded) |
| `crystal_transform` | `operation` and its fields, below | `structure` |

`crystal_transform` operations: `set_cell` (`cell`: three lattice vectors in Å,
`keep`: `fractional` or `cartesian`), `wrap`, `standard_orientation`,
`scale_volume` (`volumeCubicAngstrom`), `supercell` (`repeats`: three integers
1–20), `niggli`, `primitive`, `conventional`, `symmetrize`, `asymmetric_unit`
(`toleranceAngstrom`) and `fill` (`hallNumber` 1–530). The structure artifact is
in the source's own format; an asymmetric unit of an XYZ or POSCAR source is a
CIF with its symmetry operations. Summaries keep at most 50 rows of sites or peaks; the artifacts hold the full data. As for every job, nothing is
applied to an open document; the Crystal and Symmetry panels make the same edits
as undoable revisions of the source draft.

```json
{"operation":"submit","operationId":"supercell-1","expectedSourceRevision":"sha256-<64 hex from observe>","job":{"kind":"crystal_transform","params":{"operation":"supercell","repeats":[2,2,1]}}}
```

Validation: `bun run test:crystal-agent` runs every kind through the controller
and its workers against the pymatgen, spglib and ASE references in
`tests/fixtures/crystals/`.


### Private Geometry and scalar-field transports

`geometry_binding`, `update_geometry`, `atom_drag`, `atom_draw`, `select_command`, `export_svg`, `record_movie`, `scalar_field_binding`,
`scalar_field_validate` and `show_scalar_field` are private desktop-host routes,
not public CLI/MCP actions. They use retained source/iframe leases; Geometry edits
stage through source ownership and scalar display carries a full Cube payload.
The public CLI rejects them before queueing, including malformed payloads. See
[Geometry ownership](renderer-support.md#private-geometry-runtime-ownership) and
[scalar source ownership](scalar-field-binding.md). Orbital jobs use the typed
`workbench` contract and path-based export instead.

`select_source_atom` is also a private source-bound NMR selection route. The public
CLI rejects it before queueing; typed orbital jobs do not expose atom-selection
transport payloads.

`geometry_topology_scene_capture` and `geometry_topology_scene_validate` are private
source-owner topology checkpoint routes, likewise rejected before CLI queueing.

`calculation_overlay` draws the Info dock's dipole arrow or charge labels
(`{ kind: "dipole" | "charges", overlay }`, or no `overlay` to remove it). It is a
private host route: the overlay follows the dock's frame and is not public CLI state.


### Read the displayed indexed trajectory frame

`act '{"type":"indexed_trajectory_frame","offset":0,"limit":100}'` is a
read-only page of the current indexed model; it does not seek or scan a
trajectory. A page contains at most 100 atoms in model order with source atom
indices, Å positions, optional Å/ps velocities and kcal/(mol·Å) forces. Absent
blocks omit their units and vectors. `includeSummary:true` explicitly requests
whole-active-frame RMS speed and force summaries; the default reads only its page.
No energy or temperature is inferred. A non-indexed scene returns
`{available:false}`; multiple eligible structures require `structureRef`.

For subsequent pages supply `expected` with the returned `sourceId`, `modelId`,
`structureRef`, `frameIndex` and `segmentIndex` (optionally `frameCount`). A seek,
source replacement, close or new runtime rejects a mismatched identity. The
request accepts only its typed page/identity fields; unknown fields and limits
outside 1–100 fail before queueing. This public read does not expose private
Geometry/scalar lease commands or add computation to hosted widgets.

### Retained scientific trajectory addresses

`scene_science_binding` with `sourceExtension: "xyz"` returns the exact bounded XYZ parser-input SHA-256 in addition to its existing model/trajectory/frame binding. This is a private host read, not a new public CLI command. `set_structure_pose` accepts an optional `expected` XYZ source binding (SHA-256, structure/model/trajectory refs, current frame index/count). It refuses a changed source before seeking; existing callers that omit this field retain their behavior.

Retained scientific coordinate-set indices are distinct from native poses. An exact registered CJSON MOL graph uses `graph.activeFrameIndex` and native pose 0/1; a final-only XYZ uses the declared `referenceFrameIndex` and native pose 0/1; legacy multi-frame history without a declared reference has no retained cursor. Neither makes the other retained sets seekable. Only a matching XYZ trajectory source enables direct indexed seeking. Full graph-preserving coordinate-set activation and trajectory-range calculations remain separate operations.

The focused Plots route opens in the existing bottom dock from Compute or the command palette. It plots retained geometry and explicitly imported energy, temperature and force metadata; it does not infer energy or kinetic temperature. A retained CJSON coordinate-set cursor is displayed without making those sets native poses. Materializing another graph-preserving set, indexed range analysis and calculated force batches remain separate workflows.

An indexed trajectory that the viewer streams (XTC, TRR, DCD and other Mol* coordinate sources) gets Plots once a frame is displayed. It samples only displayed frames through the bounded `indexed_trajectory_frame` read: RMS speed, maximum and RMS force when the frame states velocities or forces, and a distance, angle or dihedral of 2–4 typed atom numbers. History keeps at most 256 visited frames per source, sparse frame numbers stay sparse, and chart keys seek the viewer. **Export frame** pages the displayed frame into CSV (`frame,atom,source_atom,element,x_A,…`, velocity and force columns only when present, 16 MiB limit); a seek, replacement or Cancel during paging saves nothing. No temperature is derived from positions. A dock pinned to a document keeps its tool and history across page switches such as Settings.

The `vite-dev` browser acceptance used the topology and the two MDAnalysis
frames in [the TRR reference](../tests/fixtures/trajectory/TRR.md). Show plots
reported 0.931 Å/ps RMS speed and 3.742 kcal/(mol·Å) maximum force at 2.750 ps.
ArrowRight on the force chart moved the viewer to frame 2 at 4.250 ps, where the
maximum force was 7.483 kcal/(mol·Å) and the speed had no value. The dock retained
two samples. Atoms 1 and 2 gave 28.422 Å on frame 2, matching the reference
positions. Paged CSV content and cancellation were exercised in `test:indexed-plots`.

## Molecular properties through the browser shell

`properties` uses the same revision-pinned job owner, queue, cancellation and
terminal publication rules. Its source must provide a complete chemical graph
with 1–256 atoms, following the existing Properties UI policy: explicit MOL/SDF
connection tables or a neutral common-valence XYZ graph saturated by its explicit
atoms. Incomplete XYZ graphs and multi-record SDF collections are refused.

```json
{"operation":"submit","operationId":"properties-1","expectedSourceRevision":"sha256-<64 hex from observe>","job":{"kind":"properties","params":{}}}
```

The default summary contains formula, masses, source atom/bond counts, formal
charge and molecular descriptors. Optional `params.chargeModel:"Gasteiger"`
adds `partialCharges` with model `Gasteiger`, unit `e`, 12 iterations and charges
in the submitted source atom order. All hydrogens must already be explicit for
that calculation; no atoms are added automatically. Both calculation phases share
one 120-second deadline. Results contain no structure artifact and never modify
the open source or its original file.

The existing MCP `control_viewer` tool accepts the same request with
`type:"workbench"`; its CLI bridge uses the shared validation and mounted job
controller. No separate calculation service or tool is introduced. Validation:
`vp run test:properties-agent` covers real CLI and stdio MCP requests against the
HTTP/SSE host, browser-target chemistry worker, pinned WASM and fixed RDKit charge
references. The fixture uses already-open physical SDF files; ordinary chooser,
live Browser and native surfaces remain separate acceptance lanes.

### Read-only energy and forces

`energy` and `energy_forces` use the same immutable graph/source revision and
job lifecycle as Properties. `params.forceField` accepts `MMFF94` (default),
`MMFF94s`, `UFF` or `LJ` (Avogadro's Lennard-Jones); unknown options fail before
queueing. Energy supports 1–256 atoms and forces 1–64, with the same
complete-graph policy for the graph fields; `LJ` needs only coordinates, so an
XYZ without a perceived graph still runs it. Explicit
hydrogens are required; parameter failures never substitute another field.

`energy`, `energy_forces`, `frame_energy_forces` and `optimize` also accept an
external model id: exactly `xtb:gfn2`, `xtb:gfn1` or `xtb:gfnff`, or
`avogadro:<package>/<identifier>` with a package of 1–64 lowercase letters,
digits, `.`, `_` or `-` (starting with a letter or digit) and an identifier of
1–64 letters, digits, `.`, `_` or `-` (starting with a letter or digit). Any
other id fails validation; `prepare_3d`, `conformers` and `smiles` stay on the
built-in fields. External models run only in the Burette desktop app, over the
same native sessions as its Optimize and Calculate Energy commands: the job
lists the models again and fails with `xtb:gfn2 is not available in this
Burette.`, the model's own reason (for example a package that is not set up),
or, in the browser shell, `External energy models run only in the Burette
desktop app.` They need 3D coordinates (a flat drawing is refused before
queueing) but no bond graph, and take charge and multiplicity from the
structure's formal charges and electron count. The summary `method`/`model`
is the model's display name; forces are the negated model gradient, reported
as `analytic`. A `frame_energy_forces` page runs in one session; SDF records
must repeat the first record's atoms in order. The 120-second job deadline
bounds the whole run.
Neither job adds atoms, relaxes coordinates or changes the source document.

Energy returns a summary in `kcal/mol` with its model and no artifact. Forces
add a `forces` JSON artifact whose zero-based indices, elements and vectors
follow source atom order. Vectors are `-dE/dr` in `kcal/(mol·Å)`. MMFF reports
`central-difference` and `stepAngstrom: 0.0001`; UFF and LJ report `analytic` without
a numerical step. The summary includes maximum and RMS vector magnitudes.
Existing export hashes, no-overwrite behavior and explicit stale-result opt-in
apply. The shared timeout, queue, cancellation and source-close guards remain
unchanged.

`vp run test:energy-agent` exercises the contract/controller and actual
CLI/MCP through emitted host code and a browser-target chemistry worker with
the pinned WASM. It retains Properties and orbital checks. This is transport
and numeric acceptance, not an ordinary chooser, live Browser, native app or
Python/batch acceptance.

## Optimization, conformers and frame batches

These job kinds share the revision pin, `operationId` deduplication, queue,
cancellation, stale/closed binding and path-based export described above.
`capabilities` lists every kind with its engine, requirements, parameters and
artifacts; the validator resolves defaults, so `status` reports the parameters
that ran. All energies are kcal/mol, distances Å, angles degrees, gradients and
forces kcal/(mol·Å). No job modifies the open document.

| Kind | Parameters | Artifacts |
| --- | --- | --- |
| `optimize` | `forceField` (`MMFF94`, `MMFF94s`, `UFF`, `LJ`, or an external model id on desktop), `method` (`bfgs`, `lbfgs`, `fire`, `abc-fire`, `hybrid`), `maxIterations` 1–1000 (250), `constraints` | `structure` (SDF), `xyz`, `trajectory` |
| `prepare_3d` | `forceField`, `method`, `seed` 0–2147483639 (1), `maxIterations` | `structure`, `xyz`, `trajectory` |
| `conformers` | `forceField`, `count` 1–32 samples (8), `seed` | `conformers` (multi-record SDF) |
| `frame_energy_forces` | `forceField` (also `LJ` and external model ids on desktop), `offset` (0), `count` 1–64 | `forces` (JSON), `extxyz` |
| `metadata_edit` | `atoms` (index, `atomName`, `residue`), `conformerLabel` | `structure` |
| `spectrum` | `kind` (`vcd`, `mcd`, `nmr`, `electronic`, `ecd`, `dos`), `source` (`file`, `frame`, `companion`), explicit `frameIndex` for frame/companion; NMR `atomicNumber`; optional `scale`, `offset`, `fwhm`, `axisStart`, `axisEnd` | `source` (JSON), `source_csv`, `display` (CSV), `settings` (JSON) |
| `pair_distribution` | `rMax` 1–100 Å (10), `binWidth` 0.001–1 Å (0.1), `centre`, `neighbour` | `distribution` (JSON), `csv` |
| `biological_assembly` | `assemblyId`, `modelNumber`; each is required only when the PDB or mmCIF source defines several | `structure` (mmCIF); the source stays unchanged |
| `structure_export` | `format` `xyz`, `mol` or `cjson` (required), as Export → Structure writes it: MOL of an SDF is its first record as written, XYZ and CJSON keep a crystal cell | `structure` |
| `quantum_input` | `program` `orca`, `gaussian`, `psi4` or `cp2k` (required), `task` `energy`, `optimize` or `frequencies`, `method` and `basis` (the Export input file defaults per program), `charge`, `multiplicity`, `coordinates` `cartesian` or `zmatrix` (not CP2K), `constraints` without targets (optimize only), `periodic` (CP2K takes the source cell; true) | `input` (`.inp`, `.gjf` or `.dat`); nothing runs |

`optimize` defaults to `bfgs` for unconstrained MMFF and to `lbfgs` for UFF, LJ
or any constraint. All five methods support all four models, including
frozen atoms and restraints. The Cartesian limit is 256 atoms including added
hydrogens. UFF uses the RDKit kernel. MMFF uses analytic gradients from the
RDKit term table when available and consistent with the OpenChemLib energy at
the input geometry. Disconnected MMFF graphs use central differences so that
interactions between fragments are retained. If the job needs central
differences, the worker enforces a 64-atom limit. More than 64 constraints,
out-of-range atom indices and undefined input constraints (a linear angle or a
dihedral with collinear atoms) return `JOB_UNAVAILABLE` before queueing. A constraint is `{"kind":"freeze","atoms":[i]}`
or a `distance`/`angle`/`dihedral` over 2/3/4 zero-based source atoms with an
optional `target` (default: the current value). Frozen atoms are exact; the other
constraints are harmonic restraints of 10⁴·Δ² kcal/mol (Δ in Å or radians).

The optimize summary reports `method`, `gradient` (`analytic` or
`central-difference`), `initialEnergy`, `energy`, `iterations` (accepted steps),
`stopReason` (`converged`, `iterations`, `line-search`, `stalled`, `no-variables`;
`stalled` means quasi-Newton steps reached the energy's numerical noise floor
after one restart from steepest descent),
`maxGradient`, `frameSampling` (`steps`), `frameCount`, `frozenAtoms` and
`constraintResiduals` (kind, atoms, target, value, signed error, unit).
`converged` requires both the solver's gradient threshold and residuals within
0.01 Å or 1°. The `trajectory` artifact includes the initial frame and one XYZ frame
per accepted step with `Step <i> Energy=<E> kcal/mol` comments, which Burette's
trajectory reader and Plots tab parse back. `structure` keeps the source atom
order; for SDF/MOL sources it also keeps the title, data items and atom identities.

`prepare_3d` accepts an explicit SDF/MOL graph whose z coordinates are all zero,
adds hydrogens after the source atoms, embeds it and relaxes it. An embedding
whose stereochemistry differs from the input is discarded and the next of up to
eight consecutive seeds is tried; the summary's `preparation` reports
`addedHydrogens`, the `seed` used and `attempts`. `conformers` relaxes each
torsion sample to a converged minimum, drops minima whose sorted heavy-atom
distances differ by less than 0.05 Å RMS, and returns the distinct minima lowest
first with `energies`, `relativeEnergies`, `samples` and `duplicates`; each SDF
record carries `Burette conformer`, `<FF> energy (kcal/mol)` and
`<FF> relative energy (kcal/mol)` data items.

`frame_energy_forces` evaluates a page of a multi-frame XYZ (one perceived graph)
or of a multi-record SDF. Every SDF record must repeat the first record's
elements, bonds and graph in the same atom order; otherwise the job fails and
names the record. A page holds at most 64 frames and 2048 atom-frames; without
`count` the page is as large as fits. The summary reports `source`
(`frames` or `sdf-records`), `totalFrames`, `offset`, `frameCount`, `nextOffset`
(null on the last page) and per-frame `energies`. `forces` holds
`frames[].{frameIndex, energy, forces}`; `extxyz` writes the same frames with
`Properties=species:S:1:pos:R:3:forces:R:3`. An `offset` beyond the last frame is
refused before queueing. `observe` reports `frames: {count, source}`.

The `atoms` operation pages source-order atoms (`offset`, `limit` ≤ 100,
optional `frameIndex`) with element and Å positions, pinned with
`expectedSourceRevision` like `orbitals`.

### Structure editing and builder jobs

`measurement_set` and `coordinate_align` take one explicit MOL or SDF record
of up to 256 atoms. Both export a new `structure` artifact and leave the source
revision and its Undo history untouched. Indices are zero-based source rows.

- `measurement_set` takes `measurement` (`distance`, `angle` or `dihedral`),
  ordered `atoms` (two, three or four), and either `valueAngstrom` for a
  distance or `valueDegrees` for an angle or dihedral. `fragment` can be
  `smaller` (default), `first` or `last`. The summary reports the old and new
  values, units, chosen fragment and moved rows. A ring bond cannot split
  into two fragments.
- `coordinate_align` moves `originAtom` to (0, 0, 0). With a distinct
  `axisAtom` it also rotates the molecule to place that atom on the positive
  `axis` (`x` by default, `y` or `z`). The summary includes translation in
  Å and the proper rotation matrix applied after translation.

`insert_fragment`, `hydrogens`, `polymer` and `graph_edit` are `submit` jobs on an open
explicit MOL/SDF source; they share the revision pinning, queue, cancellation,
stale/closed handling and export rules above. Each succeeded job has one
`structure` artifact: a new V3000 record under the source title, as SDF (with
`$$$$`) for SDF sources and bare MOL for MOL sources. Results never edit the open
document or its Undo history; open the exported file explicitly.

- `insert_fragment`: exactly one of `library` (an id such as `alkanes/ethyl`
  from the Edit-tab library) or `smiles` (one `*` marks the attachment point),
  and an optional zero-based `atomIndex` to attach to. Without `atomIndex` the
  fragment is added as a separate molecule. The summary reports formula, net
  formal charge, counts, `addedAtoms`, `anchorAtom`, `replacedAtom`,
  `bondLengthAngstrom` and `sourceAtomIndices` (`-1` for new atoms).
- `hydrogens`: `mode` `add`, `remove` or `ph` (with `pH` 0–14), the same
  operations as the Edit tab. `ph` also reports `pH`, the per-site `changes`
  (output atom, group, pKa, protonated/deprotonated) and `omittedChanges`; see
  [hydrogen-protonation.md](hydrogen-protonation.md).
- `graph_edit`: `edits`, 1–16 Edit-tab changes applied in order, all or
  none; each zero-based index refers to the structure after the previous edit:
  `add_atom` (`element`, `position` in Å), `update_atom` (`index` and any of
  `element`, `charge`, `isotope`, `position`), `delete_atoms` (`indices`) and
  `set_bond` (`a`, `b`, `order` 0 to remove, 1, 2, 3 or 9 for dative). The
  summary reports formula, counts, `editCount` and `sourceAtomIndices`.
- `polymer`: zero-based `head`, `tail`, `headLeaving`, `tailLeaving`, `count`
  1–500, `bondLengthAngstrom` (default 1.54), optional `tacticity`, `headEnd` and
  `tailEnd` (`hydrogen`, `methyl`, `hydroxyl`, `phenyl`, `tert-butyl`) and
  `relax`. Atactic choices are sampled once per job; the summary returns
  `repeatAlternatives` and, when requested, the `relaxation` energies of the
  `optimize` engine (MMFF94, `bfgs`).

`build` is a separate operation for new structures without a source document:
`{"operation":"build","operationId":"pep-1","job":{"kind":"peptide","params":{"sequence":"AGS"}}}`.
It accepts `operationId` and `job` only; `expectedSourceRevision` is refused.
Build jobs report `documentId`, `sourceRevision` and `sourceTextSha256` as null
and `binding: "none"`; closing documents does not release them. `peptide`
accepts `sequence`, `codes` (`one`/`three`), `chirality` (`L`/`D`), `phiDegrees`,
`psiDegrees`, `nTerminus` (`amine`/`ammonium`), `cTerminus` (`acid`/`carboxylate`)
and `chain`, and exports the same mmCIF as the Build peptide dialog. `smiles` accepts one
`smiles` string plus `forceField`, `method`, `seed` and `maxIterations`: the
OpenChemLib conformer used when a SMILES is opened (embedding `seed`) is relaxed by
the `optimize` engine, with the optimize summary and `structure`/`xyz`/`trajectory`
artifacts. `metal_complex` accepts `metal` (element symbol), `oxidationState`
(−2–8), `geometry` (`linear`, `trigonal-planar`, `tetrahedral`, `square-planar`,
`trigonal-bipyramidal`, `square-pyramidal`, `octahedral`, `trigonal-prismatic`,
`pentagonal-bipyramidal`, `hexagonal-bipyramidal`, `square-antiprismatic`), up to 8
`ligands` (`{ ligand, sites, distanceAngstrom? }`, one site per donor and one for a
haptic ring, zero-based in the polyhedron's site order; three or more donors keep
their template distances and take no `distanceAngstrom`) and `format`
(`sdf`/`mol`). It exports the same file as the Build metal complex dialog
(coordination bonds as V2000 type 9 with `M  CHG`); invalid site assignments
and overlapping ligands fail the job. See
[metal-complex-builder.md](metal-complex-builder.md). `nucleic_acid` accepts
`sequence`, `type` (`DNA`/`RNA`), `form` (`B`, `A`, `Z`; RNA is A only),
`strands` (`double`/`single`) and `fivePrime` (`hydroxyl`/`phosphate`) and
exports the Build DNA/RNA dialog's mmCIF; the summary reports `strands`,
`residueCount`, `atomCount`, Hill `formula` and `formalCharge`.

`bun run test:builder-agent` drives the actual controller and workers: RDKit
reads each exported structure as the independent product (diethyl ether,
ethanol/water, ethanol with and without hydrogens, the frozen isotactic
polypropylene hexamer, the glycine zwitterion), the Ala-Gly-Ser mmCIF has
C8H15N3O5, `smiles` builds keep their stereo, every `metal_complex` sample
equals the file RDKit and Open Babel checked, every `nucleic_acid` reference
case has RDKit's formula, charge and atom count, and invalid parameters, XYZ
sources, out-of-range atoms and failed placements are refused.

### Python and Jupyter client

`plugins/burette-agent/python/burette_workbench.py` is a standard-library client
over the same CLI route. It resolves `../scripts/burette-agent.mjs` next to
itself (override with `BURETTE_AGENT_CLI`; Node from `BURETTE_NODE` or `PATH`).

```python
import sys; sys.path.insert(0, "<plugin>/python")
from burette_workbench import Workbench, WorkbenchError
wb = Workbench(session_dir)
job = wb.run("optimize", {"method": "lbfgs", "constraints": [{"kind": "freeze", "atoms": [0]}]})
wb.export(job.job_id, "trajectory", "steps.xyz")
energies = [frame["energy"] for frame in wb.iter_frame_energy_forces("UFF", batch_size=16, operation_prefix="run-1")]
```

`build(kind, params)` runs a documentless `build` job (`smiles`, `peptide`) and
waits for it. `open(*paths)` opens files, such as an exported artifact, in the
session's workspace; later jobs run on the new active document. `iter_atoms`/`iter_orbitals` page with the first page's revision pinned.
`iter_frame_energy_forces` pins the revision once and submits one job per page
with operation ids `<operation_prefix>-<offset>`, so rerunning an interrupted
loop reuses finished pages and an edited source raises `REVISION_CONFLICT`.
Every failure raises `WorkbenchError` with the protocol code.

### Adding a typed job kind

1. Add one entry to `JOB_DEFINITIONS` in `scripts/workbench-agent-contract.mjs`:
   `describe` (what `capabilities` advertises) and `params(value)`, which rejects
   unknown fields and returns normalized parameters with defaults resolved.
   Add the parameter type to `WorkbenchJobParams` in
   `scripts/workbench-agent-contract.d.mts` and copy the contract to
   `plugins/burette-agent/scripts/`.
2. Add one `AgentJobRunner` to `AGENT_JOBS` in
   `apps/desktop/src/lib/workbench/agent-jobs.ts` (the mapped type rejects a
   missing kind): `unavailable(snapshot)` for `observe`, optional
   `paramsUnavailable(snapshot, params)` for refusals before queueing, and
   `run(snapshot, params, context)` returning a bounded summary and artifacts built
   with `context.artifact`. Run work in a worker with `context.signal` and
   `context.timeoutMs`; the controller owns queueing, deduplication, cancellation,
   stale/closed binding and export. A kind that needs no source document sets
   `build: true` in its definition, is requested with operation `build`, and has
   an `AgentBuildRunner` (`run(params, context)`) in `AGENT_BUILDS` instead.
3. Keep summaries under the 64 KiB response limit; bulk data belongs in artifacts.

Validation: `vp run test:workbench-automation-jobs` runs the controller with real
workers against Python RDKit references; `vp run test:workbench-python-client`
drives the Python client through the packaged CLI, the HTTP session server, the
production host hook and the stdio MCP tool. Packaged-plugin rebuilds, a live
Browser session and the native app remain separate acceptance lanes.

### Typed scientific spectrum export

`spectrum` uses the same cancellable worker and defaults as the Spectra panel.
It binds to the submitted source revision and does not apply results to the live
panel. `source` defaults to `file`; `frame` and `companion` require a zero-based
`frameIndex`, never implicitly using the current animation frame. IR/Raman and
mode-displacement automation are separate operations and are not advertised by
this job. NMR references are approximate starting values, as in the UI.

```python
job = wb.run("spectrum", {"kind": "nmr", "atomicNumber": 6})
wb.export(job.job_id, "display", output="carbon-nmr.csv")
wb.export(job.job_id, "settings", output="carbon-nmr-settings.json")
```

`source`/`source_csv` retain the complete selected spectrum in original producer
units and source row/atom order (including other NMR elements). `display` contains
`position_<unit>,smoothed,stick` for every numeric grid point of the selected
spectrum/element; `settings` records reference, axis direction, conversions and
float32 peak-height arithmetic. The grid is stored in increasing coordinate order;
axis direction is retained separately in settings, as in the interactive panel.
The worker enforces at most 200000 points and 100000000 evaluations; the common
artifact byte limit also applies. Unsupported source selections fail before
queueing. Invalid grids fail in the worker without artifacts. Cancellation,
replay, stale-result export and source closure use the shared job owner.


### Typed IR and Raman export

`vibrational_spectrum` selects `kind: "ir" | "raman"` and `source: "file" | "frame"`
(default `file`, the document-level final-geometry modes). Frame source requires
an explicit zero-based `frameIndex`; no current-frame fallback or companion is
accepted. This exports existing source modes, not a Hessian calculation or a
normal-mode displacement trajectory. Every mode must contain the requested IR
intensity or Raman activity; absent quantities are never synthesized as zero.

```python
job = wb.run("vibrational_spectrum", {"kind": "raman", "source": "frame", "frameIndex": 0})
wb.export(job.job_id, "display", output="raman.csv")
wb.export(job.job_id, "settings", output="raman-settings.json")
```

The cancellable worker shares the Vibrations panel's float32 peak-height kernel.
Optional `scale`, `offsetCm1`, `fwhmCm1`, `axisStartCm1`, `axisEndCm1` override the
panel's initial defaults. Automatic axes expand to cover source bands; an explicit
endpoint replaces that endpoint. Unlike UI preferences, agent defaults are stable
across runs. Source CSV/JSON retain all scalar mode columns and source numbering;
missing unrelated values remain empty/null. Displacements are not included.
`display` is the full ascending `wavenumber_cm-1,smoothed,stick` grid. `settings`
records axis direction, provenance, parameters and IR's conventional transforms
`100*(1-sum/125)` (Gaussian) and `100*(1-sum/100)` (sticks), which are not physical
transmittance predictions. Raman retains activity units (angstrom^4/amu).
Bounds: 10000 modes, 20000 grid points, 20000000 evaluations and the shared artifact
byte limit. Only scalar quantities are cloned to the worker. Common job ownership
provides source revision pinning, replay, cancellation and stale export checks.


Vibrational exports capture the registered original filename with their scientific
snapshot, so imported FCHK data is not relabeled as the materialized XYZ. That name
participates in the opaque source revision; replacing it requires a fresh observe.
Exports from an older snapshot retain their original name, including explicit stale
exports. Sources without an attached original use the document title.

Hosted Ketcher cards mount the in-document Ketcher editor. The shared molecular
frame requires same-origin synchronous access, which the HTTPS widget's ChatGPT
sandbox cannot provide. Desktop and packaged MCP workspaces retain their shared
molecular frame; the hosted resource does not request additional iframe domains.
