import Foundation

struct BurettePreviewPrimary: Decodable, Equatable {
    let role: String
    let format: String
    let binary: Bool
}

struct BurettePreviewConverter: Decodable, Equatable {
    let id: String
    let required: Bool
}

struct BurettePreviewStagedEntry: Decodable, Equatable {
    let role: String
    let format: String
    let representation: String
    let requiredForReady: Bool
}

struct BurettePreviewFallback: Decodable, Equatable {
    let renderer: String
    let converter: String?
}

struct BurettePreviewCapabilities: Decodable, Equatable {
    let canOpenInVesta: Bool
    let canSwitchRenderer: Bool
    let hasTrajectoryControls: Bool
    let hasGridSearch: Bool
    let hasStagedEntries: Bool
}

struct BurettePreviewPlan: Decodable, Equatable {
    let sourceExtension: String
    let strategy: String
    let renderer: String
    let primary: BurettePreviewPrimary?
    let converter: BurettePreviewConverter?
    let staged: [BurettePreviewStagedEntry]
    let fallbacks: [BurettePreviewFallback]
    let capabilities: BurettePreviewCapabilities
}

private struct BundledFormatRegistryDocument: Decodable {
    let formats: [BundledFormatRegistryFormat]
}

private struct BundledFormatRegistryFormat: Decodable {
    let extensions: [String]
    let viewer: BundledFormatRegistryViewer?
    let preview: BundledFormatRegistryPreview?
    let quickLook: BundledFormatRegistryQuickLook?
    let canOpenInVesta: Bool?
}

private struct BundledFormatRegistryViewer: Decodable {
    let molstarFormat: String
    let binary: Bool
    let externalOnly: Bool?
}

private struct BundledFormatRegistryQuickLook: Decodable {
    let sizeLimitMiB: Int64?
    let extensionSizeLimitMiB: [String: Int64]?
}

private struct BundledFormatRegistryCapabilities: Decodable {
    let canSwitchRenderer: Bool?
    let hasTrajectoryControls: Bool?
    let hasGridSearch: Bool?
    let hasStagedEntries: Bool?
}

private struct BundledFormatRegistryTrajectoryFormats: Decodable {
    let coordinatesBinary: [String]?
    let coordinatesText: [String]?
    let topologyText: [String]?
}

private struct BundledFormatRegistryPreview: Decodable {
    let strategy: String
    let renderer: String
    let primary: BurettePreviewPrimary?
    let converter: BurettePreviewConverter?
    let staged: [BurettePreviewStagedEntry]?
    let fallbacks: [BurettePreviewFallback]?
    let capabilities: BundledFormatRegistryCapabilities?
    let formats: BundledFormatRegistryTrajectoryFormats?
}

private struct BundledTrajectoryFormat {
    let info: BuretteRendererFormat
    let role: String
    let hasTrajectoryControls: Bool
}

enum BundledFormatRegistry {
    private static let registryName = "preview-formats"
    private static let mib: Int64 = 1024 * 1024
    private static let defaultQuickLookSizeLimitMiB: Int64 = 20
    private static let externalXyzrenderMolstarFormats: Set<String> = [
        "sdf", "pdb", "pdbqt", "mmcif", "cifCore",
    ]
    private static let directFallbackExtensions: Set<String> = [
        "pdb", "ent", "pdbqt", "pqr", "cif", "mmcif", "mcif", "sdf", "sd", "xyz",
    ]

    static func supportedExtension(_ fileExtension: String) -> Bool? {
        guard registry != nil else { return nil }
        let normalized = normalizeExtension(fileExtension)
        return formatsByExtension[normalized] != nil
    }

    static func canOpenInVesta(fileExtension: String) -> Bool? {
        guard registry != nil else { return nil }
        return registryFormat(for: normalizeExtension(fileExtension))?.canOpenInVesta ?? false
    }

    static func quickLookSizeLimit(fileExtension: String) -> Int64? {
        guard registry != nil else { return nil }
        let normalized = normalizeExtension(fileExtension)
        let limitMiB = registryFormat(for: normalized)?.quickLook.flatMap {
            $0.extensionSizeLimitMiB?[normalized] ?? $0.sizeLimitMiB
        } ?? defaultQuickLookSizeLimitMiB
        return limitMiB * mib
    }

