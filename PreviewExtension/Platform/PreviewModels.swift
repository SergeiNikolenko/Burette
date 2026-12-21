import Foundation

// MARK: - Structure Format Resolution

struct StructureFormat {
    let molstarFormat: String
    let isBinary: Bool
    var prefersTransparentBackground: Bool { molstarFormat == "sdf" }
    let isExternalXyzrenderOnly: Bool

    static let convertedXYZ = StructureFormat(
        molstarFormat: "xyz",
        isBinary: false,
        isExternalXyzrenderOnly: false
    )

    static let convertedPDB = StructureFormat(
        molstarFormat: "pdb",
        isBinary: false,
        isExternalXyzrenderOnly: false
    )

    private init(molstarFormat: String, isBinary: Bool, isExternalXyzrenderOnly: Bool = false) {
        self.molstarFormat = molstarFormat
        self.isBinary = isBinary
        self.isExternalXyzrenderOnly = isExternalXyzrenderOnly
    }

    init(url: URL, data: Data) {
        let ext = url.lastPathComponent.lowercased().hasSuffix(".mae.gz") ? "maegz" : url.pathExtension.lowercased()
        if let bridgeFormat = BuretteCoreBridge.format(fileExtension: ext) {
            self.molstarFormat = ext == "cif" ? Self.detectCIFFormat(data: data) : bridgeFormat.molstarFormat
            self.isBinary = bridgeFormat.isBinary
            self.isExternalXyzrenderOnly = bridgeFormat.isExternalXyzrenderOnly
            return
        }
        switch ext {
        case "pdb", "ent", "pqr":
            self = Self(molstarFormat: "pdb", isBinary: false)
        case "pdbqt":
            self = Self(molstarFormat: "pdbqt", isBinary: false)
        case "cif":
            self = Self(molstarFormat: Self.detectCIFFormat(data: data), isBinary: false)
        case "mmcif", "mcif":
            self = Self(molstarFormat: "mmcif", isBinary: false)
        case "bcif":
            self = Self(molstarFormat: "mmcif", isBinary: true)
        case "sdf", "sd":
            self = Self(molstarFormat: "sdf", isBinary: false)
        case "mol", "mdl":
            self = Self(molstarFormat: "mol", isBinary: false)
        case "mol2":
            self = Self(molstarFormat: "mol2", isBinary: false)
        case "xyz":
            self = Self(molstarFormat: "xyz", isBinary: false)
        case "gro":
            self = Self(molstarFormat: "gro", isBinary: false)
        case "mvsj":
            self = Self(molstarFormat: "mvsj", isBinary: false)
        case "mvsx":
            self = Self(molstarFormat: "mvsx", isBinary: true)
        case "xtc", "trr", "dcd", "nctraj":
            self = Self(molstarFormat: ext, isBinary: true)
        case "lammpstrj", "dump", "top", "psf", "prmtop":
            self = Self(molstarFormat: ext, isBinary: false)
        case "mae", "maegz", "cms":
            self = Self(molstarFormat: "xyzrender", isBinary: false, isExternalXyzrenderOnly: true)
        case "abi", "com", "cub", "cube", "fdf", "in", "inp", "log", "nw", "out", "psi4", "qcin", "vasp":
            self = Self(molstarFormat: "xyzrender", isBinary: false, isExternalXyzrenderOnly: true)
        default:
            self = Self(molstarFormat: "mmcif", isBinary: false)
        }
    }

    private static func detectCIFFormat(data: Data) -> String {
        let prefix = data.prefix(262_144)
        let text = PreviewViewController.decodeText(Data(prefix)).lowercased()
        if text.contains("_atom_site.cartn_x") ||
            text.contains("_atom_site.label_atom_id") ||
            text.contains("_atom_site.auth_atom_id") ||
            text.contains("_entity_poly") ||
            text.contains("_entity_poly_seq") ||
            text.contains("_struct_asym") ||
            text.contains("_chem_comp.") ||
            text.contains("_ma_") ||
            text.contains("mmcif_ma.dic") ||
            text.contains("modelcif") ||
            text.contains("_pdbx_") {
            return "mmcif"
        }
        if text.contains("_atom_site_fract_x") ||
            text.contains("_cell_length_a") ||
            text.contains("_symmetry_space_group_name") ||
            text.contains("_space_group_name_h-m") {
            return "cifCore"
        }
        return "cifCore"
    }

}

