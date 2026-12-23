import Foundation

// MARK: - Quantum Chemistry & Materials Science Structure Parsers

extension PreviewStructureTextConverter {
    static func parseCube(_ lines: [String]) -> [Atom]? {
        guard lines.count >= 6 else { return nil }
        let countFields = fields(lines[2])
        guard let atomCountToken = countFields.first, let atomCount = Int(atomCountToken), atomCount != 0 else { return nil }
        guard atomCount.magnitude <= lines.count - 6 else { return nil }
        let count = Int(atomCount.magnitude)
        let axisCounts = (3...5).compactMap { index in
            fields(lines[index]).first.flatMap(Int.init)
        }
        guard axisCounts.count == 3 else { return nil }
        let coordinateScale = axisCounts.allSatisfy { $0 > 0 } ? 0.529177210903 : 1.0
        return (0..<count).compactMap { index in
            let parts = fields(lines[6 + index])
            guard parts.count >= 5, let number = Int(parts[0]),
                  let x = Double(parts[2]), let y = Double(parts[3]), let z = Double(parts[4]) else { return nil }
            return Atom(symbol: symbol(for: number), x: x * coordinateScale, y: y * coordinateScale, z: z * coordinateScale)
        }
    }

    static func parseABINIT(_ lines: [String]) -> [Atom]? {
        var atomCount: Int?
        var atomicNumbers: [Int] = []
        var typeIndices: [Int] = []
        var coordinateStart: Int?

        for (index, line) in lines.enumerated() {
            let parts = fields(stripInlineComment(line))
            guard let key = parts.first?.lowercased() else { continue }
            switch key {
            case "natom":
                if parts.count >= 2 { atomCount = Int(parts[1]) }
            case "znucl":
                atomicNumbers += parts.dropFirst().compactMap(Int.init)
            case "typat":
                typeIndices += parts.dropFirst().compactMap(Int.init)
            case "xangst":
                coordinateStart = index + 1
            default:
                continue
            }
        }

        guard let atomCount, atomCount > 0,
              !atomicNumbers.isEmpty,
              typeIndices.count >= atomCount,
              let coordinateStart,
              atomCount <= lines.count - coordinateStart else {
            return nil
        }

        var atoms: [Atom] = []
        for index in 0..<atomCount {
            let parts = fields(stripInlineComment(lines[coordinateStart + index]))
            guard parts.count >= 3,
                  let x = Double(parts[0]),
                  let y = Double(parts[1]),
                  let z = Double(parts[2]) else {
                continue
            }
            let typeNumber = typeIndices[index]
            guard typeNumber > 0, typeNumber <= atomicNumbers.count else { continue }
            let typeIndex = typeNumber - 1
            atoms.append(Atom(symbol: symbol(for: atomicNumbers[typeIndex]), x: x, y: y, z: z))
        }
        return atoms.count == atomCount ? atoms : nil
    }

