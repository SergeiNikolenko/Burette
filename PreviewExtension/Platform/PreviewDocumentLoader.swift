import Foundation

// MARK: - Document Loading & Preview Pipeline

extension PreviewViewController {
    private static let maestroPreviewReadLimit = 64 * 1024 * 1024
    // Enough of a collection to fill several screens of the grid without reading a
    // multi-gigabyte file into memory for a preview.
    private static let collectionPreviewReadLimit = 8 * 1024 * 1024

    struct BuildResult {
        let html: String
        let indexURL: URL
        let readAccessURL: URL
        let diagnostics: [String]
        let renderTimeoutSeconds: TimeInterval
    }

    private struct StructurePreviewPayload {
        let format: StructureFormat
        let rendererPolicy: BuretteRendererPolicy
        let requestedRendererMode: String
        let renderer: String
        let structureData: Data
        let auxiliaryFiles: [RuntimeAuxiliaryFile]
        let stagedEntries: [[String: Any]]
        let externalArtifact: PreviewExternalXyzrenderArtifact?
        let externalArtifactSourceURL: URL?
        let externalStatus: [String: Any]?
        let temporaryExternalDirectory: URL?
        let xyzrenderPreset: String
        let xyzrenderControls: [String: Any]?
        let trajectoryFrameCount: Int?
        let molstarAvailable: Bool
        let dockingConfig: [String: Any]?
        let dockingPayloadsJSON: String?
    }

    private struct StructurePreviewBuildState {
        var format: StructureFormat
        var renderer: String
        var structureData: Data
        var auxiliaryFiles: [RuntimeAuxiliaryFile]
        var stagedEntries: [[String: Any]]
        var externalArtifact: PreviewExternalXyzrenderArtifact?
        var externalArtifactSourceURL: URL?
        var externalStatus: [String: Any]?
        var temporaryExternalDirectory: URL?
        var xyzrenderControls: [String: Any]?

        mutating func applyConvertedStructure(_ convertedStructure: PreviewStructureTextConverter.ConvertedStructure) {
            format = convertedStructure.format
            structureData = convertedStructure.data
            auxiliaryFiles = convertedStructure.auxiliaryFiles
            stagedEntries = convertedStructure.stagedEntries
        }
    }


    struct PreviewSourceFingerprint: Equatable {
        let fileID: Int64?
        let size: Int64
        let modifiedAt: TimeInterval
    }

    struct DefaultCubeXyzrenderInput {
        let data: Data
        let sourceFilename: String
        let controls: [String: Any]
        let surfaceMode: String?
    }

    private enum StructurePreviewStrategy: String {
        case direct
        case external
        case trajectory
        case convert
        case legacy

        init(previewPlan: BurettePreviewPlan?) {
            switch previewPlan?.strategy {
            case "direct":
                self = .direct
            case "external":
                self = .external
            case "trajectory":
                self = .trajectory
            case "convert":
                self = .convert
            default:
                self = .legacy
            }
        }

        func requiresPreparedConversion(previewPlan: BurettePreviewPlan?) -> Bool {
            (self == .convert || self == .external) && previewPlan?.converter?.required == true
        }

        func supportsFallbackRenderer(_ renderer: String, previewPlan: BurettePreviewPlan?) -> Bool {
            previewPlan?.fallbacks.contains { fallback in
                BuretteRendererMode.normalize(fallback.renderer) == renderer
            } ?? false
        }

        func requiresExtractedStandaloneCoordinates(fileExtension: String) -> Bool {
            guard self == .external || self == .legacy else { return false }
            return fileExtension.lowercased() == "out"
        }
    }

