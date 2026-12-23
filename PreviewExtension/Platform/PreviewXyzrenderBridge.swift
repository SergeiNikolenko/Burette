import CryptoKit
import Foundation

// MARK: - Paired Cube & Default xyzrender Input

extension PreviewViewController {
    static func defaultCubeXyzrenderInput(fileURL: URL, data: Data, fileExtension: String) -> DefaultCubeXyzrenderInput? {
        guard ["cub", "cube"].contains(fileExtension.lowercased()) else { return nil }
        let text = decodeText(data)
        let descriptor = cubeDescriptor(text: text, fileURL: fileURL)
        var inputData = data
        var sourceFilename = fileURL.lastPathComponent
        let controls: [String: Any]
        let surfaceMode: String?
        if descriptor.contains("electrostatic potential") || descriptor.contains("_esp") {
            if let densityURL = pairedDensityCubeURL(fileURL), let densityData = try? Data(contentsOf: densityURL), !densityData.isEmpty {
                inputData = densityData
                sourceFilename = densityURL.lastPathComponent
                controls = [
                    "extraArguments": [
                        "--esp",
                        quoteCommandToken(fileURL.path),
                        "--cbar",
                        "--opacity",
                        "0.5",
                        "--surface-style",
                        "solid"
                    ].joined(separator: " ")
                ]
            } else {
                controls = ["fieldMode": "esp", "fieldOpacity": 0.5, "fieldSurfaceStyle": "solid"]
            }
            surfaceMode = "esp"
        } else if descriptor.contains("molecular orbital") || descriptor.contains("_homo") || descriptor.contains("_lumo") {
            controls = ["fieldMode": "mo", "fieldOpacity": 0.62, "fieldSurfaceStyle": "solid"]
            surfaceMode = "mo"
        } else if isNCISurfaceCubeDescriptor(descriptor) {
            if let fieldURL = pairedNCIFieldCubeURL(fileURL), let fieldData = try? Data(contentsOf: fieldURL), !fieldData.isEmpty {
                inputData = fieldData
                sourceFilename = fieldURL.lastPathComponent
                controls = [
                    "extraArguments": cubeSurfaceArguments([
                        "--nci-surf",
                        quoteCommandToken(fileURL.path)
                    ] + nciIsoArguments(for: fileURL) + [
                        "--opacity",
                        "0.45",
                        "--surface-style",
                        "solid"
                    ])
                ]
                surfaceMode = "nci"
            } else {
                controls = ["fieldMode": "density", "fieldIso": 0.3, "fieldOpacity": 0.45, "fieldSurfaceStyle": "solid"]
                surfaceMode = "density"
            }
        } else if let surfaceURL = pairedNCISurfaceCubeURL(fileURL) {
            controls = [
                "extraArguments": cubeSurfaceArguments([
                    "--nci-surf",
                    quoteCommandToken(surfaceURL.path)
                ] + nciIsoArguments(for: surfaceURL) + [
                    "--opacity",
                    "0.45",
                    "--surface-style",
                    "solid"
                ])
            ]
            surfaceMode = "nci"
        } else {
            controls = ["fieldMode": "density", "fieldOpacity": 0.45, "fieldSurfaceStyle": "solid"]
            surfaceMode = "density"
        }
        return DefaultCubeXyzrenderInput(data: inputData, sourceFilename: sourceFilename, controls: controls, surfaceMode: surfaceMode)
    }

    private static func cubeSurfaceArguments(_ values: [String]) -> String {
        values.joined(separator: " ")
    }

