#!/usr/bin/env bash
# Shared viewer web asset presence, syntax, and bundle-parity checks.

VIEWER_WEB_REQUIRED_FILES=(
  molstar.js
  molstar.css
  viewer-runtime.css
  viewer-shell.js
  renderer-view-state.js
  molstar-preset-preview-controller.js
  burette-agent.js
  color-picker.js
  viewer-react.js
  sequence-panel.js
  native-viewer-menus.js
  scene-file-actions.js
  svg-sanitizer.js
  viewer.js
  grid-ui.js
  grid-viewer.js
  grid.css
  rdkit/RDKit_minimal.js
  rdkit/RDKit_minimal.wasm
)

VIEWER_WEB_SYNTAX_CHECK_FILES=(
  viewer.js
  viewer-shell.js
  renderer-view-state.js
  molstar-preset-preview-controller.js
  burette-agent.js
  color-picker.js
  viewer-react.js
  sequence-panel.js
  native-viewer-menus.js
  scene-file-actions.js
  grid-ui.js
  grid-viewer.js
)

VIEWER_WEB_PARITY_FILES=(
  viewer.js
  viewer-shell.js
  molstar-preset-preview-controller.js
  viewer-react.js
  sequence-panel.js
  native-viewer-menus.js
  scene-file-actions.js
  grid-ui.js
  grid-viewer.js
  grid.css
)

verify_viewer_web_source_assets() {
  local repo_root="$1"
  local web_source="$repo_root/PreviewExtension/Web"
  local rel
  for rel in "${VIEWER_WEB_REQUIRED_FILES[@]}"; do
    if [[ ! -s "$web_source/$rel" ]]; then
      echo "error: required asset missing or empty: PreviewExtension/Web/$rel" >&2
      exit 1
    fi
  done
  local syntax_paths=()
  for rel in "${VIEWER_WEB_SYNTAX_CHECK_FILES[@]}"; do
    syntax_paths+=("$web_source/$rel")
  done
  bun "$repo_root/scripts/check-js-syntax.mjs" "${syntax_paths[@]}" >/dev/null
}

verify_installed_viewer_web_assets() {
  local web_source="$1"
  local app_web="$2"
  local appex_web="$3"
  local rel
  for rel in "${VIEWER_WEB_PARITY_FILES[@]}"; do
    if ! cmp -s "$web_source/$rel" "$app_web/$rel"; then
      echo "error: installed app $rel does not match PreviewExtension/Web/$rel" >&2
      exit 1
    fi
    if ! cmp -s "$web_source/$rel" "$appex_web/$rel"; then
      echo "error: installed Quick Look $rel does not match PreviewExtension/Web/$rel" >&2
      exit 1
    fi
  done
}
