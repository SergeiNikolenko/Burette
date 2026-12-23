import Foundation
import CryptoKit

enum MobileFormatRegistry {
    private struct RegistryDocument: Decodable {
        let formats: [RegistryFormat]
    }

    private struct RegistryFormat: Decodable {
        let extensions: [String]
        let viewer: RegistryViewer?
        let preview: RegistryPreview?
    }

    private struct RegistryViewer: Decodable {
        let molstarFormat: String
        let binary: Bool
    }

    private struct RegistryPreview: Decodable {
        let formats: RegistryTrajectoryFormats?
    }

    private struct RegistryTrajectoryFormats: Decodable {
        let coordinatesBinary: [String]?
    }

    struct FormatMetadata {
        let molstarFormat: String
        let isBinary: Bool
    }

    private static let fallbackBinaryExtensions: Set<String> = [
        "molx", "mesozip", "bcif", "mvsx", "mmtf",
        "ccp4", "mrc", "map", "mtz",
        "xtc", "trr", "dcd", "nctraj", "nc", "ncdf", "netcdf", "ncrst",
        "tng", "h5md", "gsd", "trz", "coor", "namdbin"
    ]

    private static let byExtension: [String: FormatMetadata] = {
        guard let url = Bundle.main.url(forResource: "preview-formats", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let doc = try? JSONDecoder().decode(RegistryDocument.self, from: data) else {
            return [:]
        }
        var map: [String: FormatMetadata] = [:]
        for entry in doc.formats {
            let binaryTrajectory = Set((entry.preview?.formats?.coordinatesBinary ?? []).map { $0.lowercased() })
            for ext in entry.extensions {
                let normalized = ext.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard map[normalized] == nil else { continue }
                if binaryTrajectory.contains(normalized) {
                    map[normalized] = FormatMetadata(molstarFormat: normalized, isBinary: true)
                } else if let viewer = entry.viewer {
                    map[normalized] = FormatMetadata(molstarFormat: viewer.molstarFormat, isBinary: viewer.binary)
                }
            }
        }
        return map
    }()

    static func isBinary(fileExtension: String) -> Bool {
        let normalized = fileExtension.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let entry = byExtension[normalized] {
            return entry.isBinary
        }
        return fallbackBinaryExtensions.contains(normalized)
    }

    static func molstarFormat(fileExtension: String) -> String? {
        let normalized = fileExtension.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return byExtension[normalized]?.molstarFormat
    }
}

enum MobileThemeSelection: String, CaseIterable, Identifiable {
    case system
    case dark
    case light

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .system: "System"
        case .dark: "Dark"
        case .light: "Light"
        }
    }

    var systemImage: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .dark: "moon"
        case .light: "sun.max"
        }
    }
}

enum MobilePreviewTheme: String, CaseIterable, Identifiable {
    case dark
    case light

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .dark: "Dark"
        case .light: "Light"
        }
    }

    var systemImage: String {
        switch self {
        case .dark: "moon"
        case .light: "sun.max"
        }
    }

    var canvasBackground: String {
        switch self {
        case .dark: "#050505"
        case .light: "#f6f6f2"
        }
    }
}

enum MobileMolecularStyle: String, CaseIterable, Identifiable {
    case illustrative
    case polymerLigand = "polymer-ligand"
    case cartoon
    case ballAndStick = "ball-and-stick"
    case spacefill
    case line
    case molecularSurface = "molecular-surface"
    case envelope = "blob-surface"

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .illustrative: "Illustrative"
        case .polymerLigand: "Polymer+Ligand"
        case .cartoon: "Cartoon"
        case .ballAndStick: "Ball+Stick"
        case .spacefill: "Spacefill"
        case .line: "Line"
        case .molecularSurface: "Surface"
        case .envelope: "Envelope"
        }
    }

    var systemImage: String {
        switch self {
        case .illustrative: "sparkles"
        case .polymerLigand: "point.3.connected.trianglepath.dotted"
        case .cartoon: "waveform.path"
        case .ballAndStick: "circle.grid.cross"
        case .spacefill: "circle.hexagongrid.fill"
        case .line: "line.diagonal"
        case .molecularSurface, .envelope: "capsule"
        }
    }
}

enum MobileWaterRepresentation: String, CaseIterable, Identifiable {
    case line
    case standard

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .line: "Lines"
        case .standard: "Standard"
        }
    }

    var configValue: String {
        switch self {
        case .line: "line"
        case .standard: "standard"
        }
    }
}

struct MobilePreviewDocument: Identifiable, Hashable {
    let filename: String
    let bundleSubdirectory: String?
    let importedFileURL: URL?

    init(filename: String, bundleSubdirectory: String? = nil, importedFileURL: URL? = nil) {
        self.filename = filename
        self.bundleSubdirectory = bundleSubdirectory
        self.importedFileURL = importedFileURL
    }

    var id: String {
        if let importedFileURL {
            return "imported:\(importedFileURL.standardizedFileURL.path)"
        }
        if let bundleSubdirectory {
            return "\(bundleSubdirectory)/\(filename)"
        }
        return filename
    }

    var displayName: String { filename }

    var fileExtension: String {
        let lowered = filename.lowercased()
        if lowered.hasSuffix(".mae.gz") {
            return "maegz"
        }
        return URL(fileURLWithPath: filename).pathExtension.lowercased()
    }

    var resourceName: String {
        URL(fileURLWithPath: filename).deletingPathExtension().lastPathComponent
    }

    var format: String {
        if let registered = MobileFormatRegistry.molstarFormat(fileExtension: fileExtension) {
            return registered
        }
        return switch fileExtension {
        case "":
            "pdb"
        case "xyzr":
            "xyz"
        case "mesozip":
            "zip"
        case "ccp4", "mrc", "map":
            "ccp4"
        case "bcif":
            "mmcif"
        default:
            fileExtension
        }
    }

    var isBinaryFormat: Bool {
        MobileFormatRegistry.isBinary(fileExtension: fileExtension)
    }

    var bundlePath: String {
        if importedFileURL != nil {
            return "Imported/\(filename)"
        }
        if let bundleSubdirectory {
            return "\(bundleSubdirectory)/\(filename)"
        }
        return filename
    }