    private static func cubeDescriptor(text: String, fileURL: URL) -> String {
        var descriptor = fileURL.lastPathComponent.lowercased()
        for line in text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).prefix(2) {
            descriptor += "\n\(line.lowercased())"
        }
        return descriptor
    }

    private static func isNCISurfaceCubeDescriptor(_ descriptor: String) -> Bool {
        descriptor.contains("reduced density gradient") ||
            descriptor.contains("rdg") ||
            descriptor.contains("_grad") ||
            descriptor.contains("-grad") ||
            descriptor.contains("_dg_") ||
            descriptor.contains("-dg_") ||
            descriptor.contains("_dg-") ||
            descriptor.contains("-dg-")
    }

    private static func pairedDensityCubeURL(_ fileURL: URL) -> URL? {
        pairedCubeURL(fileURL, replacements: [
            ("_esp.cube", "_dens.cube"),
            ("_esp.cube", "_density.cube"),
            ("-esp.cube", "-dens.cube"),
            ("-esp.cube", "-density.cube"),
            ("_esp.cub", "_dens.cub"),
            ("_esp.cub", "_density.cub"),
            ("-esp.cub", "-dens.cub"),
            ("-esp.cub", "-density.cub")
        ])
    }

    private static func pairedNCIFieldCubeURL(_ fileURL: URL) -> URL? {
        pairedCubeURL(fileURL, replacements: [
            ("_grad.cube", "_dens.cube"),
            ("_grad.cube", "_density.cube"),
            ("-grad.cube", "-dens.cube"),
            ("-grad.cube", "-density.cube"),
            ("_grad.cub", "_dens.cub"),
            ("_grad.cub", "_density.cub"),
            ("-grad.cub", "-dens.cub"),
            ("-grad.cub", "-density.cub"),
            ("_dg_inter.cub", "_sl2r.cub"),
            ("_dg_intra.cub", "_sl2r.cub"),
            ("-dg_inter.cub", "-sl2r.cub"),
            ("-dg_intra.cub", "-sl2r.cub"),
            ("_dg_inter.cube", "_sl2r.cube"),
            ("_dg_intra.cube", "_sl2r.cube"),
            ("-dg_inter.cube", "-sl2r.cube"),
            ("-dg_intra.cube", "-sl2r.cube")
        ])
    }

    private static func pairedNCISurfaceCubeURL(_ fileURL: URL) -> URL? {
        pairedCubeURL(fileURL, replacements: [
            ("_dens.cube", "_grad.cube"),
            ("_density.cube", "_grad.cube"),
            ("-dens.cube", "-grad.cube"),
            ("-density.cube", "-grad.cube"),
            ("_dens.cub", "_grad.cub"),
            ("_density.cub", "_grad.cub"),
            ("-dens.cub", "-grad.cub"),
            ("-density.cub", "-grad.cub"),
            ("_sl2r.cub", "_dg_inter.cub"),
            ("_sl2r.cub", "_dg_intra.cub"),
            ("-sl2r.cub", "-dg_inter.cub"),
            ("-sl2r.cub", "-dg_intra.cub"),
            ("_sl2r.cube", "_dg_inter.cube"),
            ("_sl2r.cube", "_dg_intra.cube"),
            ("-sl2r.cube", "-dg_inter.cube"),
            ("-sl2r.cube", "-dg_intra.cube")
        ])
    }

    private static func pairedCubeURL(_ fileURL: URL, replacements: [(String, String)]) -> URL? {
        let name = fileURL.lastPathComponent
        let lower = name.lowercased()
        for (from, to) in replacements where lower.hasSuffix(from) {
            let prefix = String(name.prefix(name.count - from.count))
            let candidate = fileURL.deletingLastPathComponent().appendingPathComponent(prefix + to)
            if candidate != fileURL {
                var info = stat()
                guard lstat(candidate.path, &info) == 0,
                      (info.st_flags & UInt32(SF_DATALESS)) == 0,
                      (info.st_mode & S_IFMT) == S_IFREG else {
                    continue
                }
                let limit = BuretteCoreBridge.quickLookSizeLimit(fileExtension: structurePathExtension(for: candidate))
                    ?? Int64(25 * 1024 * 1024)
                if Int64(info.st_size) <= limit {
                    return candidate
                }
            }
        }
        return nil
    }

    private static func nciIsoArguments(for url: URL) -> [String] {
        let name = url.deletingPathExtension().lastPathComponent.lowercased()
        if name.contains("dg_intra") || name.contains("dg-intra") { return ["--iso", "0.2"] }
        if name.contains("dg_inter") || name.contains("dg-inter") { return ["--iso", "0.005"] }
        return ["--iso", "0.3"]
    }

    private static func quoteCommandToken(_ value: String) -> String {
        if value.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "/._-+=:".contains($0)) }) {
            return value
        }
        return "\"\(value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\""))\""
    }

}

struct PreviewExternalXyzrenderArtifact {
    let relativePath: String
    let inlineSvg: String
    let outputType: String
    let preset: String
    let configArgument: String
    let surfaceMode: String?
    let usedOrientationRef: Bool
    let elapsedMs: Int
    let log: String
    let cacheKey: String
    let cacheHit: Bool
}


// MARK: - In-Process Embedded xyzrender Bridge

enum PreviewExternalXyzrenderWorker {
    private static let cacheMaxAge: TimeInterval = 14 * 24 * 60 * 60
    private static let cacheMaxEntries = 96
    private static let cacheMaxBytes: UInt64 = 256 * 1024 * 1024

    static func render(
        inputData: Data,
        sourceFilename: String,
        outputDirectory: URL,
        preset: String,
        customConfigPath: String,
        transparent: Bool,
        extraArguments: String,
        orientationRefText: String?,
        controls: [String: Any]?,
        surfaceMode: String?
    ) throws -> PreviewExternalXyzrenderArtifact {
        let fileManager = FileManager.default
        let inputURL = outputDirectory.appendingPathComponent(safeInputFilename(sourceFilename))
        let outputURL = outputDirectory.appendingPathComponent("xyzrender.svg")
        let logURL = outputDirectory.appendingPathComponent("xyzrender.log")
        try? fileManager.removeItem(at: outputURL)
        try? fileManager.removeItem(at: logURL)
        try inputData.write(to: inputURL, options: [.atomic])

        var diagnostics: [String] = []
        guard let runtime = bundledPythonRuntime(diagnostics: &diagnostics) else {
            throw PreviewExternalXyzrenderError.missingRuntime(diagnostics: diagnostics.joined(separator: "; "))
        }

        let safePreset = BuretteXyzrenderPreset.normalize(preset)
        let normalizedControls = normalizedControls(controls ?? [:])
        let configArgument = resolveConfigArgument(
            preset: safePreset,
            customConfigPath: normalizedControls["customConfigPath"] as? String ?? customConfigPath
        )
        let effectivePreset = safePreset == "custom" && configArgument == "default" ? "default" : safePreset
        let effectiveTransparent = (normalizedControls["transparentBackground"] as? Bool) == true || transparent
        let effectiveExtraArguments = sanitizedExtraArguments(
            (normalizedControls["extraArguments"] as? String) ?? extraArguments,
            stripFieldArguments: normalizedControls["fieldMode"] != nil
        )
        let cacheKey = xyzrenderCacheKey(
            inputData: inputData,
            sourceFilename: sourceFilename,
            preset: safePreset,
            configArgument: configArgument,
            controls: normalizedControls,
            transparent: effectiveTransparent,
            extraArguments: effectiveExtraArguments,
            orientationRefText: orientationRefText,
            executablePath: runtime.cacheKeyPath
        )
        if let cacheEntry = cacheEntryURL(for: cacheKey) {
            pruneCache(cacheEntry.deletingLastPathComponent())
            if let cached = try cachedArtifact(
                entry: cacheEntry,
                outputURL: outputURL,
                logURL: logURL,
                preset: effectivePreset,
                configArgument: configArgument,
                surfaceMode: surfaceMode,
                usedOrientationRef: normalizedOrientationRef(orientationRefText) != nil,
                cacheKey: cacheKey
            ) {
                return cached
            }
        }

        var arguments = ["-o", outputURL.path, "--config", configArgument]
        let orientationRefURL = try writeOrientationRef(orientationRefText, outputDirectory: outputDirectory)
        if let orientationRefURL {
            arguments += ["--ref", orientationRefURL.path]
        }
        if effectiveTransparent {
            arguments.append("--transparent")
        }
        arguments.append(inputURL.path)
        arguments += cliArguments(from: normalizedControls, inputPath: inputURL.path, preset: safePreset)
        arguments += effectiveExtraArguments

        let started = Date()
        let extensionBundle = Bundle(for: PreviewViewController.self).bundleURL
        let status = try EmbeddedXyzrender.render(
            extensionBundle: extensionBundle,
            pythonHome: runtime.pythonHome.path,
            sitePackages: runtime.sitePackages.path,
            sourceURL: inputURL,
            arguments: arguments,
            logURL: logURL
        )

        let logData = (try? Data(contentsOf: logURL)) ?? Data()
        let log = String(data: logData, encoding: .utf8) ?? String(decoding: logData, as: UTF8.self)
        guard status == 0 else {
            throw PreviewExternalXyzrenderError.failed(status: status, log: log)
        }
        guard fileManager.fileExists(atPath: outputURL.path) else {
            throw PreviewExternalXyzrenderError.missingOutput
        }
        let inlineSvg = try String(contentsOf: outputURL, encoding: .utf8)
        let elapsedMs = Int(Date().timeIntervalSince(started) * 1000)
        let artifact = PreviewExternalXyzrenderArtifact(
            relativePath: "xyzrender.svg",
            inlineSvg: inlineSvg,
            outputType: "svg",
            preset: effectivePreset,
            configArgument: configArgument,
            surfaceMode: surfaceMode,
            usedOrientationRef: orientationRefURL != nil,
            elapsedMs: elapsedMs,
            log: log,
            cacheKey: cacheKey,
            cacheHit: false
        )
        if let cacheEntry = cacheEntryURL(for: cacheKey) {
            try? writeCacheEntry(cacheEntry, outputURL: outputURL, logURL: logURL, elapsedMs: elapsedMs)
        }
        return artifact
    }

