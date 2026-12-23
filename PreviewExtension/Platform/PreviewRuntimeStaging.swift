import Foundation

extension PreviewViewController {
    // MARK: - Runtime Staging & Assets

    static func renderTimeoutSeconds(byteCount: Int, renderer: String) -> TimeInterval {
        guard renderer == BuretteRendererMode.molstar else {
            return defaultRenderTimeoutSeconds
        }
        return byteCount >= largeStructureRenderTimeoutThresholdBytes
            ? largeStructureRenderTimeoutSeconds
            : defaultRenderTimeoutSeconds
    }

    struct RuntimePreview {
        let runtimeDirectory: URL
        let indexURL: URL
        let readAccessURL: URL
    }

    static func createRuntimePreview(
        bundledWebDirectory: URL,
        html: String,
        configJSON: String,
        structureData: Data?,
        auxiliaryFiles: [RuntimeAuxiliaryFile],
        dockingPayloadsJSON: String? = nil,
        gridRecordsScript: String?,
        requiredAssets: [String],
        requiresRDKit: Bool,
        externalArtifactSourceURL: URL?,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws -> RuntimePreview {
        guard let cachesDirectory = fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            throw PreviewError.couldNotCreateRuntimePreview("Caches directory is unavailable")
        }
        let previewsDirectory = cachesDirectory
            .appendingPathComponent("Burette", isDirectory: true)
            .appendingPathComponent("previews", isDirectory: true)
        try fileManager.createDirectory(at: previewsDirectory, withIntermediateDirectories: true)
        pruneRuntimePreviews(in: previewsDirectory, fileManager: fileManager, diagnostics: &diagnostics)
        try ensureRuntimeAssets(
            bundledWebDirectory: bundledWebDirectory,
            previewsDirectory: previewsDirectory,
            requiredAssets: requiredAssets,
            requiresRDKit: requiresRDKit,
            fileManager: fileManager,
            diagnostics: &diagnostics
        )

        let runtimeDirectory = previewsDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fileManager.createDirectory(at: runtimeDirectory, withIntermediateDirectories: true)

        let indexURL = runtimeDirectory.appendingPathComponent("index.html")
        try Data(html.utf8).write(to: indexURL, options: [.atomic])
        try Data("window.BuretteConfig = \(configJSON);\n".utf8)
            .write(to: runtimeDirectory.appendingPathComponent("preview-config.js"), options: [.atomic])
        if let structureData {
            try structureData.write(to: runtimeDirectory.appendingPathComponent("preview-data.bin"), options: [.atomic])
        }
        for auxiliaryFile in auxiliaryFiles {
            try auxiliaryFile.data.write(to: runtimeDirectory.appendingPathComponent(auxiliaryFile.path), options: [.atomic])
        }
        if let dockingPayloadsJSON {
            try Data("window.BuretteDockingPayloads = \(dockingPayloadsJSON);\n".utf8)
                .write(to: runtimeDirectory.appendingPathComponent("preview-docking-payloads.js"), options: [.atomic])
        }
        if let gridRecordsScript {
            try Data(gridRecordsScript.utf8)
                .write(to: runtimeDirectory.appendingPathComponent("preview-grid-records.js"), options: [.atomic])
        }
        if let externalArtifactSourceURL {
            let destination = runtimeDirectory.appendingPathComponent(externalArtifactSourceURL.lastPathComponent)
            _ = try copyAssetIfNeeded(from: externalArtifactSourceURL, to: destination, fileManager: fileManager)
            diagnostics.append("[build] runtime.externalArtifact=\(destination.lastPathComponent)")
        }
        let manifestJSON = try runtimeManifestJSON(
            configJSON: configJSON,
            structureDataBytes: structureData?.count ?? 0,
            requiredAssets: requiredAssets,
            requiresRDKit: requiresRDKit
        )
        try Data(manifestJSON.utf8)
            .write(to: runtimeDirectory.appendingPathComponent("manifest.json"), options: [.atomic])
        return RuntimePreview(runtimeDirectory: runtimeDirectory, indexURL: indexURL, readAccessURL: previewsDirectory)
    }