    func bundleURL(bundle: Bundle = .main) -> URL? {
        if let importedFileURL {
            return importedFileURL
        }
        return bundle.url(
            forResource: resourceName,
            withExtension: fileExtension,
            subdirectory: bundleSubdirectory
        ) ?? bundle.url(forResource: resourceName, withExtension: fileExtension)
    }

    func xyzFrameCount(bundle: Bundle = .main, frameLimit: Int = .max) -> Int {
        guard fileExtension == "xyz" || fileExtension == "xyzr",
              let url = bundleURL(bundle: bundle),
              let data = try? MobilePreviewRuntime.readPreviewData(at: url) else {
            return 0
        }
        return xyzFrameCount(in: data, frameLimit: frameLimit)
    }

    func xyzFrameCount(in data: Data, frameLimit: Int = .max) -> Int {
        guard fileExtension == "xyz" || fileExtension == "xyzr",
              let text = String(data: data, encoding: .utf8) else {
            return 0
        }
        return Self.countXYZFrames(in: text, frameLimit: frameLimit)
    }

    private static func countXYZFrames(in text: String, frameLimit: Int) -> Int {
        let cappedFrameLimit = max(0, frameLimit)
        guard cappedFrameLimit > 0 else { return 0 }

        let lines = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
        var index = 0
        var frameCount = 0

        while index < lines.count && frameCount < cappedFrameLimit {
            while index < lines.count && lines[index].trimmingCharacters(in: .whitespaces).isEmpty {
                index += 1
            }
            guard index < lines.count,
                  let atomToken = lines[index].split(whereSeparator: \.isWhitespace).first,
                  let atomCount = Int(atomToken),
                  atomCount > 0 else {
                break
            }

            guard lines.count - index >= 2,
                  atomCount <= lines.count - index - 2 else { break }
            let firstAtomIndex = index + 2
            let endIndex = firstAtomIndex + atomCount
            let atomLines = lines[firstAtomIndex..<endIndex]
            guard atomLines.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
                break
            }

            frameCount += 1
            index = endIndex
        }

        return frameCount
    }
}

enum MobileImportedDocumentStore {
    static func loadImportedDocuments(fileManager: FileManager = .default) -> [MobilePreviewDocument] {
        guard let directory = importsDirectory(fileManager: fileManager),
              let files = try? fileManager.contentsOfDirectory(
                at: directory,
                includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey],
                options: [.skipsHiddenFiles]
              ) else {
            return []
        }

        return files
            .filter { url in
                (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
            }
            .sorted { lhs, rhs in
                let lhsDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let rhsDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return lhsDate > rhsDate
            }
            .map { url in
                MobilePreviewDocument(filename: url.lastPathComponent, importedFileURL: url)
            }
    }

    static func importDocument(from sourceURL: URL, fileManager: FileManager = .default) throws -> MobilePreviewDocument {
        guard let directory = importsDirectory(fileManager: fileManager) else {
            throw ImportError.documentsDirectoryUnavailable
        }

        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)

        let didAccessSecurityScope = sourceURL.startAccessingSecurityScopedResource()
        defer {
            if didAccessSecurityScope {
                sourceURL.stopAccessingSecurityScopedResource()
            }
        }

        let rawName = sourceURL.lastPathComponent
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let fileName = String(rawName.drop(while: { $0 == "." }))
        guard !fileName.isEmpty else { throw ImportError.missingFilename }

        let destinationURL = uniqueDestinationURL(
            in: directory,
            preferredFilename: fileName,
            fileManager: fileManager
        )
        var coordinationError: NSError?
        var copyError: Error?
        let coordinator = NSFileCoordinator()
        coordinator.coordinate(readingItemAt: sourceURL, options: [], error: &coordinationError) { coordinatedURL in
            do {
                let attributes = try fileManager.attributesOfItem(atPath: coordinatedURL.path)
                guard (attributes[.type] as? FileAttributeType) == .typeRegular else {
                    copyError = ImportError.missingFilename
                    return
                }
                if let size = (attributes[.size] as? NSNumber)?.intValue,
                   size > MobilePreviewRuntime.maximumPreviewBytes {
                    copyError = MobilePreviewRuntime.RuntimeError.sampleTooLarge
                    return
                }
                try fileManager.copyItem(at: coordinatedURL, to: destinationURL)
            } catch {
                copyError = error
            }
        }
        if let coordinationError { throw coordinationError }
        if let copyError { throw copyError }
        return MobilePreviewDocument(filename: destinationURL.lastPathComponent, importedFileURL: destinationURL)
    }

    static func deleteDocument(_ document: MobilePreviewDocument, fileManager: FileManager = .default) throws {
        guard let importedFileURL = document.importedFileURL else { return }
        guard fileManager.fileExists(atPath: importedFileURL.path) else { return }
        try fileManager.removeItem(at: importedFileURL)
    }

    private static func importsDirectory(fileManager: FileManager) -> URL? {
        fileManager.urls(for: .documentDirectory, in: .userDomainMask).first?
            .appendingPathComponent("Imported Structures", isDirectory: true)
    }

    private static func uniqueDestinationURL(
        in directory: URL,
        preferredFilename: String,
        fileManager: FileManager
    ) -> URL {
        let baseURL = URL(fileURLWithPath: preferredFilename)
        let baseName = baseURL.deletingPathExtension().lastPathComponent
        let pathExtension = baseURL.pathExtension
        var candidate = directory.appendingPathComponent(preferredFilename, isDirectory: false)
        var suffix = 2

        while fileManager.fileExists(atPath: candidate.path) {
            let nextName = pathExtension.isEmpty
                ? "\(baseName)-\(suffix)"
                : "\(baseName)-\(suffix).\(pathExtension)"
            candidate = directory.appendingPathComponent(nextName, isDirectory: false)
            suffix += 1
        }

        return candidate
    }

    enum ImportError: LocalizedError {
        case documentsDirectoryUnavailable
        case missingFilename

        var errorDescription: String? {
            switch self {
            case .documentsDirectoryUnavailable:
                return "Documents directory is unavailable."
            case .missingFilename:
                return "The imported file does not have a filename."
            }
        }
    }
}

struct MobileLogEntry: Identifiable {
    enum Kind: String {
        case status
        case error
        case ready
        case action
    }

    let id: UUID
    let date: Date
    let kind: Kind
    let message: String

    init(id: UUID = UUID(), date: Date = Date(), kind: Kind, message: String) {
        self.id = id
        self.date = date
        self.kind = kind
        self.message = message
    }
}