    // MARK: - Artifact Cache & Input Staging

    private static func safeInputFilename(_ filename: String) -> String {
        let ext = URL(fileURLWithPath: filename).pathExtension
        return ext.isEmpty ? "input.xyz" : "input.\(ext)"
    }

    private static func writeOrientationRef(_ text: String?, outputDirectory: URL) throws -> URL? {
        guard let text = normalizedOrientationRef(text) else { return nil }
        let url = outputDirectory.appendingPathComponent("xyzrender-orientation-ref.xyz")
        try Data(text.utf8).write(to: url, options: [.atomic])
        return url
    }

    private static func normalizedOrientationRef(_ text: String?) -> String? {
        guard let text, !text.isEmpty else { return nil }
        return text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
    }

    private static func cacheEntryURL(for key: String) -> URL? {
        guard let cacheRoot = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return cacheRoot
            .appendingPathComponent("Burette", isDirectory: true)
            .appendingPathComponent("xyzrender-cache", isDirectory: true)
            .appendingPathComponent(key, isDirectory: true)
    }

    private static func cachedArtifact(
        entry: URL,
        outputURL: URL,
        logURL: URL,
        preset: String,
        configArgument: String,
        surfaceMode: String?,
        usedOrientationRef: Bool,
        cacheKey: String
    ) throws -> PreviewExternalXyzrenderArtifact? {
        let fileManager = FileManager.default
        let cachedSvg = entry.appendingPathComponent("xyzrender.svg")
        let cachedLog = entry.appendingPathComponent("log.txt")
        guard fileManager.fileExists(atPath: cachedSvg.path) else { return nil }
        let attributes = try fileManager.attributesOfItem(atPath: cachedSvg.path)
        if let modified = attributes[.modificationDate] as? Date,
           Date().timeIntervalSince(modified) > cacheMaxAge {
            try? fileManager.removeItem(at: entry)
            return nil
        }
        try copyItemReplacingExisting(from: cachedSvg, to: outputURL)
        if fileManager.fileExists(atPath: cachedLog.path) {
            try? copyItemReplacingExisting(from: cachedLog, to: logURL)
        }
        let inlineSvg = try String(contentsOf: outputURL, encoding: .utf8)
        let log = (try? String(contentsOf: cachedLog, encoding: .utf8)) ?? ""
        return PreviewExternalXyzrenderArtifact(
            relativePath: "xyzrender.svg",
            inlineSvg: inlineSvg,
            outputType: "svg",
            preset: preset,
            configArgument: configArgument,
            surfaceMode: surfaceMode,
            usedOrientationRef: usedOrientationRef,
            elapsedMs: 0,
            log: log,
            cacheKey: cacheKey,
            cacheHit: true
        )
    }

