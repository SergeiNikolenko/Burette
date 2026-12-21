# Repository Scripts

Root scripts are the public command surface for agents and maintainers. Prefer
these entrypoints over nested app or Xcode commands unless a task explicitly
requires lower-level debugging.

Use `docs/tools/testing-surfaces.md` before starting a dev server, browser
Quick Look URL, tokenized preview server, native Quick Look smoke, or broad
contract run.

After changing only agent server scripts, refresh their packaged copies with
`node scripts/build-agent-shell-plugin.mjs --scripts-only`; this does not rebuild
or replace frontend assets. Run `node tests/test-packaged-plugin-mirror.mjs`.

## Public App Commands

| Command | Use When | Notes |
| --- | --- | --- |
| `vp install` | Installing frontend dependencies through Vite+. | Retry with a normal system Node if Codex-bundled Node cannot load native Vite+ bindings. |
| `vp dev` | Running the frontend development loop. | Use the Browser plugin for local browser surfaces. |
| `vp check` | Frontend/static validation. | Preferred over ad hoc package-manager checks. |
| `vp test` | JavaScript test validation through Vite+. | Use focused Bun tests when a script documents a narrower contract. |
| `vp build` | Frontend production build validation. | Run before release-facing frontend changes. |

## Packaged App And Quick Look

Always use a dev flavor for local packaged testing:

```bash
BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/build.sh
BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/install.sh
```

Remove a dev flavor with `BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/uninstall-dev.sh`.
Development installation replaces only that flavor. It preserves the release
app, legacy app bundles, and extensions belonging to other development flavors.
Deleting the bundle by hand leaves its Launch Services record behind; clean
existing leftovers with `./scripts/prune-launch-services.sh [--dry-run]`
(`install.sh` also runs it).

`BURETTE_BUILD_TARGET=x86_64-apple-darwin` (local builds only, needs
`rustup target add x86_64-apple-darwin`) builds an Intel bundle for the
x86_64 macOS VMs on Orion (`macvm`). It ships without the xyzrender runtime,
because the locked RDKit has no macOS x86_64 wheel.

Preview checks:

```bash
BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/force-preview.sh samples/mini.pdb
BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/quicklook-preview-smoke.sh samples/mini.pdb samples/mini.cif
BURETTE_DEV_FLAVOR=<worktree-slug> ./scripts/smoke-samples-quicklook.sh samples
```

`quicklook-preview-smoke.sh` is the focused CI-style smoke.
`smoke-samples-quicklook.sh` enumerates a samples directory and writes TSV and
Markdown reports under `build/reports`. It also runs
`quicklook-semantic-check.mjs` against the extension log so empty or wrong
renderers fail even when Quick Look reports a lifecycle `ready`.

Native Quick Look smoke skips public CSV/TSV files because macOS normally routes
those UTIs through the system table generator. Use browser-dev or the packaged
desktop app for Burette grid rendering checks.

## Linux Bundles

| Command | Use When |
| --- | --- |
| `./scripts/install-linux-build-deps.sh` | Installing the WebKitGTK and bundler packages on Debian or Ubuntu. |
| `./scripts/build-linux.sh` | Building the deb, rpm and AppImage bundles into `build/linux/`; `BURETTE_LINUX_BUNDLES` narrows the list. |
| `node scripts/desktop-metadata.mjs` | Regenerating `packaging/linux/` and `packaging/windows/` after `config/preview-formats.json` changes; `--check` runs inside `check:formats`. |

## Windows Installer

| Command | Use When |
| --- | --- |
| `./scripts/build-windows.sh` | Building the NSIS installer into `build/windows/` from Git Bash on Windows. |
| `python scripts/stage-xyzrender-windows.py --out <dir>` | Staging the locked xyzrender runtime for the installer; prints the Tauri config overlay. `--cross` stages it from Linux or macOS without running it. |
| `pwsh scripts/windows-smoke.ps1` | Installing the built installer, opening two samples, saving screenshots to `build/windows-smoke/`, and uninstalling. |

## Agent Platform

Use the CLI as the execution contract:

```bash
bun scripts/burette-agent.mjs open --mode browser-preview samples/mini.pdb
bun scripts/burette-agent.mjs open --mode browser-agent-shell samples/mini.pdb
bun scripts/burette-agent.mjs observe --session-dir /tmp/burette-agent-session
bun scripts/burette-agent.mjs act --session-dir /tmp/burette-agent-session '{"type":"reset_camera"}'
bun scripts/burette-agent.mjs convert --file molecule.xyz --format zmat --output molecule.zmat
bun scripts/burette-agent.mjs convert --file molecule.zmat --format xyz --output molecule.xyz
```

See `docs/agent-platform.md` and `plugins/burette-agent/AGENTS.md` before
changing CLI, MCP, or skill behavior.

`convert` preserves absolute Cartesian coordinates, atom order, human comments
and the complete internal-coordinate definition through the bounded
[interchange contract](../docs/coordinate-interchange.md). Input and output are
each limited to 1 MiB, with 512 definition rows including dummy reference points.
Existing outputs require `--overwrite`; source aliases and output symlinks are
rejected. Run `vp run test:coordinate-cli` and
`vp run test:coordinate-cli-packaged` for repository and isolated plugin checks.

## Validation And CI Helpers

| Command | Use When |
| --- | --- |
| `bun run ci:fast` | Fast PR validation equivalent. |
| `bun run ci` | Broader repository validation. |
| `bun run check` | JavaScript, vendor, format registry, Rust format/clippy, Tauri structure, and compute Metal checks. |
| `bun run test` | Mesoscale, agent, update, and UI test groups. |
| `bun scripts/check-preview-format-registry.mjs` | Preview format registry or content type changes. |
| `bun scripts/check-vendor-assets.mjs` | Vendored runtime asset checks. |
| `python3 scripts/check-blob-size.py --base <sha> --head <sha> --max-bytes 512000 --allowlist .github/blob-size-allowlist.txt` | GitHub blob-size policy checks for accidental large files. |
| `./scripts/perf-smoke.sh` | Non-GUI/Quick Look performance smoke reporting. |
| `node scripts/perf-journeys.mjs` | Journey benchmark for a perf build: p50/p95 per user journey from `PerfTrace.jsonl`, budgets, and `--compare` against an earlier report. |
| `node scripts/benchmark-chemical-space.mjs --input <csv> --runtime-root <ComputeMetal>` | Reproducible RDKit Morgan plus native Metal chemical-space benchmark. |

## Internal Helpers

`vendor-xyzrender.py` regenerates the reviewed upstream snapshot wheel from
hash-verified source and a reviewed density patch. The pinned build interpreter,
tools, artifact hashes and commands are described in `config/xyzrender/README.md`.
Ordinary app builds install this wheel from the locked requirements without
source builds. Validate authentication with `python3 tests/test-vendor-xyzrender.py`.

`prepare-xyzrender-bytecode.py` runs with the staged app's bundled Python from
`build.sh`, after runtime pruning and before signing. It precompiles only imported
renderer startup modules into checked-hash caches; it must not run against a
source environment. Validate relocation and read-only cache invalidation with
`python3 tests/test-prepare-xyzrender-bytecode.py`.

`bun scripts/prepare-molstar-source.mjs` prepares the immutable Mol* revision
and SHA-256 archive recorded in `config/molstar-source.json`; it never follows
upstream HEAD. The ignored `.tmp/molstar/<revision>/` cache contains the verified
source, compiled JavaScript and declarations. Preparation uses upstream class-field
semantics and automatic JSX imports; declarations keep Burette's strict typecheck
separate from upstream's compiler settings. Managed `node_modules/@molstar` links expose the compiled packages and their
declarations. All consumers use the v6 package imports; there is no parallel npm
Mol* runtime. Cache identity includes the preparation recipe and Bun
version; preparation repairs aliases and recovers abandoned process locks.

`bun run vendor:molstar` builds the viewer, styles and standalone Node MolViewSpec
schema from that source; `bun run build:mesoscale` builds the Mesoscale assets.
Both use the same reviewed build adapters. `bun run build:agent-shell` refreshes
the packaged plugin mirror. `vendor-assets.lock.json` tracks source identity and
all generated renderer/schema hashes. The Bun preload prepares the same source
for integration tests; run `bun run test:renderers` after renderer upgrades.

`molstar-camera-controls.mjs` enables live FOV, fog intensity and clipping
sliders. Camera-only edits send partial canvas settings and skip unrelated
panel-layout and graphics-context updates; other settings keep Mol*'s normal
mapping. `bun tests/test-molstar-camera-controls.mjs` checks actual slider drags
through that mapping, including mixed-setting fallback.