struct MobileInspectorTarget: Equatable {
    let label: String
    let scope: String
}

enum MobileContextMenuMode: String, CaseIterable, Identifiable {
    case molecule
    case atom

    var id: String { rawValue }

    var title: String {
        switch self {
        case .molecule: "Molecule"
        case .atom: "Atom"
        }
    }
}

struct MobileContextAction: Identifiable, Hashable {
    let name: String
    let title: String

    var id: String { name }
}

struct MobileContextMenu: Identifiable, Equatable {
    let id = UUID()
    let label: String
    let scope: String
    let initialMode: MobileContextMenuMode
    let moleculeActions: [MobileContextAction]
    let atomActions: [MobileContextAction]

    var supportsAtomMode: Bool {
        !atomActions.isEmpty
    }

    func actions(for mode: MobileContextMenuMode) -> [MobileContextAction] {
        switch mode {
        case .molecule:
            moleculeActions
        case .atom:
            atomActions.isEmpty ? moleculeActions : atomActions
        }
    }
}

struct MobileChainSummary: Identifiable, Hashable {
    let chainID: String
    let residueCount: Int
    let sequence: String

    var id: String { chainID }
}

struct MobileSDFRecordProperty: Identifiable, Hashable {
    let name: String
    let value: String

    var id: String { "\(name):\(value)" }
}

struct MobileSDFRecordSummary: Identifiable, Hashable {
    let index: Int
    let name: String
    let atomCount: Int
    let bondCount: Int
    let properties: [MobileSDFRecordProperty]
    let molblock: String

    var id: Int { index }

    var displayName: String {
        name.isEmpty ? "Molecule \(index + 1)" : name
    }
}

struct MobileStructureSummary: Equatable {
    let document: MobilePreviewDocument
    let byteCount: Int
    let atomCount: Int
    let residueCount: Int
    let chainSummaries: [MobileChainSummary]
    let sdfRecords: [MobileSDFRecordSummary]
    let recordCount: Int
    let summaryKind: String

    static func load(document: MobilePreviewDocument, bundle: Bundle = .main) -> MobileStructureSummary {
        guard let url = document.bundleURL(bundle: bundle), let data = try? MobilePreviewRuntime.readPreviewData(at: url) else {
            return MobileStructureSummary(
                document: document,
                byteCount: 0,
                atomCount: 0,
                residueCount: 0,
                chainSummaries: [],
                sdfRecords: [],
                recordCount: 0,
                summaryKind: "Missing"
            )
        }

        let text = String(data: data, encoding: .utf8) ?? ""
        switch document.fileExtension {
        case "pdb", "ent", "cif", "mmcif":
            return parseStructureText(document: document, byteCount: data.count, text: text)
        case "sdf", "mol":
            return parseSDF(document: document, byteCount: data.count, text: text)
        case "xyz", "xyzr":
            return parseXYZ(document: document, byteCount: data.count, text: text)
        default:
            return MobileStructureSummary(
                document: document,
                byteCount: data.count,
                atomCount: 0,
                residueCount: 0,
                chainSummaries: [],
                sdfRecords: [],
                recordCount: text.split(whereSeparator: \.isNewline).count,
                summaryKind: "File"
            )
        }
    }

    private static func parseStructureText(
        document: MobilePreviewDocument,
        byteCount: Int,
        text: String
    ) -> MobileStructureSummary {
        struct Residue: Hashable {
            let chainID: String
            let sequenceID: String
            let name: String
        }

        var atomCount = 0
        var residues: Set<Residue> = []
        var residuesByChain: [String: [Residue]] = [:]

        text.enumerateLines { line, _ in
            guard let atom = atomRecord(from: line) else { return }
            atomCount += 1
            guard atom.isPolymer else { return }
            let residue = Residue(chainID: atom.chainID, sequenceID: atom.sequenceID, name: atom.residueName)
            if residues.insert(residue).inserted {
                residuesByChain[atom.chainID, default: []].append(residue)
            }
        }

        let chains = residuesByChain
            .map { chainID, residues -> MobileChainSummary in
                let ordered = residues.sorted { lhs, rhs in
                    lhs.sequenceID.localizedStandardCompare(rhs.sequenceID) == .orderedAscending
                }
                return MobileChainSummary(
                    chainID: chainID,
                    residueCount: ordered.count,
                    sequence: ordered.map { oneLetterCode(for: $0.name) }.joined()
                )
            }
            .sorted { lhs, rhs in
                lhs.chainID.localizedStandardCompare(rhs.chainID) == .orderedAscending
            }

        return MobileStructureSummary(
            document: document,
            byteCount: byteCount,
            atomCount: atomCount,
            residueCount: residues.count,
            chainSummaries: chains,
            sdfRecords: [],
            recordCount: text.split(whereSeparator: \.isNewline).count,
            summaryKind: chains.isEmpty ? "Atoms" : "Structure"
        )
    }

    private static func parseSDF(document: MobilePreviewDocument, byteCount: Int, text: String) -> MobileStructureSummary {
        let maximumSummaryRecords = 250
        var records: [MobileSDFRecordSummary] = []
        records.reserveCapacity(min(maximumSummaryRecords, 32))
        var totalRecords = 0
        var cursor = text.startIndex
        while cursor < text.endIndex {
            let delimiterRange = text.range(of: "$$$$", range: cursor..<text.endIndex)
            let sliceEnd = delimiterRange?.lowerBound ?? text.endIndex
            let slice = text[cursor..<sliceEnd]
            if let firstNonWS = slice.firstIndex(where: { !$0.isWhitespace && !$0.isNewline }) {
                totalRecords += 1
                if records.count < maximumSummaryRecords {
                    let trimmed = String(slice[firstNonWS...]).trimmingCharacters(in: .whitespacesAndNewlines)
                    records.append(sdfRecordSummary(index: records.count, text: trimmed))
                }
            }
            guard let nextStart = delimiterRange?.upperBound else { break }
            cursor = nextStart
        }
        let recordCount = max(1, totalRecords)
        let atomCount = records.first?.atomCount ?? 0
        return MobileStructureSummary(
            document: document,
            byteCount: byteCount,
            atomCount: atomCount,
            residueCount: 0,
            chainSummaries: [],
            sdfRecords: records,
            recordCount: recordCount,
            summaryKind: recordCount == 1 ? "Molecule" : "Molecules"
        )
    }