    static func parseFDF(_ lines: [String]) -> [Atom]? {
        let speciesRows = blockRows(named: "ChemicalSpeciesLabel", in: lines)
        var speciesByID: [Int: String] = [:]
        for row in speciesRows {
            let parts = fields(row)
            guard parts.count >= 2, let speciesID = Int(parts[0]), let atomicNumber = Int(parts[1]) else { continue }
            let explicitSymbol = parts.count >= 3 ? normalizeElementSymbol(parts[2]) : ""
            speciesByID[speciesID] = isElementSymbol(explicitSymbol) ? explicitSymbol : symbol(for: atomicNumber)
        }
        guard !speciesByID.isEmpty else { return nil }

        let coordinateScale = fdfCoordinateScale(lines)
        let coordinateRows = blockRows(named: "AtomicCoordinatesAndAtomicSpecies", in: lines)
        let atoms = coordinateRows.compactMap { row -> Atom? in
            let parts = fields(row)
            guard parts.count >= 4,
                  let x = Double(parts[0]),
                  let y = Double(parts[1]),
                  let z = Double(parts[2]),
                  let speciesID = Int(parts[3]),
                  let symbol = speciesByID[speciesID] else { return nil }
            return Atom(symbol: symbol, x: x * coordinateScale, y: y * coordinateScale, z: z * coordinateScale)
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseCIFCore(_ lines: [String]) -> [Atom]? {
        let cell = parseCIFCell(lines)
        var index = 0
        while index < lines.count {
            guard lines[index].trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "loop_" else {
                index += 1
                continue
            }
            index += 1
            var headers: [String] = []
            while index < lines.count {
                let header = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                guard header.hasPrefix("_") else { break }
                headers.append(header.lowercased())
                index += 1
            }
            guard let fractXIndex = headers.firstIndex(of: "_atom_site_fract_x"),
                  let fractYIndex = headers.firstIndex(of: "_atom_site_fract_y"),
                  let fractZIndex = headers.firstIndex(of: "_atom_site_fract_z") else {
                continue
            }
            let typeIndex = headers.firstIndex(of: "_atom_site_type_symbol")
            let labelIndex = headers.firstIndex(of: "_atom_site_label")
            var atoms: [Atom] = []
            while index < lines.count {
                let line = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
                let lowercased = line.lowercased()
                if line.isEmpty || line.hasPrefix("#") || line.hasPrefix("_") || lowercased == "loop_" || lowercased.hasPrefix("data_") {
                    break
                }
                index += 1
                let parts = maestroTokens(line)
                guard parts.count >= headers.count else { continue }
                let rawSymbol = typeIndex.flatMap { parts.indices.contains($0) ? parts[$0] : nil }
                    ?? labelIndex.flatMap { parts.indices.contains($0) ? parts[$0] : nil }
                    ?? ""
                guard let symbol = elementSymbol(fromAtomName: rawSymbol),
                      let fx = parseCIFNumber(parts[fractXIndex]),
                      let fy = parseCIFNumber(parts[fractYIndex]),
                      let fz = parseCIFNumber(parts[fractZIndex]) else {
                    continue
                }
                let position = cell.map { fractionalToCartesian(fx, fy, fz, cell: $0) } ?? (fx, fy, fz)
                atoms.append(Atom(symbol: symbol, x: position.0, y: position.1, z: position.2))
            }
            if !atoms.isEmpty { return atoms }
        }
        return nil
    }

    private static func parseCIFCell(_ lines: [String]) -> CIFCell? {
        var values: [String: Double] = [:]
        for line in lines {
            let parts = maestroTokens(line.trimmingCharacters(in: .whitespacesAndNewlines))
            guard parts.count >= 2 else { continue }
            let key = parts[0].lowercased()
            guard key.hasPrefix("_cell_"), let value = parseCIFNumber(parts[1]) else { continue }
            values[key] = value
        }
        guard let a = values["_cell_length_a"],
              let b = values["_cell_length_b"],
              let c = values["_cell_length_c"],
              let alpha = values["_cell_angle_alpha"],
              let beta = values["_cell_angle_beta"],
              let gamma = values["_cell_angle_gamma"] else {
            return nil
        }
        return CIFCell(a: a, b: b, c: c, alpha: alpha, beta: beta, gamma: gamma)
    }

    private static func parseCIFNumber(_ value: String) -> Double? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != ".", trimmed != "?" else { return nil }
        let base = trimmed.split(separator: "(", maxSplits: 1).first.map(String.init) ?? trimmed
        return Double(base)
    }

    private static func fractionalToCartesian(_ fx: Double, _ fy: Double, _ fz: Double, cell: CIFCell) -> Vec3 {
        let alpha = cell.alpha * .pi / 180
        let beta = cell.beta * .pi / 180
        let gamma = cell.gamma * .pi / 180
        let cosAlpha = cos(alpha)
        let cosBeta = cos(beta)
        let cosGamma = cos(gamma)
        let sinGamma = sin(gamma) == 0 ? 1 : sin(gamma)
        let a: Vec3 = (cell.a, 0, 0)
        let b: Vec3 = (cell.b * cosGamma, cell.b * sinGamma, 0)
        let cx = cell.c * cosBeta
        let cy = cell.c * (cosAlpha - cosBeta * cosGamma) / sinGamma
        let cz = sqrt(max(0, cell.c * cell.c - cx * cx - cy * cy))
        return combine(fx, a, fy, b, fz, (cx, cy, cz))
    }

    private static func blockRows(named blockName: String, in lines: [String]) -> [String] {
        var rows: [String] = []
        var inside = false
        let normalizedBlockName = blockName.lowercased()
        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = fields(trimmed)
            let marker = parts.first?.lowercased()
            let name = parts.count >= 2 ? parts[1].lowercased() : ""
            if marker == "%block", name == normalizedBlockName {
                inside = true
                continue
            }
            if marker == "%endblock", name == normalizedBlockName {
                break
            }
            if inside, !trimmed.isEmpty, !trimmed.hasPrefix("#") {
                rows.append(trimmed)
            }
        }
        return rows
    }