extension BuretteRendererFormat {
    init(_ format: StructureFormat) {
        self.init(
            molstarFormat: format.molstarFormat,
            isBinary: format.isBinary,
            isExternalXyzrenderOnly: format.isExternalXyzrenderOnly
        )
    }
}


// MARK: - Preview Preferences

struct PreviewPreferences {
    let showPanelControls: Bool
    let transparentBackground: Bool
    let viewerTheme: String
    let canvasBackground: String
    let overlayOpacity: Double
    let rendererMode: String
    let molstarStyle: String
    let xyzrenderPreset: String
    let xyzrenderCustomConfigPath: String
    let xyzrenderExtraArguments: String
    let themeLightAccent: String
    let themeLightBackground: String
    let themeLightForeground: String
    let themeLightUiFont: String
    let themeLightEditorFont: String
    let themeLightTranslucent: Double
    let themeLightContrast: Double
    let themeDarkAccent: String
    let themeDarkBackground: String
    let themeDarkForeground: String
    let themeDarkUiFont: String
    let themeDarkEditorFont: String
    let themeDarkTranslucent: Double
    let themeDarkContrast: Double
    let gridFileSupport: MoleculeGridFileSupport
    let defaultLayoutState: [String: String]

    var runtimeViewerTheme: String {
        ["dark", "light", "auto"].contains(viewerTheme) ? viewerTheme : "auto"
    }

    var runtimeCanvasBackground: String {
        ["auto", "black", "graphite", "white", "transparent"].contains(canvasBackground) ? canvasBackground : "auto"
    }

    var resolvedTransparentBackground: Bool {
        transparentBackground || runtimeCanvasBackground == "transparent"
    }

    var resolvedMolstarStyle: String {
        switch molstarStyle {
        case "default", "illustrative", "illustrative-surface", "polymer-ligand",
             "cartoon", "ball-and-stick", "spacefill", "line", "molecular-surface", "blob-surface":
            molstarStyle
        default:
            "illustrative"
        }
    }

    var themeTokens: [String: Any] {
        [
            "light": [
                "accent": themeLightAccent,
                "background": themeLightBackground,
                "foreground": themeLightForeground,
                "uiFont": themeLightUiFont,
                "editorFont": themeLightEditorFont,
                "translucent": themeLightTranslucent,
                "contrast": themeLightContrast
            ],
            "dark": [
                "accent": themeDarkAccent,
                "background": themeDarkBackground,
                "foreground": themeDarkForeground,
                "uiFont": themeDarkUiFont,
                "editorFont": themeDarkEditorFont,
                "translucent": themeDarkTranslucent,
                "contrast": themeDarkContrast
            ]
        ]
    }