    static func format(fileExtension: String) -> BuretteRendererFormat? {
        let normalized = normalizeExtension(fileExtension)
        if let trajectory = trajectoryFormat(for: normalized) {
            return trajectory.info
        }
        guard let viewer = registryFormat(for: normalized)?.viewer else { return nil }
        return BuretteRendererFormat(
            molstarFormat: viewer.molstarFormat,
            isBinary: viewer.binary,
            isExternalXyzrenderOnly: viewer.externalOnly ?? false
        )
    }

    static func resolveRenderer(
        fileExtension: String,
        requestedMode: String
    ) -> BuretteRendererPolicy? {
        guard let formatInfo = format(fileExtension: fileExtension) else { return nil }
        let normalizedRequest = normalizePlanRendererMode(requestedMode)
        return BuretteRendererPolicy(
            requestedMode: normalizedRequest,
            renderer: resolveRendererName(format: formatInfo, requested: normalizedRequest),
            molstarAvailable: !formatInfo.isExternalXyzrenderOnly
        )
    }

    static func previewPlan(
        fileExtension: String,
        requestedMode: String
    ) -> BurettePreviewPlan? {
        guard registry != nil else { return nil }
        let normalized = normalizeExtension(fileExtension)
        let requested = normalizePlanRendererMode(requestedMode)

        if ["csv", "tsv", "smi", "smiles"].contains(normalized)
            || (requested == "grid2d" && ["sdf", "sd"].contains(normalized)) {
            return gridPreviewPlan(extension: normalized)
        }

        if let entry = registryFormat(for: normalized), let preview = entry.preview {
            return previewPlan(from: preview, entry: entry, extension: normalized, requested: requested)
        }

        guard let formatInfo = format(fileExtension: normalized) else { return nil }
        let canOpenInVesta = registryFormat(for: normalized)?.canOpenInVesta ?? false
        if formatInfo.isExternalXyzrenderOnly {
            return BurettePreviewPlan(
                sourceExtension: normalized,
                strategy: "external",
                renderer: resolveRendererName(format: formatInfo, requested: requested),
                primary: BurettePreviewPrimary(
                    role: "external-artifact",
                    format: formatInfo.molstarFormat,
                    binary: formatInfo.isBinary
                ),
                converter: nil,
                staged: [],
                fallbacks: [BurettePreviewFallback(renderer: BuretteRendererMode.molstar, converter: "text-coordinates-to-pdb")],
                capabilities: BurettePreviewCapabilities(
                    canOpenInVesta: canOpenInVesta,
                    canSwitchRenderer: true,
                    hasTrajectoryControls: false,
                    hasGridSearch: false,
                    hasStagedEntries: false
                )
            )
        }

        let canSwitch = canUseExternalXyzrender(formatInfo)
            || (formatInfo.molstarFormat == "xyz" && !formatInfo.isBinary)
            || ["sdf", "sd"].contains(normalized)
        let fallbacks: [BurettePreviewFallback] = directFallbackExtensions.contains(normalized)
            ? [BurettePreviewFallback(renderer: BuretteRendererMode.xyzrenderExternal, converter: nil)]
            : []
        return BurettePreviewPlan(
            sourceExtension: normalized,
            strategy: "direct",
            renderer: resolveRendererName(format: formatInfo, requested: requested),
            primary: BurettePreviewPrimary(
                role: "structure",
                format: formatInfo.molstarFormat,
                binary: formatInfo.isBinary
            ),
            converter: nil,
            staged: [],
            fallbacks: fallbacks,
            capabilities: BurettePreviewCapabilities(
                canOpenInVesta: canOpenInVesta,
                canSwitchRenderer: canSwitch,
                hasTrajectoryControls: false,
                hasGridSearch: ["sdf", "sd"].contains(normalized),
                hasStagedEntries: false
            )
        )
    }