    private static func runtimeManifestJSON(
        configJSON: String,
        structureDataBytes: Int,
        requiredAssets: [String],
        requiresRDKit: Bool
    ) throws -> String {
        let config = (try? JSONSerialization.jsonObject(with: Data(configJSON.utf8))) as? [String: Any] ?? [:]
        var manifest: [String: Any] = [
            "schemaVersion": 1,
            "createdAtMs": Int(Date().timeIntervalSince1970 * 1000),
            "complete": true,
            "host": "quicklook",
            "renderer": config["renderer"] as? String ?? config["mode"] as? String ?? "unknown",
            "sourceExtension": config["sourceExtension"] as? String ?? config["format"] as? String ?? "unknown",
            "documentId": config["documentId"] as? String ?? config["previewRequestID"] as? String ?? config["requestID"] as? String ?? "unknown",
            "byteCount": config["byteCount"] as? Int ?? structureDataBytes,
            "previewByteCount": config["previewByteCount"] as? Int ?? structureDataBytes,
            "requiredAssets": requiredAssets,
            "requiresRDKit": requiresRDKit
        ]
        if let externalArtifact = config["externalArtifact"] as? [String: Any] {
            manifest["externalArtifactType"] = externalArtifact["type"] as? String ?? "unknown"
        }
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        guard let json = String(data: data, encoding: .utf8) else { throw PreviewError.couldNotCreatePreviewConfig }
        return json + "\n"
    }

    static func configJSONWithRequestID(_ configJSON: String, requestID: String) throws -> String {
        let data = Data(configJSON.utf8)
        var payload = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        payload["previewRequestID"] = requestID
        payload["rdkitWasmPath"] = "../assets/rdkit/RDKit_minimal.wasm"
        let nextData = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard let json = String(data: nextData, encoding: .utf8) else { throw PreviewError.couldNotCreatePreviewConfig }
        return json
    }

    static func elapsedMs(since started: Date) -> Int {
        max(0, Int(Date().timeIntervalSince(started) * 1000))
    }