    private static func prepareConvertStructurePreviewIfNeeded(
        state: inout StructurePreviewBuildState,
        strategy: StructurePreviewStrategy,
        previewPlan: BurettePreviewPlan?,
        preparedConversion: PreviewStructureTextConverter.ConvertedStructure?,
        pathExtension: String,
        diagnostics: inout [String]
    ) {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }
        guard strategy == .convert || strategy.requiresPreparedConversion(previewPlan: previewPlan) else { return }
        if state.renderer == BuretteRendererMode.molstar,
           let convertedStructure = preparedConversion {
            state.applyConvertedStructure(convertedStructure)
            diag("previewPlan.convert.primary=\(pathExtension)-pdb staged=\(convertedStructure.stagedEntries.count)")
        }
        if state.renderer == BuretteRendererMode.molstar,
           strategy.requiresPreparedConversion(previewPlan: previewPlan),
           preparedConversion == nil,
           strategy.supportsFallbackRenderer(BuretteRendererMode.xyzrenderExternal, previewPlan: previewPlan) {
            state.renderer = BuretteRendererMode.xyzrenderExternal
            diag("previewPlan.convert.fallback=xyzrender-external missing-conversion")
        }
    }

    private static func preferBuiltInParserForDefaultExternalPreviewIfAvailable(
        state: inout StructurePreviewBuildState,
        rendererOverride: String?,
        preparedConversion: PreviewStructureTextConverter.ConvertedStructure?,
        diagnostics: inout [String]
    ) {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }
        guard state.renderer == BuretteRendererMode.xyzrenderExternal,
              rendererOverride == nil,
              state.format.isExternalXyzrenderOnly,
              let convertedStructure = preparedConversion else {
            return
        }
        state.renderer = BuretteRendererMode.molstar
        state.applyConvertedStructure(convertedStructure)
        diag("xyzrender.default=built-in-text-parser")
    }


    static func buildInlinePreviewHTML(
        for url: URL,
        requestID: String,
        rendererOverride: String? = nil,
        xyzrenderPresetOverride: String? = nil,
        xyzrenderOrientationRefText: String? = nil,
        xyzrenderControlsOverride: [String: Any]? = nil
    ) throws -> BuildResult {
        var diagnostics: [String] = []
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        let pathExtension = structurePathExtension(for: url)
        let isSupportedStructure = (BuretteCoreBridge.supportedExtension(pathExtension) ?? false)
            || pathExtension == "json"
        guard isSupportedStructure else {
            throw PreviewError.unsupportedStructureFile(url.lastPathComponent)
        }

        let accessGranted = url.startAccessingSecurityScopedResource()
        diag("securityScopedAccess=\(accessGranted)")
        defer { if accessGranted { url.stopAccessingSecurityScopedResource() } }

        let fileManager = FileManager.default
        try ensureUbiquitousFileIsAvailable(url, fileManager: fileManager)

        let webDirectory = try locateBundledWebDirectory(fileManager: fileManager, diagnostics: &diagnostics)
        diag("webDirectory=\(webDirectory.path)")
        let assetValidationStarted = Date()
        try validateVendoredWebAssets(in: webDirectory, fileManager: fileManager, diagnostics: &diagnostics)
        diag("elapsed.assetValidationMs=\(elapsedMs(since: assetValidationStarted))")

        let structureSize = try fileSize(for: url, fileManager: fileManager)
        let sizeLimit = quickLookSizeLimit(for: url)
        let usesBoundedMaestroPreview = structureSize > sizeLimit && isMaestroPreviewExtension(pathExtension)
        // A molecule collection does not have to be readable in full to be worth
        // previewing: the first records already say what the file holds. Reading a
        // bounded prefix is far better than refusing outright, which is what a
        // 1 GB SDF against the 25 MiB limit used to get.
        let usesBoundedCollectionPreview = structureSize > sizeLimit
            && !usesBoundedMaestroPreview
            && isBoundedCollectionPreviewExtension(pathExtension)
        guard structureSize <= sizeLimit || usesBoundedMaestroPreview || usesBoundedCollectionPreview else {
            throw PreviewError.fileTooLarge(url.lastPathComponent, structureSize, sizeLimit)
        }
        let fileReadStarted = Date()
        var structureData: Data
        if usesBoundedMaestroPreview {
            structureData = try readFilePrefix(url, maxBytes: maestroPreviewReadLimit)
        } else if usesBoundedCollectionPreview {
            structureData = Self.truncatedToWholeRecords(
                try readFilePrefix(url, maxBytes: collectionPreviewReadLimit),
                fileExtension: pathExtension
            )
        } else {
            structureData = try Data(contentsOf: url)
        }
        diag("elapsed.fileReadMs=\(elapsedMs(since: fileReadStarted))")
        if usesBoundedCollectionPreview && structureData.isEmpty {
            // No complete record was present in the bounded prefix. Parsing or
            // text-fallback of that prefix would present a corrupt partial
            // molecule as a preview, so show the explicit large-file card.
            throw PreviewError.fileTooLarge(url.lastPathComponent, structureSize, sizeLimit)
        }
        guard !structureData.isEmpty else { throw PreviewError.emptyStructureFile(url.lastPathComponent) }
        diag("structureData.bytes=\(structureData.count)")
        if usesBoundedMaestroPreview {
            diag("structureData.boundedMaestroPreview=true originalBytes=\(structureSize) prefixBytes=\(structureData.count)")
        }
        if usesBoundedCollectionPreview {
            diag("structureData.boundedCollectionPreview=true originalBytes=\(structureSize) prefixBytes=\(structureData.count)")
        }

        let preferences = PreviewPreferences.load()
        let previewPlan = BuretteCoreBridge.previewPlan(
            fileExtension: pathExtension,
            requestedMode: BuretteRendererMode.normalize(rendererOverride ?? preferences.rendererMode)
        )
        if let previewPlan {
            diag("previewPlan.strategy=\(previewPlan.strategy) renderer=\(previewPlan.renderer) converter=\(previewPlan.converter?.id ?? "none") staged=\(previewPlan.staged.count) fallbacks=\(previewPlan.fallbacks.count)")
        } else {
            diag("previewPlan.unavailable=true")
        }

        if shouldUseSpectrumPreview(fileExtension: pathExtension, previewPlan: previewPlan, data: structureData, url: url) {
            if usesBoundedCollectionPreview {
                throw PreviewError.fileTooLarge(url.lastPathComponent, structureSize, sizeLimit)
            }
            return try buildSpectrumPreviewResult(
                for: url,
                requestID: requestID,
                fileExtension: pathExtension,
                spectrumData: structureData,
                webDirectory: webDirectory,
                fileManager: fileManager,
                diagnostics: &diagnostics
            )
        }

        if shouldUseTextArtifactPreview(url: url, fileExtension: pathExtension, previewPlan: previewPlan) {
            return try buildTextArtifactPreviewResult(
                for: url,
                requestID: requestID,
                fileExtension: pathExtension,
                artifactData: structureData,
                webDirectory: webDirectory,
                fileManager: fileManager,
                diagnostics: &diagnostics
            )
        }

        if shouldUseFepGraphMLPreview(fileExtension: pathExtension, previewPlan: previewPlan) {
            return try buildFepGraphMLPreviewResult(
                for: url,
                requestID: requestID,
                structureData: structureData,
                webDirectory: webDirectory,
                fileManager: fileManager,
                diagnostics: &diagnostics
            )
        }

        let gridFileSupport = preferences.gridFileSupport
        let shouldBuildGridPreview = rendererOverride == nil || rendererOverride == BuretteRendererMode.auto
        if shouldBuildGridPreview, let gridPreviewResult = try buildMoleculeGridPreviewResult(
            for: url,
            requestID: requestID,
            structureData: structureData,
            webDirectory: webDirectory,
            preferences: preferences,
            gridFileSupport: gridFileSupport,
            boundedSample: usesBoundedCollectionPreview,
            fileManager: fileManager,
            diagnostics: &diagnostics
        ) {
            return gridPreviewResult
        }
        if requiresGridPreview(fileExtension: pathExtension, previewPlan: previewPlan) {
            if !MoleculeGridFileSupport.canPreview(fileExtension: pathExtension) {
                throw PreviewError.unsupportedStructureFile(url.lastPathComponent)
            }
            if !gridFileSupport.supports(fileExtension: pathExtension) {
                throw PreviewError.gridFileTypeDisabled(pathExtension)
            }
            throw PreviewError.unsupportedStructureFile(url.lastPathComponent)
        }
        if usesBoundedCollectionPreview {
            throw PreviewError.fileTooLarge(url.lastPathComponent, structureSize, sizeLimit)
        }

        let structurePreview = try buildStructurePreviewPayload(
            for: url,
            pathExtension: pathExtension,
            structureData: structureData,
            rendererOverride: rendererOverride,
            xyzrenderPresetOverride: xyzrenderPresetOverride,
            xyzrenderOrientationRefText: xyzrenderOrientationRefText,
            xyzrenderControlsOverride: xyzrenderControlsOverride,
            preferences: preferences,
            previewPlan: previewPlan,
            usesBoundedMaestroPreview: usesBoundedMaestroPreview,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        defer {
            if let temporaryExternalDirectory = structurePreview.temporaryExternalDirectory {
                try? fileManager.removeItem(at: temporaryExternalDirectory)
            }
        }
        diag("detected.format=\(structurePreview.format.molstarFormat) binary=\(structurePreview.format.isBinary) renderer=\(structurePreview.renderer)")
        if let trajectoryFrameCount = structurePreview.trajectoryFrameCount {
            diag("trajectory.frames=\(trajectoryFrameCount) controls=\(structurePreview.renderer == BuretteRendererMode.molstar && trajectoryFrameCount > 1)")
        }

        let usesMesoscaleViewer = isMesoscalePreview(
            fileName: url.lastPathComponent,
            fileExtension: pathExtension,
            data: structurePreview.structureData
        )
        let configJSON = try previewConfigJSON(
            format: structurePreview.format,
            label: url.lastPathComponent,
            requestID: requestID,
            requestedRendererMode: structurePreview.requestedRendererMode,
            byteCount: Int(min(structureSize, Int64(Int.max))),
            previewByteCount: structurePreview.structureData.count,
            renderer: structurePreview.renderer,
            externalArtifact: structurePreview.externalArtifact,
            externalStatus: structurePreview.externalStatus,
            xyzrenderPreset: structurePreview.xyzrenderPreset,
            xyzrenderControls: structurePreview.xyzrenderControls,
            stagedEntries: structurePreview.stagedEntries,
            trajectoryFrameCount: structurePreview.trajectoryFrameCount,
            originalFileExtension: pathExtension,
            rendererPolicy: structurePreview.rendererPolicy,
            previewPlan: previewPlan,
            molstarAvailable: structurePreview.molstarAvailable,
            dockingConfig: structurePreview.dockingConfig,
            usesMesoscaleViewer: usesMesoscaleViewer,
            preferences: preferences
        )
        diag("structure.payload.bytes=\(structurePreview.structureData.count)")
        let renderTimeoutInputBytes = max(
            structurePreview.structureData.count,
            Int(min(structureSize, Int64(Int.max))),
            structurePreview.auxiliaryFiles.reduce(0) { $0 + $1.data.count },
            structurePreview.dockingPayloadsJSON?.utf8.count ?? 0
        )
        let renderTimeoutSeconds = self.renderTimeoutSeconds(
            byteCount: renderTimeoutInputBytes,
            renderer: structurePreview.renderer
        )
        diag("render.timeout.input.bytes=\(renderTimeoutInputBytes)")
        diag("render.timeout.seconds=\(Int(renderTimeoutSeconds))")

        let html = inlineHTML(
            title: url.lastPathComponent,
            preferences: preferences,
            renderer: structurePreview.renderer,
            usesMesoscaleViewer: usesMesoscaleViewer,
            hasDockingPayloads: structurePreview.dockingPayloadsJSON != nil
        )
        diag("inlineHTML.bytes=\(html.utf8.count)")
        let runtimeWriteStarted = Date()
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: configJSON,
            structureData: structurePreview.structureData,
            auxiliaryFiles: structurePreview.auxiliaryFiles,
            dockingPayloadsJSON: structurePreview.dockingPayloadsJSON,
            gridRecordsScript: nil,
            requiredAssets: runtimeAssets(for: structurePreview.renderer, usesMesoscaleViewer: usesMesoscaleViewer),
            requiresRDKit: structurePreview.renderer == BuretteRendererMode.molstar && !usesMesoscaleViewer,
            externalArtifactSourceURL: structurePreview.externalArtifactSourceURL,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diag("elapsed.runtimeWriteMs=\(elapsedMs(since: runtimeWriteStarted))")
        let indexURL = runtimePreview.indexURL
        diag("runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        diag("runtime.index.exists=\(fileManager.fileExists(atPath: indexURL.path))")
        return BuildResult(
            html: html,
            indexURL: indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: renderTimeoutSeconds
        )
    }

    private static func buildFepGraphMLPreviewResult(
        for url: URL,
        requestID: String,
        structureData: Data,
        webDirectory: URL,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> BuildResult {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        let graph = try fepGraphMLPreview(from: structureData)
        let moleculesWithAtoms = graph.nodes.filter { $0.atoms > 0 }.count
        let totalAtoms = graph.nodes.reduce(0) { $0 + $1.atoms }
        diag("detected.previewMode=fep-graphml nodes=\(graph.nodes.count) edges=\(graph.edges.count) moleculesWithAtoms=\(moleculesWithAtoms) atoms=\(totalAtoms)")
        let html = fepGraphMLInlineHTML(title: url.lastPathComponent, graph: graph, requestID: requestID)
        let runtimeWriteStarted = Date()
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: try configJSONWithRequestID("{}", requestID: requestID),
            structureData: nil,
            auxiliaryFiles: [],
            gridRecordsScript: nil,
            requiredAssets: [],
            requiresRDKit: true,
            externalArtifactSourceURL: nil,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diag("elapsed.runtimeWriteMs=\(elapsedMs(since: runtimeWriteStarted))")
        diag("runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        diag("runtime.index.exists=\(fileManager.fileExists(atPath: runtimePreview.indexURL.path))")
        return BuildResult(
            html: html,
            indexURL: runtimePreview.indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: defaultRenderTimeoutSeconds
        )
    }

    private static func buildTextArtifactPreviewResult(
        for url: URL,
        requestID: String,
        fileExtension: String,
        artifactData: Data,
        webDirectory: URL,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> BuildResult {
        diagnostics.append("[build] detected.previewMode=text-artifact")
        let text = textArtifactPreviewContent(
            title: url.lastPathComponent,
            fileExtension: fileExtension,
            byteCount: artifactData.count,
            data: artifactData
        )
        let html = inlineTextArtifactHTML(
            title: url.lastPathComponent,
            fileExtension: fileExtension,
            byteCount: artifactData.count,
            content: text,
            requestID: requestID,
            renderer: "text"
        )
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: try textArtifactConfigJSON(
                title: url.lastPathComponent,
                fileExtension: fileExtension,
                byteCount: artifactData.count,
                requestID: requestID
            ),
            structureData: nil,
            auxiliaryFiles: [],
            gridRecordsScript: nil,
            requiredAssets: [],
            requiresRDKit: false,
            externalArtifactSourceURL: nil,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diagnostics.append("[build] textArtifact.html.bytes=\(html.utf8.count)")
        diagnostics.append("[build] runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        return BuildResult(
            html: html,
            indexURL: runtimePreview.indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: defaultRenderTimeoutSeconds
        )
    }

    static func buildTextFallbackPreviewResult(
        for url: URL,
        requestID: String,
        originalError: Error
    ) throws -> BuildResult {
        var diagnostics: [String] = []
        diagnostics.append("[build] detected.previewMode=text-fallback")
        diagnostics.append("[build] textFallback.originalError=\(originalError.localizedDescription)")

        let accessGranted = url.startAccessingSecurityScopedResource()
        diagnostics.append("[build] textFallback.securityScopedAccess=\(accessGranted)")
        defer { if accessGranted { url.stopAccessingSecurityScopedResource() } }

        let fileManager = FileManager.default
        try ensureUbiquitousFileIsAvailable(url, fileManager: fileManager)
        let webDirectory = try locateBundledWebDirectory(fileManager: fileManager, diagnostics: &diagnostics)
        let fileExtension = structurePathExtension(for: url)
        let byteCount = try fileSize(for: url, fileManager: fileManager)
        let safeByteCount = Int(min(byteCount, Int64(Int.max)))
        let previewByteCount = Int(min(byteCount, Int64(textFallbackPreviewReadLimit)))
        let fallbackData = try readFilePrefix(url, maxBytes: previewByteCount)
        var content = textArtifactPreviewContent(
            title: url.lastPathComponent,
            fileExtension: fileExtension,
            byteCount: safeByteCount,
            data: fallbackData
        )
        if byteCount > Int64(previewByteCount) {
            content += "\n\n---\nPreview truncated to the first \(previewByteCount) bytes of \(byteCount) bytes."
        }
        let html = inlineTextArtifactHTML(
            title: url.lastPathComponent,
            fileExtension: fileExtension,
            byteCount: safeByteCount,
            content: content,
            requestID: requestID,
            renderer: "text-fallback"
        )
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: try textArtifactConfigJSON(
                title: url.lastPathComponent,
                fileExtension: fileExtension,
                byteCount: safeByteCount,
                requestID: requestID,
                renderer: "text-fallback"
            ),
            structureData: nil,
            auxiliaryFiles: [],
            gridRecordsScript: nil,
            requiredAssets: [],
            requiresRDKit: false,
            externalArtifactSourceURL: nil,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diagnostics.append("[build] textFallback.html.bytes=\(html.utf8.count)")
        diagnostics.append("[build] runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        diagnostics.append("[build] runtime.index.exists=\(fileManager.fileExists(atPath: runtimePreview.indexURL.path))")
        return BuildResult(
            html: html,
            indexURL: runtimePreview.indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: defaultRenderTimeoutSeconds
        )
    }

    private static func buildSpectrumPreviewResult(
        for url: URL,
        requestID: String,
        fileExtension: String,
        spectrumData: Data,
        webDirectory: URL,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> BuildResult {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        let content = decodeText(spectrumData)
        guard let spectrum = try parseQuickLookSpectrum(
            title: url.lastPathComponent,
            fileExtension: fileExtension,
            content: content
        ), !spectrum.primary.peaks.isEmpty else {
            throw PreviewError.unsupportedStructureFile("Spectrum preview found no drawable peaks in \(url.lastPathComponent)")
        }
        diag("detected.previewMode=spectrum format=\(spectrum.format) peaks=\(spectrum.primary.peaks.count)")
        let html = spectrumInlineHTML(title: url.lastPathComponent, spectrum: spectrum, requestID: requestID)
        let runtimeWriteStarted = Date()
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: try spectrumConfigJSON(
                title: url.lastPathComponent,
                fileExtension: fileExtension,
                byteCount: spectrumData.count,
                requestID: requestID,
                format: spectrum.format
            ),
            structureData: nil,
            auxiliaryFiles: [],
            gridRecordsScript: nil,
            requiredAssets: [],
            requiresRDKit: false,
            externalArtifactSourceURL: nil,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diag("elapsed.runtimeWriteMs=\(elapsedMs(since: runtimeWriteStarted))")
        diag("runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        diag("runtime.index.exists=\(fileManager.fileExists(atPath: runtimePreview.indexURL.path))")
        return BuildResult(
            html: html,
            indexURL: runtimePreview.indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: defaultRenderTimeoutSeconds
        )
    }

    private static func buildMoleculeGridPreviewResult(
        for url: URL,
        requestID: String,
        structureData: Data,
        webDirectory: URL,
        preferences: PreviewPreferences,
        gridFileSupport: MoleculeGridFileSupport,
        boundedSample: Bool,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> BuildResult? {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        guard let gridPreview = try MoleculeGridPreviewBuilder.makePreview(
            fileURL: url,
            data: structureData,
            host: .quickLook,
            theme: preferences.runtimeViewerTheme,
            canvasBackground: preferences.runtimeCanvasBackground,
            transparentBackground: preferences.resolvedTransparentBackground,
            themeTokens: preferences.themeTokens,
            overlayOpacity: preferences.overlayOpacity,
            debug: showDebugOverlay,
            allowSelection: false,
            allowExport: false,
            maxRecords: 750,
            fileSupport: gridFileSupport,
            boundedSample: boundedSample
        ) else {
            return nil
        }
        diag("detected.previewMode=grid2d format=\(gridPreview.format) records=\(gridPreview.recordsIncluded)/\(gridPreview.recordsTotal)")
        let gridAssetValidationStarted = Date()
        try validateVendoredMoleculeGridAssets(in: webDirectory, fileManager: fileManager, diagnostics: &diagnostics)
        diag("elapsed.gridAssetValidationMs=\(elapsedMs(since: gridAssetValidationStarted))")
        let html = gridInlineHTML(title: url.lastPathComponent, format: gridPreview.format, preferences: preferences)
        diag("gridInlineHTML.bytes=\(html.utf8.count)")
        let runtimeWriteStarted = Date()
        let runtimePreview = try createRuntimePreview(
            bundledWebDirectory: webDirectory,
            html: html,
            configJSON: configJSONWithRequestID(gridPreview.configJSON, requestID: requestID),
            structureData: nil,
            auxiliaryFiles: [],
            gridRecordsScript: gridPreview.recordsScript,
            requiredAssets: ["viewer-react.js", "grid-ui.js", "grid-viewer.js", "grid.css"] + (gridPreview.format == "dwar" ? ["openchemlib/openchemlib.js"] : []),
            requiresRDKit: true,
            externalArtifactSourceURL: nil,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        diag("elapsed.runtimeWriteMs=\(elapsedMs(since: runtimeWriteStarted))")
        let indexURL = runtimePreview.indexURL
        diag("runtimeDirectory=\(runtimePreview.runtimeDirectory.path)")
        diag("runtime.index.exists=\(fileManager.fileExists(atPath: indexURL.path))")
        return BuildResult(
            html: html,
            indexURL: indexURL,
            readAccessURL: runtimePreview.readAccessURL,
            diagnostics: diagnostics,
            renderTimeoutSeconds: defaultRenderTimeoutSeconds
        )
    }

    private static func buildStructurePreviewPayload(
        for url: URL,
        pathExtension: String,
        structureData: Data,
        rendererOverride: String?,
        xyzrenderPresetOverride: String?,
        xyzrenderOrientationRefText: String?,
        xyzrenderControlsOverride: [String: Any]?,
        preferences: PreviewPreferences,
        previewPlan: BurettePreviewPlan?,
        usesBoundedMaestroPreview: Bool,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> StructurePreviewPayload {
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        let structureStrategy = StructurePreviewStrategy(previewPlan: previewPlan)
        diag("structure.strategy=\(structureStrategy.rawValue)")
        let initialFormat = StructureFormat(url: url, data: structureData)
        let rendererPolicy = BuretteRendererPolicy.resolve(
            format: BuretteRendererFormat(initialFormat),
            requestedMode: rendererOverride ?? preferences.rendererMode,
            fileExtension: pathExtension,
            previewPlan: previewPlan
        )
        let requestedRendererMode = rendererPolicy.requestedMode
        var state = StructurePreviewBuildState(
            format: initialFormat,
            renderer: rendererPolicy.renderer,
            structureData: structureData,
            auxiliaryFiles: [],
            stagedEntries: [],
            externalArtifact: nil,
            externalArtifactSourceURL: nil,
            externalStatus: nil,
            temporaryExternalDirectory: nil,
            xyzrenderControls: xyzrenderControlsOverride
        )
        let pairsTrajectory = structureStrategy == .trajectory || (previewPlan == nil
            && trajectoryCoordinateExtensions.union(trajectoryTopologyExtensions).contains(structurePathExtension(for: url)))
        let nativeTrajectoryPair = pairsTrajectory
            ? try nativeTrajectoryPairPreview(
                for: url,
                sourceData: structureData,
                sourceFormat: initialFormat,
                fileManager: fileManager,
                diagnostics: &diagnostics
            )
            : nil
        if let nativeTrajectoryPair {
            state.format = nativeTrajectoryPair.format
            state.renderer = BuretteRendererMode.molstar
            state.structureData = Data("\n".utf8)
            diag("trajectory.pair model=\(nativeTrajectoryPair.modelURL.lastPathComponent) coordinates=\(nativeTrajectoryPair.coordinateURL.lastPathComponent)")
        }
        let preparedConversion = nativeTrajectoryPair == nil
            ? PreviewStructureTextConverter.convertedData(
                from: structureData,
                fileExtension: pathExtension,
                label: url.lastPathComponent
            )
            : nil
        if nativeTrajectoryPair == nil {
            if pathExtension == "json", preparedConversion == nil {
                throw PreviewError.unsupportedStructureFile(url.lastPathComponent)
            }
            prepareConvertStructurePreviewIfNeeded(
                state: &state,
                strategy: structureStrategy,
                previewPlan: previewPlan,
                preparedConversion: preparedConversion,
                pathExtension: pathExtension,
                diagnostics: &diagnostics
            )
            if structureStrategy != .convert,
               !structureStrategy.requiresPreparedConversion(previewPlan: previewPlan),
               (state.renderer == BuretteRendererMode.molstar || PreviewStructureTextConverter.shouldPreferConvertedMolstarData(fileExtension: pathExtension)),
               let convertedStructure = preparedConversion {
                state.applyConvertedStructure(convertedStructure)
                diag("molstar.converted=\(pathExtension)-pdb")
            }
        }
        let xyzrenderPreset = BuretteXyzrenderPreset.normalize(xyzrenderPresetOverride ?? preferences.xyzrenderPreset)
        let xyzPayload = state.format.molstarFormat == "xyz" && !state.format.isBinary ? makeXYZPayload(from: state.structureData) : nil
        let estimatedTrajectoryFrameCount = estimateTrajectoryFrameCount(
            fileExtension: pathExtension,
            sourceData: structureData,
            previewData: state.structureData,
            format: state.format
        )
        if let estimatedTrajectoryFrameCount, estimatedTrajectoryFrameCount > 1 {
            diag("trajectory.detected.frames=\(estimatedTrajectoryFrameCount)")
        }
        let resolvedTrajectoryFrameCount = max(xyzPayload?.frameCount ?? 0, estimatedTrajectoryFrameCount ?? 0)
        let isXYZTrajectory = (xyzPayload?.frameCount ?? 0) > 1
        if isXYZTrajectory,
           rendererOverride == nil,
           requestedRendererMode == BuretteRendererMode.auto,
           state.renderer != BuretteRendererMode.molstar {
            state.renderer = BuretteRendererMode.molstar
            diag("xyz.trajectory.default=molstar frames=\(xyzPayload?.frameCount ?? -1)")
        }
        preferBuiltInParserForDefaultExternalPreviewIfAvailable(
            state: &state,
            rendererOverride: rendererOverride,
            preparedConversion: preparedConversion,
            diagnostics: &diagnostics
        )
        if usesBoundedMaestroPreview, state.format.isExternalXyzrenderOnly {
            throw PreviewError.couldNotExtractBoundedMaestroPreview(url.lastPathComponent, Self.maestroPreviewReadLimit)
        }
        if structureStrategy.requiresExtractedStandaloneCoordinates(fileExtension: pathExtension),
           state.format.isExternalXyzrenderOnly,
           preparedConversion == nil {
            throw PreviewError.notRenderableStandaloneStructure(url.lastPathComponent)
        }
        try renderExternalXyzrenderIfNeeded(
            state: &state,
            url: url,
            pathExtension: pathExtension,
            structureData: structureData,
            rendererOverride: rendererOverride,
            xyzrenderPreset: xyzrenderPreset,
            xyzrenderOrientationRefText: xyzrenderOrientationRefText,
            xyzrenderControlsOverride: xyzrenderControlsOverride,
            preferences: preferences,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )
        let molstarAvailable = rendererPolicy.molstarAvailable || preparedConversion != nil
        return StructurePreviewPayload(
            format: state.format,
            rendererPolicy: rendererPolicy,
            requestedRendererMode: requestedRendererMode,
            renderer: state.renderer,
            structureData: state.structureData,
            auxiliaryFiles: state.auxiliaryFiles,
            stagedEntries: state.stagedEntries,
            externalArtifact: state.externalArtifact,
            externalArtifactSourceURL: state.externalArtifactSourceURL,
            externalStatus: state.externalStatus,
            temporaryExternalDirectory: state.temporaryExternalDirectory,
            xyzrenderPreset: xyzrenderPreset,
            xyzrenderControls: state.xyzrenderControls,
            trajectoryFrameCount: state.renderer == BuretteRendererMode.molstar && resolvedTrajectoryFrameCount > 0 ? resolvedTrajectoryFrameCount : nil,
            molstarAvailable: molstarAvailable,
            dockingConfig: nativeTrajectoryPair?.dockingConfig,
            dockingPayloadsJSON: nativeTrajectoryPair?.dockingPayloadsJSON
        )
    }

    private static func renderExternalXyzrenderIfNeeded(
        state: inout StructurePreviewBuildState,
        url: URL,
        pathExtension: String,
        structureData: Data,
        rendererOverride: String?,
        xyzrenderPreset: String,
        xyzrenderOrientationRefText: String?,
        xyzrenderControlsOverride: [String: Any]?,
        preferences: PreviewPreferences,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws {
        guard state.renderer == BuretteRendererMode.xyzrenderExternal else { return }
        func diag(_ message: String) { diagnostics.append("[build] " + message) }

        let renderDirectory = fileManager.temporaryDirectory
            .appendingPathComponent("BuretteXYZRender-\(UUID().uuidString)", isDirectory: true)
        state.temporaryExternalDirectory = renderDirectory
        let defaultXyzrenderInput = xyzrenderControlsOverride == nil
            ? defaultCubeXyzrenderInput(fileURL: url, data: structureData, fileExtension: pathExtension)
            : nil
        state.xyzrenderControls = xyzrenderControlsOverride ?? defaultXyzrenderInput?.controls
        do {
            try fileManager.createDirectory(at: renderDirectory, withIntermediateDirectories: true)
            state.externalArtifact = try PreviewExternalXyzrenderWorker.render(
                inputData: defaultXyzrenderInput?.data ?? structureData,
                sourceFilename: defaultXyzrenderInput?.sourceFilename ?? url.lastPathComponent,
                outputDirectory: renderDirectory,
                preset: xyzrenderPreset,
                customConfigPath: preferences.xyzrenderCustomConfigPath,
                transparent: preferences.canvasBackground == "transparent",
                extraArguments: preferences.xyzrenderExtraArguments,
                orientationRefText: xyzrenderOrientationRefText,
                controls: state.xyzrenderControls,
                surfaceMode: defaultXyzrenderInput?.surfaceMode
            )
            state.externalArtifactSourceURL = renderDirectory.appendingPathComponent("xyzrender.svg")
        } catch {
            if rendererOverride == BuretteRendererMode.xyzrenderExternal {
                throw error
            }
            if state.format.isExternalXyzrenderOnly {
                throw error
            } else {
                state.renderer = BuretteRendererPolicy.fallbackRenderer(for: BuretteRendererFormat(state.format))
                state.externalArtifact = nil
                state.externalArtifactSourceURL = nil
                state.xyzrenderControls = nil
                state.externalStatus = [
                    "status": "error",
                    "requested": BuretteRendererMode.xyzrenderExternal,
                    "message": error.localizedDescription
                ]
                diag("xyzrender.error=\(error.localizedDescription)")
                diag("xyzrender.fallback=\(state.renderer)")
            }
        }
    }


    // MARK: - Native Trajectory Pairing

    private struct NativeTrajectoryPairPreview {
        let format: StructureFormat
        let modelURL: URL
        let coordinateURL: URL
        let dockingConfig: [String: Any]
        let dockingPayloadsJSON: String
    }

    private static let trajectoryCoordinateExtensions: Set<String> = [
        "xtc", "trr", "dcd", "nctraj", "nc", "ncdf", "netcdf", "ncrst", "lammpstrj"
    ]
    private static let trajectoryModelExtensions: Set<String> = [
        "pdb", "ent", "pdbqt", "pqr", "xpdb", "mmcif", "cif", "mcif", "gro"
    ]
    private static let trajectoryTopologyExtensions: Set<String> = [
        "top", "psf", "prmtop", "tpr"
    ]

    private static func nativeTrajectoryPairPreview(
        for url: URL,
        sourceData: Data,
        sourceFormat: StructureFormat,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> NativeTrajectoryPairPreview? {
        let sourceExtension = structurePathExtension(for: url)
        let pairExtensions = trajectoryCoordinateExtensions
            .union(trajectoryModelExtensions)
            .union(trajectoryTopologyExtensions)
        guard pairExtensions.contains(sourceExtension) else { return nil }
        let folder = url.deletingLastPathComponent()
        let urls = ((try? fileManager.contentsOfDirectory(
            at: folder,
            includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
            options: [.skipsHiddenFiles]
        )) ?? [])
            .filter { pairExtensions.contains(structurePathExtension(for: $0)) }
            .filter { candidate in
                // Quick Look cannot download a sibling evicted to iCloud; reading it would block.
                var info = stat()
                return lstat(candidate.path, &info) == 0
                    && (info.st_mode & S_IFMT) == S_IFREG
                    && (info.st_flags & UInt32(SF_DATALESS)) == 0
            }
        let candidates = Array(Set([url.path] + urls.map(\.path))).map(URL.init(fileURLWithPath:))
        let coordinateURL = trajectoryCoordinateExtensions.contains(sourceExtension)
            ? url
            : preferredTrajectoryCandidate(in: candidates, extensions: trajectoryCoordinateExtensions, sourceURL: url)
        guard let coordinateURL else { return nil }
        let modelCandidates = candidates.filter { $0.standardizedFileURL != coordinateURL.standardizedFileURL }
        guard let modelURL = preferredTrajectoryCandidate(in: modelCandidates, extensions: trajectoryModelExtensions, sourceURL: url)
            ?? preferredTrajectoryCandidate(in: modelCandidates, extensions: trajectoryTopologyExtensions, sourceURL: url) else {
            return nil
        }
        if coordinateURL.standardizedFileURL != url.standardizedFileURL {
            let coordinateSize = (try? fileSize(for: coordinateURL, fileManager: fileManager)) ?? Int64.max
            guard coordinateSize <= quickLookSizeLimit(for: coordinateURL) else {
                diagnostics.append("[build] trajectory.pair.skipped.coordinateTooLarge bytes=\(coordinateSize)")
                return nil
            }
        }
        if modelURL.standardizedFileURL != url.standardizedFileURL {
            let modelSize = (try? fileSize(for: modelURL, fileManager: fileManager)) ?? Int64.max
            guard modelSize <= quickLookSizeLimit(for: modelURL) else {
                diagnostics.append("[build] trajectory.pair.skipped.modelTooLarge bytes=\(modelSize)")
                return nil
            }
        }
        let coordinateData = coordinateURL.standardizedFileURL == url.standardizedFileURL
            ? sourceData
            : try Data(contentsOf: coordinateURL)
        let modelData = modelURL.standardizedFileURL == url.standardizedFileURL
            ? sourceData
            : try Data(contentsOf: modelURL)
        let modelFormat = modelURL.standardizedFileURL == url.standardizedFileURL
            ? sourceFormat
            : StructureFormat(url: modelURL, data: modelData)
        let modelSource = nativeTrajectorySource(url: modelURL, data: modelData, role: "model")
        let coordinateSource = nativeTrajectorySource(url: coordinateURL, data: coordinateData, role: "coordinates")
        let dockingConfig: [String: Any] = [
            "activePose": NSNull(),
            "sceneMode": NSNull(),
            "receptor": modelSource.config,
            "ligands": [coordinateSource.config]
        ]
        let payloads: [String: Any] = [
            "receptor": ["dataBase64": modelSource.dataBase64],
            "ligands": [["dataBase64": coordinateSource.dataBase64]]
        ]
        let payloadData = try JSONSerialization.data(withJSONObject: payloads, options: [.sortedKeys])
        guard let payloadJSON = String(data: payloadData, encoding: .utf8) else {
            throw PreviewError.couldNotCreatePreviewConfig
        }
        diagnostics.append("[build] trajectory.pair.bytes.model=\(modelData.count) coordinates=\(coordinateData.count)")
        return NativeTrajectoryPairPreview(
            format: modelFormat,
            modelURL: modelURL,
            coordinateURL: coordinateURL,
            dockingConfig: dockingConfig,
            dockingPayloadsJSON: payloadJSON
        )
    }

    private static func preferredTrajectoryCandidate(in candidates: [URL], extensions: Set<String>, sourceURL: URL) -> URL? {
        let sourceStem = trajectoryStem(sourceURL)
        return candidates
            .filter { extensions.contains(structurePathExtension(for: $0)) }
            .map { ($0, trajectoryCandidateScore(url: $0, sourceStem: sourceStem)) }
            .sorted { left, right in
                if left.1 != right.1 { return left.1 > right.1 }
                return left.0.path.localizedStandardCompare(right.0.path) == .orderedAscending
            }
            .first?.0
    }

    private static func trajectoryCandidateScore(url: URL, sourceStem: String) -> Int {
        let ext = structurePathExtension(for: url)
        let stem = trajectoryStem(url)
        var score = stem == sourceStem ? 20 : (sourceStem.hasPrefix(stem) || stem.hasPrefix(sourceStem) ? 12 : 0)
        if ext == "gro" { score += 8 }
        if ext == "pdb" { score += 7 }
        if ext == "tpr" { score += 4 }
        if ext == "xtc" { score += 8 }
        return score
    }

    private static func trajectoryStem(_ url: URL) -> String {
        url.deletingPathExtension().lastPathComponent
            .replacingOccurrences(
                of: #"_(centered|aligned|fit|reimaged|realmd|realmotion).*$"#,
                with: "",
                options: .regularExpression
            )
    }

    private static func nativeTrajectorySource(url: URL, data: Data, role: String) -> (config: [String: Any], dataBase64: String) {
        let ext = structurePathExtension(for: url)
        return ([
            "path": url.path,
            "format": trajectoryMolstarFormat(ext),
            "binary": trajectoryCoordinateExtensions.contains(ext) || ext == "tpr",
            "label": url.lastPathComponent,
            "role": role
        ], data.base64EncodedString())
    }

    private static func trajectoryMolstarFormat(_ ext: String) -> String {
        if ["cif", "mcif"].contains(ext) { return "mmcif" }
        if ["ent", "pqr", "xpdb"].contains(ext) { return "pdb" }
        if ["nc", "ncdf", "netcdf", "ncrst"].contains(ext) { return "nctraj" }
        return ext
    }


    // MARK: - Trajectory Frame Counting & Text Decoding

    private struct XYZPayload {
        let atomCount: Int?
        let frameCount: Int?
        let comment: String?
    }

    private static func makeXYZPayload(from data: Data) -> XYZPayload? {
        let text = decodeText(data).replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var start = 0
        while start < lines.count && lines[start].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { start += 1 }
        guard start < lines.count else { return nil }
        let firstToken = lines[start].trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").first
        guard let token = firstToken, let atomCount = Int(token), atomCount > 0 else { return nil }
        let frameCount = countXYZFrames(lines: lines, start: start)
        let comment = start + 1 < lines.count ? lines[start + 1] : nil
        return XYZPayload(atomCount: atomCount, frameCount: frameCount, comment: comment)
    }

    private static func countXYZFrames(lines: [String], start: Int) -> Int? {
        var index = start
        var frames = 0
        while index < lines.count && frames < 100_000 {
            while index < lines.count && lines[index].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { index += 1 }
            guard index < lines.count else { break }
            let firstToken = lines[index].trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").first
            guard let token = firstToken, let atomCount = Int(token), atomCount > 0 else { break }
            guard lines.count - index >= 2,
                  atomCount <= lines.count - index - 2 else { break }
            frames += 1
            index += atomCount + 2
        }
        return frames > 0 ? frames : nil
    }

    private static func estimateTrajectoryFrameCount(
        fileExtension: String,
        sourceData: Data,
        previewData: Data,
        format: StructureFormat
    ) -> Int? {
        if format.molstarFormat == "xyz", !format.isBinary,
           let frameCount = makeXYZPayload(from: previewData)?.frameCount {
            return frameCount
        }

        let lowercasedExtension = fileExtension.lowercased()
        if ["lammpstrj", "dump", "pos"].contains(lowercasedExtension) {
            let lines = normalizedTextLines(from: sourceData)
            let frameCount = PreviewStructureTextConverter.lammpsDumpFrameCount(lines)
            return frameCount > 0 ? frameCount : nil
        }

        if ["pdb", "ent", "pdbqt", "pqr", "xpdb"].contains(lowercasedExtension) || format.molstarFormat == "pdb" {
            let frameCount = pdbModelFrameCount(normalizedTextLines(from: previewData))
            return frameCount > 0 ? frameCount : nil
        }

        return nil
    }

    private static func normalizedTextLines(from data: Data) -> [String] {
        decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
    }

    private static func pdbModelFrameCount(_ lines: [String]) -> Int {
        let models = lines.reduce(0) { count, line in
            count + (line.trimmingCharacters(in: .whitespaces).hasPrefix("MODEL") ? 1 : 0)
        }
        return models > 0 ? models : 1
    }

    static func decodeText(_ data: Data) -> String {
        if let value = String(data: data, encoding: .utf8) { return value }
        if let value = String(data: data, encoding: .isoLatin1) { return value }
        return String(decoding: data, as: UTF8.self)
    }

    private static func textArtifactPreviewContent(
        title: String,
        fileExtension: String,
        byteCount: Int,
        data: Data
    ) -> String {
        if ["chk", "checkpoint"].contains(fileExtension.lowercased()), looksBinary(data) {
            return """
            \(title) is a binary OpenMM checkpoint artifact.

            Bytes: \(byteCount)

            Burette shows metadata for binary checkpoints instead of rendering opaque bytes as text.
            """
        }
        return decodeText(data)
    }


    // MARK: - Size Limits, Bounded Collections & Routing Predicates

    private static func looksBinary(_ data: Data) -> Bool {
        for byte in data.prefix(8192) {
            if byte == 0 { return true }
            if byte < 7 || (byte > 13 && byte < 32) { return true }
        }
        return false
    }

    private static func quickLookSizeLimit(for url: URL) -> Int64 {
        let fileExtension = structurePathExtension(for: url)
        if let bridgeLimit = BuretteCoreBridge.quickLookSizeLimit(fileExtension: fileExtension) {
            return bridgeLimit
        }
        let mib: Int64 = 1024 * 1024
        switch fileExtension {
        case "pdb", "ent", "pdbqt", "pqr":
            return 35 * mib
        case "cif", "mmcif", "mcif":
            return 40 * mib
        case "bcif":
            return 50 * mib
        case "abi", "com", "csv", "dwar", "fdf", "fhiaims", "gms", "sdf", "sd", "mol", "mol2", "xyz", "gro", "smi", "smiles", "tsv", "cub", "cube", "in", "inp", "log", "nw", "out", "psi4", "qcin", "vasp", "lammpstrj", "dump", "top", "psf", "prmtop", "graphml":
            return 25 * mib
        case "mae", "maegz", "cms":
            return 64 * mib
        case "xtc", "trr", "dcd", "nctraj":
            return 75 * mib
        default:
            return 20 * mib
        }
    }

    private static func isBoundedCollectionPreviewExtension(_ fileExtension: String) -> Bool {
        ["sdf", "sd", "smi", "smiles", "csv", "tsv"].contains(fileExtension.lowercased())
    }

    // Cuts a prefix back to the last record boundary so the parser never sees a
    // half-written record: SDF records end at a $$$$ line, the line-oriented
    // formats at a newline.
    private static func truncatedToWholeRecords(_ data: Data, fileExtension: String) -> Data {
        switch fileExtension.lowercased() {
        case "sdf", "sd":
            guard let end = sdfRecordBoundaryOffset(in: data) else { return Data() }
            return data.subdata(in: data.startIndex..<end)
        default:
            guard let lastRange = data.range(
                of: Data([UInt8(ascii: "\n")]),
                options: .backwards
            ) else {
                return Data()
            }
            return data.subdata(in: data.startIndex..<lastRange.upperBound)
        }
    }

    private static func sdfRecordBoundaryOffset(in data: Data) -> Data.Index? {
        guard !data.isEmpty else { return nil }
        var lineStart = data.startIndex
        var cursor = data.startIndex
        var lastBoundaryEnd: Data.Index?
        while cursor < data.endIndex {
            let byte = data[cursor]
            guard byte == UInt8(ascii: "\r") || byte == UInt8(ascii: "\n") else {
                cursor = data.index(after: cursor)
                continue
            }
            var nextLineStart = data.index(after: cursor)
            if byte == UInt8(ascii: "\r"),
               nextLineStart < data.endIndex,
               data[nextLineStart] == UInt8(ascii: "\n") {
                nextLineStart = data.index(after: nextLineStart)
            }
            if isExactSDFRecordBoundaryLine(data, start: lineStart, end: cursor) {
                lastBoundaryEnd = nextLineStart
            }
            lineStart = nextLineStart
            cursor = nextLineStart
        }
        if isExactSDFRecordBoundaryLine(data, start: lineStart, end: data.endIndex) {
            lastBoundaryEnd = data.endIndex
        }
        return lastBoundaryEnd
    }

    private static func isExactSDFRecordBoundaryLine(
        _ data: Data,
        start: Data.Index,
        end: Data.Index
    ) -> Bool {
        guard data.distance(from: start, to: end) == 4 else { return false }
        var cursor = start
        for _ in 0..<4 {
            guard data[cursor] == UInt8(ascii: "$") else { return false }
            cursor = data.index(after: cursor)
        }
        return true
    }

    private static func isMaestroPreviewExtension(_ fileExtension: String) -> Bool {
        ["cms", "mae", "maegz"].contains(fileExtension.lowercased())
    }

    private static func readFilePrefix(_ url: URL, maxBytes: Int) throws -> Data {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        return try handle.read(upToCount: maxBytes) ?? Data()
    }

    static func structurePathExtension(for url: URL) -> String {
        if url.lastPathComponent.lowercased().hasSuffix(".mae.gz") {
            return "maegz"
        }
        return url.pathExtension.lowercased()
    }

    private static func shouldUseFepGraphMLPreview(fileExtension: String, previewPlan: BurettePreviewPlan?) -> Bool {
        if let previewPlan {
            return previewPlan.strategy == "custom" && previewPlan.renderer == "fep-graphml"
        }
        return ["graphml", "edge"].contains(fileExtension.lowercased())
    }

    private static func shouldUseTextArtifactPreview(url: URL, fileExtension: String, previewPlan: BurettePreviewPlan?) -> Bool {
        if isPreferredTextArtifact(url: url) {
            return true
        }
        if let previewPlan {
            return previewPlan.strategy == "text"
        }
        return ["par", "prm", "rtf", "str", "key", "chk", "checkpoint", "fdef"].contains(fileExtension.lowercased())
    }

    private static func isPreferredTextArtifact(url: URL) -> Bool {
        url.lastPathComponent.lowercased() == "log.lammps"
    }

    private static func requiresGridPreview(fileExtension: String, previewPlan: BurettePreviewPlan?) -> Bool {
        if let previewPlan {
            return previewPlan.strategy == "grid"
        }
        return MoleculeGridFileSupport.requiresGridPreview(fileExtension: fileExtension)
    }

    static func canOpenInVesta(fileExtension: String, previewPlan: BurettePreviewPlan?) -> Bool {
        if let previewPlan {
            return previewPlan.capabilities.canOpenInVesta
        }
        if let resolved = BundledFormatRegistry.canOpenInVesta(fileExtension: fileExtension) {
            return resolved
        }
        return ["xyz", "cub", "cube"].contains(fileExtension.lowercased())
    }

    // Errors that describe the file itself rather than a failure to build the
    // preview. These must reach the user as stated, never as a raw-text preview.
    static func deservesExplicitPreviewError(_ error: Error) -> Bool {
        guard let previewError = error as? PreviewError else { return false }
        switch previewError {
        case .fileTooLarge, .couldNotExtractBoundedMaestroPreview, .ubiquitousFileNotDownloaded:
            return true
        default:
            return false
        }
    }

    static func shouldAllowSystemFallback(for error: Error, fileExtension: String) -> Bool {
        let lowercasedExtension = fileExtension.lowercased()
        guard ["csv", "tsv"].contains(lowercasedExtension) else { return false }
        guard let previewError = error as? PreviewError else { return false }
        switch previewError {
        case .unsupportedStructureFile, .gridFileTypeDisabled:
            return true
        default:
            return false
        }
    }

}