    private static func fdfCoordinateScale(_ lines: [String]) -> Double {
        for line in lines {
            let parts = fields(line)
            guard parts.count >= 2, parts[0].caseInsensitiveCompare("AtomicCoordinatesFormat") == .orderedSame else {
                continue
            }
            return parts[1].lowercased().contains("bohr") ? 0.529177210903 : 1.0
        }
        return 1.0
    }

    static func parseVasp(_ lines: [String]) -> [Atom]? {
        guard lines.count >= 8, let scale = Double(lines[1].trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        guard let a = parseVector(lines[2], scale: scale),
              let b = parseVector(lines[3], scale: scale),
              let c = parseVector(lines[4], scale: scale) else { return nil }
        let symbols = fields(lines[5])
        let counts = fields(lines[6]).compactMap(Int.init)
        guard !symbols.isEmpty, symbols.count == counts.count, counts.allSatisfy({ $0 >= 0 }) else { return nil }
        var index = 7
        if index < lines.count && lines[index].trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("s") {
            index += 1
        }
        guard index < lines.count else { return nil }
        let mode = lines[index].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let direct = mode.hasPrefix("d")
        index += 1
        var atoms: [Atom] = []
        for (symbolIndex, symbol) in symbols.enumerated() {
            for _ in 0..<counts[symbolIndex] {
                guard index < lines.count else { return atoms.isEmpty ? nil : atoms }
                let parts = fields(lines[index])
                index += 1
                guard parts.count >= 3, let x = Double(parts[0]), let y = Double(parts[1]), let z = Double(parts[2]) else { continue }
                let position = direct ? combine(x, a, y, b, z, c) : (x * scale, y * scale, z * scale)
                atoms.append(Atom(symbol: symbol, x: position.0, y: position.1, z: position.2))
            }
        }
        return atoms
    }

    static func parseQuantumEspressoInput(_ lines: [String]) -> [Atom]? {
        var cell: [Vec3] = []
        var cellScale = 1.0
        var atomStart: Int?
        var direct = false
        for index in lines.indices {
            let lower = lines[index].lowercased()
            if lower.trimmingCharacters(in: .whitespaces).hasPrefix("cell_parameters") {
                if lower.contains("bohr") { cellScale = 0.529177210903 }
                cell = (1...3).compactMap { offset in
                    guard index + offset < lines.count else { return nil }
                    return parseVector(lines[index + offset], scale: cellScale)
                }
            }
            if lower.trimmingCharacters(in: .whitespaces).hasPrefix("atomic_positions") {
                atomStart = index + 1
                direct = lower.contains("crystal")
            }
        }
        guard let atomStart else { return nil }
        var atoms: [Atom] = []
        for line in lines[atomStart...] {
            let parts = fields(line)
            guard parts.count >= 4 else { break }
            guard let x = Double(parts[1]), let y = Double(parts[2]), let z = Double(parts[3]) else { break }
            let position: Vec3
            if direct, cell.count == 3 {
                position = combine(x, cell[0], y, cell[1], z, cell[2])
            } else {
                position = (x, y, z)
            }
            atoms.append(Atom(symbol: parts[0], x: position.0, y: position.1, z: position.2))
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseQSiteGeometry(_ lines: [String]) -> [Atom]? {
        guard let geometryStart = lines.firstIndex(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare("geometry") == .orderedSame }) else {
            return nil
        }
        var atoms: [Atom] = []
        for line in lines[(geometryStart + 1)...] {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.caseInsensitiveCompare("end") == .orderedSame { break }
            let parts = fields(trimmed)
            guard parts.count >= 4,
                  let atomicNumber = Int(parts[0]),
                  let x = Double(parts[1]),
                  let y = Double(parts[2]),
                  let z = Double(parts[3]) else {
                continue
            }
            atoms.append(Atom(symbol: symbol(for: atomicNumber), x: x, y: y, z: z))
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseOrcaOutput(_ lines: [String]) -> [Atom]? {
        var best: [Atom]?
        var index = 0
        while index < lines.count {
            if lines[index].contains("CARTESIAN COORDINATES (ANGSTROEM)") {
                var atoms: [Atom] = []
                index += 1
                while index < lines.count && !(fields(lines[index]).first.map { isElementSymbol($0) } ?? false) {
                    index += 1
                }
                while index < lines.count {
                    let parts = fields(lines[index])
                    guard parts.count >= 4, isElementSymbol(parts[0]),
                          let x = Double(parts[1]), let y = Double(parts[2]), let z = Double(parts[3]) else { break }
                    atoms.append(Atom(symbol: parts[0], x: x, y: y, z: z))
                    index += 1
                }
                if !atoms.isEmpty { best = atoms }
            } else {
                index += 1
            }
        }
        return best
    }

    static func parseGaussianOutput(_ lines: [String]) -> [Atom]? {
        var best: [Atom]?
        var index = 0
        while index < lines.count {
            if lines[index].contains("Standard orientation:") || lines[index].contains("Input orientation:") {
                var atoms: [Atom] = []
                index += 1
                var separators = 0
                while index < lines.count && separators < 2 {
                    if lines[index].contains("-----") { separators += 1 }
                    index += 1
                }
                while index < lines.count {
                    if lines[index].contains("-----") { break }
                    let parts = fields(lines[index])
                    guard parts.count >= 6, let number = Int(parts[1]),
                          let x = Double(parts[3]), let y = Double(parts[4]), let z = Double(parts[5]) else {
                        index += 1
                        continue
                    }
                    atoms.append(Atom(symbol: symbol(for: number), x: x, y: y, z: z))
                    index += 1
                }
                if !atoms.isEmpty { best = atoms }
            } else {
                index += 1
            }
        }
        return best ?? parseGaussianSymbolicZMatrix(lines)
    }

    static func parseGaussianSymbolicZMatrix(_ lines: [String]) -> [Atom]? {
        guard let start = lines.firstIndex(where: { $0.contains("Symbolic Z-matrix:") }) else { return nil }
        var atoms: [Atom] = []
        for line in lines[(start + 1)...] {
            let parts = fields(line)
            if parts.isEmpty { continue }
            if parts.first == "Charge" { continue }
            guard parts.count >= 4, isElementSymbol(parts[0]),
                  let x = Double(parts[1]), let y = Double(parts[2]), let z = Double(parts[3]) else {
                if !atoms.isEmpty { break }
                continue
            }
            atoms.append(Atom(symbol: parts[0], x: x, y: y, z: z))
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseBestCoordinateBlock(_ lines: [String]) -> [Atom]? {
        var best: [Atom] = []
        var current: [Atom] = []
        func finishCurrentBlock() {
            if current.count > best.count { best = current }
            current.removeAll(keepingCapacity: true)
        }
        for line in lines {
            if let atom = parseElementCoordinateLine(line) {
                current.append(atom)
            } else {
                finishCurrentBlock()
            }
        }
        finishCurrentBlock()
        return best.count >= 2 ? best : nil
    }

    static func parseAmberRestart(_ lines: [String]) -> [Atom]? {
        guard lines.count >= 2,
              let atomCountText = fields(lines[1]).first,
              let atomCount = Int(atomCountText),
              atomCount > 0,
              atomCount <= 1_000_000 else {
            return nil
        }
        let expectedValues = atomCount * 3
        var values: [Double] = []
        values.reserveCapacity(min(expectedValues, max(0, lines.count - 2) * 6))
        for line in lines.dropFirst(2) {
            for token in fields(line) {
                guard let value = Double(token) else { continue }
                values.append(value)
                if values.count >= expectedValues { break }
            }
            if values.count >= expectedValues { break }
        }
        guard values.count >= expectedValues else { return nil }
        return (0..<atomCount).map { index in
            Atom(symbol: "C", x: values[index * 3], y: values[index * 3 + 1], z: values[index * 3 + 2])
        }
    }

    static func parseCharmmCoordinates(_ lines: [String]) -> [Atom]? {
        var atoms: [Atom] = []
        for line in lines {
            let parts = fields(line)
            guard parts.count >= 7,
                  let x = Double(parts[4]),
                  let y = Double(parts[5]),
                  let z = Double(parts[6]) else {
                continue
            }
            let symbol = elementSymbol(fromAtomName: parts[3])
                ?? elementSymbol(fromAtomName: parts[2])
                ?? "C"
            atoms.append(Atom(symbol: symbol, x: x, y: y, z: z))
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseLammpsDump(_ lines: [String]) -> [Atom]? {
        parseLammpsDumpFrames(lines).first
    }

    static func parseAtomeyeCFG(_ lines: [String]) -> [Atom]? {
        guard let atomCount = atomeyeCFGAtomCount(lines),
              atomCount > 0,
              let h0 = atomeyeCFGH0(lines),
              let entryCount = atomeyeCFGEntryCount(lines),
              entryCount > 0,
              let entryStart = lines.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix("entry_count") }).map({ $0 + 1 }) else {
            return nil
        }
        let scale = atomeyeCFGScale(lines) ?? 1
        var atoms: [Atom] = []
        var index = entryStart
        while atoms.count < atomCount, index <= lines.count, entryCount <= lines.count - index {
            let entry = Array(lines[index..<(index + entryCount)])
            index += entryCount
            let symbol = entry.compactMap(elementSymbol(fromAtomName:)).first ?? "C"
            guard let fractional = entry.reversed().compactMap({ values -> Vec3? in
                let numbers = numericTokens(values)
                guard numbers.count >= 3 else { return nil }
                return (numbers[0], numbers[1], numbers[2])
            }).first else {
                return nil
            }
            atoms.append(Atom(
                symbol: symbol,
                x: scale * (h0[0][0] * fractional.0 + h0[0][1] * fractional.1 + h0[0][2] * fractional.2),
                y: scale * (h0[1][0] * fractional.0 + h0[1][1] * fractional.1 + h0[1][2] * fractional.2),
                z: scale * (h0[2][0] * fractional.0 + h0[2][1] * fractional.1 + h0[2][2] * fractional.2)
            ))
        }
        return atoms.count == atomCount ? atoms : nil
    }

    static func parseMLIPCFG(_ lines: [String]) -> [Atom]? {
        guard let begin = lines.firstIndex(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "begin_cfg" }) else {
            return nil
        }
        let end = lines[(begin + 1)..<lines.count].firstIndex(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "end_cfg" }) ?? lines.count
        let block = Array(lines[(begin + 1)..<end])
        guard let atomCount = mlipCFGSize(block),
              let atomDataIndex = block.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix("AtomData:") }) else {
            return nil
        }
        let header = fields(block[atomDataIndex])
        func column(_ name: String) -> Int? {
            guard let index = header.firstIndex(where: { $0.lowercased() == name.lowercased() }), index > 0 else {
                return nil
            }
            return index - 1
        }
        guard let xIndex = column("cartes_x"),
              let yIndex = column("cartes_y"),
              let zIndex = column("cartes_z") else {
            return nil
        }
        let typeIndex = column("type")
        var atoms: [Atom] = []
        for line in block.dropFirst(atomDataIndex + 1) {
            let parts = fields(line)
            guard parts.count > max(xIndex, max(yIndex, zIndex)) else {
                if !atoms.isEmpty { break }
                continue
            }
            guard let x = Double(parts[xIndex]),
                  let y = Double(parts[yIndex]),
                  let z = Double(parts[zIndex]) else {
                if !atoms.isEmpty { break }
                continue
            }
            let symbol = typeIndex.flatMap { parts.indices.contains($0) ? mlipCFGSymbol(for: parts[$0]) : nil } ?? "C"
            atoms.append(Atom(symbol: symbol, x: x, y: y, z: z))
            if atoms.count == atomCount { break }
        }
        return atoms.count == atomCount ? atoms : nil
    }

    private static func mlipCFGSize(_ lines: [String]) -> Int? {
        guard lines.count >= 2 else { return nil }
        for index in 0..<(lines.count - 1) {
            guard lines[index].trimmingCharacters(in: .whitespaces).lowercased() == "size" else { continue }
            if let value = fields(lines[index + 1]).first.flatMap(Int.init), value > 0 {
                return value
            }
        }
        return nil
    }

    private static func mlipCFGSymbol(for value: String) -> String {
        let normalized = normalizeElementSymbol(value)
        if isElementSymbol(normalized) { return normalized }
        return value.trimmingCharacters(in: .whitespaces) == "1" ? "H" : "C"
    }

    private static func atomeyeCFGAtomCount(_ lines: [String]) -> Int? {
        for line in lines {
            let parts = line.components(separatedBy: "=")
            guard parts.count == 2,
                  parts[0].trimmingCharacters(in: .whitespaces) == "Number of particles" else { continue }
            return Int(parts[1].trimmingCharacters(in: .whitespaces))
        }
        return nil
    }

    private static func atomeyeCFGScale(_ lines: [String]) -> Double? {
        for line in lines {
            let parts = line.components(separatedBy: "=")
            guard parts.count == 2,
                  parts[0].trimmingCharacters(in: .whitespaces) == "A" else { continue }
            guard let first = fields(parts[1]).first else { continue }
            return Double(first)
        }
        return nil
    }

    private static func atomeyeCFGEntryCount(_ lines: [String]) -> Int? {
        for line in lines {
            let parts = line.components(separatedBy: "=")
            guard parts.count == 2,
                  parts[0].trimmingCharacters(in: .whitespaces) == "entry_count" else { continue }
            return Int(parts[1].trimmingCharacters(in: .whitespaces))
        }
        return nil
    }

    private static func atomeyeCFGH0(_ lines: [String]) -> [[Double]]? {
        var h0 = Array(repeating: Array(repeating: 0.0, count: 3), count: 3)
        var seen = 0
        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("H0("),
                  let close = trimmed.firstIndex(of: ")"),
                  let equals = trimmed.firstIndex(of: "=") else { continue }
            let indices = trimmed[trimmed.index(trimmed.startIndex, offsetBy: 3)..<close]
                .split(separator: ",")
                .compactMap { Int(String($0).trimmingCharacters(in: .whitespaces)) }
            guard indices.count == 2,
                  indices[0] >= 1, indices[0] <= 3,
                  indices[1] >= 1, indices[1] <= 3,
                  let value = fields(String(trimmed[trimmed.index(after: equals)...])).first.flatMap(Double.init) else { continue }
            h0[indices[0] - 1][indices[1] - 1] = value
            seen += 1
        }
        return seen == 9 ? h0 : nil
    }

    static func parseLammpsData(_ lines: [String]) -> [Atom]? {
        let masses = parseLammpsMasses(lines)
        var inAtoms = false
        var atoms: [Atom] = []
        for line in lines {
            let parts = fields(stripInlineComment(line))
            guard let first = parts.first else { continue }
            if first.lowercased() == "atoms" {
                inAtoms = true
                continue
            }
            if inAtoms, first.first?.isLetter == true { break }
            guard inAtoms, parts.count >= 5 else { continue }
            guard let coordinates = lammpsDataCoordinates(parts, masses: masses) else { continue }
            atoms.append(Atom(
                symbol: lammpsDataAtomSymbol(parts, masses: masses),
                x: coordinates.0,
                y: coordinates.1,
                z: coordinates.2
            ))
        }
        return atoms.isEmpty ? nil : atoms
    }

    private static func parseLammpsMasses(_ lines: [String]) -> [String: String] {
        var masses: [String: String] = [:]
        var inMasses = false
        for line in lines {
            let parts = fields(stripInlineComment(line))
            guard let first = parts.first else { continue }
            if first.lowercased() == "masses" {
                inMasses = true
                continue
            }
            if inMasses, first.first?.isLetter == true { break }
            guard inMasses, parts.count >= 2 else { continue }
            let symbol = (parts.count > 2 ? elementSymbol(fromAtomName: parts[2]) : nil)
                ?? lammpsSymbol(fromMass: parts[1])
            if let symbol {
                masses[parts[0]] = symbol
            }
        }
        return masses
    }

    private static func lammpsDataAtomSymbol(_ parts: [String], masses: [String: String]) -> String {
        (parts.count > 1 ? masses[parts[1]] : nil)
            ?? (parts.count > 2 ? masses[parts[2]] : nil)
            ?? (parts.count > 1 ? elementSymbol(fromAtomName: parts[1]) : nil)
            ?? (parts.count > 2 ? elementSymbol(fromAtomName: parts[2]) : nil)
            ?? "C"
    }

    private static func lammpsDataCoordinates(_ parts: [String], masses: [String: String]) -> Vec3? {
        var starts: [Int] = []
        if parts.count > 2, masses[parts[2]] != nil { starts.append(4) }
        if parts.count > 1, masses[parts[1]] != nil { starts += [3, 2] }
        starts += [3, 4, 2]
        for start in starts where start + 2 < parts.count {
            guard let x = Double(parts[start]),
                  let y = Double(parts[start + 1]),
                  let z = Double(parts[start + 2]) else {
                continue
            }
            return (x, y, z)
        }
        return nil
    }

    private static func lammpsSymbol(fromMass value: String) -> String? {
        guard let mass = Double(value) else { return nil }
        let masses: [(Double, String)] = [
            (1.008, "H"),
            (12.011, "C"),
            (14.007, "N"),
            (15.999, "O"),
            (18.998, "F"),
            (22.990, "Na"),
            (24.305, "Mg"),
            (30.974, "P"),
            (32.06, "S"),
            (35.45, "Cl"),
            (39.098, "K"),
            (40.078, "Ca"),
            (55.845, "Fe"),
            (63.546, "Cu"),
            (65.38, "Zn"),
            (79.904, "Br"),
            (126.904, "I")
        ]
        return masses.first { abs(mass - $0.0) <= 0.35 }?.1
    }

    static func parseLammpsDumpFrames(_ lines: [String]) -> [[Atom]] {
        var frames: [[Atom]] = []
        var index = 0
        while index < lines.count && frames.count < 100_000 {
            let line = lines[index]
            guard line.hasPrefix("ITEM: ATOMS") else {
                index += 1
                continue
            }

            let columns = fields(String(line.dropFirst("ITEM: ATOMS".count)))
            guard let xIndex = coordinateColumnIndex(columns, ["x", "xu", "xs", "xsu"]),
                  let yIndex = coordinateColumnIndex(columns, ["y", "yu", "ys", "ysu"]),
                  let zIndex = coordinateColumnIndex(columns, ["z", "zu", "zs", "zsu"]) else {
                index += 1
                continue
            }
            let symbolIndex = coordinateColumnIndex(columns, ["element", "symbol", "name"])
            let typeIndex = coordinateColumnIndex(columns, ["type"])
            var atoms: [Atom] = []
            index += 1

            while index < lines.count && !lines[index].hasPrefix("ITEM: ") {
                let line = lines[index]
                index += 1
                let parts = fields(line)
                guard xIndex < parts.count, yIndex < parts.count, zIndex < parts.count,
                      let x = Double(parts[xIndex]),
                      let y = Double(parts[yIndex]),
                      let z = Double(parts[zIndex]) else {
                    continue
                }
                let symbol = symbolIndex.flatMap { $0 < parts.count ? elementSymbol(fromAtomName: parts[$0]) : nil }
                    ?? typeIndex.flatMap { $0 < parts.count ? elementSymbol(fromAtomName: parts[$0]) : nil }
                    ?? "C"
                atoms.append(Atom(symbol: symbol, x: x, y: y, z: z))
            }

            if !atoms.isEmpty { frames.append(atoms) }
        }
        return frames
    }

    private static func coordinateColumnIndex(_ columns: [String], _ names: [String]) -> Int? {
        columns.firstIndex { column in
            names.contains(column.lowercased())
        }
    }

    static func parseXMLPositions(_ text: String) -> [Atom]? {
        var atoms: [Atom] = []
        let pattern = #"<Position\b([^>]*)/?>"#
        guard let expression = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        for match in expression.matches(in: text, options: [], range: range) {
            guard match.numberOfRanges > 1,
                  let attributesRange = Range(match.range(at: 1), in: text) else {
                continue
            }
            let attributes = String(text[attributesRange])
            guard let x = xmlNumberAttribute(attributes, "x"),
                  let y = xmlNumberAttribute(attributes, "y"),
                  let z = xmlNumberAttribute(attributes, "z") else {
                continue
            }
            atoms.append(Atom(symbol: "C", x: x, y: y, z: z))
        }
        return atoms.isEmpty ? nil : atoms
    }

    static func parseHOOMDXMLAtoms(_ text: String) -> [Atom]? {
        let lower = text.lowercased()
        guard lower.contains("<hoomd_xml") || lower.contains("<configuration") else { return nil }
        guard let positionText = xmlTextBlock(text, "position") else { return nil }
        let values = numericTokens(positionText)
        guard values.count >= 3 else { return nil }
        let typeSymbols = xmlTextBlock(text, "type")
            .map { fields($0).map { elementSymbol(fromAtomName: $0) ?? "C" } }
            ?? []
        var atoms: [Atom] = []
        var index = 0
        while index + 2 < values.count {
            let symbolIndex = atoms.count
            atoms.append(Atom(
                symbol: symbolIndex < typeSymbols.count ? typeSymbols[symbolIndex] : "C",
                x: values[index],
                y: values[index + 1],
                z: values[index + 2]
            ))
            index += 3
        }
        return atoms.isEmpty ? nil : atoms
    }

    private static func xmlTextBlock(_ text: String, _ tagName: String) -> String? {
        let escapedTag = NSRegularExpression.escapedPattern(for: tagName)
        let pattern = "<\(escapedTag)\\b[^>]*>([\\s\\S]*?)</\(escapedTag)>"
        guard let expression = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let match = expression.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges > 1,
              let bodyRange = Range(match.range(at: 1), in: text) else {
            return nil
        }
        return String(text[bodyRange])
    }

    private static func numericTokens(_ text: String) -> [Double] {
        fields(text).compactMap(Double.init)
    }

    private static func xmlNumberAttribute(_ attributes: String, _ name: String) -> Double? {
        let pattern = "\\b\(NSRegularExpression.escapedPattern(for: name))=[\"']([^\"']+)[\"']"
        guard let expression = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(attributes.startIndex..<attributes.endIndex, in: attributes)
        guard let match = expression.firstMatch(in: attributes, options: [], range: range),
              match.numberOfRanges > 1,
              let valueRange = Range(match.range(at: 1), in: attributes) else {
            return nil
        }
        return Double(attributes[valueRange])
    }

}