    static func load() -> PreviewPreferences {
        let appID = preferenceAppID()
        let showPanelControls = (CFPreferencesCopyAppValue("showPreviewPanelControls" as CFString, appID) as? Bool) ?? true
        let transparentBackground = (CFPreferencesCopyAppValue("useTransparentPreviewBackground" as CFString, appID) as? Bool) ?? false
        let viewerTheme = (CFPreferencesCopyAppValue("viewerTheme" as CFString, appID) as? String) ?? "auto"
        let canvasBackground = (CFPreferencesCopyAppValue("viewerCanvasBackground" as CFString, appID) as? String) ?? "auto"
        let overlayOpacity = (CFPreferencesCopyAppValue("viewerOverlayOpacity" as CFString, appID) as? Double) ?? 0.90
        let rendererMode = (CFPreferencesCopyAppValue("structureRendererMode" as CFString, appID) as? String) ?? "auto"
        let molstarStyle = (CFPreferencesCopyAppValue("molstarStyle" as CFString, appID) as? String) ?? "illustrative"
        let xyzrenderPreset = (CFPreferencesCopyAppValue("xyzrenderPreset" as CFString, appID) as? String) ?? "default"
        let xyzrenderCustomConfigPath = (CFPreferencesCopyAppValue("xyzrenderCustomConfigPath" as CFString, appID) as? String) ?? ""
        let xyzrenderExtraArguments = (CFPreferencesCopyAppValue("xyzrenderExtraArguments" as CFString, appID) as? String) ?? ""
        let themeLightAccent = (CFPreferencesCopyAppValue("themeLightAccent" as CFString, appID) as? String) ?? "#AF52DE"
        let themeLightBackground = (CFPreferencesCopyAppValue("themeLightBackground" as CFString, appID) as? String) ?? "#FFFFFF"
        let themeLightForeground = (CFPreferencesCopyAppValue("themeLightForeground" as CFString, appID) as? String) ?? "#0D0D0D"
        let defaultSystemFont = "-apple-system-body, ui-sans-serif, -apple-system, system-ui, \"Segoe UI\", Helvetica, \"Apple Color Emoji\", Arial, sans-serif, \"Segoe UI Emoji\", \"Segoe UI Symbol\""
        let themeLightUiFont = (CFPreferencesCopyAppValue("themeLightUiFont" as CFString, appID) as? String) ?? defaultSystemFont
        let themeLightEditorFont = (CFPreferencesCopyAppValue("themeLightEditorFont" as CFString, appID) as? String) ?? defaultSystemFont
        let themeLightTranslucent = (CFPreferencesCopyAppValue("themeLightTranslucent" as CFString, appID) as? Double) ?? 10
        let themeLightContrast = (CFPreferencesCopyAppValue("themeLightContrast" as CFString, appID) as? Double) ?? 20
        let themeDarkAccent = (CFPreferencesCopyAppValue("themeDarkAccent" as CFString, appID) as? String) ?? "#AF52DE"
        let themeDarkBackground = (CFPreferencesCopyAppValue("themeDarkBackground" as CFString, appID) as? String) ?? "#111111"
        let themeDarkForeground = (CFPreferencesCopyAppValue("themeDarkForeground" as CFString, appID) as? String) ?? "#FCFCFC"
        let themeDarkUiFont = (CFPreferencesCopyAppValue("themeDarkUiFont" as CFString, appID) as? String) ?? defaultSystemFont
        let themeDarkEditorFont = (CFPreferencesCopyAppValue("themeDarkEditorFont" as CFString, appID) as? String) ?? defaultSystemFont
        let themeDarkTranslucent = (CFPreferencesCopyAppValue("themeDarkTranslucent" as CFString, appID) as? Double) ?? 20
        let themeDarkContrast = (CFPreferencesCopyAppValue("themeDarkContrast" as CFString, appID) as? Double) ?? 16
        let gridFileSupport = MoleculeGridFileSupport.loadFromAppPreferences(appID: appID)
        return PreviewPreferences(
            showPanelControls: showPanelControls,
            transparentBackground: transparentBackground,
            viewerTheme: viewerTheme,
            canvasBackground: canvasBackground,
            overlayOpacity: min(max(overlayOpacity, 0.72), 0.98),
            rendererMode: rendererMode,
            molstarStyle: molstarStyle,
            xyzrenderPreset: BuretteXyzrenderPreset.normalize(xyzrenderPreset),
            xyzrenderCustomConfigPath: xyzrenderCustomConfigPath,
            xyzrenderExtraArguments: xyzrenderExtraArguments,
            themeLightAccent: themeLightAccent,
            themeLightBackground: themeLightBackground,
            themeLightForeground: themeLightForeground,
            themeLightUiFont: themeLightUiFont,
            themeLightEditorFont: themeLightEditorFont,
            themeLightTranslucent: min(max(themeLightTranslucent, 0.0), 100.0),
            themeLightContrast: min(max(themeLightContrast, 0.0), 100.0),
            themeDarkAccent: themeDarkAccent,
            themeDarkBackground: themeDarkBackground,
            themeDarkForeground: themeDarkForeground,
            themeDarkUiFont: themeDarkUiFont,
            themeDarkEditorFont: themeDarkEditorFont,
            themeDarkTranslucent: min(max(themeDarkTranslucent, 0.0), 100.0),
            themeDarkContrast: min(max(themeDarkContrast, 0.0), 100.0),
            gridFileSupport: gridFileSupport,
            defaultLayoutState: [
                "left": "hidden",
                "right": "hidden",
                "top": "hidden",
                "bottom": "hidden"
            ]
        )
    }