    private static func writeCacheEntry(_ entry: URL, outputURL: URL, logURL: URL, elapsedMs: Int) throws {
        let fileManager = FileManager.default
        let parent = entry.deletingLastPathComponent()
        try fileManager.createDirectory(at: parent, withIntermediateDirectories: true)
        let staged = parent.appendingPathComponent(".\(entry.lastPathComponent).\(UUID().uuidString).tmp", isDirectory: true)
        try fileManager.createDirectory(at: staged, withIntermediateDirectories: true)
        defer { try? fileManager.removeItem(at: staged) }
        try fileManager.copyItem(at: outputURL, to: staged.appendingPathComponent("xyzrender.svg"))
        if fileManager.fileExists(atPath: logURL.path) {
            try? fileManager.copyItem(at: logURL, to: staged.appendingPathComponent("log.txt"))
        }
        let metadata: [String: Any] = [
            "elapsedMs": elapsedMs,
            "cachedAtMs": Int(Date().timeIntervalSince1970 * 1000)
        ]
        if let data = try? JSONSerialization.data(withJSONObject: metadata, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: staged.appendingPathComponent("meta.json"), options: [.atomic])
        }
        if fileManager.fileExists(atPath: entry.path) {
            _ = try fileManager.replaceItemAt(entry, withItemAt: staged)
        } else {
            do {
                try fileManager.moveItem(at: staged, to: entry)
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == CocoaError.fileWriteFileExists.rawValue {
                _ = try fileManager.replaceItemAt(entry, withItemAt: staged)
            }
        }
    }

    private static func pruneCache(_ cacheDirectory: URL) {
        let fileManager = FileManager.default
        guard let entries = try? fileManager.contentsOfDirectory(
            at: cacheDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey, .totalFileAllocatedSizeKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        var rows: [(url: URL, modified: Date, bytes: UInt64)] = []
        for entry in entries {
            let svg = entry.appendingPathComponent("xyzrender.svg")
            guard fileManager.fileExists(atPath: svg.path) else {
                try? fileManager.removeItem(at: entry)
                continue
            }
            let modified = (try? svg.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            if Date().timeIntervalSince(modified) > cacheMaxAge {
                try? fileManager.removeItem(at: entry)
                continue
            }
            rows.append((entry, modified, directorySize(entry)))
        }
        rows.sort { $0.modified < $1.modified }
        var totalBytes = rows.reduce(UInt64(0)) { $0 + $1.bytes }
        let overflow = max(0, rows.count - cacheMaxEntries)
        for row in rows.prefix(overflow) {
            try? fileManager.removeItem(at: row.url)
            totalBytes = totalBytes > row.bytes ? totalBytes - row.bytes : 0
        }
        for row in rows.dropFirst(overflow) where totalBytes > cacheMaxBytes {
            try? fileManager.removeItem(at: row.url)
            totalBytes = totalBytes > row.bytes ? totalBytes - row.bytes : 0
        }
    }

    private static func copyItemReplacingExisting(from source: URL, to destination: URL) throws {
        let fileManager = FileManager.default
        try? fileManager.removeItem(at: destination)
        try fileManager.copyItem(at: source, to: destination)
    }

    private static func directorySize(_ url: URL) -> UInt64 {
        let fileManager = FileManager.default
        guard let enumerator = fileManager.enumerator(at: url, includingPropertiesForKeys: [.totalFileAllocatedSizeKey]) else {
            return 0
        }
        var total: UInt64 = 0
        for case let item as URL in enumerator {
            total += UInt64((try? item.resourceValues(forKeys: [.totalFileAllocatedSizeKey]).totalFileAllocatedSize) ?? 0)
        }
        return total
    }

    private static func xyzrenderCacheKey(
        inputData: Data,
        sourceFilename: String,
        preset: String,
        configArgument: String,
        controls: [String: Any],
        transparent: Bool,
        extraArguments: [String],
        orientationRefText: String?,
        executablePath: String
    ) -> String {
        let executableURL = URL(fileURLWithPath: executablePath)
        let executableAttributes = (try? FileManager.default.attributesOfItem(atPath: executablePath)) ?? [:]
        let executableModified = (executableAttributes[.modificationDate] as? Date)?.timeIntervalSince1970
        let executableSize = executableAttributes[.size] as? NSNumber
        let payload: [String: Any] = [
            "version": 1,
            "sourceFilename": sourceFilename,
            "inputSha256": sha256Hex(inputData),
            "orientationRefSha256": normalizedOrientationRef(orientationRefText).map { sha256Hex(Data($0.utf8)) } as Any,
            "preset": preset,
            "configArgument": configArgument,
            "controls": controls,
            "transparent": transparent,
            "extraArguments": extraArguments,
            "executablePath": executableURL.standardizedFileURL.path,
            "executableSize": executableSize?.uint64Value as Any,
            "executableModifiedMs": executableModified.map { Int($0 * 1000) } as Any,
            "xyzrenderVersion": NSNull()
        ]
        let data = (try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])) ?? Data()
        return sha256Hex(data)
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }


    // MARK: - Bundled Python Runtime Discovery

    private struct BundledXyzrenderRuntime {
        let pythonHome: URL
        let sitePackages: URL
        let cacheKeyPath: String
    }

    private static func bundledPythonRuntime(diagnostics: inout [String]) -> BundledXyzrenderRuntime? {
        for url in bundledExecutableStartURLs() {
            if let runtime = bundledPythonRuntime(startingAt: url, diagnostics: &diagnostics) {
                return runtime
            }
        }
        return nil
    }

    private static func bundledPythonRuntime(startingAt bundleURL: URL, diagnostics: inout [String]) -> BundledXyzrenderRuntime? {
        let fileManager = FileManager.default
        var current = bundleURL.standardizedFileURL
        for _ in 0..<8 {
            let candidate = current
                .appendingPathComponent("Contents", isDirectory: true)
                .appendingPathComponent("Resources", isDirectory: true)
                .appendingPathComponent("xyzrender-runtime", isDirectory: true)
                .appendingPathComponent("bin", isDirectory: true)
                .appendingPathComponent("xyzrender", isDirectory: false)
                .path
            let wrapperExists = fileManager.fileExists(atPath: candidate)
            if diagnostics.count < 12 {
                diagnostics.append(candidateDiagnostic(path: candidate, label: "bundled"))
            }
            if wrapperExists {
                if let paths = bundledPythonPaths(for: candidate) {
                    return BundledXyzrenderRuntime(
                        pythonHome: paths.pythonHome,
                        sitePackages: paths.sitePackages,
                        cacheKeyPath: candidate
                    )
                }
                if diagnostics.count < 12 {
                    diagnostics.append(bundledPythonDiagnostic(for: candidate))
                }
            }
            let parent = current.deletingLastPathComponent()
            if parent.path == current.path { break }
            current = parent
        }
        return nil
    }