`molstar-surface-field-cache.mjs` adapts the version-locked Mol* unit-surface
calculation during vendoring. Its 64 MiB LRU stores CPU scalar/group fields,
never GPU resources or molecule objects. Exact coordinates, radii, atom/group
indices, bounds and effective resolution/probe parameters invalidate entries;
color and opacity do not. Eviction releases the arrays. A weak tombstone bypasses
readmission for an evicted unit so repeated scans larger than the budget retain
a useful subset; new units can still displace old fields. The cache accelerates
repeat Surface visits, not a cold calculation, and never combines molecules.
Run `bun tests/test-molstar-surface-field-cache.mjs` and `vp run vendor:molstar`
after changes; rebuild the agent-shell mirror and check the vendor lock.

`molstar-hover-pick.mjs` keeps a hover from blocking the page. Mol* links the
pick variant of a program on its first pick and waits for the GPU compiler, so a
hover right after a click added geometry froze the viewer for the whole compile
(about two seconds for the first focus on a residue). A hover pick now starts
the link and is retried on the next tick; clicks and direct picks still wait.
Run `bun run vendor:molstar` after changes and refresh the plugin mirror.

`molstar-surface-loop.mjs` also patches the version-locked cold calculation: it
skips nonpositive grid cells before distance arithmetic. Upstream already
resolves each atom pair's group IDs once. Probe/grid traversal, distances and group assignments stay
unchanged. `bun tests/test-molstar-surface-loop.mjs` compares fields and meshes
bit-for-bit with upstream, including sparse selections and cancellation.

`molstar-topology-environment.js` retains the exact native-default camera bindings
with secondary-button triggers removed by Burette's context menu. Other authored
bindings remain unsupported. `vp run test:xyz-topology-viewer-default` executes
the real app binding setup, native scene/MOLX roundtrips and continued topology
restoration, including read-only rejection of unknown bindings. Rebuild Mol* and
the agent-shell mirror after changing this module; Browser acceptance is separate.

Topology scene transfers retain at most 2 MiB of UTF-8 JSON, within the existing
32-component/eight-representations-per-component limits. Their transient reload
envelope permits another 8 KiB for measurement transfer and framing; measurement
transfers keep their existing 6 KiB bound. Ordinary camera checkpoints and native
non-topology reloads keep their 8 KiB limit. `vp run test:topology-transfer-budget`
checks the actual Browser MOLX, complete field retention at maximum object counts,
exact byte boundaries, and the compiled host-to-native receiver path. The paired
native boundary test is `renderer_view_state_keeps_ordinary_views_small_and_bounds_topology_reload_bytes`.

Scripts such as `dev-namespace.mjs`, `preview-content-type.mjs`,
`patch-web-assets.sh`, vendor scripts, and release signing helpers are
implementation details for the public commands above. Use them directly only
when debugging that specific script boundary.

`sync-codex-tokens.mjs` regenerates `apps/desktop/src/styles/codex-tokens.css`
from the Codex desktop stylesheet in a local InterfaceAtlas checkout
(`--atlas <path>`, default `~/Documents/Projects/InterfaceAtlas`). Both sync
scripts read that checkout's `snapshot-26.1007/assets`. Run it when
that snapshot changes and commit the regenerated file.

`node scripts/sync-atlas-primitives.mjs --atlas <path>` extracts the original
Button, Checkbox, RadioGroup and LoadingIndicator CSS modules from that same
snapshot into `components/ui/*.atlas.css`. Each output records its source hash;
only class/keyframe names and mapped attributes are adapted. React adapters
retain Burette's props and Radix interactions; adjacent non-generated CSS adds
reduced-motion, invalid-state and alignment support. Compare
`/dev/codex-theme.html` with Atlas's `original.html?story=<component>` in both
themes after changing these adapters. This does not change the classic shell.

### Viewer controls

`bun run build:viewer-ui` (or `vp run build:viewer-controls`,
`bun run build:sequence-ui`, `bun run build:grid-ui`, and
`bun run build:viewer-react`) runs `scripts/build-viewer-ui.mjs` to build the
shared React runtime (`PreviewExtension/Web/viewer-react.js`) and the three
standalone viewer UI bundles (`sequence-panel.js`, `native-viewer-menus.js`,
`grid-ui.js`) plus their `plugins/burette-agent/preview-web/` mirrors.
Rebuild after editing the adapter, standalone Menu behavior, shared Menu/Popover CSS or
theme engine/tokens. The generated bundle retains the existing runtime filename
and message contracts; do not edit it by hand.