    private static func previewPlan(
        from preview: BundledFormatRegistryPreview,
        entry: BundledFormatRegistryFormat,
        extension ext: String,
        requested: String
    ) -> BurettePreviewPlan? {
        let canOpenInVesta = entry.canOpenInVesta ?? false
        let staged = preview.staged ?? []
        let fallbacks = preview.fallbacks ?? []
        let caps = preview.capabilities
        func makeCapabilities(hasTrajectoryControls: Bool? = nil) -> BurettePreviewCapabilities {
            BurettePreviewCapabilities(
                canOpenInVesta: canOpenInVesta,
                canSwitchRenderer: caps?.canSwitchRenderer ?? false,
                hasTrajectoryControls: hasTrajectoryControls ?? (caps?.hasTrajectoryControls ?? false),
                hasGridSearch: caps?.hasGridSearch ?? false,
                hasStagedEntries: caps?.hasStagedEntries ?? false
            )
        }

        switch preview.strategy {
        case "grid":
            return gridPreviewPlan(extension: ext)
        case "trajectory":
            guard let trajectory = trajectoryFormat(for: ext) else { return nil }
            return BurettePreviewPlan(
                sourceExtension: ext,
                strategy: "trajectory",
                renderer: preview.renderer,
                primary: preview.primary ?? BurettePreviewPrimary(
                    role: trajectory.role,
                    format: trajectory.info.molstarFormat,
                    binary: trajectory.info.isBinary
                ),
                converter: preview.converter,
                staged: staged,
                fallbacks: fallbacks,
                capabilities: makeCapabilities(
                    hasTrajectoryControls: trajectory.hasTrajectoryControls && (caps?.hasTrajectoryControls ?? false)
                )
            )
        case "external":
            guard let formatInfo = format(fileExtension: ext) else { return nil }
            let renderer = (requested == BuretteRendererMode.xyzrenderExternal
                && fallbacks.contains { $0.renderer == BuretteRendererMode.xyzrenderExternal })
                ? BuretteRendererMode.xyzrenderExternal
                : preview.renderer
            return BurettePreviewPlan(
                sourceExtension: ext,
                strategy: "external",
                renderer: renderer,
                primary: preview.primary ?? BurettePreviewPrimary(
                    role: "external-artifact",
                    format: formatInfo.molstarFormat,
                    binary: formatInfo.isBinary
                ),
                converter: preview.converter,
                staged: staged,
                fallbacks: fallbacks,
                capabilities: makeCapabilities()
            )
        case "convert":
            let renderer = (requested == BuretteRendererMode.xyzrenderExternal
                && fallbacks.contains { $0.renderer == BuretteRendererMode.xyzrenderExternal })
                ? BuretteRendererMode.xyzrenderExternal
                : preview.renderer
            return BurettePreviewPlan(
                sourceExtension: ext,
                strategy: "convert",
                renderer: renderer,
                primary: preview.primary,
                converter: preview.converter,
                staged: staged,
                fallbacks: fallbacks,
                capabilities: makeCapabilities()
            )
        case "custom", "text":
            return BurettePreviewPlan(
                sourceExtension: ext,
                strategy: preview.strategy,
                renderer: preview.renderer,
                primary: preview.primary,
                converter: preview.converter,
                staged: staged,
                fallbacks: fallbacks,
                capabilities: makeCapabilities()
            )
        case "direct":
            guard let formatInfo = format(fileExtension: ext) else { return nil }
            return BurettePreviewPlan(
                sourceExtension: ext,
                strategy: "direct",
                renderer: resolveRendererName(format: formatInfo, requested: requested),
                primary: preview.primary ?? BurettePreviewPrimary(
                    role: "structure",
                    format: formatInfo.molstarFormat,
                    binary: formatInfo.isBinary
                ),
                converter: preview.converter,
                staged: staged,
                fallbacks: fallbacks,
                capabilities: makeCapabilities()
            )
        default:
            return nil
        }
    }

    private static func gridPreviewPlan(extension ext: String) -> BurettePreviewPlan {
        let formatName: String
        switch ext {
        case "smi", "smiles": formatName = "smiles"
        case "sdf", "sd": formatName = "sdf"
        default: formatName = ext
        }
        let isSdf = ["sdf", "sd"].contains(ext)
        return BurettePreviewPlan(
            sourceExtension: ext,
            strategy: "grid",
            renderer: "grid2d",
            primary: BurettePreviewPrimary(role: "grid-records", format: formatName, binary: false),
            converter: nil,
            staged: [],
            fallbacks: isSdf ? [BurettePreviewFallback(renderer: BuretteRendererMode.molstar, converter: nil)] : [],
            capabilities: BurettePreviewCapabilities(
                canOpenInVesta: false,
                canSwitchRenderer: isSdf,
                hasTrajectoryControls: false,
                hasGridSearch: true,
                hasStagedEntries: false
            )
        )
    }