    private static func pruneRuntimePreviews(
        in previewsDirectory: URL,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .contentModificationDateKey]
        guard let contents = try? fileManager.contentsOfDirectory(at: previewsDirectory, includingPropertiesForKeys: Array(keys)) else { return }
        let cutoff = Date().addingTimeInterval(-6 * 60 * 60)
        let previewDirectories = contents.compactMap { url -> (url: URL, modified: Date)? in
            guard url.lastPathComponent != "assets",
                  let values = try? url.resourceValues(forKeys: keys),
                  values.isDirectory == true else {
                return nil
            }
            return (url, values.contentModificationDate ?? .distantPast)
        }
        let oldDirectories = previewDirectories.filter { $0.modified < cutoff }
        let overflowDirectories = previewDirectories
            .sorted { $0.modified > $1.modified }
            .dropFirst(24)
        var removed = 0
        var removedPaths = Set<String>()
        for entry in oldDirectories + overflowDirectories {
            guard removedPaths.insert(entry.url.path).inserted else { continue }
            if (try? fileManager.removeItem(at: entry.url)) != nil { removed += 1 }
        }
        if removed > 0 {
            diagnostics.append("[build] pruned.previewDirectories=\(removed)")
        }
    }

    private static let runtimeAssetLock = NSLock()

    static func ensureRuntimeAssets(
        bundledWebDirectory: URL,
        previewsDirectory: URL,
        requiredAssets: [String],
        requiresRDKit: Bool,
        fileManager: FileManager,
        diagnostics: inout [String]
    ) throws {
        runtimeAssetLock.lock()
        defer { runtimeAssetLock.unlock() }
        let assetsDirectory = previewsDirectory.appendingPathComponent("assets", isDirectory: true)
        try fileManager.createDirectory(at: assetsDirectory, withIntermediateDirectories: true)
        for assetName in requiredAssets {
            let source = bundledWebDirectory.appendingPathComponent(assetName)
            let destination = assetsDirectory.appendingPathComponent(assetName)
            let copied = try copyAssetIfNeeded(from: source, to: destination, fileManager: fileManager)
            let size = ((try? fileManager.attributesOfItem(atPath: destination.path)[.size]) as? NSNumber)?.intValue ?? -1
            diagnostics.append("[build] runtime.asset.\(assetName).exists=\(fileManager.fileExists(atPath: destination.path)) size=\(size) copied=\(copied)")
        }
        if requiresRDKit {
            let rdkitSource = bundledWebDirectory.appendingPathComponent("rdkit", isDirectory: true)
            if fileManager.fileExists(atPath: rdkitSource.path) {
                let rdkitDestination = assetsDirectory.appendingPathComponent("rdkit", isDirectory: true)
                let rdkitWasmScript = rdkitDestination.appendingPathComponent("rdkit-wasm.js")
                var inlinedBytes: Int?
                let copied = try copyDirectoryIfNeeded(
                    from: rdkitSource,
                    to: rdkitDestination,
                    fileManager: fileManager,
                    requiresUpdate: !fileManager.fileExists(atPath: rdkitWasmScript.path)
                ) { stagedDirectory in
                    let stagedWasm = stagedDirectory.appendingPathComponent("RDKit_minimal.wasm")
                    let stagedScript = stagedDirectory.appendingPathComponent("rdkit-wasm.js")
                    let wasmData = try Data(contentsOf: stagedWasm)
                    try Data("window.BuretteRDKitWasmBase64 = \"\(wasmData.base64EncodedString())\";\n".utf8)
                        .write(to: stagedScript, options: [.atomic])
                    inlinedBytes = wasmData.count
                }
                if let inlinedBytes {
                    diagnostics.append("[build] runtime.asset.rdkit.wasm.inlineBytes=\(inlinedBytes)")
                } else if !fileManager.fileExists(atPath: rdkitWasmScript.path) {
                    let rdkitWasm = rdkitDestination.appendingPathComponent("RDKit_minimal.wasm")
                    let wasmData = try Data(contentsOf: rdkitWasm)
                    try Data("window.BuretteRDKitWasmBase64 = \"\(wasmData.base64EncodedString())\";\n".utf8)
                        .write(to: rdkitWasmScript, options: [.atomic])
                    diagnostics.append("[build] runtime.asset.rdkit.wasm.inlineBytes=\(wasmData.count)")
                }
                diagnostics.append("[build] runtime.asset.rdkit.exists=true copied=\(copied)")
            }
        }
    }

    static func runtimeAssets(for renderer: String, usesMesoscaleViewer: Bool = false) -> [String] {
        if usesMesoscaleViewer {
            return ["mesoscale.js", "mesoscale.css"]
        }
        if renderer == BuretteRendererMode.xyzrenderExternal {
            return ["viewer-runtime.css", "viewer-shell.js", "molstar.css"] + viewerScriptAssets
        }
        return [
            "viewer-runtime.css",
            "viewer-shell.js",
            "molstar.js",
            "molstar.css",
            "sdf-collection-scene.js",
            "polymer-pick.js",
            "scene-media.js",
            "atom-drag.js",
        ] + viewerScriptAssets
    }

    // Loaded in this order by the inline viewer HTML. Keep in sync with the
    // script tags in PreviewExtension/Web/index.html: viewer.js calls these
    // helpers directly, so a missing one aborts the preview at startup.
    private static let viewerScriptAssets = [
        "burette-agent.js",
        "trajectory-smoothing.js",
        "molstar-preset-preview-controller.js",
        "superposition-panel.js",
        "molecule-preview-interactions.js",
        "renderer-view-state.js",
        "color-picker.js",
        "viewer-react.js",
        "sequence-panel.js",
        "native-viewer-menus.js",
        "scene-file-actions.js",
        "geometry-preview.js",
        "svg-sanitizer.js",
        "viewer.js",
    ]

    static var viewerScriptTags: String {
        viewerScriptAssets.map { "<script src=\"../assets/\($0)\"></script>" }.joined(separator: "\n  ")
    }

    private static func copyAssetIfNeeded(from source: URL, to destination: URL, fileManager: FileManager) throws -> Bool {
        if try fileExistsAndMatches(source: source, destination: destination, fileManager: fileManager) {
            return false
        }
        try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporaryURL = destination
            .deletingLastPathComponent()
            .appendingPathComponent(".\(destination.lastPathComponent).\(UUID().uuidString).tmp")
        try? fileManager.removeItem(at: temporaryURL)
        defer { try? fileManager.removeItem(at: temporaryURL) }
        try fileManager.copyItem(at: source, to: temporaryURL)
        if fileManager.fileExists(atPath: destination.path) {
            _ = try fileManager.replaceItemAt(destination, withItemAt: temporaryURL)
        } else {
            do {
                try fileManager.moveItem(at: temporaryURL, to: destination)
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == CocoaError.fileWriteFileExists.rawValue {
                _ = try fileManager.replaceItemAt(destination, withItemAt: temporaryURL)
            }
        }
        return true
    }

    private static func copyDirectoryIfNeeded(
        from source: URL,
        to destination: URL,
        fileManager: FileManager,
        requiresUpdate: Bool = false,
        prepareStaging: ((URL) throws -> Void)? = nil
    ) throws -> Bool {
        if !requiresUpdate, try directoryExistsAndMatches(source: source, destination: destination, fileManager: fileManager) {
            return false
        }
        try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporaryURL = destination
            .deletingLastPathComponent()
            .appendingPathComponent(".\(destination.lastPathComponent).\(UUID().uuidString).tmp", isDirectory: true)
        try? fileManager.removeItem(at: temporaryURL)
        defer { try? fileManager.removeItem(at: temporaryURL) }
        try fileManager.copyItem(at: source, to: temporaryURL)
        try prepareStaging?(temporaryURL)
        if fileManager.fileExists(atPath: destination.path) {
            _ = try fileManager.replaceItemAt(destination, withItemAt: temporaryURL)
        } else {
            do {
                try fileManager.moveItem(at: temporaryURL, to: destination)
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == CocoaError.fileWriteFileExists.rawValue {
                _ = try fileManager.replaceItemAt(destination, withItemAt: temporaryURL)
            }
        }
        return true
    }

    private static func fileExistsAndMatches(source: URL, destination: URL, fileManager: FileManager) throws -> Bool {
        guard fileManager.fileExists(atPath: destination.path) else { return false }
        let sourceAttributes = try fileManager.attributesOfItem(atPath: source.path)
        let destinationAttributes = try fileManager.attributesOfItem(atPath: destination.path)
        return (sourceAttributes[.size] as? NSNumber)?.int64Value == (destinationAttributes[.size] as? NSNumber)?.int64Value &&
            sourceAttributes[.modificationDate] as? Date == destinationAttributes[.modificationDate] as? Date
    }

    private static func directoryExistsAndMatches(source: URL, destination: URL, fileManager: FileManager) throws -> Bool {
        guard fileManager.fileExists(atPath: destination.path) else { return false }
        for name in ["RDKit_minimal.js", "RDKit_minimal.wasm"] {
            let sourceFile = source.appendingPathComponent(name)
            let destinationFile = destination.appendingPathComponent(name)
            if !(try fileExistsAndMatches(source: sourceFile, destination: destinationFile, fileManager: fileManager)) {
                return false
            }
        }
        return true
    }

    static func fileSize(for url: URL, fileManager: FileManager) throws -> Int64 {
        let attrs = try fileManager.attributesOfItem(atPath: url.path)
        return (attrs[.size] as? NSNumber)?.int64Value ?? 0
    }

    static func previewSourceFingerprint(for url: URL) -> PreviewSourceFingerprint? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
        let size = (attributes[.size] as? NSNumber)?.int64Value ?? 0
        let modifiedAt = (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let fileID = (attributes[.systemFileNumber] as? NSNumber)?.int64Value
        return PreviewSourceFingerprint(fileID: fileID, size: size, modifiedAt: modifiedAt)
    }


    // MARK: - Bundled Web Assets & iCloud Availability

    static func locateBundledWebDirectory(fileManager: FileManager, diagnostics: inout [String]) throws -> URL {
        let bundles = [Bundle.main, Bundle(for: PreviewViewController.self)]
        let candidates = bundles.compactMap { bundle -> URL? in
            diagnostics.append("[build] bundle.candidate=\(bundle.bundlePath) resourceURL=\(bundle.resourceURL?.path ?? "nil")")
            return bundle.resourceURL?.appendingPathComponent("Web", isDirectory: true)
        }

        for candidate in candidates {
            diagnostics.append("[build] checking.webDirectory=\(candidate.path) exists=\(fileManager.fileExists(atPath: candidate.path))")
            if fileManager.fileExists(atPath: candidate.path) { return candidate }
        }
        let debugDescription = candidates.map(\.path).joined(separator: "\n")
        throw PreviewError.missingWebDirectory(debugDescription.isEmpty ? "no resource bundle candidates" : debugDescription)
    }

    static func validateVendoredWebAssets(in webDirectory: URL, fileManager: FileManager, diagnostics: inout [String]) throws {
        let required = viewerScriptAssets + ["viewer-shell.js", "molstar.js", "molstar.css", "viewer-runtime.css"]
        for name in required {
            let url = webDirectory.appendingPathComponent(name)
            let exists = fileManager.fileExists(atPath: url.path)
            let size = ((try? fileManager.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?.intValue ?? -1
            diagnostics.append("[build] asset.\(name).exists=\(exists) size=\(size)")
            guard exists else { throw PreviewError.missingWebAsset(name) }
        }
        let molstarURL = webDirectory.appendingPathComponent("molstar.js")
        let attributes = try fileManager.attributesOfItem(atPath: molstarURL.path)
        let size = (attributes[.size] as? NSNumber)?.intValue ?? 0
        if size < 1024 * 1024 { throw PreviewError.molstarAssetsNotVendored(size) }
    }

    static func validateVendoredMoleculeGridAssets(in webDirectory: URL, fileManager: FileManager, diagnostics: inout [String]) throws {
        let required = [
            "viewer-react.js",
            "grid-ui.js",
            "grid-viewer.js",
            "grid.css",
            "rdkit/RDKit_minimal.js",
            "rdkit/RDKit_minimal.wasm"
        ]
        for name in required {
            let url = webDirectory.appendingPathComponent(name)
            let exists = fileManager.fileExists(atPath: url.path)
            let size = ((try? fileManager.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?.intValue ?? -1
            diagnostics.append("[build] grid.asset.\(name).exists=\(exists) size=\(size)")
            guard exists else {
                throw PreviewError.couldNotCreateRuntimePreview("Missing vendored molecule grid asset: \(name). Run bun install --ignore-scripts && bun run vendor:rdkit")
            }
        }
    }

    // Everything in an iCloud-synced Desktop or Documents folder is ubiquitous,
    // and the Quick Look sandbox does not always get a downloading status for it.
    // Only a dataless file is really missing its bytes, so anything else opens.
    static func ensureUbiquitousFileIsAvailable(_ url: URL, fileManager: FileManager) throws {
        let values = try? url.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
        // Quick Look's sandbox can see that a file lives in iCloud without seeing its
        // download status; an unknown status is read as-is.
        guard values?.isUbiquitousItem == true, values?.ubiquitousItemDownloadingStatus != nil else { return }
        if values?.ubiquitousItemDownloadingStatus == .current || values?.ubiquitousItemDownloadingStatus == .downloaded { return }
        if !isDataless(url) { return }
        try? fileManager.startDownloadingUbiquitousItem(at: url)
        for _ in 0..<50 {
            let nextValues = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
            if nextValues?.ubiquitousItemDownloadingStatus == .current || nextValues?.ubiquitousItemDownloadingStatus == .downloaded { return }
            if !isDataless(url) { return }
            Thread.sleep(forTimeInterval: 0.1)
        }
        throw PreviewError.ubiquitousFileNotDownloaded(url.lastPathComponent)
    }

    private static func isDataless(_ url: URL) -> Bool {
        let datalessFlag: UInt32 = 0x4000_0000 // SF_DATALESS
        var info = stat()
        guard stat(url.path, &info) == 0 else { return false }
        return info.st_flags & datalessFlag != 0
    }

}
