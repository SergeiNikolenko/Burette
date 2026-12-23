import Foundation
import zlib

// MARK: - Biomolecular, Pharmacophore & Core Structure Parser

enum PreviewStructureTextConverter {
    struct Atom {
        let symbol: String
        let x: Double
        let y: Double
        let z: Double
    }

    struct CIFCell {
        let a: Double
        let b: Double
        let c: Double
        let alpha: Double
        let beta: Double
        let gamma: Double
    }

    struct ConvertedStructure {
        let data: Data
        let format: StructureFormat
        let auxiliaryFiles: [RuntimeAuxiliaryFile]
        let stagedEntries: [[String: Any]]
    }

    private struct MaestroAtom {
        let symbol: String
        let atomName: String
        let residueName: String
        let residueNumber: Int
        let chainName: String
        let x: Double
        let y: Double
        let z: Double
    }

    private struct MaestroPDBCandidate {
        let atoms: [MaestroAtom]
        let solventAtoms: [MaestroAtom]
        let proteinAtomCount: Int
        let omittedSolventAtomCount: Int
        let nonWaterAtomCount: Int
    }

    private struct MaestroPDBBundle {
        let primaryAtoms: [MaestroAtom]
        let solventAtoms: [MaestroAtom]
    }

    typealias Vec3 = (Double, Double, Double)

    private struct PharmacophoreFeature {
        let name: String
        let x: Double
        let y: Double
        let z: Double
        let radius: Double
        let vector: Vec3?
    }

    private struct PharmacophoreSphere {
        let x: Double
        let y: Double
        let z: Double
        let radius: Double
    }

    private struct PharmacophorePreview {
        let features: [PharmacophoreFeature]
        let connectors: [(Int, Int)]
        let volumeSpheres: [PharmacophoreSphere]
        let structurePDB: String?
    }

    static func convertedData(from data: Data, fileExtension: String, label: String) -> ConvertedStructure? {
        if ["ph4", "json"].contains(fileExtension.lowercased()),
           let pdb = pharmacophorePDBData(from: data, fileExtension: fileExtension, label: label) {
            return ConvertedStructure(data: pdb, format: .convertedPDB, auxiliaryFiles: [], stagedEntries: [])
        }
        if isMaestroExtension(fileExtension), let bundle = maestroPDBBundle(from: data), !bundle.primaryAtoms.isEmpty {
            let solventPath = "preview-solvent.pdb"
            let solventData = bundle.solventAtoms.isEmpty
                ? nil
                : maestroPDBData(from: bundle.solventAtoms, remark: "Burette staged CMS solvent preview")
            let auxiliaryFiles = solventData.map { [RuntimeAuxiliaryFile(path: solventPath, data: $0)] } ?? []
            let stagedEntries: [[String: Any]] = solventData == nil ? [] : [[
                "path": "./\(solventPath)",
                "format": "pdb",
                "binary": false,
                "label": "\(label) solvent",
                "representation": "solvent-lines",
                "requiredForReady": true
            ]]
            return ConvertedStructure(
                data: maestroPDBData(from: bundle.primaryAtoms, remark: "Burette staged CMS protein and ligand preview"),
                format: .convertedPDB,
                auxiliaryFiles: auxiliaryFiles,
                stagedEntries: stagedEntries
            )
        }
        if isGROExtension(fileExtension),
           let pdb = groPDBData(from: data, label: label) {
            return ConvertedStructure(data: pdb, format: .convertedPDB, auxiliaryFiles: [], stagedEntries: [])
        }
        if isMOL2Extension(fileExtension),
           let pdb = mol2PDBData(from: data, label: label) {
            return ConvertedStructure(data: pdb, format: .convertedPDB, auxiliaryFiles: [], stagedEntries: [])
        }
        if usesPDBTextFallback(fileExtension),
           let pdb = pdbData(from: data, fileExtension: fileExtension, label: label) {
            return ConvertedStructure(data: pdb, format: .convertedPDB, auxiliaryFiles: [], stagedEntries: [])
        }
        if ["lammpstrj", "dump", "pos"].contains(fileExtension.lowercased()),
           let xyz = lammpsDumpXYZData(from: data, label: label) {
            return ConvertedStructure(data: xyz, format: .convertedXYZ, auxiliaryFiles: [], stagedEntries: [])
        }
        guard let xyz = xyzData(from: data, fileExtension: fileExtension, label: label) else { return nil }
        return ConvertedStructure(data: xyz, format: .convertedXYZ, auxiliaryFiles: [], stagedEntries: [])
    }

    static func xyzData(from data: Data, fileExtension: String, label: String) -> Data? {
        guard let atoms = atoms(from: data, fileExtension: fileExtension), !atoms.isEmpty else { return nil }
        var xyz = "\(atoms.count)\nConverted from \(label)\n"
        for atom in atoms {
            xyz += "\(atom.symbol) \(format(atom.x)) \(format(atom.y)) \(format(atom.z))\n"
        }
        return Data(xyz.utf8)
    }

    private static func atoms(from data: Data, fileExtension: String) -> [Atom]? {
        let text = decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        switch fileExtension.lowercased() {
        case "abi":
            return parseABINIT(lines)
        case "cif", "mmcif", "mcif":
            return parseCIFCore(lines)
        case "cub", "cube":
            return parseCube(lines)
        case "fdf":
            return parseFDF(lines)
        case "vasp":
            return parseVasp(lines)
        case "in", "inp":
            return parseQuantumEspressoInput(lines) ?? parseQSiteGeometry(lines) ?? parseBestCoordinateBlock(lines)
        case "nw", "psi4", "qcin":
            return parseBestCoordinateBlock(lines)
        case "log", "out":
            return parseOrcaOutput(lines) ?? parseGaussianOutput(lines) ?? parseBestCoordinateBlock(lines)
        case "inpcrd", "rst7", "restrt":
            return parseAmberRestart(lines)
        case "lammpstrj", "dump", "pos":
            return parseLammpsDump(lines)
        case "cfg":
            return parseAtomeyeCFG(lines) ?? parseMLIPCFG(lines)
        case "data", "lammps", "lmp":
            return parseLammpsData(lines)
        case "crd":
            return parseCharmmCoordinates(lines)
        case "rst":
            return parseCharmmCoordinates(lines) ?? parseAmberRestart(lines)
        case "state", "xml":
            return parseXMLPositions(text) ?? parseHOOMDXMLAtoms(text)
        case "cms", "mae", "maegz":
            return parseMaestroAtoms(lines, atomLimit: 20_000)
        default:
            return nil
        }
    }

    static func shouldPreferConvertedMolstarData(fileExtension: String) -> Bool {
        ["ph4", "json"].contains(fileExtension.lowercased()) || isGROExtension(fileExtension) || isMOL2Extension(fileExtension)
    }