## Release

Release work uses:

```bash
./scripts/release.sh
bun run check:release
./scripts/check-release-signature.sh build/Burette.app
```

Release builds should not use `BURETTE_DEV_FLAVOR`.

### Sequence preview controls

`vp run build:sequence-ui` bundles `apps/desktop/src/preview-sequence/adapter.js`
and `controls.tsx` into `PreviewExtension/Web/sequence-panel.js`. Rebuild after
changing these sources or their shared Select/Resizable components. The runtime
uses the same primitives as the desktop docks with preview theme tokens.


Typed workbench jobs (properties, energies and forces, optimization, 3D
preparation, conformers, frame batches, metadata, measurement edits, coordinate
alignment, pair distribution, point and
space groups, powder patterns, crystal transforms and orbital Cubes) use
`burette-agent.mjs workbench` in a browser-agent-shell session. The shared request contract is `workbench-agent-contract.mjs`, whose `JOB_DEFINITIONS`
lists every kind; the CLI and shell consume it at their transport boundaries.
`workbench-artifact.mjs` publishes verified exports and session JSON atomically. See
[Orbital Cube jobs](../docs/agent-platform.md#orbital-cube-jobs-through-the-browser-shell)
and [Optimization, conformers and frame batches](../docs/agent-platform.md#optimization-conformers-and-frame-batches)
for requests, limits, the Python client and how to add a job kind. Run
`vp run test:orbital-agent` and `vp run test:workbench-automation-jobs` for the
focused controller and compiled host/HTTP/CLI proofs. Crystal and point-group jobs
are described in
[Crystal and molecular symmetry jobs](../docs/agent-platform.md#crystal-and-molecular-symmetry-jobs).


`test:indexed-trajectory-runtime` covers the source-owned indexed Mol* adapter
with the independent MDAnalysis TRR fixtures, DCD/XTC seeks, disposal and native
state-tree reopen. Optional velocities/forces are preserved in model atom order;
missing blocks remain absent. The cache accounts for all vector bytes (32 MiB,
at most three frames), separately from active/pending/source storage. Raw-browser
TRR retains one snapshot-owned binary source within the existing 75 MiB/100,000
frame limits. No energy or temperature is inferred. Rebuild `vendor:molstar` and
plugin mirrors before enabling a host consumer of the new frame-page methods.

## Native XYZ Lattice

`molstar-xyz-lattice.mjs` is a version-locked build adapter used by both
`vp run vendor:molstar` and `vp run build:mesoscale`. It attaches admitted
per-frame XYZ `Lattice` metadata through the existing native symmetry provider,
preserving the full Cartesian cell frame and physical volume. Missing, malformed,
or partial-periodic metadata keeps ordinary XYZ atom-opening behavior.

After rebuilding the native runtime, `vp run test:built-xyz-lattice` checks
real provider/state seeks, unit-cell geometry, and native MOLX round trips.
This prerequisite does not add Niggli actions, cell editing, or cell export.

## Local diagnostics capture

Run `python3 scripts/collect-diagnostics.py --output build/reports/<new-directory>`
after an app failure. The parent directory must already exist; existing captures
are never overwritten. For a development installation, pass its exact bundle
identifier with `--app-id com.local.BuretteV10.<suffix>`.

This local-only capture reads the app cache's current action journal, newest
journal archive, and app log. It keeps at most 256 KiB and 500 recent lines per
source, with timestamps, source sizes, truncation and missing-file status in
`summary.json`. Journal targets are omitted; only event metadata and scalar detail fields
`id`, `durableJobId`, `operation`, `status`, and `error` are retained for job
correlation. All other detail fields are omitted. URLs, credentials and absolute paths (including percent-encoded paths)
are redacted, and multiline log payloads are omitted. The capture directory is
private (0700), its files are 0600. No databases or molecular files are copied,
and nothing is uploaded. Arbitrary free-text messages may still contain sensitive
context; review captures before sharing. This captures persisted desktop logs;
browser-only failures and events never written by the app cannot be recovered.

Validate with `python3 tests/test-collect-diagnostics.py`.