    private static func trajectoryFormat(for normalizedExtension: String) -> BundledTrajectoryFormat? {
        guard let entry = registryFormat(for: normalizedExtension),
              let preview = entry.preview,
              preview.strategy == "trajectory",
              let formats = preview.formats else {
            return nil
        }
        if formats.coordinatesBinary?.contains(normalizedExtension) == true {
            return BundledTrajectoryFormat(
                info: BuretteRendererFormat(molstarFormat: normalizedExtension, isBinary: true, isExternalXyzrenderOnly: false),
                role: "trajectory-coordinates",
                hasTrajectoryControls: true
            )
        }
        if formats.coordinatesText?.contains(normalizedExtension) == true {
            return BundledTrajectoryFormat(
                info: BuretteRendererFormat(molstarFormat: normalizedExtension, isBinary: false, isExternalXyzrenderOnly: false),
                role: "trajectory-coordinates",
                hasTrajectoryControls: true
            )
        }
        if formats.topologyText?.contains(normalizedExtension) == true {
            return BundledTrajectoryFormat(
                info: BuretteRendererFormat(molstarFormat: normalizedExtension, isBinary: false, isExternalXyzrenderOnly: false),
                role: "trajectory-topology",
                hasTrajectoryControls: false
            )
        }
        return nil
    }

    private static func canUseExternalXyzrender(_ format: BuretteRendererFormat) -> Bool {
        !format.isBinary && externalXyzrenderMolstarFormats.contains(format.molstarFormat)
    }

    private static func resolveRendererName(format: BuretteRendererFormat, requested: String) -> String {
        if format.isExternalXyzrenderOnly {
            return requested == BuretteRendererMode.molstar && format.molstarFormat != "cjson"
                ? BuretteRendererMode.molstar
                : BuretteRendererMode.xyzrenderExternal
        }
        let canUseXyzrender = (format.molstarFormat == "xyz" && !format.isBinary) || canUseExternalXyzrender(format)
        switch requested {
        case BuretteRendererMode.molstar:
            return BuretteRendererMode.molstar
        case BuretteRendererMode.xyzrenderExternal:
            return canUseXyzrender ? BuretteRendererMode.xyzrenderExternal : BuretteRendererMode.molstar
        default:
            return BuretteRendererMode.molstar
        }
    }

    private static func normalizePlanRendererMode(_ raw: String) -> String {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "grid2d", "grid", "grid-2d":
            return "grid2d"
        case "molstar", "mol*", "interactive":
            return BuretteRendererMode.molstar
        case "xyzrender-external", "external-xyzrender", "xyzrender":
            return BuretteRendererMode.xyzrenderExternal
        default:
            return BuretteRendererMode.auto
        }
    }

    private static func registryFormat(for normalizedExtension: String) -> BundledFormatRegistryFormat? {
        formatsByExtension[normalizedExtension]
    }

    private static let formatsByExtension: [String: BundledFormatRegistryFormat] = {
        guard let registry else { return [:] }
        var map: [String: BundledFormatRegistryFormat] = [:]
        for entry in registry.formats {
            for ext in entry.extensions {
                let normalized = normalizeExtension(ext)
                if map[normalized] == nil {
                    map[normalized] = entry
                }
            }
        }
        return map
    }()

    private static let registry: BundledFormatRegistryDocument? = {
        guard let url = registryURL() else {
            NSLog("[Burette] BundledFormatRegistry: preview-formats.json not found in bundle")
            return nil
        }
        do {
            let data = try Data(contentsOf: url)
            return try JSONDecoder().decode(BundledFormatRegistryDocument.self, from: data)
        } catch {
            NSLog("[Burette] BundledFormatRegistry decode failed: %@", String(describing: error))
            return nil
        }
    }()

    private static func registryURL() -> URL? {
        Bundle(for: PreviewViewController.self).url(forResource: registryName, withExtension: "json")
            ?? Bundle.main.url(forResource: registryName, withExtension: "json")
    }

    private static func normalizeExtension(_ value: String) -> String {
        switch value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "mae.gz":
            return "maegz"
        case let normalized:
            return normalized
        }
    }
}

enum BuretteCoreBridge {
    static func supportedExtension(_ fileExtension: String) -> Bool? {
        BundledFormatRegistry.supportedExtension(fileExtension)
    }

    static func quickLookSizeLimit(fileExtension: String) -> Int64? {
        BundledFormatRegistry.quickLookSizeLimit(fileExtension: fileExtension)
    }

    static func format(fileExtension: String) -> BuretteRendererFormat? {
        BundledFormatRegistry.format(fileExtension: fileExtension)
    }

    static func resolveRenderer(
        fileExtension: String,
        requestedMode: String
    ) -> BuretteRendererPolicy? {
        BundledFormatRegistry.resolveRenderer(fileExtension: fileExtension, requestedMode: requestedMode)
    }