    private static func preferenceAppID() -> CFString {
        for bundle in [Bundle(for: PreviewViewController.self), Bundle.main] {
            if let identifier = containingAppBundleIdentifier(startingAt: bundle.bundleURL) {
                return identifier as CFString
            }
        }
        return "com.local.BuretteV10" as CFString
    }

    private static func containingAppBundleIdentifier(startingAt bundleURL: URL) -> String? {
        var current = bundleURL.standardizedFileURL
        for _ in 0..<8 {
            if current.pathExtension == "app",
               let identifier = Bundle(url: current)?.bundleIdentifier,
               !identifier.isEmpty {
                return identifier
            }
            let parent = current.deletingLastPathComponent()
            if parent.path == current.path { break }
            current = parent
        }
        return nil
    }
}


// MARK: - Preview Errors

enum PreviewError: LocalizedError {
    case missingWebDirectory(String)
    case missingWebAsset(String)
    case molstarAssetsNotVendored(Int)
    case emptyStructureFile(String)
    case unsupportedStructureFile(String)
    case gridFileTypeDisabled(String)
    case fileTooLarge(String, Int64, Int64)
    case couldNotExtractBoundedMaestroPreview(String, Int)
    case notRenderableStandaloneStructure(String)
    case ubiquitousFileNotDownloaded(String)
    case webRenderFailed(String)
    case webRenderTimedOut
    case couldNotCreatePreviewConfig
    case couldNotCreateRuntimePreview(String)

    var errorDescription: String? {
        switch self {
        case .missingWebDirectory(let path):
            return "Could not locate bundled Web resources. Checked:\n\(path)"
        case .missingWebAsset(let name):
            return "Missing bundled Web asset: \(name)"
        case .molstarAssetsNotVendored(let size):
            return "Mol* assets were not vendored into the extension. molstar.js is only \(size) bytes. Run ./scripts/build.sh so Bun vendors build/viewer/molstar.js and molstar.css before Xcode signs the app."
        case .emptyStructureFile(let name):
            return "The structure file is empty or not downloaded locally: \(name)"
        case .unsupportedStructureFile(let name):
            return "Unsupported structure file type: \(name)"
        case .gridFileTypeDisabled(let ext):
            return ".\(ext) molecule grid previews are disabled in Burette Settings."
        case .fileTooLarge(let name, let size, let limit):
            return "\(name) is too large for Quick Look preview (\(size) bytes; limit \(limit) bytes). Open it in the Burette app viewer or use a smaller file."
        case .couldNotExtractBoundedMaestroPreview(let name, let limit):
            return "\(name) is too large for full Quick Look loading, and Burette could not extract a Maestro atom table from the first \(limit) bytes."
        case .notRenderableStandaloneStructure(let name):
            return "\(name) does not contain standalone molecular coordinates Burette can preview. Open the referenced structure file directly if this output report points to one."
        case .ubiquitousFileNotDownloaded(let name):
            return "\(name) is in iCloud and is not downloaded locally. Download it in Finder, then open Quick Look again."
        case .webRenderFailed(let message):
            return "Web rendering failed: \(message)"
        case .webRenderTimedOut:
            return "Mol* web rendering did not become ready within the preview timeout."
        case .couldNotCreatePreviewConfig:
            return "Could not create preview config."
        case .couldNotCreateRuntimePreview(let reason):
            return "Could not create runtime preview files: \(reason)"
        }
    }
}