    private static func parseXYZ(document: MobilePreviewDocument, byteCount: Int, text: String) -> MobileStructureSummary {
        let firstLine = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let atomCount = Int(firstLine.trimmingCharacters(in: .whitespaces)) ?? 0
        return MobileStructureSummary(
            document: document,
            byteCount: byteCount,
            atomCount: atomCount,
            residueCount: 0,
            chainSummaries: [],
            sdfRecords: [],
            recordCount: atomCount,
            summaryKind: "Atoms"
        )
    }

    private static func sdfRecordSummary(index: Int, text: String) -> MobileSDFRecordSummary {
        let lines = text.components(separatedBy: .newlines)
        let title = lines.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let countsLine = lines.dropFirst(3).first ?? ""
        let atomCount = Int(countsLine.prefix(3).trimmingCharacters(in: .whitespaces)) ?? 0
        let bondCount = Int(countsLine.dropFirst(3).prefix(3).trimmingCharacters(in: .whitespaces)) ?? 0
        let properties = sdfRecordProperties(lines: lines)
        let propertyName = properties.first { ["name", "title", "id"].contains($0.name.lowercased()) }?.value ?? ""
        return MobileSDFRecordSummary(
            index: index,
            name: propertyName.isEmpty ? title : propertyName,
            atomCount: atomCount,
            bondCount: bondCount,
            properties: properties,
            molblock: text
        )
    }