    static func previewPlan(fileExtension: String, requestedMode: String) -> BurettePreviewPlan? {
        BundledFormatRegistry.previewPlan(fileExtension: fileExtension, requestedMode: requestedMode)
    }
}

enum BuretteRendererMode {
    static let auto = "auto"
    static let molstar = "molstar"
    static let xyzrenderExternal = "xyzrender-external"

    static func normalize(_ value: String) -> String {
        switch value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "molstar", "mol*", "interactive":
            return molstar
        case "xyzrender-external", "external-xyzrender", "xyzrender":
            return xyzrenderExternal
        default:
            return auto
        }
    }
}

struct BuretteRendererFormat: Equatable {
    let molstarFormat: String
    let isBinary: Bool
    let isExternalXyzrenderOnly: Bool
}

struct BuretteRendererPolicy: Equatable {
    let requestedMode: String
    let renderer: String
    let molstarAvailable: Bool

    static func resolve(
        format: BuretteRendererFormat,
        requestedMode rawRequestedMode: String,
        fileExtension: String? = nil,
        previewPlan providedPreviewPlan: BurettePreviewPlan? = nil
    ) -> BuretteRendererPolicy {
        let requestedMode = BuretteRendererMode.normalize(rawRequestedMode)
        let previewPlan = providedPreviewPlan ?? fileExtension.flatMap {
            BuretteCoreBridge.previewPlan(
                fileExtension: $0,
                requestedMode: requestedMode
            )
        }
        if let previewPlan,
           let planPolicy = policyFromPreviewPlan(previewPlan, requestedMode: requestedMode) {
            return planPolicy
        }
        if let fileExtension,
           let bridgePolicy = BuretteCoreBridge.resolveRenderer(
            fileExtension: fileExtension,
            requestedMode: rawRequestedMode
           ) {
            return bridgePolicy
        }
        let renderer: String

        if format.isExternalXyzrenderOnly {
            renderer = requestedMode == BuretteRendererMode.molstar && format.molstarFormat != "cjson"
                ? BuretteRendererMode.molstar
                : BuretteRendererMode.xyzrenderExternal
        } else {
            let isXYZ = format.molstarFormat == "xyz" && !format.isBinary
            let canUseXyzrender = isXYZ || (!format.isBinary && ["sdf", "pdb", "pdbqt", "mmcif", "cifCore"].contains(format.molstarFormat))
            switch requestedMode {
            case BuretteRendererMode.molstar:
                renderer = BuretteRendererMode.molstar
            case BuretteRendererMode.xyzrenderExternal:
                renderer = canUseXyzrender ? BuretteRendererMode.xyzrenderExternal : BuretteRendererMode.molstar
            default:
                renderer = BuretteRendererMode.molstar
            }
        }

        return BuretteRendererPolicy(
            requestedMode: requestedMode,
            renderer: renderer,
            molstarAvailable: !format.isExternalXyzrenderOnly
        )
    }

    static func fallbackRenderer(for format: BuretteRendererFormat) -> String {
        BuretteRendererMode.molstar
    }

    private static func policyFromPreviewPlan(
        _ previewPlan: BurettePreviewPlan,
        requestedMode: String
    ) -> BuretteRendererPolicy? {
        switch previewPlan.strategy {
        case "custom", "grid":
            return nil
        case "external":
            return BuretteRendererPolicy(
                requestedMode: requestedMode,
                renderer: BuretteRendererMode.normalize(previewPlan.renderer),
                molstarAvailable: false
            )
        default:
            return BuretteRendererPolicy(
                requestedMode: requestedMode,
                renderer: BuretteRendererMode.normalize(previewPlan.renderer),
                molstarAvailable: true
            )
        }
    }
}

enum BuretteXyzrenderPreset {
    static let builtInOptions: [(String, String)] = [
        ("default", "Default"),
        ("flat", "Flat"),
        ("paton", "Paton"),
        ("pmol", "PMol"),
        ("skeletal", "Skeletal"),
        ("bubble", "Bubble"),
        ("tube", "Tube"),
        ("btube", "BTube"),
        ("mtube", "MTube"),
        ("wire", "Wire"),
        ("graph", "Graph"),
        ("vdw", "vdW")
    ]

    static let pickerOptions: [(String, String)] = builtInOptions + [("custom", "Custom JSON")]

    static func normalize(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let allowed = Set(pickerOptions.map { $0.0 })
        return allowed.contains(trimmed) ? trimmed : "default"
    }
}
