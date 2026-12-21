# Desktop Vite Runtime

This directory contains the Vite-side runtime composition for the desktop app
and browser-dev surfaces. `apps/desktop/vite.config.ts` should stay the
composition point: it wires build plugins, shared constants, and browser-dev
route modules, but route bodies belong under `apps/desktop/vite/`.

## Layout

| Path | Owns |
| --- | --- |
| `build-plugins.ts` | Ketcher/Raphael shims, manual chunks, module preload filtering, and build-time plugin helpers. |
| `browser-dev/http.ts` | Shared request parsing and JSON response helpers for local dev endpoints. |
| `browser-dev/job-processes.ts` | Shared process execution, executable resolution, direct chemistry atom limits, and xTB/conformer job cancellation registry. |
| `browser-dev/file-discovery.ts` | Bounded development folder discovery and canonical allowed-path checks. |
| `browser-dev/file-helpers.ts` | Dev file extensions, size limits, bounded text decompression, binary artifact summaries, and Desmond/MD structure bundle resolution. |
| `browser-dev/files.ts` | File discovery, text reads, file bundles, and browser-dev structure serving. |
| `browser-dev/assets.ts` | RDKit WASM and app icon endpoints. |
| `browser-dev/xyzrender-controls.ts` | xyzrender preset/control normalization, CLI argument builder, orientation ref validation, and executable status. |
| `browser-dev/xyzrender.ts` | xyzrender preview endpoint. |
| `browser-dev/descriptor-runner.ts` | Embedded Mordred/RDKit descriptor runner, managed Python install/cancel lifecycle, and grid batch execution. |
| `browser-dev/descriptors.ts` | Descriptor calculation endpoint. |
| `browser-dev/msbuddy-runner.ts` | Embedded MSBuddy runner, Python discovery, spectrum annotation, and fallback formula extraction. |
| `browser-dev/msbuddy.ts` | MSBuddy endpoint integration. |
| `browser-dev/conformer-inline-runner.ts` | Inline RDKit Python 3D conformer generation and conformer Python status probing. |
| `browser-dev/conformer-inline.ts` | Inline 3D conformer generation endpoint. |
| `browser-dev/conformer-runner.ts` | CREST/PRISM conformer job preparation, CCD/Open Babel/RDKit prep, retry recovery, artifact validation, and reports. |
| `browser-dev/conformer-jobs.ts` | Conformer job prepare/run/status/cancel lifecycle. |
| `browser-dev/xtb-runtime.ts` | Managed Pixi xTB installation and executable selection/validation. |
| `browser-dev/xtb-runner.ts` | xTB status, Open Babel hydrogen preparation, argument builders, job execution, log/WBO/Fukui parsers, and reports. |
| `browser-dev/xtb.ts` | xTB/CREST job status, install, run, and cancel lifecycle. |
| `browser-dev/agent-session.ts` | Browser agent shell observe/action session endpoints. |
| `browser-dev/runtime-doctor.ts` | Read-only runtime doctor report endpoints. |
| `browser-dev/folding-results.ts` | Folding result preview endpoints. |

## Contract Rules

The browser-dev app icon route keeps converted PNGs under
`~/Library/Caches/Burette/app-icons` on macOS (`~/.cache/Burette/app-icons`
elsewhere). It reads a saved icon before looking for the application, so suite
updates and repeated dev sessions do not trigger discovery or conversion.
Delete an individual PNG to refresh that application's artwork. Missing images
fall back to initials in menus and the Open In trigger.

- Do not change browser-dev endpoint paths, methods, status codes, query
  parameters, or response shapes as part of a mechanical refactor.
- Register the browser-dev request guard before every `/__burette` route.
  These local file and compute endpoints accept loopback connections and
  matching Host/Origin headers only. CLI requests may omit Origin; exposing
  Vite on a network interface does not expose these privileged operations.
- Keep job lifecycle logic auditable: process registration, status reads,
  cancellation, and cleanup stay within the job slice that owns the endpoint.
  Descriptor batch results must still belong to the running job before they
  replace its status; cancellation during preparation or a batch is terminal.
- Keep Quick Look and packaged asset paths stable. Browser-dev conveniences must
  not leak into the packaged preview runtime.
- Keep `vite.config.ts` small. New endpoint bodies should be route modules, not
  inline config code.
- Do not change dev namespace behavior without checking `scripts/dev-namespace.mjs`
  and the Quick Look/dev-flavor scripts.

## Validation

For route or config extraction, start with:

```bash
bun tests/test-ui-shell-contract.mjs
bun tests/test-dev-namespace.mjs
bun tests/test-agent-preview-server.mjs
```

For endpoint groups, add the focused tests that match the touched behavior:

```bash
bun tests/test-browser-dev-maestro-preview.mjs
bun tests/test-folding-results-contract.mjs
bun tests/test-burette-agent-cli.mjs
bun tests/test-runtime-storage-contract.mjs
```

Before release-facing changes, use the project entrypoints:

```bash
vp check
vp test
vp build
```