    private static func sdfRecordProperties(lines: [String]) -> [MobileSDFRecordProperty] {
        var properties: [MobileSDFRecordProperty] = []
        var index = 0
        while index < lines.count {
            let line = lines[index]
            guard line.hasPrefix(">") else {
                index += 1
                continue
            }
            let name = sdfPropertyName(from: line)
            index += 1
            var valueLines: [String] = []
            while index < lines.count {
                let valueLine = lines[index]
                if valueLine.hasPrefix(">") { break }
                if valueLine.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { break }
                valueLines.append(valueLine)
                index += 1
            }
            let value = valueLines.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty && !value.isEmpty {
                properties.append(MobileSDFRecordProperty(name: name, value: value))
            }
            while index < lines.count && lines[index].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                index += 1
            }
        }
        return properties
    }

    private static func sdfPropertyName(from line: String) -> String {
        guard let start = line.firstIndex(of: "<"),
              let end = line[start...].firstIndex(of: ">"),
              start < end else {
            return ""
        }
        let afterStart = line.index(after: start)
        return String(line[afterStart..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private struct AtomRecord {
        let chainID: String
        let sequenceID: String
        let residueName: String
        let isPolymer: Bool
    }

    private static func atomRecord(from line: String) -> AtomRecord? {
        let recordName = line.prefix(6).trimmingCharacters(in: .whitespaces)
        guard recordName == "ATOM" || recordName == "HETATM" else { return nil }

        let tokenRecord = tokenAtomRecord(from: line, recordName: recordName)
        if line.count >= 27 {
            let residueName = line.slice(17..<20).trimmingCharacters(in: .whitespacesAndNewlines)
            let chainID = line.slice(21..<22).trimmingCharacters(in: .whitespacesAndNewlines)
            let sequenceID = line.slice(22..<27).trimmingCharacters(in: .whitespacesAndNewlines)
            let fixedRecord = AtomRecord(
                chainID: chainID.isEmpty ? "_" : chainID,
                sequenceID: sequenceID.isEmpty ? "0" : sequenceID,
                residueName: residueName,
                isPolymer: recordName == "ATOM"
            )
            if let tokenRecord, isKnownResidue(tokenRecord.residueName), !isKnownResidue(fixedRecord.residueName) {
                return tokenRecord
            }
            return fixedRecord
        }

        return tokenRecord
    }

    private static func tokenAtomRecord(from line: String, recordName: String) -> AtomRecord? {
        let tokens = line.split(whereSeparator: \.isWhitespace).map(String.init)
        guard tokens.count >= 9 else { return nil }
        return AtomRecord(
            chainID: tokens[6].isEmpty ? "_" : tokens[6],
            sequenceID: tokens[8],
            residueName: tokens[5],
            isPolymer: recordName == "ATOM"
        )
    }

    private static func isKnownResidue(_ residueName: String) -> Bool {
        oneLetterCode(for: residueName) != "X"
    }

    private static func oneLetterCode(for residueName: String) -> String {
        [
            "ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C",
            "GLN": "Q", "GLU": "E", "GLY": "G", "HIS": "H", "ILE": "I",
            "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P",
            "SER": "S", "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V",
            "DA": "A", "DC": "C", "DG": "G", "DT": "T", "DU": "U",
            "A": "A", "C": "C", "G": "G", "T": "T", "U": "U"
        ][residueName.uppercased()] ?? "X"
    }
}

private extension String {
    func slice(_ bounds: Range<Int>) -> String {
        let lower = index(startIndex, offsetBy: max(0, bounds.lowerBound), limitedBy: endIndex) ?? endIndex
        let upper = index(startIndex, offsetBy: max(0, bounds.upperBound), limitedBy: endIndex) ?? endIndex
        guard lower <= upper else { return "" }
        return String(self[lower..<upper])
    }
}

struct MobilePreviewRuntime {
    static let preparationQueue = DispatchQueue(label: "BuretteMobile.preview-preparation", qos: .userInitiated)
    static let sessionID = UUID().uuidString
    private static let stagingLock = NSLock()
    private static let retainedSessionPreviewDirectories = 6
    static let maximumPreviewBytes = 32 * 1024 * 1024
    private static let molstarRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file: data: blob: https://data.rcsb.org; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'self' blob:;"
    static let rdkitRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'none';"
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
    private static var viewerScriptTags: String {
        viewerScriptAssets.map { "          <script src=\"../assets/\($0)\"></script>" }.joined(separator: "\n")
    }

    static func readPreviewData(at url: URL) throws -> Data {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: maximumPreviewBytes + 1) ?? Data()
        guard data.count <= maximumPreviewBytes else { throw RuntimeError.sampleTooLarge }
        return data
    }

    struct Preview {
        let indexURL: URL
        let readAccessURL: URL
    }

    static func build(
        document: MobilePreviewDocument = .init(filename: "mini.pdb", bundleSubdirectory: nil),
        theme: MobilePreviewTheme = .dark,
        style: MobileMolecularStyle = .illustrative,
        waterRepresentation: MobileWaterRepresentation = .line,
        molstarQuality: MobileMolstarQuality = .high,
        fileManager: FileManager = .default
    ) throws -> Preview {
        guard let webDirectory = Bundle.main.url(forResource: "Web", withExtension: nil) else {
            throw RuntimeError.missingResource("Web")
        }
        guard let sampleURL = document.bundleURL() else {
            throw RuntimeError.missingResource(document.bundlePath)
        }
        let data = try readPreviewData(at: sampleURL)
        guard !data.isEmpty else { throw RuntimeError.emptySample }
        let usesMesoscaleViewer = isMesoscalePreview(document: document, data: data)

        let previewsDirectory = try previewsDirectory(fileManager: fileManager)
        let assetsDirectory = try stageWebAssets(from: webDirectory, into: previewsDirectory, fileManager: fileManager)
        if !usesMesoscaleViewer {
            try stageRDKitWasmScript(in: assetsDirectory, fileManager: fileManager)
        }

        let runtimeDirectory = previewsDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fileManager.createDirectory(at: runtimeDirectory, withIntermediateDirectories: true)
        var completed = false
        defer {
            if !completed { try? fileManager.removeItem(at: runtimeDirectory) }
        }
        try Data(inlineHTML(title: document.displayName, theme: theme, usesMesoscaleViewer: usesMesoscaleViewer).utf8)
            .write(to: runtimeDirectory.appendingPathComponent("index.html"), options: [.atomic])
        let configJSON = try previewConfigJSON(
            document: document,
            data: data,
            byteCount: data.count,
            theme: theme,
            style: style,
            waterRepresentation: waterRepresentation,
            molstarQuality: molstarQuality,
            usesMesoscaleViewer: usesMesoscaleViewer
        )
        try Data("window.BuretteConfig = \(configJSON);\n".utf8)
            .write(to: runtimeDirectory.appendingPathComponent("preview-config.js"), options: [.atomic])
        let dataScript = "window.BuretteDataBase64 = '\(data.base64EncodedString())';\n"
        try Data(dataScript.utf8)
            .write(to: runtimeDirectory.appendingPathComponent("preview-data.js"), options: [.atomic])

        completed = true
        pruneStalePreviewDirectories(in: previewsDirectory, keeping: runtimeDirectory, fileManager: fileManager)
        return Preview(indexURL: runtimeDirectory.appendingPathComponent("index.html"), readAccessURL: previewsDirectory)
    }

    static func buildRDKitCard(
        molblock: String,
        darkMode: Bool,
        fileManager: FileManager = .default
    ) throws -> Preview {
        guard let webDirectory = Bundle.main.url(forResource: "Web", withExtension: nil) else {
            throw RuntimeError.missingResource("Web")
        }
        let previewsDirectory = try previewsDirectory(fileManager: fileManager)
        let assetsDirectory = try stageWebAssets(from: webDirectory, into: previewsDirectory, fileManager: fileManager)
        try stageRDKitWasmScript(in: assetsDirectory, fileManager: fileManager)

        let cardsDirectory = previewsDirectory.appendingPathComponent("rdkit-cards", isDirectory: true)
        try fileManager.createDirectory(at: cardsDirectory, withIntermediateDirectories: true)
        let digest = SHA256.hash(data: Data("\(darkMode ? "dark" : "light")\n\(molblock)".utf8))
            .map { String(format: "%02x", $0) }
            .joined()
        let cardURL = cardsDirectory.appendingPathComponent("\(digest).html")
        if !fileManager.fileExists(atPath: cardURL.path) {
            let html = rdkitCardHTML(molblock: molblock, darkMode: darkMode)
            try Data(html.utf8).write(to: cardURL, options: [.atomic])
        }
        return Preview(indexURL: cardURL, readAccessURL: previewsDirectory)
    }

    static func buildRDKitSharedRenderer(fileManager: FileManager = .default) throws -> Preview {
        guard let webDirectory = Bundle.main.url(forResource: "Web", withExtension: nil) else {
            throw RuntimeError.missingResource("Web")
        }
        let previewsDirectory = try previewsDirectory(fileManager: fileManager)
        let assetsDirectory = try stageWebAssets(from: webDirectory, into: previewsDirectory, fileManager: fileManager)
        try stageRDKitWasmScript(in: assetsDirectory, fileManager: fileManager)
        let cardsDirectory = previewsDirectory.appendingPathComponent("rdkit-cards", isDirectory: true)
        try fileManager.createDirectory(at: cardsDirectory, withIntermediateDirectories: true)
        let rendererURL = cardsDirectory.appendingPathComponent("shared-renderer-v1.html")
        if !fileManager.fileExists(atPath: rendererURL.path) {
            try Data(rdkitSharedRendererHTML().utf8).write(to: rendererURL, options: [.atomic])
        }
        return Preview(indexURL: rendererURL, readAccessURL: previewsDirectory)
    }

    private static func rdkitSharedRendererHTML() -> String {
        """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <meta http-equiv="Content-Security-Policy" content="\(rdkitRuntimeCSP)" />
          <script src="../assets/rdkit/rdkit-wasm.js"></script>
          <script src="../assets/rdkit/RDKit_minimal.js"></script>
        </head>
        <body>
          <script>
            let rdkitPromise = null;
            function base64ToBytes(value) {
              const binary = atob(value);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
              return bytes;
            }
            function getRDKit() {
              if (!rdkitPromise) {
                rdkitPromise = (async () => {
                  if (!window.initRDKitModule) throw new Error('RDKit unavailable');
                  const options = { locateFile: () => '../assets/rdkit/RDKit_minimal.wasm' };
                  if (window.BuretteRDKitWasmBase64) {
                    options.wasmBinary = base64ToBytes(window.BuretteRDKitWasmBase64);
                    window.BuretteRDKitWasmBase64 = '';
                  }
                  return await window.initRDKitModule(options);
                })();
              }
              return rdkitPromise;
            }
            function adaptSVG(svg, darkMode) {
              if (!darkMode) return svg;
              return svg
                .replace(/stroke:#000000/gi, 'stroke:#F5F5F7')
                .replace(/stroke:#000/gi, 'stroke:#F5F5F7')
                .replace(/fill:#000000/gi, 'fill:#F5F5F7')
                .replace(/fill:#000/gi, 'fill:#F5F5F7');
            }
            window.renderMolToPNG = async function(molblock, darkMode) {
              const RDKit = await getRDKit();
              const mol = RDKit.get_mol(molblock || '');
              if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) {
                if (mol && typeof mol.delete === 'function') mol.delete();
                return '';
              }
              let svg = '';
              try {
                if (typeof mol.set_new_coords === 'function') mol.set_new_coords();
                svg = adaptSVG(mol.get_svg(520, 380), Boolean(darkMode));
              } finally {
                if (mol && typeof mol.delete === 'function') mol.delete();
              }
              return await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => {
                  try {
                    const canvas = document.createElement('canvas');
                    canvas.width = 520;
                    canvas.height = 380;
                    const ctx = canvas.getContext('2d');
                    ctx.clearRect(0, 0, 520, 380);
                    ctx.drawImage(img, 0, 0, 520, 380);
                    const url = canvas.toDataURL('image/png');
                    resolve(url.startsWith('data:image/png;base64,') ? url.slice('data:image/png;base64,'.length) : '');
                  } catch (_) {
                    resolve('');
                  }
                };
                img.onerror = () => resolve('');
                img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
              });
            };
          </script>
        </body>
        </html>
        """
    }

    private static func stageWebAssets(
        from webDirectory: URL,
        into previewsDirectory: URL,
        fileManager: FileManager
    ) throws -> URL {
        stagingLock.lock()
        defer { stagingLock.unlock() }
        let assetsDirectory = previewsDirectory.appendingPathComponent("assets", isDirectory: true)
        if !fileManager.fileExists(atPath: assetsDirectory.path) {
            let stagingDirectory = previewsDirectory.appendingPathComponent(".assets-staging-\(UUID().uuidString)", isDirectory: true)
            defer { try? fileManager.removeItem(at: stagingDirectory) }
            try fileManager.createDirectory(at: stagingDirectory, withIntermediateDirectories: true)
            let mobileAssetNames = [
                "molstar.js",
                "molstar.css",
                "mesoscale.js",
                "mesoscale.css",
                "viewer-runtime.css",
                "viewer-shell.js",
                "sdf-collection-scene.js",
                "polymer-pick.js",
                "scene-media.js",
                "atom-drag.js",
                "measurement-coordinate.js",
                "rdkit",
            ] + viewerScriptAssets
            var copiedAny = false
            for name in Set(mobileAssetNames) {
                let source = webDirectory.appendingPathComponent(name)
                guard fileManager.fileExists(atPath: source.path) else { continue }
                let destination = stagingDirectory.appendingPathComponent(name)
                try fileManager.copyItem(at: source, to: destination)
                copiedAny = true
            }
            if !copiedAny {
                try fileManager.removeItem(at: stagingDirectory)
                try fileManager.copyItem(at: webDirectory, to: stagingDirectory)
            }
            try fileManager.moveItem(at: stagingDirectory, to: assetsDirectory)
        }
        return assetsDirectory
    }

    private static func stageRDKitWasmScript(in assetsDirectory: URL, fileManager: FileManager) throws {
        stagingLock.lock()
        defer { stagingLock.unlock() }
        let rdkitDir = assetsDirectory.appendingPathComponent("rdkit", isDirectory: true)
        let wasmScriptURL = rdkitDir.appendingPathComponent("rdkit-wasm.js")
        if fileManager.fileExists(atPath: wasmScriptURL.path) { return }
        let wasmURL = rdkitDir.appendingPathComponent("RDKit_minimal.wasm")
        guard fileManager.fileExists(atPath: wasmURL.path) else {
            throw RuntimeError.missingResource("Web/rdkit/RDKit_minimal.wasm")
        }
        let wasmData = try Data(contentsOf: wasmURL)
        let payload = "window.BuretteRDKitWasmBase64 = \"\(wasmData.base64EncodedString())\";\n"
        try Data(payload.utf8).write(to: wasmScriptURL, options: [.atomic])
    }

    private static func pruneStalePreviewDirectories(
        in previewsDirectory: URL,
        keeping currentDirectory: URL,
        fileManager: FileManager
    ) {
        let entries = (try? fileManager.contentsOfDirectory(
            at: previewsDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        )) ?? []
        let documentDirectories = entries.filter { url in
            let name = url.lastPathComponent
            guard name != "assets", name != "rdkit-cards", url != currentDirectory else { return false }
            return (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        }
        let maxOlder = max(0, retainedSessionPreviewDirectories - 1)
        guard documentDirectories.count > maxOlder else { return }
        let sorted = documentDirectories.sorted { lhs, rhs in
            let leftDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let rightDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return leftDate > rightDate
        }
        for stale in sorted.dropFirst(maxOlder) {
            try? fileManager.removeItem(at: stale)
        }
        let cardsDirectory = previewsDirectory.appendingPathComponent("rdkit-cards", isDirectory: true)
        if let cardFiles = try? fileManager.contentsOfDirectory(
            at: cardsDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ), cardFiles.count > 64 {
            let sortedCards = cardFiles.sorted { lhs, rhs in
                let leftDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let rightDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return leftDate > rightDate
            }
            for staleCard in sortedCards.dropFirst(64) {
                try? fileManager.removeItem(at: staleCard)
            }
        }
    }

    private static func jsonStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value], options: []),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else {
            return "\"\""
        }
        return String(json.dropFirst().dropLast())
    }

    private static func rdkitCardHTML(molblock: String, darkMode: Bool) -> String {
        let molblockJSON = jsonStringLiteral(molblock)
        let foreground = darkMode ? "#F5F5F7" : "#1D1D1F"
        return """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
          <meta http-equiv="Content-Security-Policy" content="\(rdkitRuntimeCSP)" />
          <style>
            html, body, #root {
              width: 100%;
              height: 100%;
              margin: 0;
              overflow: hidden;
              background: transparent;
              color: \(foreground);
              -webkit-user-select: none;
              user-select: none;
            }
            #root {
              display: flex;
              align-items: center;
              justify-content: center;
            }
            svg {
              width: 100%;
              height: 100%;
              display: block;
            }
            .fallback {
              font: 600 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
              color: rgba(\(darkMode ? "245, 245, 247" : "29, 29, 31"), 0.56);
              text-align: center;
            }
          </style>
          <script src="../assets/rdkit/rdkit-wasm.js"></script>
          <script src="../assets/rdkit/RDKit_minimal.js"></script>
        </head>
        <body>
          <div id="root"><div class="fallback">RDKit</div></div>
          <script>
            const molblock = \(molblockJSON);
            const darkMode = \(darkMode ? "true" : "false");

            function fallback(message) {
              document.getElementById('root').innerHTML = '<div class="fallback">' + message + '</div>';
            }

            function base64ToBytes(value) {
              const binary = atob(value);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
              return bytes;
            }

            function adaptSVG(svg) {
              if (!darkMode) return svg;
              return svg
                .replace(/stroke:#000000/gi, 'stroke:#F5F5F7')
                .replace(/stroke:#000/gi, 'stroke:#F5F5F7')
                .replace(/fill:#000000/gi, 'fill:#F5F5F7')
                .replace(/fill:#000/gi, 'fill:#F5F5F7');
            }

            async function render() {
              if (!window.initRDKitModule) {
                fallback('RDKit unavailable');
                return;
              }
              const options = { locateFile: () => '../assets/rdkit/RDKit_minimal.wasm' };
              if (window.BuretteRDKitWasmBase64) {
                options.wasmBinary = base64ToBytes(window.BuretteRDKitWasmBase64);
                window.BuretteRDKitWasmBase64 = '';
              }
              const RDKit = await window.initRDKitModule(options);
              const mol = RDKit.get_mol(molblock || '');
              if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) {
                fallback('No molecule');
                return;
              }
              try {
                if (typeof mol.set_new_coords === 'function') mol.set_new_coords();
                document.getElementById('root').innerHTML = adaptSVG(mol.get_svg(260, 190));
              } finally {
                if (mol && typeof mol.delete === 'function') mol.delete();
              }
            }

            render().catch(() => fallback('RDKit failed'));
          </script>
        </body>
        </html>
        """
    }

    static func escapeHTML(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&#39;")
    }

    private static func previewsDirectory(fileManager: FileManager) throws -> URL {
        guard let cachesDirectory = fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            throw RuntimeError.cachesUnavailable
        }
        let previewsDirectory = cachesDirectory
            .appendingPathComponent("BuretteMobile", isDirectory: true)
            .appendingPathComponent("previews", isDirectory: true)
            .appendingPathComponent(sessionID, isDirectory: true)
        if !fileManager.fileExists(atPath: previewsDirectory.path) {
            let previousSessions = (try? fileManager.contentsOfDirectory(
                at: previewsDirectory.deletingLastPathComponent(), includingPropertiesForKeys: nil
            )) ?? []
            for previous in previousSessions { try? fileManager.removeItem(at: previous) }
        }
        try fileManager.createDirectory(at: previewsDirectory, withIntermediateDirectories: true)
        return previewsDirectory
    }

    private static func detectCIFFormat(data: Data) -> String {
        let prefix = data.prefix(262_144)
        let text = (String(data: prefix, encoding: .utf8) ?? String(decoding: prefix, as: UTF8.self)).lowercased()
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
        return "cifCore"
    }

    private static func previewConfigJSON(
        document: MobilePreviewDocument,
        data: Data,
        byteCount: Int,
        theme: MobilePreviewTheme,
        style: MobileMolecularStyle,
        waterRepresentation: MobileWaterRepresentation,
        molstarQuality: MobileMolstarQuality,
        usesMesoscaleViewer: Bool
    ) throws -> String {
        let resolvedFormat = document.fileExtension == "cif" ? detectCIFFormat(data: data) : document.format
        let xyzFrameCount = document.xyzFrameCount(in: data)
        let trajectoryFrameCount = xyzFrameCount > 1 ? xyzFrameCount : 0
        let payload: [String: Any] = [
            "format": resolvedFormat,
            "molstarFormat": resolvedFormat,
            "binary": document.isBinaryFormat,
            "renderer": "molstar",
            "requestedRenderer": "molstar",
            "allowMolstarFallback": true,
            "label": document.displayName,
            "previewRequestID": UUID().uuidString,
            "byteCount": byteCount,
            "previewByteCount": byteCount,
            "sourceExtension": document.fileExtension,
            "viewerProfile": usesMesoscaleViewer ? "mesoscale" : "structure",
            "graphicsMode": molstarQuality == .high ? "quality" : "balanced",
            "stagedEntries": [],
            "quickLookBuild": "ios-mobile",
            "quickLookViewer": true,
            "debug": false,
            "theme": theme.rawValue,
            "themeTokens": [:],
            "canvasBackground": theme.canvasBackground,
            "molstarStyle": style.rawValue,
            "molstarDisableAntialiasing": false,
            "molstarPickScale": 1,
            "molstarPixelScale": 1,
            "molstarPreferWebgl1": false,
            "molstarResolutionMode": molstarQuality.resolutionMode,
            "waterRepresentation": waterRepresentation.configValue,
            "uiScale": 0.9,
            "overlayOpacity": 0.86,
            "transparentBackground": false,
            "sdfGrid": false,
            "sdfPosePager": document.format == "sdf",
            "trajectoryControls": true,
            "trajectoryFrameCount": trajectoryFrameCount,
            "showPanelControls": false,
            "layoutShowControls": false,
            "layoutShowSequence": false,
            "layoutShowLog": false,
            "layoutShowLeftPanel": false,
            "viewportShowControls": true,
            "viewportShowReset": true,
            "viewportShowSettings": true,
            "viewportShowScreenshotControls": true,
            "viewportShowSelectionMode": true,
            "viewportShowAnimation": true,
            "defaultLayoutState": [
                "left": "hidden",
                "right": "hidden",
                "sequence": "hidden",
                "log": "hidden"
            ],
            "canOpenInVesta": false,
            "molstarAvailable": true
        ]
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    private static func inlineHTML(title: String, theme: MobilePreviewTheme, usesMesoscaleViewer: Bool) -> String {
        if usesMesoscaleViewer {
            return mesoscaleInlineHTML(title: title, theme: theme)
        }
        let safeTitle = escapeHTML(title)
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
          <meta http-equiv="Content-Security-Policy" content="\(molstarRuntimeCSP)" />
          <title>Burette - \(safeTitle)</title>
          <link rel="stylesheet" href="../assets/molstar.css" />
          <link rel="stylesheet" href="../assets/viewer-runtime.css" />
          <script>
            (function () {
              function post(type, message, payload) {
                var body = Object.assign({ type: type, message: String(message || '') }, payload || {});
                try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage(body); } catch (_) {}
              }
              window.__mqlPost = post;
              window.__mqlStatus = function (message, kind) {
                var text = String(message || '');
                var el = document.getElementById('status');
                if (el) el.textContent = text;
                post(kind === 'error' ? 'error' : 'status', text);
              };
              window.BuretteMobileControls = window.BuretteMobileControls || {
                pendingLayoutState: null,
                setLayout: function (state) {
                  this.pendingLayoutState = state || {};
                  if (typeof window.BuretteApplyMobileLayoutState === 'function') {
                    window.BuretteApplyMobileLayoutState(this.pendingLayoutState);
                  }
                },
                runAction: function (name) {
                  if (typeof window.BuretteRunMobileControlAction === 'function') {
                    window.BuretteRunMobileControlAction(String(name || ''));
                  }
                },
                runContextMenuAction: function (action, mode) {
                  if (typeof window.BuretteRunMobileContextMenuAction === 'function') {
                    window.BuretteRunMobileContextMenuAction(String(action || ''), String(mode || 'molecule'));
                  }
                }
              };
              window.__mqlAction = function (name) { post('action', name); };
              window.__mqlDebug = function () {};
              window.addEventListener('error', function (event) {
                var message = (event.error && event.error.stack) || event.message || String(event);
                window.__mqlStatus('[web] JavaScript error\\n\\n' + message, 'error');
              });
              window.addEventListener('unhandledrejection', function (event) {
                var reason = event.reason || {};
                var message = reason.stack || reason.message || String(reason);
                window.__mqlStatus('[web] Unhandled promise rejection\\n\\n' + message, 'error');
              });
            })();
          </script>
        </head>
        <body class="burette-opaque-background burette-quicklook-host burette-mobile-host">
          <div id="app"></div>
          <style>
            html,
            body,
            #app {
              width: 100%;
              height: 100%;
              min-height: 100%;
              margin: 0;
              padding: 0;
              overflow: hidden;
              background: \(theme.canvasBackground);
            }
            body.burette-mobile-host #app {
              position: fixed;
              inset: 0;
            }
            body.burette-mobile-host,
            body.burette-mobile-host .msp-plugin,
            body.burette-mobile-host .msp-plugin canvas {
              -webkit-touch-callout: none;
              -webkit-user-select: none;
              touch-action: none;
              user-select: none;
            }
            body.burette-mobile-host #buret-toolbar {
              display: none !important;
            }
            body.burette-mobile-host .buret-docking-poses {
              display: none !important;
            }
            body.burette-mobile-host .buret-generate-3d-control,
            body.burette-mobile-host .buret-generate-3d-menu {
              display: none !important;
            }
          </style>
          <script src="../assets/viewer-shell.js"></script>
          <div id="status">[web] HTML body created. Waiting for embedded data and Mol* script...</div>
          <script>
            window.BuretteInlineMode = true;
            window.BuretteDebug = false;
            window.BurettePanelControlsVisible = false;
            window.BuretteCacheBuster = String(Date.now());
            window.BuretteRDKitWasmDataURL = '../assets/rdkit/rdkit-wasm.js';
            window.BuretteSdfCollectionURL = '../assets/sdf-collection-scene.js';
            window.BurettePolymerPickURL = '../assets/polymer-pick.js';
            window.BuretteSceneMediaURL = '../assets/scene-media.js';
            window.BuretteAtomDragURL = '../assets/atom-drag.js';
          </script>
          <script src="../assets/molstar.js"></script>
          <script src="preview-config.js"></script>
        \(viewerScriptTags)
        </body>
        </html>
        """
    }

    private static func mesoscaleInlineHTML(title: String, theme: MobilePreviewTheme) -> String {
        let safeTitle = escapeHTML(title)
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
          <meta http-equiv="Content-Security-Policy" content="\(molstarRuntimeCSP)" />
          <title>Burette Mesoscale - \(safeTitle)</title>
          <link rel="stylesheet" href="../assets/mesoscale.css" />
          <style>html,body,#app{width:100%;height:100%;margin:0;overflow:hidden;background:\(theme.canvasBackground)}#status{position:fixed;left:16px;bottom:16px;z-index:10000;padding:10px 12px;border-radius:8px;background:#17191f;color:#fff;font:13px -apple-system,BlinkMacSystemFont,sans-serif}.hidden{display:none}</style>
          <script>
            window.addEventListener('error', function (event) {
              try { window.webkit.messageHandlers.burette.postMessage({ type: 'error', message: event.message || 'Mesoscale script error' }); } catch (_) {}
            });
          </script>
        </head>
        <body class="burette-opaque-background burette-mobile-host">
          <div id="app"></div>
          <div id="status" class="hidden">Loading \(safeTitle)…</div>
          <script src="preview-config.js"></script>
          <script src="preview-data.js"></script>
          <script src="../assets/mesoscale.js"></script>
        </body>
        </html>
        """
    }

    private static func isMesoscalePreview(document: MobilePreviewDocument, data: Data) -> Bool {
        let fileExtension = document.fileExtension
        if ["molj", "molx", "mesozip"].contains(fileExtension) { return true }
        let name = document.displayName.lowercased()
        if fileExtension == "bcif" {
            return name.contains("cellpack") || name.contains("petworld") || name.contains("mesoscale")
        }
        guard ["cif", "mmcif", "mcif"].contains(fileExtension) else { return false }
        let header = String(decoding: data.prefix(256 * 1024), as: UTF8.self).uppercased()
        return header.contains("CELLPACK") || header.contains("_PDBX_MODEL.") || header.contains("_PDBX_MODEL ")
    }

    enum RuntimeError: LocalizedError {
        case cachesUnavailable
        case emptySample
        case sampleTooLarge
        case missingResource(String)

        var errorDescription: String? {
            switch self {
            case .cachesUnavailable:
                return "Caches directory is unavailable."
            case .sampleTooLarge:
                return "Mobile previews support files up to 32 MiB. Open a smaller file or use Burette on desktop."
            case .emptySample:
                return "Bundled structure file is empty."
            case .missingResource(let name):
                return "Bundled resource is missing: \(name)."
            }
        }
    }
}
