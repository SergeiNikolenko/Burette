# BuretteMobile

BuretteMobile is the source-built iPhone preview app target for Burette. It is
intended for opening molecular files from Files, iCloud Drive, AirDrop, Mail,
or other iOS document providers and inspecting them with the same preview
runtime used by the desktop and Quick Look surfaces where possible.

The app is not distributed by the macOS Homebrew cask. Build it from this
repository with Xcode and a development signing team.

## Target Layout

- `BuretteMobileApp.swift`: SwiftUI app entrypoint and document handoff.
- `MobilePreviewScreen.swift`: Apple-style mobile shell, file browser, SDF
  grid/table previews, bottom controls, sheets, and contextual actions.
- `MobilePreviewRuntime.swift`: file classification, summaries, trajectory
  metadata, SDF record extraction, and bundled runtime helpers.
- `MobilePreviewWebView.swift`: Mol* and web-runtime hosting for 3D structure
  previews.
- `Assets.xcassets/AppIcon.appiconset`: iOS app icon assets.
- `Info.plist`: document type registration, "Open In" support, and app
  metadata.

The Xcode scheme is `BuretteMobile`, and the target is wired in
`Burette.xcodeproj`.

## Supported Document Flow

The app registers molecular document extensions in `Info.plist`, including
PDB, CIF, SDF, MOL, MOL2, XYZ, XYZR, DataWarrior (`.dwar`),
trajectory/topology files, OpenMM artifacts, and related chemistry text
formats. iOS exposes Burette in document handoff surfaces when the file type
matches these registrations. DataWarrior files currently use the generic file
summary on iOS; molecular-grid decoding is provided by the desktop, browser,
and Quick Look runtimes. Chemical JSON (`.cjson`) files open in the read-only
text view on iPhone; their rendered view is provided by the desktop, browser,
and Quick Look runtimes.

The runtime currently uses:

- Mol* in a `WKWebView` for interactive 3D structure previews.
- RDKit.js for SDF molecule thumbnails in grid and table views.
- Native SwiftUI controls for file browsing, document actions, trajectory
  controls, logs, and mobile sheets.

## Build

For an unsigned compile check:

```bash
xcodebuild \
  -project Burette.xcodeproj \
  -scheme BuretteMobile \
  -configuration Debug \
  -destination 'generic/platform=iOS' \
  -derivedDataPath /private/tmp/burette-ios-deriveddata \
  CODE_SIGNING_ALLOWED=NO \
  build
```

For a real iPhone build, use an Apple development team that is trusted on the
device:

```bash
xcodebuild \
  -project Burette.xcodeproj \
  -scheme BuretteMobile \
  -configuration Debug \
  -destination id=<device-udid> \
  -derivedDataPath /private/tmp/burette-ios-device-deriveddata \
  -allowProvisioningUpdates \
  -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM=<team-id> \
  build
```

Install the built app with CoreDevice:

```bash
xcrun devicectl device install app \
  --device <device-udid> \
  /private/tmp/burette-ios-device-deriveddata/Build/Products/Debug-iphoneos/BuretteMobile.app
```

If launching from the command line fails with a locked-device error, unlock the
iPhone and launch Burette from the home screen. The install may still have
succeeded.

## Runtime Resources

The mobile target embeds `config/preview-formats.json` (for binary and format
classification) alongside the web preview assets required by Mol* and RDKit
(staging only the mobile-required web files into the session cache).
When changing those assets, verify that the built app bundle still contains:

```text
BuretteMobile.app/Web/rdkit/RDKit_minimal.js
BuretteMobile.app/Web/rdkit/RDKit_minimal.wasm
```

RDKit thumbnails are rendered inside noninteractive transparent `WKWebView`
instances so taps and long presses continue to belong to the surrounding SwiftUI
file rows and molecule cards.

## Verification Checklist

Before merging mobile changes:

1. Build `BuretteMobile` with signing disabled for a generic iOS device.
2. Build and install the signed app on a real iPhone when device access is
   available.
3. Open at least one structure file through Files or an "Open In" sheet.
4. Open an SDF document and confirm grid/table thumbnails render through RDKit.
5. Confirm the app icon appears on the iPhone home screen after reinstall.

## Preview preparation limits

Mobile preview preparation and document summaries run on a serial background
queue. Structure previews accept at most 32 MiB; larger files produce an error
before full-file materialization. Text mode reads at most 1 MiB and displays at
most 4,000 lines. File or style changes discard preparation results belonging
to an older request. Layout acknowledgments belong to the current page and
require a positive JavaScript bridge response.

Bundled web assets are copied once per app session under the preview cache;
page directories remain separate. Prior session caches are pruned on first use.
Replaced pages are removed after navigation,
and cache maintenance removes prior sessions while retaining the active one.

A lightweight native runtime regression check (no iOS build) is available:

```bash
xcrun swiftc ios/BuretteMobile/MobilePreviewRuntime.swift \
  ios/BuretteMobile/MobileAppModel.swift \
  tests/mobile-preview-runtime-tests.swift -o /tmp/burette-mobile-runtime-tests
/tmp/burette-mobile-runtime-tests
rm /tmp/burette-mobile-runtime-tests
```