    private static func bundledExecutableStartURLs() -> [URL] {
        var urls: [URL] = []
        for bundle in [Bundle(for: PreviewViewController.self), Bundle.main] {
            urls.append(bundle.bundleURL)
            if let resourceURL = bundle.resourceURL { urls.append(resourceURL) }
            if let executableURL = bundle.executableURL { urls.append(executableURL) }
        }
        if let argument0 = ProcessInfo.processInfo.arguments.first, !argument0.isEmpty {
            urls.append(URL(fileURLWithPath: argument0))
        }
        var seen = Set<String>()
        return urls.compactMap { url in
            let path = url.standardizedFileURL.path
            guard !seen.contains(path) else { return nil }
            seen.insert(path)
            return url
        }
    }


    private static func candidateDiagnostic(path: String, label: String) -> String {
        let fileManager = FileManager.default
        return "\(label)=\(path) exists=\(fileManager.fileExists(atPath: path)) executable=\(fileManager.isExecutableFile(atPath: path))"
    }

    private struct BundledXyzrenderPythonPaths {
        let python: URL
        let pythonHome: URL
        let sitePackages: URL
    }


    private static func bundledPythonPaths(for executablePath: String) -> BundledXyzrenderPythonPaths? {
        let fileManager = FileManager.default
        let executableURL = URL(fileURLWithPath: executablePath)
        guard executableURL.lastPathComponent == "xyzrender" else { return nil }
        let runtimeRoot = executableURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        guard runtimeRoot.lastPathComponent == "xyzrender-runtime" else { return nil }
        let resources = runtimeRoot.deletingLastPathComponent()
        guard fileManager.fileExists(atPath: executablePath) else { return nil }
        guard let sitePackages = bundledSitePackages(in: runtimeRoot) else { return nil }
        guard let python = bundledPythonCandidates(appResources: resources).first(where: {
            fileManager.fileExists(atPath: $0.path)
        }) else { return nil }
        return BundledXyzrenderPythonPaths(
            python: python,
            pythonHome: bundledPythonHome(for: python),
            sitePackages: sitePackages
        )
    }

    private static func bundledPythonDiagnostic(for executablePath: String) -> String {
        let executableURL = URL(fileURLWithPath: executablePath)
        let runtimeRoot = executableURL
            .deletingLastPathComponent()
                .deletingLastPathComponent()
        let resources = runtimeRoot.deletingLastPathComponent()
        let sitePackages = bundledSitePackages(in: runtimeRoot)
            ?? runtimeRoot
                .appendingPathComponent("lib", isDirectory: true)
                .appendingPathComponent("python3.13", isDirectory: true)
                .appendingPathComponent("site-packages", isDirectory: true)
        let pythonDiagnostics = bundledPythonCandidates(appResources: resources)
            .enumerated()
            .map { index, python in candidateDiagnostic(path: python.path, label: "bundledPython\(index + 1)") }
        return (pythonDiagnostics + [
            candidateDiagnostic(path: sitePackages.path, label: "bundledSitePackages")
        ]).joined(separator: "; ")
    }

    private static func bundledPythonCandidates(appResources: URL) -> [URL] {
        var candidates: [URL] = []
        for bundle in [Bundle(for: PreviewViewController.self), Bundle.main] {
            if let resourceURL = bundle.resourceURL {
                candidates.append(resourceURL.appendingPathComponent("xyzrender-python3", isDirectory: false))
                candidates.append(bundledPythonURL(resources: resourceURL))
            }
            if let executableURL = bundle.executableURL {
                candidates.append(bundledPythonURL(resources: executableURL.deletingLastPathComponent()))
            }
        }
        candidates.append(bundledPythonURL(resources: appResources))
        var seen = Set<String>()
        return candidates.filter { seen.insert($0.standardizedFileURL.path).inserted }
    }

    private static func bundledPythonURL(resources: URL) -> URL {
        resources
            .appendingPathComponent("xyzrender-python", isDirectory: true)
            .appendingPathComponent("bin", isDirectory: true)
            .appendingPathComponent("python3", isDirectory: false)
    }

