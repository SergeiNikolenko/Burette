#!/usr/bin/env bash
set -euo pipefail

SCRIPT="${BASH_SOURCE[0]}"
while [[ -L "$SCRIPT" ]]; do
  DIR="$(cd -P "$(dirname "$SCRIPT")" >/dev/null 2>&1 && pwd -P)"
  SCRIPT="$(readlink "$SCRIPT")"
  [[ "$SCRIPT" != /* ]] && SCRIPT="$DIR/$SCRIPT"
done
ROOT="$(cd -P "$(dirname "$SCRIPT")/.." >/dev/null 2>&1 && pwd -P)"
cd "$ROOT"

APP="${BURETTE_APP_PATH:-${1:-$ROOT/build/Burette.app}}"
APPEX="$APP/Contents/PlugIns/BurettePreview.appex"
WEB_SOURCE="$ROOT/PreviewExtension/Web"
GALLERY_SOURCE="$ROOT/apps/desktop/public/xyzrender-gallery"
APP_WEB="$APP/Contents/Resources/ViewerWeb"
APPEX_WEB="$APPEX/Contents/Resources/Web"
APP_GALLERY="$APP/Contents/Resources/xyzrender-gallery"
ENTITLEMENTS="$ROOT/PreviewExtension/BurettePreview.entitlements"

require_tool() { command -v "$1" >/dev/null 2>&1 || { echo "error: $1 is required." >&2; exit 1; }; }
require_asset() {
  local path="$1"
  [[ -s "$path" ]] || { echo "error: missing web asset: $path" >&2; exit 1; }
}
clean_detritus() {
  local path="$1"
  xattr -cr "$path" 2>/dev/null || true
  dot_clean -m "$path" 2>/dev/null || true
  find "$path" \( -name '._*' -o -name '.DS_Store' \) -delete 2>/dev/null || true
}

require_tool bun
require_tool codesign
require_tool ditto

[[ -d "$APP/Contents" ]] || {
  echo "error: app bundle missing: $APP" >&2
  echo "Run ./scripts/build-dev.sh once before patching web assets." >&2
  exit 1
}
[[ -d "$APPEX/Contents" ]] || {
  echo "error: embedded Quick Look preview extension missing: $APPEX" >&2
  echo "Run ./scripts/build-dev.sh once before patching web assets." >&2
  exit 1
}
[[ -f "$ENTITLEMENTS" ]] || { echo "error: preview entitlements missing: $ENTITLEMENTS" >&2; exit 1; }

source "$ROOT/scripts/lib/viewer-web-assets.sh"
verify_viewer_web_source_assets "$ROOT"
require_asset "$GALLERY_SOURCE/caffeine_default.svg"
require_asset "$GALLERY_SOURCE/asparagine_vdw.svg"
require_asset "$GALLERY_SOURCE/mof5_faces_pore.svg"

cat <<MSG
Burette web asset patch
  app: $APP
  source: $WEB_SOURCE
  gallery: $GALLERY_SOURCE
MSG

rm -rf "$APP_WEB" "$APPEX_WEB" "$APP_GALLERY"
ditto --norsrc --noextattr "$WEB_SOURCE" "$APP_WEB"
ditto --norsrc --noextattr "$WEB_SOURCE" "$APPEX_WEB"
ditto --norsrc --noextattr "$GALLERY_SOURCE" "$APP_GALLERY"
clean_detritus "$APP_WEB"
clean_detritus "$APPEX_WEB"
clean_detritus "$APP_GALLERY"

# Keep the independently installable plugin's preview assets in sync too.
PLUGIN_WEB="$APP/Contents/Resources/plugins/burette-agent/preview-web"
if [[ -d "$PLUGIN_WEB" ]]; then
  rm -rf "$PLUGIN_WEB"
  ditto --norsrc --noextattr "$WEB_SOURCE" "$PLUGIN_WEB"
  clean_detritus "$PLUGIN_WEB"
  if [[ -d "$APP/Contents/Resources/plugins/burette-agent/browser-shell-dist" ]]; then
    python3 "$ROOT/scripts/deduplicate-web-resources.py" "$APP"
  fi
fi

codesign --force --sign - --entitlements "$ENTITLEMENTS" "$APPEX" >/dev/null
codesign --force --sign - "$APP" >/dev/null
codesign --verify --deep --strict "$APP"

verify_installed_viewer_web_assets "$WEB_SOURCE" "$APP_WEB" "$APPEX_WEB"
cmp -s "$GALLERY_SOURCE/caffeine_default.svg" "$APP_GALLERY/caffeine_default.svg" || { echo "error: app xyzrender gallery does not match source." >&2; exit 1; }
cmp -s "$GALLERY_SOURCE/asparagine_vdw.svg" "$APP_GALLERY/asparagine_vdw.svg" || { echo "error: app xyzrender gallery does not match source." >&2; exit 1; }

cat <<MSG
WEB ASSET PATCH SUCCEEDED
Restart Burette or reopen the preview to load the patched assets.
MSG
