#!/usr/bin/env bash
set -euo pipefail

# Usage: scripts/ci-fast.sh [all|js|rust]
# CI runs the js and rust scopes as parallel jobs; locally the default runs both.
SCOPE="${1:-all}"
case "$SCOPE" in
  all|js|rust) ;;
  *)
    echo "error: unknown ci-fast scope: $SCOPE (expected all, js, or rust)" >&2
    exit 2
    ;;
esac

ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

bun install --frozen-lockfile --ignore-scripts

if [[ "$SCOPE" == "all" || "$SCOPE" == "js" ]]; then
  bun run check:js
  bun run check:hygiene
  bun test tests/test-diff-hygiene.test.ts
  # The native bundle build is skipped for version-only native diffs, so the
  # release version gate also runs here.
  bun run check:release
  bun run check:vendor-assets
  bun run check:formats
  bun run typecheck
  bun run test:mesoscale
  bun run test:agent
  bun run test:update
  python3 tests/test-model-assets.py
  bun tests/test-model-runtime-install.mjs
  bun tests/test-svg-artwork-safety.mjs
  bun run test:ui
  bun run test:mdsmooth
  for workspace_test in \
    tests/test-workspace-split.test.tsx \
    tests/test-dock-screen.test.ts \
    ./tests/test-agent-workspace-panel.mjs \
    tests/test-native-page-window.test.tsx \
    tests/test-workspace-source-binding.test.tsx; do
    bun test "$workspace_test"
  done
  bun run test:responsiveness
  bun run test:tauri-structure
  bun run test:compute-metal
  bun run test:compute-reliability
  PLIST_FILES=(
    apps/desktop/src-tauri/AppMetadata.plist
    apps/desktop/src-tauri/Info.plist
    PreviewExtension/Info.plist
    PreviewExtension/ThumbnailInfo.plist
    PreviewExtension/BurettePreview.entitlements
    PreviewExtension/BuretteThumbnail.entitlements
    ios/BuretteMobile/Info.plist
  )
  if command -v plutil >/dev/null 2>&1; then
    plutil -lint "${PLIST_FILES[@]}"
  else
    python3 -c 'import plistlib, sys; [plistlib.load(open(p, "rb")) for p in sys.argv[1:]]' "${PLIST_FILES[@]}"
  fi
fi

if [[ "$SCOPE" == "all" || "$SCOPE" == "rust" ]]; then
  # clippy --all-targets type-checks every target, so a separate cargo check is redundant.
  bun run check:rust
  cargo test -j "${CARGO_BUILD_JOBS:-1}" --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- --test-threads=1
  if [[ "$SCOPE" == "rust" && "$(uname -s)" == "Darwin" ]]; then
    # Fast PR Validation (js) runs on ubuntu-latest; keep macOS Swift/Quick Look contracts running on macos-latest.
    bun tests/test-mobile-preview-runtime.mjs
    bun tests/test-quicklook-native-regressions.mjs
    bun tests/test-quicklook-registry-fallback.mjs
    bun tests/test-thumbnail-runtime.mjs
    bun tests/test-quicklook-style-runtime.mjs
    bun tests/test-sar-preview-import.mjs
    bun tests/test-metal-tanimoto-contract.mjs
    bun tests/test-dmg-background.mjs
    python3 -m unittest tests/test-deduplicate-web-resources.py
    bun tests/test-browser-dev-path-boundaries.mjs
  fi
fi