    static func lammpsDumpFrameCount(_ lines: [String]) -> Int {
        parseLammpsDumpFrames(lines).count
    }

    private static func lammpsDumpXYZData(from data: Data, label: String) -> Data? {
        let text = decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let frames = parseLammpsDumpFrames(lines)
        guard !frames.isEmpty else { return nil }

        var xyz = ""
        for (frameIndex, atoms) in frames.enumerated() {
            xyz += "\(atoms.count)\nConverted from \(label) frame \(frameIndex + 1)\n"
            for atom in atoms {
                xyz += "\(atom.symbol) \(format(atom.x)) \(format(atom.y)) \(format(atom.z))\n"
            }
        }
        return Data(xyz.utf8)
    }

    private static func pharmacophorePDBData(from data: Data, fileExtension: String, label: String) -> Data? {
        let preview: PharmacophorePreview?
        switch fileExtension.lowercased() {
        case "ph4":
            preview = parseMOEPh4Preview(decodeText(data))
        case "json":
            preview = parsePharmitJSONPreview(data)
        default:
            preview = nil
        }
        guard let preview, !preview.features.isEmpty else { return nil }
        return pharmacophorePDBData(from: preview, label: label)
    }

    private static func parsePharmitJSONPreview(_ data: Data) -> PharmacophorePreview? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let points = object["points"] as? [[String: Any]] else { return nil }
        let features = points.compactMap { point -> PharmacophoreFeature? in
            if let enabled = point["enabled"] as? Bool, !enabled { return nil }
            guard let name = point["name"] as? String,
                  let x = point["x"] as? Double,
                  let y = point["y"] as? Double,
                  let z = point["z"] as? Double else { return nil }
            return PharmacophoreFeature(
                name: name,
                x: x,
                y: y,
                z: z,
                radius: point["radius"] as? Double ?? 1.0,
                vector: (point["hasvec"] as? Bool) == true ? normalizedPharmacophoreVector(point["svector"]) : nil
            )
        }
        return features.isEmpty ? nil : PharmacophorePreview(
            features: features,
            connectors: [],
            volumeSpheres: [],
            structurePDB: joinedPDBBlocks(object["receptor"], object["ligand"])
        )
    }

    private static func parseMOEPh4Preview(_ text: String) -> PharmacophorePreview? {
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("#moe:ph4que") else { return nil }
        let tokens = text.split { $0.isWhitespace }.map(String.init)
        guard let featureIndex = tokens.firstIndex(of: "#feature"),
              featureIndex + 1 < tokens.count,
              let featureCount = Int(tokens[featureIndex + 1]),
              featureCount > 0,
              featureCount <= 100_000 else { return nil }
        var index = featureIndex + 2
        while index + 1 < tokens.count {
            if tokens[index] == "m", tokens[index + 1] == "ix" {
                index += 2
                break
            }
            index += 1
        }
        var features: [PharmacophoreFeature] = []
        for _ in 0..<featureCount {
            guard index + 8 < tokens.count, !tokens[index].hasPrefix("#") else { break }
            guard let x = Double(tokens[index + 2]),
                  let y = Double(tokens[index + 3]),
                  let z = Double(tokens[index + 4]) else { return nil }
            features.append(PharmacophoreFeature(
                name: tokens[index],
                x: x,
                y: y,
                z: z,
                radius: Double(tokens[index + 5]) ?? 1.0,
                vector: nil
            ))
            index += 9
        }
        return features.isEmpty ? nil : PharmacophorePreview(
            features: features,
            connectors: parseMOEPh4Constraints(tokens, featureCount: features.count),
            volumeSpheres: parseMOEPh4VolumeSpheres(tokens),
            structurePDB: nil
        )
    }

    private static func pharmacophorePDBData(from preview: PharmacophorePreview, label: String) -> Data {
        var pdb = "REMARK Pharmacophore preview converted from \(label)\n"
        pdb += "REMARK Feature centers are pseudo-atoms; Pharmit vectors and MOE constraints are rendered as CONECT sticks.\n"
        if !preview.volumeSpheres.isEmpty {
            pdb += "REMARK MOE volume spheres are rendered as low-occupancy pseudo-atoms.\n"
        }
        if let structurePDB = preview.structurePDB {
            pdb += structurePDB
            if !structurePDB.hasSuffix("\n") { pdb += "\n" }
        }
        var serial = maxPDBSerial(preview.structurePDB) + 1
        var featureSerials: [Int] = []
        var conectLines: [(Int, Int)] = []
        for (index, feature) in preview.features.enumerated() {
            guard serial <= 99_999 else { break }
            let featureSerial = serial
            featureSerials.append(featureSerial)
            pdb += pharmacophorePDBAtomLine(serial: featureSerial, feature: feature, residueNumber: min(index + 1, 9999))
            serial += 1
            if let vector = feature.vector, serial <= 99_999 {
                let length = max(feature.radius * 2.0, 1.25)
                pdb += pharmacophorePDBAtomLine(
                    serial: serial,
                    name: "vector",
                    x: feature.x + vector.0 * length,
                    y: feature.y + vector.1 * length,
                    z: feature.z + vector.2 * length,
                    radius: 0.2,
                    atomName: "VEC",
                    residueName: "VEC",
                    chain: "V",
                    residueNumber: min(index + 1, 9999),
                    element: "C"
                )
                conectLines.append((featureSerial, serial))
                serial += 1
            }
        }
        for (left, right) in preview.connectors {
            guard left >= 0, right >= 0, left < featureSerials.count, right < featureSerials.count else { continue }
            conectLines.append((featureSerials[left], featureSerials[right]))
        }
        for (index, sphere) in preview.volumeSpheres.enumerated() {
            guard serial <= 99_999 else { break }
            pdb += pharmacophorePDBAtomLine(
                serial: serial,
                name: "volume",
                x: sphere.x,
                y: sphere.y,
                z: sphere.z,
                radius: sphere.radius,
                atomName: "VOL",
                residueName: "VOL",
                chain: "Q",
                residueNumber: min(index + 1, 9999),
                occupancy: 0.2,
                element: "C"
            )
            serial += 1
        }
        for (left, right) in conectLines {
            pdb += String(format: "CONECT%5d%5d\n", left, right)
        }
        pdb += "END\n"
        return Data(pdb.utf8)
    }

    private static func pharmacophorePDBAtomLine(
        serial: Int,
        feature: PharmacophoreFeature,
        residueNumber: Int
    ) -> String {
        pharmacophorePDBAtomLine(
            serial: serial,
            name: feature.name,
            x: feature.x,
            y: feature.y,
            z: feature.z,
            radius: feature.radius,
            atomName: pharmacophoreAtomName(feature.name),
            residueName: pharmacophoreResidueName(feature.name),
            chain: "P",
            residueNumber: residueNumber,
            element: pharmacophoreFeatureSymbol(feature.name)
        )
    }

    private static func pharmacophorePDBAtomLine(
        serial: Int,
        name: String,
        x: Double,
        y: Double,
        z: Double,
        radius: Double,
        atomName: String,
        residueName: String,
        chain: String,
        residueNumber: Int,
        occupancy: Double = 1.0,
        element: String
    ) -> String {
        let formattedAtomName = formatPDBAtomName(atomName, symbol: element)
        let atomNameField = formattedAtomName.padding(toLength: 4, withPad: " ", startingAt: 0)
        let elementField = String(repeating: " ", count: max(0, 2 - element.count)) + truncateASCII(element, maxLength: 2)
        let cleanResidueName = truncateASCII(residueName, maxLength: 3)
        let cleanChain = String((truncateASCII(chain, maxLength: 1).isEmpty ? "P" : truncateASCII(chain, maxLength: 1)).prefix(1))
        _ = name
        return String(
            format: "HETATM%5d %@ %3@ %@%4d    %8.3f%8.3f%8.3f%6.2f%6.2f          %@\n",
            min(serial, 99_999),
            atomNameField,
            cleanResidueName,
            cleanChain,
            min(residueNumber, 9999),
            x,
            y,
            z,
            occupancy,
            radius,
            elementField
        )
    }

    private static func pharmacophoreFeatureSymbol(_ name: String) -> String {
        let lower = name.lowercased()
        if lower.contains("acceptor") || lower.hasPrefix("acc") { return "O" }
        if lower.contains("donor") || lower.hasPrefix("don") { return "N" }
        if lower.contains("positive") || lower.contains("pos") { return "P" }
        if lower.contains("negative") || lower.contains("neg") { return "S" }
        return "C"
    }

    private static func pharmacophoreAtomName(_ name: String) -> String {
        String(name.filter { ($0.isASCII && $0.isLetter) || $0.isNumber }.prefix(4))
    }

    private static func pharmacophoreResidueName(_ name: String) -> String {
        let lower = name.lowercased()
        if lower.contains("acceptor") || lower.hasPrefix("acc") { return "ACC" }
        if lower.contains("donor") || lower.hasPrefix("don") { return "DON" }
        if lower.contains("aromatic") || lower.hasPrefix("aro") { return "ARO" }
        if lower.contains("hydrophobic") || lower.hasPrefix("hyd") { return "HYD" }
        if lower.contains("positive") || lower.contains("pos") { return "POS" }
        if lower.contains("negative") || lower.contains("neg") { return "NEG" }
        return "PH4"
    }

    private static func normalizedPharmacophoreVector(_ value: Any?) -> Vec3? {
        guard let vector = value as? [String: Any],
              let x = vector["x"] as? Double,
              let y = vector["y"] as? Double,
              let z = vector["z"] as? Double else { return nil }
        let length = sqrt(x * x + y * y + z * z)
        guard length > 0.000_001 else { return nil }
        return (x / length, y / length, z / length)
    }

    private static func joinedPDBBlocks(_ blocks: Any?...) -> String? {
        var lines: [String] = []
        for block in blocks {
            guard let text = block as? String else { continue }
            for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
                let trimmed = String(line).trimmingCharacters(in: CharacterSet(charactersIn: "\r"))
                guard !trimmed.isEmpty, trimmed != "END", trimmed != "ENDMDL" else { continue }
                if trimmed.hasPrefix("ATOM") ||
                    trimmed.hasPrefix("HETATM") ||
                    trimmed.hasPrefix("TER") ||
                    trimmed.hasPrefix("CONECT") {
                    lines.append(trimmed)
                }
            }
        }
        guard !lines.isEmpty else { return nil }
        lines.append("TER")
        return lines.joined(separator: "\n") + "\n"
    }

    private static func maxPDBSerial(_ pdb: String?) -> Int {
        guard let pdb else { return 0 }
        var maxSerial = 0
        for line in pdb.split(separator: "\n", omittingEmptySubsequences: false) {
            guard line.hasPrefix("ATOM") || line.hasPrefix("HETATM"), line.count >= 11 else { continue }
            let start = line.index(line.startIndex, offsetBy: 6)
            let end = line.index(line.startIndex, offsetBy: 11)
            let serial = Int(line[start..<end].trimmingCharacters(in: .whitespaces)) ?? 0
            maxSerial = max(maxSerial, serial)
        }
        return maxSerial
    }

    private static func parseMOEPh4Constraints(_ tokens: [String], featureCount: Int) -> [(Int, Int)] {
        guard var index = tokens.firstIndex(of: "#constraint"),
              index + 1 < tokens.count,
              let count = Int(tokens[index + 1]),
              count > 0,
              count <= 100_000 else { return [] }
        index += 2
        while index < tokens.count, tokens[index] != "ids" {
            index += 1
        }
        guard index < tokens.count else { return [] }
        index += 2
        var connectors: [(Int, Int)] = []
        for _ in 0..<count {
            guard index + 4 < tokens.count, !tokens[index].hasPrefix("#") else { break }
            guard let idCount = Int(tokens[index + 2]),
                  idCount >= 2,
                  idCount <= tokens.count - index - 3 else { break }
            let left = Int(tokens[index + 3]) ?? 0
            let right = Int(tokens[index + 4]) ?? 0
            if (1...featureCount).contains(left), (1...featureCount).contains(right) {
                connectors.append((left - 1, right - 1))
            }
            index += 3 + idCount
        }
        return connectors
    }

    private static func parseMOEPh4VolumeSpheres(_ tokens: [String]) -> [PharmacophoreSphere] {
        guard var index = tokens.firstIndex(of: "#volumesphere"),
              index + 1 < tokens.count,
              let count = Int(tokens[index + 1]),
              count > 0,
              count <= 100_000 else { return [] }
        index += 2
        while index + 7 < tokens.count {
            if tokens[index] == "x",
               tokens[index + 1] == "r",
               tokens[index + 2] == "y",
               tokens[index + 3] == "r",
               tokens[index + 4] == "z",
               tokens[index + 5] == "r",
               tokens[index + 6] == "r",
               tokens[index + 7] == "r" {
                index += 8
                break
            }
            index += 1
        }
        var spheres: [PharmacophoreSphere] = []
        for _ in 0..<count {
            guard index + 3 < tokens.count, !tokens[index].hasPrefix("#"),
                  let x = Double(tokens[index]),
                  let y = Double(tokens[index + 1]),
                  let z = Double(tokens[index + 2]),
                  let radius = Double(tokens[index + 3]) else { break }
            spheres.append(PharmacophoreSphere(x: x, y: y, z: z, radius: radius))
            index += 4
        }
        return spheres
    }

    private static func pdbData(from data: Data, fileExtension: String, label: String) -> Data? {
        guard let atoms = atoms(from: data, fileExtension: fileExtension), !atoms.isEmpty else { return nil }
        return pdbData(from: atoms, label: label)
    }

    private static func pdbData(from atoms: [Atom], label: String) -> Data {
        var pdb = "REMARK Converted from \(label)\n"
        for (index, atom) in atoms.prefix(99_999).enumerated() {
            pdb += genericPDBAtomLine(serial: index + 1, atom: atom)
            pdb += "\n"
        }
        pushPDBConectLines(&pdb, atoms)
        pdb += "END\n"
        return Data(pdb.utf8)
    }

    private static func genericPDBAtomLine(serial: Int, atom: Atom) -> String {
        let symbol = normalizeElementSymbol(atom.symbol)
        let atomName = formatPDBAtomName(symbol, symbol: symbol)
        let atomNameField = atomName.padding(toLength: 4, withPad: " ", startingAt: 0)
        let elementField = String(repeating: " ", count: max(0, 2 - symbol.count)) + truncateASCII(symbol, maxLength: 2)
        return String(
            format: "HETATM%5d %@ MOL A%4d    %8.3f%8.3f%8.3f  1.00 10.00          %@",
            min(serial, 99_999),
            atomNameField,
            1,
            atom.x,
            atom.y,
            atom.z,
            elementField
        )
    }

    private static func pushPDBConectLines(_ pdb: inout String, _ atoms: [Atom]) {
        let bonds = inferPDBBonds(atoms)
        guard !bonds.isEmpty else { return }
        var adjacency = Array(repeating: [Int](), count: min(atoms.count, 99_999))
        for (left, right) in bonds {
            adjacency[left].append(right + 1)
            adjacency[right].append(left + 1)
        }
        for (index, neighbors) in adjacency.enumerated() {
            var start = 0
            while start < neighbors.count {
                let chunk = neighbors[start..<min(start + 4, neighbors.count)]
                pdb += String(format: "CONECT%5d", index + 1)
                for serial in chunk {
                    pdb += String(format: "%5d", serial)
                }
                pdb += "\n"
                start += 4
            }
        }
    }

    private static func inferPDBBonds(_ atoms: [Atom]) -> [(Int, Int)] {
        let limitedAtoms = Array(atoms.prefix(99_999))
        guard limitedAtoms.count <= 2_000 else { return [] }
        var bonds: [(Int, Int)] = []
        for left in limitedAtoms.indices {
            let leftRadius = covalentRadius(limitedAtoms[left].symbol)
            guard leftRadius > 0 else { continue }
            for right in limitedAtoms.index(after: left)..<limitedAtoms.count {
                let rightRadius = covalentRadius(limitedAtoms[right].symbol)
                guard rightRadius > 0 else { continue }
                let dx = limitedAtoms[left].x - limitedAtoms[right].x
                let dy = limitedAtoms[left].y - limitedAtoms[right].y
                let dz = limitedAtoms[left].z - limitedAtoms[right].z
                let distance = sqrt(dx * dx + dy * dy + dz * dz)
                let maxDistance = min(leftRadius + rightRadius + 0.45, 2.25)
                if distance >= 0.35, distance <= maxDistance {
                    bonds.append((left, right))
                }
            }
        }
        return bonds
    }

    private static func covalentRadius(_ symbol: String) -> Double {
        switch normalizeElementSymbol(symbol) {
        case "H": return 0.31
        case "He": return 0.28
        case "Li": return 1.28
        case "Be": return 0.96
        case "B": return 0.84
        case "C": return 0.76
        case "N": return 0.71
        case "O": return 0.66
        case "F": return 0.57
        case "Ne": return 0.58
        case "Na": return 1.66
        case "Mg": return 1.41
        case "Al": return 1.21
        case "Si": return 1.11
        case "P": return 1.07
        case "S": return 1.05
        case "Cl": return 1.02
        case "Ar": return 1.06
        case "K": return 2.03
        case "Ca": return 1.76
        case "Fe": return 1.24
        case "Co": return 1.18
        case "Ni": return 1.17
        case "Cu": return 1.22
        case "Zn": return 1.22
        case "Br": return 1.20
        case "I": return 1.39
        default: return 0.0
        }
    }

    private static func usesPDBTextFallback(_ fileExtension: String) -> Bool {
        ["abi", "cub", "cube", "fdf", "in", "inp", "log", "nw", "out", "psi4", "qcin"].contains(fileExtension.lowercased())
    }

    private static func isGROExtension(_ fileExtension: String) -> Bool {
        fileExtension.lowercased() == "gro"
    }

    private static func isMOL2Extension(_ fileExtension: String) -> Bool {
        fileExtension.lowercased() == "mol2"
    }

    private static func mol2PDBData(from data: Data, label: String) -> Data? {
        let text = decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var section = ""
        var atoms: [(id: Int, atom: MaestroAtom)] = []
        var bonds: [(Int, Int)] = []
        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.hasPrefix("@<TRIPOS>") {
                section = String(trimmed.dropFirst("@<TRIPOS>".count)).uppercased()
                continue
            }
            guard !trimmed.isEmpty else { continue }
            switch section {
            case "ATOM":
                let parts = fields(trimmed)
                guard parts.count >= 6,
                      let id = Int(parts[0]),
                      let x = Double(parts[2]),
                      let y = Double(parts[3]),
                      let z = Double(parts[4]) else {
                    continue
                }
                let atomName = normalizePDBAtomName(parts[1])
                let residueNumber = parts.count >= 7 ? (Int(parts[6]) ?? 1) : 1
                let residueName = parts.count >= 8 ? normalizePDBResidueName(parts[7]) : "MOL"
                let symbol = mol2ElementSymbol(atomName: atomName, atomType: parts[5])
                atoms.append((
                    id: id,
                    atom: MaestroAtom(
                        symbol: symbol,
                        atomName: atomName.isEmpty ? symbol : atomName,
                        residueName: residueName.isEmpty ? "MOL" : residueName,
                        residueNumber: residueNumber,
                        chainName: "A",
                        x: x,
                        y: y,
                        z: z
                    )
                ))
            case "BOND":
                let parts = fields(trimmed)
                guard parts.count >= 4,
                      let left = Int(parts[1]),
                      let right = Int(parts[2]) else {
                    continue
                }
                bonds.append((left, right))
            default:
                continue
            }
        }
        guard !atoms.isEmpty else { return nil }
        var pdb = "REMARK Converted from \(label)\n"
        var serialByID: [Int: Int] = [:]
        for (index, entry) in atoms.prefix(99_999).enumerated() {
            let serial = index + 1
            serialByID[entry.id] = serial
            pdb += maestroPDBAtomLine(serial: serial, atom: entry.atom)
            pdb += "\n"
        }
        pushPDBConectLines(&pdb, bonds: bonds, serialByID: serialByID)
        pdb += "END\n"
        return Data(pdb.utf8)
    }

    private static func pushPDBConectLines(_ pdb: inout String, bonds: [(Int, Int)], serialByID: [Int: Int]) {
        var adjacency: [Int: Set<Int>] = [:]
        for (leftID, rightID) in bonds {
            guard let left = serialByID[leftID], let right = serialByID[rightID], left != right else { continue }
            adjacency[left, default: []].insert(right)
            adjacency[right, default: []].insert(left)
        }
        for serial in adjacency.keys.sorted() {
            let neighbors = Array(adjacency[serial] ?? []).sorted()
            var start = 0
            while start < neighbors.count {
                let chunk = neighbors[start..<min(start + 4, neighbors.count)]
                pdb += String(format: "CONECT%5d", serial)
                for neighbor in chunk {
                    pdb += String(format: "%5d", neighbor)
                }
                pdb += "\n"
                start += 4
            }
        }
    }

    private static func mol2ElementSymbol(atomName: String, atomType: String) -> String {
        let typeSymbol = atomType.split(separator: ".").first.map(String.init) ?? ""
        let normalizedType = normalizeElementSymbol(typeSymbol)
        if isElementSymbol(normalizedType) { return normalizedType }
        let letters = atomName.filter { $0.isASCII && $0.isLetter }
        if letters.count >= 2 {
            let two = normalizeElementSymbol(String(letters.prefix(2)))
            if isElementSymbol(two) { return two }
        }
        if let first = letters.first {
            let one = normalizeElementSymbol(String(first))
            if isElementSymbol(one) { return one }
        }
        return "X"
    }

    private static func groPDBData(from data: Data, label: String) -> Data? {
        let text = decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        guard let atoms = parseGROAtoms(lines, atomLimit: 99_999), !atoms.isEmpty else { return nil }
        var pdb = "REMARK Converted from \(label)\n"
        for (index, atom) in atoms.enumerated() {
            pdb += maestroPDBAtomLine(serial: index + 1, atom: atom)
            pdb += "\n"
        }
        pdb += "END\n"
        return Data(pdb.utf8)
    }

    private static func parseGROAtoms(_ lines: [String], atomLimit: Int) -> [MaestroAtom]? {
        guard lines.count >= 3,
              let declaredAtomCount = Int(lines[1].trimmingCharacters(in: .whitespacesAndNewlines)),
              declaredAtomCount > 0 else { return nil }
        let rows = min(declaredAtomCount, max(0, lines.count - 2), atomLimit)
        var atoms: [MaestroAtom] = []
        atoms.reserveCapacity(min(rows, atomLimit))
        for index in 0..<rows {
            guard let atom = parseGROAtomLine(lines[2 + index]) else { continue }
            atoms.append(atom)
        }
        return atoms.isEmpty ? nil : atoms
    }

    private static func parseGROAtomLine(_ line: String) -> MaestroAtom? {
        guard line.count >= 44 else { return nil }
        let residueNumber = Int(fixedGROField(line, start: 0, length: 5).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 1
        let residueName = normalizeGROResidueName(fixedGROField(line, start: 5, length: 5))
        let atomName = normalizePDBAtomName(fixedGROField(line, start: 10, length: 5))
        guard let x = Double(fixedGROField(line, start: 20, length: 8).trimmingCharacters(in: .whitespacesAndNewlines)),
              let y = Double(fixedGROField(line, start: 28, length: 8).trimmingCharacters(in: .whitespacesAndNewlines)),
              let z = Double(fixedGROField(line, start: 36, length: 8).trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return nil
        }
        let symbol = groElementSymbol(atomName: atomName, residueName: residueName)
        return MaestroAtom(
            symbol: symbol,
            atomName: atomName.isEmpty ? symbol : atomName,
            residueName: residueName.isEmpty ? "MOL" : residueName,
            residueNumber: residueNumber,
            chainName: "A",
            x: x * 10.0,
            y: y * 10.0,
            z: z * 10.0
        )
    }

    private static func fixedGROField(_ line: String, start: Int, length: Int) -> String {
        let startIndex = line.index(line.startIndex, offsetBy: min(start, line.count))
        let endIndex = line.index(startIndex, offsetBy: min(length, line.distance(from: startIndex, to: line.endIndex)))
        return String(line[startIndex..<endIndex])
    }

    private static func normalizeGROResidueName(_ value: String) -> String {
        let cleaned = truncateASCII(value.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(), maxLength: 4)
        if cleaned.count > 3 {
            let suffix = String(cleaned.suffix(3))
            if isStandardPolymerResidue(suffix) { return suffix }
        }
        return String(cleaned.prefix(3))
    }

    private static func groElementSymbol(atomName: String, residueName: String) -> String {
        let letters = atomName.filter { $0.isASCII && $0.isLetter }.uppercased()
        guard let first = letters.first else { return "X" }
        if letters.count >= 2 {
            let two = String(letters.prefix(2))
            if ["CL", "BR", "NA", "MG", "ZN", "FE", "CU", "MN", "CO"].contains(two) {
                return normalizeElementSymbol(two)
            }
            if two == "CA", !isStandardPolymerResidue(residueName) {
                return "Ca"
            }
        }
        return normalizeElementSymbol(String(first))
    }

    private static func maestroPDBData(from atoms: [MaestroAtom], remark: String) -> Data {
        var pdb = "REMARK \(remark)\n"
        for (index, atom) in atoms.prefix(99_999).enumerated() {
            pdb += maestroPDBAtomLine(serial: index + 1, atom: atom)
            pdb += "\n"
        }
        pdb += "END\n"
        return Data(pdb.utf8)
    }

    private static func maestroPDBBundle(from data: Data) -> MaestroPDBBundle? {
        let text = decodeText(data)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        return parseMaestroPDBBundle(lines, atomLimit: 99_999)
    }

    private static func parseMaestroPDBBundle(_ lines: [String], atomLimit: Int) -> MaestroPDBBundle? {
        var index = 0
        var bestCandidate: MaestroPDBCandidate?
        var bestSolventCandidate: MaestroPDBCandidate?
        while index < lines.count {
            let trimmed = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed.hasPrefix("m_atom["), trimmed.hasSuffix("{") else {
                index += 1
                continue
            }
            index += 1

            var headers: [String] = []
            var hasImplicitAtomIndex = false
            while index < lines.count {
                let headerLine = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                index += 1
                if headerLine == ":::" { break }
                if headerLine.hasPrefix("#") {
                    hasImplicitAtomIndex = hasImplicitAtomIndex || headerLine.lowercased().contains("first column is atom index")
                    continue
                }
                if headerLine == "}" {
                    headers.removeAll()
                    break
                }
                headers += fields(headerLine)
            }
            guard !headers.isEmpty,
                  let xIndex = maestroHeaderIndex(headers, "r_m_x_coord"),
                  let yIndex = maestroHeaderIndex(headers, "r_m_y_coord"),
                  let zIndex = maestroHeaderIndex(headers, "r_m_z_coord") else {
                continue
            }
            let atomicNumberIndex = maestroHeaderIndex(headers, "i_m_atomic_number")
            let elementIndex = maestroHeaderIndex(headers, "s_m_element") ?? maestroHeaderIndex(headers, "s_m_pdb_element")
            let atomNameIndex = maestroHeaderIndex(headers, "s_m_atom_name") ?? maestroHeaderIndex(headers, "s_m_pdb_atom_name")
            let pdbAtomNameIndex = maestroHeaderIndex(headers, "s_m_pdb_atom_name") ?? atomNameIndex
            let residueNameIndex = maestroHeaderIndex(headers, "s_m_pdb_residue_name") ?? maestroHeaderIndex(headers, "s_m_mmod_res")
            let residueNumberIndex = maestroHeaderIndex(headers, "i_m_residue_number")
            let chainNameIndex = maestroHeaderIndex(headers, "s_m_chain_name")
            let rowOffset = hasImplicitAtomIndex ? 1 : 0
            var atoms: [MaestroAtom] = []

            while index < lines.count {
                let rowLine = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                index += 1
                if rowLine == ":::" || rowLine == "}" { break }
                if rowLine.isEmpty { continue }
                let row = maestroTokens(rowLine)
                guard let x = rowValue(row, xIndex + rowOffset).flatMap(Double.init),
                      let y = rowValue(row, yIndex + rowOffset).flatMap(Double.init),
                      let z = rowValue(row, zIndex + rowOffset).flatMap(Double.init),
                      let symbol = maestroAtomSymbol(
                        row,
                        rowOffset: rowOffset,
                        atomicNumberIndex: atomicNumberIndex,
                        elementIndex: elementIndex,
                        atomNameIndex: atomNameIndex
                      ) else {
                    continue
                }
                var atomName = symbol
                if let pdbAtomNameIndex,
                   let value = rowValue(row, pdbAtomNameIndex + rowOffset) {
                    let normalized = normalizePDBAtomName(value)
                    if !normalized.isEmpty { atomName = normalized }
                }
                var residueName = "MOL"
                if let residueNameIndex,
                   let value = rowValue(row, residueNameIndex + rowOffset) {
                    let normalized = normalizePDBResidueName(value)
                    if !normalized.isEmpty { residueName = normalized }
                }
                let residueNumber = residueNumberIndex
                    .flatMap { rowValue(row, $0 + rowOffset) }
                    .flatMap(Int.init) ?? 1
                let chainName = chainNameIndex
                    .flatMap { rowValue(row, $0 + rowOffset) }
                    .flatMap { $0.first(where: { $0.isASCII && $0.isLetter || $0.isNumber }) }
                    .map(String.init) ?? "A"
                atoms.append(MaestroAtom(
                    symbol: symbol,
                    atomName: atomName,
                    residueName: residueName,
                    residueNumber: residueNumber,
                    chainName: chainName,
                    x: x,
                    y: y,
                    z: z
                ))
                if atoms.count >= atomLimit { break }
            }
            if let candidate = maestroPDBCandidate(from: atoms),
               isBetterMaestroPDBCandidate(candidate, than: bestCandidate) {
                bestCandidate = candidate
            }
            if let candidate = maestroPDBCandidate(from: atoms),
               isBetterMaestroSolventCandidate(candidate, than: bestSolventCandidate) {
                bestSolventCandidate = candidate
            }
        }
        guard let bestCandidate else { return nil }
        return MaestroPDBBundle(
            primaryAtoms: bestCandidate.atoms,
            solventAtoms: bestSolventCandidate?.solventAtoms ?? bestCandidate.solventAtoms
        )
    }

    private static func maestroPDBCandidate(from atoms: [MaestroAtom]) -> MaestroPDBCandidate? {
        var residueAtomCounts: [String: Int] = [:]
        residueAtomCounts.reserveCapacity(atoms.count / 4)
        for atom in atoms {
            let key = "\(atom.chainName)|\(atom.residueNumber)|\(normalizePDBResidueName(atom.residueName))"
            residueAtomCounts[key, default: 0] += 1
        }
        let solventAtoms = atoms.filter { atom in
            let key = "\(atom.chainName)|\(atom.residueNumber)|\(normalizePDBResidueName(atom.residueName))"
            return isSolventAtom(atom, residueAtomCount: residueAtomCounts[key] ?? 1)
        }
        let previewAtoms = atoms.filter { atom in
            let key = "\(atom.chainName)|\(atom.residueNumber)|\(normalizePDBResidueName(atom.residueName))"
            return !isSolventAtom(atom, residueAtomCount: residueAtomCounts[key] ?? 1)
        }
        guard !previewAtoms.isEmpty else { return nil }
        let proteinAtomCount = previewAtoms.filter { isStandardPolymerResidue($0.residueName) }.count
        return MaestroPDBCandidate(
            atoms: previewAtoms,
            solventAtoms: solventAtoms,
            proteinAtomCount: proteinAtomCount,
            omittedSolventAtomCount: solventAtoms.count,
            nonWaterAtomCount: previewAtoms.count
        )
    }

    private static func isBetterMaestroPDBCandidate(
        _ candidate: MaestroPDBCandidate,
        than current: MaestroPDBCandidate?
    ) -> Bool {
        guard let current else { return true }
        if candidate.proteinAtomCount != current.proteinAtomCount {
            return candidate.proteinAtomCount > current.proteinAtomCount
        }
        if candidate.omittedSolventAtomCount != current.omittedSolventAtomCount {
            return candidate.omittedSolventAtomCount < current.omittedSolventAtomCount
        }
        if candidate.nonWaterAtomCount != current.nonWaterAtomCount {
            return candidate.nonWaterAtomCount > current.nonWaterAtomCount
        }
        return candidate.atoms.count > current.atoms.count
    }

    private static func isBetterMaestroSolventCandidate(
        _ candidate: MaestroPDBCandidate,
        than current: MaestroPDBCandidate?
    ) -> Bool {
        guard let current else { return !candidate.solventAtoms.isEmpty }
        if candidate.solventAtoms.count != current.solventAtoms.count {
            return candidate.solventAtoms.count > current.solventAtoms.count
        }
        if candidate.proteinAtomCount != current.proteinAtomCount {
            return candidate.proteinAtomCount > current.proteinAtomCount
        }
        return candidate.atoms.count > current.atoms.count
    }

    private static func parseMaestroAtoms(_ lines: [String], atomLimit: Int) -> [Atom]? {
        var index = 0
        var bestAtoms: [Atom]?
        while index < lines.count {
            let trimmed = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed.hasPrefix("m_atom["), trimmed.hasSuffix("{") else {
                index += 1
                continue
            }
            index += 1

            var headers: [String] = []
            var hasImplicitAtomIndex = false
            while index < lines.count {
                let headerLine = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                index += 1
                if headerLine == ":::" { break }
                if headerLine.hasPrefix("#") {
                    hasImplicitAtomIndex = hasImplicitAtomIndex || headerLine.lowercased().contains("first column is atom index")
                    continue
                }
                if headerLine == "}" {
                    headers.removeAll()
                    break
                }
                headers += fields(headerLine)
            }
            guard !headers.isEmpty,
                  let xIndex = maestroHeaderIndex(headers, "r_m_x_coord"),
                  let yIndex = maestroHeaderIndex(headers, "r_m_y_coord"),
                  let zIndex = maestroHeaderIndex(headers, "r_m_z_coord") else {
                continue
            }
            let atomicNumberIndex = maestroHeaderIndex(headers, "i_m_atomic_number")
            let elementIndex = maestroHeaderIndex(headers, "s_m_element") ?? maestroHeaderIndex(headers, "s_m_pdb_element")
            let atomNameIndex = maestroHeaderIndex(headers, "s_m_atom_name") ?? maestroHeaderIndex(headers, "s_m_pdb_atom_name")
            let rowOffset = hasImplicitAtomIndex ? 1 : 0
            var atoms: [Atom] = []

            while index < lines.count {
                let rowLine = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                index += 1
                if rowLine == ":::" || rowLine == "}" { break }
                if rowLine.isEmpty { continue }
                let row = maestroTokens(rowLine)
                guard let x = rowValue(row, xIndex + rowOffset).flatMap(Double.init),
                      let y = rowValue(row, yIndex + rowOffset).flatMap(Double.init),
                      let z = rowValue(row, zIndex + rowOffset).flatMap(Double.init),
                      let symbol = maestroAtomSymbol(
                        row,
                        rowOffset: rowOffset,
                        atomicNumberIndex: atomicNumberIndex,
                        elementIndex: elementIndex,
                        atomNameIndex: atomNameIndex
                      ) else {
                    continue
                }
                atoms.append(Atom(symbol: symbol, x: x, y: y, z: z))
                if atoms.count >= atomLimit { break }
            }
            if !atoms.isEmpty, atoms.count > (bestAtoms?.count ?? 0) {
                bestAtoms = atoms
            }
        }
        return bestAtoms
    }

    private static func maestroHeaderIndex(_ headers: [String], _ name: String) -> Int? {
        headers.firstIndex { $0.caseInsensitiveCompare(name) == .orderedSame }
    }

    static func maestroTokens(_ line: String) -> [String] {
        var tokens: [String] = []
        var current = ""
        var quote: Character?
        var escaped = false
        for character in line {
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
            if character == " " || character == "\t" {
                if !current.isEmpty {
                    tokens.append(current)
                    current = ""
                }
                continue
            }
            current.append(character)
        }
        if !current.isEmpty { tokens.append(current) }
        return tokens
    }

    private static func rowValue(_ row: [String], _ index: Int) -> String? {
        guard index >= 0, index < row.count else { return nil }
        let value = row[index].trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty || value == "<>" ? nil : value
    }

    private static func maestroAtomSymbol(
        _ row: [String],
        rowOffset: Int,
        atomicNumberIndex: Int?,
        elementIndex: Int?,
        atomNameIndex: Int?
    ) -> String? {
        if let atomicNumberIndex,
           let value = rowValue(row, atomicNumberIndex + rowOffset),
           let atomicNumber = Int(value) {
            return symbol(for: atomicNumber)
        }
        if let elementIndex,
           let value = rowValue(row, elementIndex + rowOffset) {
            let normalized = value.trimmingCharacters(in: CharacterSet(charactersIn: "\"'")).capitalized
            if isElementSymbol(normalized) { return normalized }
        }
        if let atomNameIndex,
           let value = rowValue(row, atomNameIndex + rowOffset) {
            let letters = value.filter { $0.isLetter }
            if let first = letters.first {
                let one = String(first).capitalized
                if isElementSymbol(one) { return one }
                if letters.count >= 2 {
                    let two = String(letters.prefix(2)).capitalized
                    if isElementSymbol(two) { return two }
                }
            }
        }
        return nil
    }

    private static func maestroPDBAtomLine(serial: Int, atom: MaestroAtom) -> String {
        let residueName = isWaterResidue(atom.residueName) ? "HOH" : truncateASCII(atom.residueName, maxLength: 3)
        let atomName = formatPDBAtomName(atom.atomName, symbol: atom.symbol)
        let chain = truncateASCII(atom.chainName, maxLength: 1)
        let record = isStandardPolymerResidue(residueName) ? "ATOM" : "HETATM"
        let recordField = record.padding(toLength: 6, withPad: " ", startingAt: 0)
        let atomNameField = atomName.padding(toLength: 4, withPad: " ", startingAt: 0)
        let residueNameField = String(repeating: " ", count: max(0, 3 - residueName.count)) + residueName
        let chainField = chain.isEmpty ? "A" : chain
        let elementField = String(repeating: " ", count: max(0, 2 - atom.symbol.count)) + truncateASCII(atom.symbol, maxLength: 2)
        return String(
            format: "%@%5d %@ %@ %@%4d    %8.3f%8.3f%8.3f  1.00 10.00          %@",
            recordField,
            min(serial, 99_999),
            atomNameField,
            residueNameField,
            chainField,
            min(max(atom.residueNumber, -999), 9999),
            atom.x,
            atom.y,
            atom.z,
            elementField
        )
    }

    private static func formatPDBAtomName(_ atomName: String, symbol: String) -> String {
        let cleaned = String(atomName.filter { ($0.isASCII && $0.isLetter) || $0.isNumber }.prefix(4))
        return cleaned.isEmpty ? symbol : cleaned
    }

    private static func truncateASCII(_ value: String, maxLength: Int) -> String {
        String(value.filter { ($0.isASCII && $0.isLetter) || $0.isNumber }.prefix(maxLength))
    }

    private static func normalizePDBAtomName(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\"'")))
    }

    private static func normalizePDBResidueName(_ value: String) -> String {
        String(normalizePDBAtomName(value)
            .filter { ($0.isASCII && $0.isLetter) || $0.isNumber }
            .prefix(3))
            .uppercased()
    }

    private static func isStandardPolymerResidue(_ residueName: String) -> Bool {
        [
            "ALA", "ARG", "ASN", "ASP", "CYS", "CYX", "GLN", "GLU", "GLY", "HIS",
            "HID", "HIE", "HIP", "ILE", "LEU", "LYS", "MET", "PHE", "PRO", "SER",
            "THR", "TRP", "TYR", "VAL"
        ].contains(residueName)
    }

    private static func isWaterResidue(_ residueName: String) -> Bool {
        let normalized = normalizePDBResidueName(residueName)
        return ["HOH", "WAT", "H2O", "SOL", "T3P", "TP3", "SPC", "TIP"].contains(normalized)
            || normalized.hasPrefix("TIP")
    }

    private static func isSolventAtom(_ atom: MaestroAtom, residueAtomCount: Int = 1) -> Bool {
        if isWaterResidue(atom.residueName) {
            return true
        }
        guard residueAtomCount == 1 else {
            return false
        }
        return isIonResidue(atom.residueName, symbol: atom.symbol)
    }

    private static func isIonResidue(_ residueName: String, symbol: String) -> Bool {
        let normalizedResidue = normalizePDBResidueName(residueName)
        let normalizedSymbol = symbol.trimmingCharacters(in: .whitespacesAndNewlines).capitalized
        return [
            "LI", "NA", "K", "RB", "CS", "MG", "CA", "SR", "BA",
            "ZN", "MN", "FE", "CO", "NI", "CU", "CL", "BR", "IOD"
        ].contains(normalizedResidue) || [
            "Li", "Na", "K", "Rb", "Cs", "Mg", "Ca", "Sr", "Ba",
            "Zn", "Mn", "Fe", "Co", "Ni", "Cu", "Cl", "Br", "I"
        ].contains(normalizedSymbol)
    }

    private static func isMaestroExtension(_ fileExtension: String) -> Bool {
        ["cms", "mae", "maegz"].contains(fileExtension.lowercased())
    }


    // MARK: - Shared Coordinate, Element & Text Utilities

    static func elementSymbol(fromAtomName value: String) -> String? {
        let clean = value
            .drop { $0.isNumber }
            .filter { $0.isLetter }
        guard !clean.isEmpty else { return nil }
        let two = normalizeElementSymbol(String(clean.prefix(2)))
        if isElementSymbol(two) { return two }
        let one = normalizeElementSymbol(String(clean.prefix(1)))
        return isElementSymbol(one) ? one : nil
    }

    static func parseElementCoordinateLine(_ line: String) -> Atom? {
        let parts = fields(line.trimmingCharacters(in: .whitespacesAndNewlines))
        guard parts.count >= 4,
              isElementSymbol(parts[0]),
              let x = Double(parts[1]),
              let y = Double(parts[2]),
              let z = Double(parts[3]) else {
            return nil
        }
        return Atom(symbol: normalizeElementSymbol(parts[0]), x: x, y: y, z: z)
    }

    static func fields(_ line: String) -> [String] {
        line.split { $0 == " " || $0 == "\t" }.map(String.init)
    }

    static func stripInlineComment(_ line: String) -> String {
        String(line.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
    }

    static func parseVector(_ line: String, scale: Double) -> Vec3? {
        let parts = fields(line)
        guard parts.count >= 3, let x = Double(parts[0]), let y = Double(parts[1]), let z = Double(parts[2]) else { return nil }
        return (x * scale, y * scale, z * scale)
    }

    static func combine(_ x: Double, _ a: Vec3, _ y: Double, _ b: Vec3, _ z: Double, _ c: Vec3) -> Vec3 {
        (x * a.0 + y * b.0 + z * c.0, x * a.1 + y * b.1 + z * c.1, x * a.2 + y * b.2 + z * c.2)
    }

    static func isElementSymbol(_ value: String) -> Bool {
        symbolsByNumber.contains { $0 == value.capitalized }
    }

    static func normalizeElementSymbol(_ value: String) -> String {
        let cleaned = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = cleaned.first else { return "" }
        return String(first).uppercased() + cleaned.dropFirst().lowercased()
    }

    static func symbol(for atomicNumber: Int) -> String {
        guard atomicNumber > 0, atomicNumber <= symbolsByNumber.count else { return "X" }
        return symbolsByNumber[atomicNumber - 1]
    }

    static func format(_ value: Double) -> String {
        String(format: "%.6f", value)
    }

    static func decodeText(_ data: Data) -> String {
        let textData = gzipInflatedDataIfNeeded(data) ?? data
        if let value = String(data: textData, encoding: .utf8) { return value }
        if let value = String(data: textData, encoding: .isoLatin1) { return value }
        return String(decoding: textData, as: UTF8.self)
    }

    private static func gzipInflatedDataIfNeeded(_ data: Data) -> Data? {
        guard data.count >= 2, data[0] == 0x1f, data[1] == 0x8b else { return nil }
        var stream = z_stream()
        var status = inflateInit2_(&stream, 15 + 32, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        defer { inflateEnd(&stream) }
        var output = Data()
        let chunkSize = 64 * 1024
        let maxInflatedBytes = 48 * 1024 * 1024
        return data.withUnsafeBytes { sourceBuffer -> Data? in
            guard let source = sourceBuffer.bindMemory(to: Bytef.self).baseAddress else { return nil }
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: source)
            stream.avail_in = uInt(data.count)
            repeat {
                var chunk = [UInt8](repeating: 0, count: chunkSize)
                let produced = chunk.withUnsafeMutableBytes { chunkBuffer -> Int in
                    stream.next_out = chunkBuffer.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if produced > 0 {
                    let remaining = maxInflatedBytes - output.count
                    if remaining > 0 {
                        output.append(contentsOf: chunk.prefix(min(produced, remaining)))
                    }
                }
                if output.count >= maxInflatedBytes { break }
            } while status == Z_OK
            if status == Z_STREAM_END {
                return output
            }
            if !output.isEmpty && (status == Z_OK || status == Z_BUF_ERROR) {
                return output
            }
            return nil
        }
    }

    private static let symbolsByNumber = [
        "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
        "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
        "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
        "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Y", "Zr",
        "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
        "Sb", "Te", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd",
        "Pm", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb",
        "Lu", "Hf", "Ta", "W", "Re", "Os", "Ir", "Pt", "Au", "Hg",
        "Tl", "Pb", "Bi", "Po", "At", "Rn"
    ]
}