    private static func bundledPythonHome(for python: URL) -> URL {
        if python.lastPathComponent == "xyzrender-python3" {
            var current = python.deletingLastPathComponent()
            for _ in 0..<8 {
                let candidates = [
                    current.appendingPathComponent("xyzrender-python", isDirectory: true),
                    current
                        .appendingPathComponent("Resources", isDirectory: true)
                        .appendingPathComponent("xyzrender-python", isDirectory: true),
                    current
                        .appendingPathComponent("Contents", isDirectory: true)
                        .appendingPathComponent("Resources", isDirectory: true)
                        .appendingPathComponent("xyzrender-python", isDirectory: true)
                ]
                if let resourcesRoot = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
                    return resourcesRoot
                }
                let parent = current.deletingLastPathComponent()
                if parent.path == current.path { break }
                current = parent
            }
        }
        let pythonRoot = python
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        if pythonRoot.deletingLastPathComponent().lastPathComponent == "MacOS" {
            let resourcesRoot = pythonRoot
                .deletingLastPathComponent()
                .deletingLastPathComponent()
                .appendingPathComponent("Resources", isDirectory: true)
                .appendingPathComponent("xyzrender-python", isDirectory: true)
            if FileManager.default.fileExists(atPath: resourcesRoot.path) {
                return resourcesRoot
            }
        }
        return pythonRoot
    }

    private static func bundledSitePackages(in runtimeRoot: URL) -> URL? {
        let fileManager = FileManager.default
        let libDirectory = runtimeRoot.appendingPathComponent("lib", isDirectory: true)
        if let entries = try? fileManager.contentsOfDirectory(
            at: libDirectory,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) {
            for entry in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) where entry.lastPathComponent.hasPrefix("python") {
                let sitePackages = entry.appendingPathComponent("site-packages", isDirectory: true)
                if fileManager.fileExists(atPath: sitePackages.path) {
                    return sitePackages
                }
            }
        }
        // Quick Look can deny directory enumeration while allowing known bundle paths.
        for version in ["python3.14", "python3.13", "python3.12", "python3.11"] {
            let sitePackages = libDirectory
                .appendingPathComponent(version, isDirectory: true)
                .appendingPathComponent("site-packages", isDirectory: true)
            if fileManager.fileExists(atPath: sitePackages.path) {
                return sitePackages
            }
        }
        return findSitePackages(in: libDirectory, depth: 0)
    }


    private static func findSitePackages(in directory: URL, depth: Int) -> URL? {
        guard depth <= 2 else { return nil }
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else { return nil }
        for entry in entries {
            let isDirectory = (try? entry.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            guard isDirectory else { continue }
            if entry.lastPathComponent == "site-packages" { return entry }
        }
        guard depth < 2 else { return nil }
        for entry in entries {
            let isDirectory = (try? entry.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            guard isDirectory else { continue }
            if let found = findSitePackages(in: entry, depth: depth + 1) {
                return found
            }
        }
        return nil
    }


    // MARK: - Control Normalization & CLI Arguments

    private static func resolveConfigArgument(preset: String, customConfigPath: String) -> String {
        guard preset == "custom" else { return preset }
        let trimmed = customConfigPath.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "default" : trimmed
    }

    static func normalizedControls(_ value: [String: Any]) -> [String: Any] {
        var result: [String: Any] = [:]
        copyBoolean(value, key: "transparentBackground", into: &result)
        copyNumber(value, key: "canvasSize", into: &result)
        copyNumber(value, key: "atomScale", into: &result)
        copyNumber(value, key: "bondWidth", into: &result)
        copyNumber(value, key: "atomStrokeWidth", into: &result)
        copyText(value, key: "molColor", into: &result)
        copyBoolean(value, key: "gradients", into: &result)
        copyBoolean(value, key: "fog", into: &result)
        copyNumber(value, key: "fogStrength", into: &result)
        copyBoolean(value, key: "showVdw", into: &result)
        copyText(value, key: "vdwAtoms", into: &result)
        copyNumber(value, key: "vdwOpacity", into: &result)
        copyNumber(value, key: "vdwScale", into: &result)
        copyHullMode(value, into: &result)
        copyText(value, key: "hullAtoms", into: &result)
        copyNonNegativeNumber(value, key: "hullOpacity", into: &result)
        copyNonNegativeNumber(value, key: "poreOpacity", into: &result)
        copyBoolean(value, key: "hideBonds", into: &result)
        copyBoolean(value, key: "showCell", into: &result)
        copyBoolean(value, key: "showGhosts", into: &result)
        copyBoolean(value, key: "showAxes", into: &result)
        copyNumber(value, key: "cellWidth", into: &result)
        copyFieldMode(value, into: &result)
        copyNumber(value, key: "fieldIso", into: &result)
        copyNonNegativeNumber(value, key: "fieldOpacity", into: &result)
        copySurfaceStyle(value, into: &result)
        copyText(value, key: "fieldMoPositiveColor", into: &result)
        copyText(value, key: "fieldMoNegativeColor", into: &result)
        copyText(value, key: "fieldDensityColor", into: &result)
        copyText(value, key: "fieldCmapPalette", into: &result)
        copyFiniteNumber(value, key: "fieldCmapMin", into: &result)
        copyFiniteNumber(value, key: "fieldCmapMax", into: &result)
        copyText(value, key: "customConfigPath", into: &result)
        copyText(value, key: "extraArguments", into: &result)
        if let supercell = normalizeSupercell(value["supercell"]) {
            result["supercell"] = supercell
        }
        return result
    }

    private static func cliArguments(from controls: [String: Any], inputPath: String, preset: String) -> [String] {
        var arguments: [String] = []
        if let value = finitePositive(controls["canvasSize"]) {
            arguments += ["-S", formatCLI(value)]
        }
        if let value = finitePositive(controls["atomScale"]) {
            arguments += ["-a", formatCLI(value)]
        }
        if let value = finitePositive(controls["bondWidth"]) {
            arguments += ["-b", formatCLI(value)]
        }
        if let value = finitePositive(controls["atomStrokeWidth"]) {
            arguments += ["-s", formatCLI(value)]
        }
        if let value = controls["molColor"] as? String {
            arguments += ["--mol-color", value]
        }
        if let value = controls["gradients"] as? Bool {
            arguments.append(value ? "--grad" : "--no-grad")
        }
        if let value = controls["fog"] as? Bool {
            arguments.append(value ? "--fog" : "--no-fog")
        }
        if let value = finitePositive(controls["fogStrength"]) {
            arguments += ["-F", formatCLI(value)]
        }
        if preset != "vdw", (controls["showVdw"] as? Bool) == true {
            arguments.append("--vdw")
            if let atoms = controls["vdwAtoms"] as? String, atoms.isEmpty == false {
                arguments.append(atoms)
            }
        }
        if let value = finitePositive(controls["vdwOpacity"]) {
            arguments += ["--vdw-opacity", formatCLI(value)]
        }
        if let value = finitePositive(controls["vdwScale"]) {
            arguments += ["--vdw-scale", formatCLI(value)]
        }
        if let hullArgument = nonEmptyText(controls["hullAtoms"] as? String) ?? xyzrenderHullArgument(controls["hullMode"] as? String) {
            arguments += ["--hull", hullArgument]
        }
        if xyzrenderPoreEnabled(controls["hullMode"] as? String) {
            arguments.append("--pore")
        }
        if let value = finiteNonNegative(controls["hullOpacity"]) {
            arguments += ["--hull-opacity", formatCLI(value)]
        }
        if let value = finiteNonNegative(controls["poreOpacity"]) {
            arguments += ["--pore-opacity", formatCLI(value)]
        }
        if (controls["hideBonds"] as? Bool) == true {
            arguments.append("--no-bonds")
        }
        if let value = controls["showCell"] as? Bool {
            arguments.append(value ? "--cell" : "--no-cell")
        }
        if let value = controls["showGhosts"] as? Bool {
            arguments.append(value ? "--ghosts" : "--no-ghosts")
        }
        if let value = controls["showAxes"] as? Bool {
            arguments.append(value ? "--axes" : "--no-axes")
        }
        if let value = finitePositive(controls["cellWidth"]) {
            arguments += ["--cell-width", formatCLI(value)]
        }
        if let supercell = controls["supercell"] as? [Int], supercell.count == 3, supercell.allSatisfy({ $0 > 0 }) {
            arguments.append("--supercell")
            arguments += supercell.map(String.init)
        }
        if let mode = controls["fieldMode"] as? String {
            switch mode {
            case "density":
                arguments.append("--dens")
            case "mo":
                arguments.append("--mo")
            case "esp":
                arguments += ["--esp", inputPath]
            case "nci":
                arguments += ["--nci-surf", inputPath]
            default:
                break
            }
        }
        if let value = finitePositive(controls["fieldIso"]) {
            arguments += ["--iso", formatCLI(value)]
        }
        if let value = finiteNonNegative(controls["fieldOpacity"]) {
            arguments += ["--opacity", formatCLI(value)]
        }
        if let value = controls["fieldSurfaceStyle"] as? String {
            arguments += ["--surface-style", value]
        }
        if let positive = controls["fieldMoPositiveColor"] as? String,
           let negative = controls["fieldMoNegativeColor"] as? String {
            arguments += ["--mo-colors", positive, negative]
        }
        if let value = controls["fieldDensityColor"] as? String {
            arguments += ["--dens-color", value]
        }
        if let value = controls["fieldCmapPalette"] as? String {
            arguments += ["--cmap-palette", value]
        }
        if let min = finiteNumber(controls["fieldCmapMin"]),
           let max = finiteNumber(controls["fieldCmapMax"]) {
            arguments += ["--cmap-range", formatCLI(min), formatCLI(max)]
        }
        return arguments
    }

    private static func copyBoolean(_ source: [String: Any], key: String, into result: inout [String: Any]) {
        if let value = source[key] as? Bool {
            result[key] = value
        }
    }

    private static func copyNumber(_ source: [String: Any], key: String, into result: inout [String: Any]) {
        if let value = finitePositive(source[key]) {
            result[key] = value
        }
    }

    private static func copyText(_ source: [String: Any], key: String, into result: inout [String: Any]) {
        if let value = nonEmptyText(source[key] as? String) {
            result[key] = value
        }
    }

    private static func copyFieldMode(_ source: [String: Any], into result: inout [String: Any]) {
        let value = (source["fieldMode"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if ["auto", "off", "density", "mo", "esp", "nci"].contains(value) {
            result["fieldMode"] = value
        }
    }

    private static func copySurfaceStyle(_ source: [String: Any], into result: inout [String: Any]) {
        let value = (source["fieldSurfaceStyle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if ["solid", "mesh", "contour", "dot"].contains(value) {
            result["fieldSurfaceStyle"] = value
        }
    }

    private static func copyHullMode(_ source: [String: Any], into result: inout [String: Any]) {
        if let value = normalizedHullMode(source["hullMode"] as? String) {
            result["hullMode"] = value
        }
    }

    private static func copyNonNegativeNumber(_ source: [String: Any], key: String, into result: inout [String: Any]) {
        if let value = finiteNonNegative(source[key]) {
            result[key] = value
        }
    }

    private static func copyFiniteNumber(_ source: [String: Any], key: String, into result: inout [String: Any]) {
        if let value = finiteNumber(source[key]) {
            result[key] = value
        }
    }

    private static func finitePositive(_ value: Any?) -> Double? {
        if let number = value as? NSNumber {
            let resolved = number.doubleValue
            return resolved.isFinite && resolved > 0 ? resolved : nil
        }
        if let text = value as? String, let resolved = Double(text), resolved.isFinite, resolved > 0 {
            return resolved
        }
        return nil
    }

    private static func finiteNonNegative(_ value: Any?) -> Double? {
        if let number = value as? NSNumber {
            let resolved = number.doubleValue
            return resolved.isFinite && resolved >= 0 ? resolved : nil
        }
        if let text = value as? String, let resolved = Double(text), resolved.isFinite, resolved >= 0 {
            return resolved
        }
        return nil
    }

    private static func finiteNumber(_ value: Any?) -> Double? {
        if let number = value as? NSNumber {
            let resolved = number.doubleValue
            return resolved.isFinite ? resolved : nil
        }
        if let text = value as? String, let resolved = Double(text), resolved.isFinite {
            return resolved
        }
        return nil
    }

    private static func nonEmptyText(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func normalizedHullMode(_ value: String?) -> String? {
        let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return ["benzene-ring", "anthracene-rings", "auto-rings", "faces", "pore", "mof5-faces", "mof5-pore", "faces-pore"].contains(normalized) ? normalized : nil
    }

    private static func xyzrenderHullArgument(_ value: String?) -> String? {
        switch normalizedHullMode(value) {
        case "benzene-ring", "anthracene-rings", "auto-rings":
            return "rings"
        case "faces", "mof5-faces", "faces-pore":
            return "faces"
        default:
            return nil
        }
    }

    private static func xyzrenderPoreEnabled(_ value: String?) -> Bool {
        switch normalizedHullMode(value) {
        case "pore", "mof5-pore", "faces-pore":
            return true
        default:
            return false
        }
    }

    private static func normalizeSupercell(_ value: Any?) -> [Int]? {
        guard let values = value as? [Any], values.count == 3 else { return nil }
        let parsed = values.compactMap { (($0 as? NSNumber)?.intValue) ?? Int(($0 as? String) ?? "") }
        guard parsed.count == 3, parsed.allSatisfy({ $0 > 0 }) else { return nil }
        return parsed
    }

    private static func formatCLI(_ value: Double) -> String {
        let text = String(format: "%.6f", value)
        return text.replacingOccurrences(of: #"(\.\d*?[1-9])0+$"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\.0+$"#, with: "", options: .regularExpression)
    }

    private static func sanitizedExtraArguments(_ value: String, stripFieldArguments: Bool = false) -> [String] {
        var blockedValueFlags = Set(["-o", "--output", "-go", "--gif-output", "--config", "--ref"])
        var blocked = blockedValueFlags
        let blockedLongValueFlags = ["--output", "--gif-output", "--config", "--ref"]
        var blockedValueCounts: [String: Int] = [:]
        blocked.insert("--hull")
        [
            "--hull-color",
            "--hull-opacity",
            "--hull-color-type",
            "--hull-edge-width-ratio",
            "--ring-max-size",
            "--ring-min-size",
            "--face-planarity",
            "--pore-color",
            "--pore-opacity"
        ].forEach {
            blocked.insert($0)
            blockedValueFlags.insert($0)
        }
        ["--pore", "--hull-edge", "--no-hull-edge", "-k", "-I", "--interactive", "--gif-rot", "--gif-bounce", "--gif-trj", "--gif-ts", "--gif-diffuse"].forEach { blocked.insert($0) }
        if stripFieldArguments {
            ["--esp", "--nci-surf", "--iso", "--opacity", "--surface-style", "--dens-color", "--cmap-palette"].forEach {
                blocked.insert($0)
                blockedValueFlags.insert($0)
            }
            blockedValueCounts["--mo-colors"] = 2
            blockedValueCounts["--cmap-range"] = 2
            ["--mo", "--dens", "--mo-colors", "--cmap-range"].forEach { blocked.insert($0) }
        }
        var result: [String] = []
        var skipNext = 0
        for token in splitCommandLine(value) {
            if skipNext > 0 {
                skipNext -= 1
                continue
            }
            if token == "--" { continue }
            if blocked.contains(token) {
                skipNext = blockedValueCounts[token] ?? (blockedValueFlags.contains(token) ? 1 : 0)
                continue
            }
            if blocked.contains(where: { token.hasPrefix($0 + "=") }) { continue }
            if token.hasPrefix("-"), !token.hasPrefix("--"), token.count > 1 {
                let cluster = token.dropFirst()
                if cluster.contains(where: { $0 == "o" || $0 == "g" || $0 == "k" || $0 == "I" }) {
                    if cluster.last == "o" || cluster.last == "g" {
                        skipNext = 1
                    }
                    continue
                }
            }
            if token.hasPrefix("--") {
                let optionName = token.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? token
                if optionName == "--gif" || optionName.hasPrefix("--gif-") { continue }
                if optionName.count >= 3, let matched = blocked.first(where: { $0.hasPrefix("--") && $0.hasPrefix(optionName) }) {
                    if !token.contains("=") {
                        skipNext = blockedValueCounts[matched] ?? ((blockedLongValueFlags.contains(where: { $0.hasPrefix(optionName) }) || blockedValueFlags.contains(matched)) ? 1 : 0)
                    }
                    continue
                }
            }
            result.append(token)
        }
        return result
    }

    private static func splitCommandLine(_ value: String) -> [String] {
        var tokens: [String] = []
        var current = ""
        var quote: Character?
        var escaped = false
        for character in value {
            if escaped {
                current.append(character)
                escaped = false
                continue
            }
            if character == "\\" {
                escaped = true
                continue
            }
            if let activeQuote = quote {
                if character == activeQuote {
                    quote = nil
                } else {
                    current.append(character)
                }
                continue
            }
            if character == "\"" || character == "'" {
                quote = character
                continue
            }
            if character.isWhitespace {
                if !current.isEmpty {
                    tokens.append(current)
                    current.removeAll(keepingCapacity: true)
                }
            } else {
                current.append(character)
            }
        }
        if escaped { current.append("\\") }
        if !current.isEmpty { tokens.append(current) }
        return tokens
    }

}

enum PreviewExternalXyzrenderError: LocalizedError {
    case missingRuntime(diagnostics: String)
    case missingOutput
    case failed(status: Int32, log: String)

    var errorDescription: String? {
        switch self {
        case .missingRuntime(let diagnostics):
            let details = diagnostics.isEmpty ? "" : " Checked: \(diagnostics.prefix(900))"
            return "Bundled xyzrender Python runtime was not found in the Quick Look extension.\(details)"
        case .missingOutput:
            return "Embedded xyzrender finished but did not produce an SVG output file."
        case .failed(let status, let log):
            let trimmed = log.trimmingCharacters(in: .whitespacesAndNewlines)
            return "Embedded xyzrender failed with exit status \(status)." + (trimmed.isEmpty ? "" : " \(trimmed.prefix(320))")
        }
    }
}
