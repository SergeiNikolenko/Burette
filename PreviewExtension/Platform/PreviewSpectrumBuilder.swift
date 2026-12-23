import Foundation

// MARK: - Spectrum Preview Parsing & Rendering

extension PreviewViewController {
    static func shouldTrySpectrumPreview(fileExtension: String, data: Data, url: URL) -> Bool {
        let lowercasedExtension = fileExtension.lowercased()
        if ["ms", "magma", "mgf", "msp", "mzml", "mzxml"].contains(lowercasedExtension) { return true }
        if lowercasedExtension == "json" {
            return looksLikeSubformulaSpectrumJSON(data: data)
        }
        if ["csv", "tsv"].contains(lowercasedExtension) {
            return looksLikeTabularSpectrum(data: data, delimiter: lowercasedExtension == "tsv" ? "\t" : ",")
        }
        return false
    }

    static func shouldUseSpectrumPreview(
        fileExtension: String,
        previewPlan: BurettePreviewPlan?,
        data: Data,
        url: URL
    ) -> Bool {
        if let previewPlan {
            if previewPlan.strategy == "custom" && previewPlan.renderer == "spectrum" {
                return true
            }
            let lowercasedExtension = fileExtension.lowercased()
            if ["csv", "tsv"].contains(lowercasedExtension) {
                return looksLikeTabularSpectrum(data: data, delimiter: lowercasedExtension == "tsv" ? "\t" : ",")
            }
            return false
        }
        return shouldTrySpectrumPreview(fileExtension: fileExtension, data: data, url: url)
    }

    private static func looksLikeSubformulaSpectrumJSON(data: Data) -> Bool {
        guard
            let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let table = root["output_tbl"] as? [String: Any]
        else { return false }
        let mzValues = numericArray(from: table["mz"] ?? table["mz_observed"])
        let intensityValues = numericArray(from: table["ms2_inten"] ?? table["inten"] ?? table["intensity"])
        return !mzValues.isEmpty && mzValues.count == intensityValues.count
    }

    private static func looksLikeTabularSpectrum(data: Data, delimiter: Character) -> Bool {
        let text = decodeText(Data(data.prefix(8192)))
        let rows = Array(text.split(whereSeparator: \.isNewline).prefix(12))
        guard let headerLine = rows.first else { return false }
        let headers = parseDelimitedLine(String(headerLine), delimiter: delimiter).map(normalizedColumnName)
        let mzHeaders = Set(["mz", "m_z", "m_over_z", "mass_to_charge", "masscharge"])
        let intensityHeaders = Set(["intensity", "inten", "relative_intensity", "rel_intensity", "ms2_inten", "abundance"])
        guard
            let mzIndex = headers.firstIndex(where: { mzHeaders.contains($0) }),
            let intensityIndex = headers.firstIndex(where: { intensityHeaders.contains($0) })
        else { return false }
        return rows.dropFirst().contains { row in
            let values = parseDelimitedLine(String(row), delimiter: delimiter)
            guard values.indices.contains(mzIndex), values.indices.contains(intensityIndex) else { return false }
            return Double(values[mzIndex].trimmingCharacters(in: .whitespaces)) != nil
                && Double(values[intensityIndex].trimmingCharacters(in: .whitespaces)) != nil
        }
    }

    struct QuickLookSpectrum: Encodable {
        let format: String
        let title: String
        let primary: QuickLookSpectrumDocument
        let metadata: [String: String]
    }

    struct QuickLookSpectrumDocument: Encodable {
        let id: String
        let title: String
        let xLabel: String
        let yLabel: String
        let peaks: [QuickLookSpectrumPeak]
        let summary: [QuickLookSpectrumMetric]
        let topPeaks: [QuickLookSpectrumPeak]
        let fragmentFormulas: [String]
    }

    struct QuickLookSpectrumPeak: Encodable {
        let x: Double
        let y: Double
        let label: String?
        let annotations: [String: String]
    }

    struct QuickLookSpectrumMetric: Encodable {
        let label: String
        let value: String
    }

    static func parseQuickLookSpectrum(
        title: String,
        fileExtension: String,
        content: String
    ) throws -> QuickLookSpectrum? {
        switch fileExtension.lowercased() {
        case "magma":
            return parseMagmaSpectrum(title: title, content: content)
        case "ms":
            return parseMsSpectrum(title: title, content: content)
        case "mgf":
            return parseMgfSpectrum(title: title, content: content)
        case "msp":
            return parseMspSpectrum(title: title, content: content)
        case "mzml":
            return parseMzmlSpectrum(title: title, content: content)
        case "mzxml":
            return parseMzxmlSpectrum(title: title, content: content)
        case "json":
            return try parseSubformulaSpectrum(title: title, content: content)
        case "csv":
            return parseDelimitedSpectrum(title: title, format: "CSV", content: content, delimiter: ",")
        case "tsv":
            return parseDelimitedSpectrum(title: title, format: "TSV", content: content, delimiter: "\t")
        default:
            return nil
        }
    }

    private static func parseMagmaSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        let lines = content.split(whereSeparator: \.isNewline).map(String.init)
        guard let headerLine = lines.first else { return nil }
        let headers = parseDelimitedLine(headerLine, delimiter: "\t").map(normalizedColumnName)
        guard
            let mzIndex = headers.firstIndex(of: "mz_observed"),
            let intensityIndex = headers.firstIndex(of: "inten")
        else { return nil }
        let correctedIndex = headers.firstIndex(of: "mz_corrected")
        let ppmIndex = headers.firstIndex(of: "ppm_diff")
        let formulaIndex = headers.firstIndex(of: "frag_base_form")
        let fragMassIndex = headers.firstIndex(of: "frag_mass")
        let hShiftIndex = headers.firstIndex(of: "frag_h_shift")

        let peaks = lines.dropFirst().compactMap { line -> QuickLookSpectrumPeak? in
            let values = parseDelimitedLine(line, delimiter: "\t")
            guard values.indices.contains(mzIndex), values.indices.contains(intensityIndex),
                  let mz = Double(values[mzIndex].trimmingCharacters(in: .whitespaces)),
                  let intensity = Double(values[intensityIndex].trimmingCharacters(in: .whitespaces)),
                  mz.isFinite,
                  intensity.isFinite else {
                return nil
            }
            var annotations: [String: String] = [:]
            if let correctedIndex, values.indices.contains(correctedIndex) { annotations["corrected m/z"] = values[correctedIndex] }
            if let ppmIndex, values.indices.contains(ppmIndex) { annotations["ppm diff"] = values[ppmIndex] }
            if let fragMassIndex, values.indices.contains(fragMassIndex) { annotations["frag mass"] = values[fragMassIndex] }
            if let hShiftIndex, values.indices.contains(hShiftIndex) { annotations["h shift"] = values[hShiftIndex] }
            let formula = formulaIndex.flatMap { values.indices.contains($0) ? values[$0] : nil }?.trimmingCharacters(in: .whitespacesAndNewlines)
            return QuickLookSpectrumPeak(x: mz, y: intensity, label: formula?.isEmpty == false ? formula : nil, annotations: annotations)
        }
        guard !peaks.isEmpty else { return nil }
        return makeSpectrum(title: title, format: "MAGMA", peaks: peaks, metadata: ["annotation": "MAGMa fragments"])
    }

    private static func parseMsSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        var metadata: [String: String] = [:]
        var inPeaks = false
        var peaks: [QuickLookSpectrumPeak] = []
        for rawLine in content.split(whereSeparator: \.isNewline).map(String.init) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if line.hasPrefix(">") {
                let value = String(line.dropFirst()).trimmingCharacters(in: .whitespaces)
                let parts = value.split(maxSplits: 1, whereSeparator: \.isWhitespace).map(String.init)
                if parts.count == 2 { metadata[parts[0]] = parts[1] }
                inPeaks = value.lowercased().contains("ms2peaks")
                continue
            }
            guard inPeaks, let pair = numericPair(from: line) else { continue }
            peaks.append(QuickLookSpectrumPeak(x: pair.0, y: pair.1, label: nil, annotations: [:]))
        }
        guard !peaks.isEmpty else { return nil }
        return makeSpectrum(title: title, format: "MS", peaks: peaks, metadata: metadata)
    }

    private static func parseMgfSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        var metadata: [String: String] = [:]
        var peaks: [QuickLookSpectrumPeak] = []
        for rawLine in content.split(whereSeparator: \.isNewline).map(String.init) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line.uppercased() == "BEGIN IONS" || line.uppercased() == "END IONS" { continue }
            if let equals = line.firstIndex(of: "=") {
                metadata[String(line[..<equals])] = String(line[line.index(after: equals)...])
            } else if let pair = numericPair(from: line) {
                peaks.append(QuickLookSpectrumPeak(x: pair.0, y: pair.1, label: nil, annotations: [:]))
            }
        }
        guard !peaks.isEmpty else { return nil }
        return makeSpectrum(title: title, format: "MGF", peaks: peaks, metadata: metadata)
    }

    private static func parseMspSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        var metadata: [String: String] = [:]
        var peaks: [QuickLookSpectrumPeak] = []
        for rawLine in content.split(whereSeparator: \.isNewline).map(String.init) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if let colon = line.firstIndex(of: ":") {
                metadata[String(line[..<colon]).trimmingCharacters(in: .whitespaces)] = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            } else if let pair = numericPair(from: line) {
                peaks.append(QuickLookSpectrumPeak(x: pair.0, y: pair.1, label: nil, annotations: [:]))
            }
        }
        guard !peaks.isEmpty else { return nil }
        return makeSpectrum(title: title, format: "MSP", peaks: peaks, metadata: metadata)
    }

    private static func parseMzmlSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        guard let document = try? XMLDocument(xmlString: content, options: [.nodeLoadExternalEntitiesNever]) else { return nil }
        let spectrumElements = (try? document.nodes(forXPath: "//*[local-name()='spectrum']").compactMap { $0 as? XMLElement }) ?? []
        for (index, element) in spectrumElements.prefix(250).enumerated() {
            let arrays = (try? element.nodes(forXPath: ".//*[local-name()='binaryDataArray']").compactMap { $0 as? XMLElement }) ?? []
            let mzValues = decodeMzmlArray(arrays.first { xmlElementHasCV($0, accession: "MS:1000514") })
            let intensityValues = decodeMzmlArray(arrays.first { xmlElementHasCV($0, accession: "MS:1000515") })
            let peaks = zipSpectrumPeaks(mzValues, intensityValues)
            if !peaks.isEmpty {
                return makeSpectrum(
                    title: title,
                    format: "MZML",
                    peaks: peaks,
                    metadata: ["id": element.attribute(forName: "id")?.stringValue ?? "spectrum-\(index + 1)"]
                )
            }
            let fallbackPeaks = xmlPeakList(in: element)
            if !fallbackPeaks.isEmpty {
                return makeSpectrum(title: title, format: "MZML", peaks: fallbackPeaks, metadata: ["parser": "xml peak list"])
            }
        }
        return nil
    }

    private static func parseMzxmlSpectrum(title: String, content: String) -> QuickLookSpectrum? {
        guard let document = try? XMLDocument(xmlString: content, options: [.nodeLoadExternalEntitiesNever]) else { return nil }
        let scanElements = (try? document.nodes(forXPath: "//*[local-name()='scan']").compactMap { $0 as? XMLElement }) ?? []
        for (index, element) in scanElements.prefix(250).enumerated() {
            if let peaksElement = (try? element.nodes(forXPath: ".//*[local-name()='peaks']").first as? XMLElement),
               let text = peaksElement.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
               !text.isEmpty,
               (peaksElement.attribute(forName: "compressionType")?.stringValue ?? "none").lowercased() == "none" {
                let precision = Int(peaksElement.attribute(forName: "precision")?.stringValue ?? "32") ?? 32
                let values = decodeBase64FloatArray(text, precision: precision, endian: "big")
                let mzValues = stride(from: 0, to: values.count, by: 2).map { values[$0] }
                let intensityValues = stride(from: 1, to: values.count, by: 2).map { values[$0] }
                let peaks = zipSpectrumPeaks(mzValues, intensityValues)
                if !peaks.isEmpty {
                    return makeSpectrum(
                        title: title,
                        format: "MZXML",
                        peaks: peaks,
                        metadata: ["scan": element.attribute(forName: "num")?.stringValue ?? "\(index + 1)"]
                    )
                }
            }
            let fallbackPeaks = xmlPeakList(in: element)
            if !fallbackPeaks.isEmpty {
                return makeSpectrum(title: title, format: "MZXML", peaks: fallbackPeaks, metadata: ["parser": "xml peak list"])
            }
        }
        return nil
    }

    private static func parseSubformulaSpectrum(title: String, content: String) throws -> QuickLookSpectrum? {
        guard
            let data = content.data(using: .utf8),
            let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let table = root["output_tbl"] as? [String: Any]
        else { return nil }
        let mzValues = numericArray(from: table["mz"] ?? table["mz_observed"])
        let intensityValues = numericArray(from: table["ms2_inten"] ?? table["inten"] ?? table["intensity"])
        guard !mzValues.isEmpty, mzValues.count == intensityValues.count else { return nil }
        let formulas = stringArray(from: table["formula"] ?? table["formulas"])
        let ions = stringArray(from: table["ions"] ?? table["ion"])
        let peaks = mzValues.enumerated().map { index, mz in
            var annotations: [String: String] = [:]
            if ions.indices.contains(index) { annotations["ion"] = ions[index] }
            let label = formulas.indices.contains(index) ? formulas[index] : nil
            return QuickLookSpectrumPeak(x: mz, y: intensityValues[index], label: label, annotations: annotations)
        }
        var metadata: [String: String] = [:]
        for key in ["cand_form", "cand_ion", "parentmass", "charge", "collision_energy", "smiles"] {
            if let value = root[key] {
                metadata[key] = String(describing: value)
            }
        }
        return makeSpectrum(title: title, format: "JSON", peaks: peaks, metadata: metadata)
    }

    private static func parseDelimitedSpectrum(
        title: String,
        format: String,
        content: String,
        delimiter: Character
    ) -> QuickLookSpectrum? {
        let rows = content.split(whereSeparator: \.isNewline).map(String.init)
        guard let headerLine = rows.first else { return nil }
        let headers = parseDelimitedLine(headerLine, delimiter: delimiter).map(normalizedColumnName)
        let mzNames = Set(["mz", "m_z", "m_over_z", "mass_to_charge", "masscharge"])
        let intensityNames = Set(["intensity", "inten", "relative_intensity", "rel_intensity", "ms2_inten", "abundance"])
        guard
            let mzIndex = headers.firstIndex(where: { mzNames.contains($0) }),
            let intensityIndex = headers.firstIndex(where: { intensityNames.contains($0) })
        else { return nil }
        let labelIndex = headers.firstIndex(where: { ["formula", "annotation", "label", "ion"].contains($0) })
        let peaks = rows.dropFirst().compactMap { row -> QuickLookSpectrumPeak? in
            let values = parseDelimitedLine(row, delimiter: delimiter)
            guard values.indices.contains(mzIndex), values.indices.contains(intensityIndex),
                  let mz = Double(values[mzIndex].trimmingCharacters(in: .whitespaces)),
                  let intensity = Double(values[intensityIndex].trimmingCharacters(in: .whitespaces)),
                  mz.isFinite,
                  intensity.isFinite else {
                return nil
            }
            let label = labelIndex.flatMap { values.indices.contains($0) ? values[$0] : nil }?.trimmingCharacters(in: .whitespacesAndNewlines)
            return QuickLookSpectrumPeak(x: mz, y: intensity, label: label?.isEmpty == false ? label : nil, annotations: [:])
        }
        guard !peaks.isEmpty else { return nil }
        return makeSpectrum(title: title, format: format, peaks: peaks, metadata: [:])
    }

    private static func makeSpectrum(
        title: String,
        format: String,
        peaks: [QuickLookSpectrumPeak],
        metadata: [String: String]
    ) -> QuickLookSpectrum {
        let finitePeaks = peaks.filter { $0.x.isFinite && $0.y.isFinite }
        let plottedPeaks = boundedSpectrumPeaks(finitePeaks, limit: 4_000)
        let normalizedPeaks = normalizeSpectrumPeaks(finitePeaks)
        let annotatedCount = finitePeaks.filter { ($0.label?.isEmpty == false) || !$0.annotations.isEmpty }.count
        let sortedTopPeaks = normalizedPeaks.sorted { $0.y > $1.y }.prefix(8)
        let topFormulas = Array(NSOrderedSet(array: sortedTopPeaks.compactMap { $0.label }).compactMap { $0 as? String }).prefix(10)
        let mzValues = finitePeaks.map(\.x)
        let tic = finitePeaks.reduce(0) { $0 + max(0, $1.y) }
        let basePeak = normalizedPeaks.max { $0.y < $1.y }
        var summary = [
            QuickLookSpectrumMetric(label: "Base peak", value: basePeak.map { "\(formatNumber($0.x, decimals: 4)) · \(formatNumber($0.y, decimals: 4))" } ?? "n/a"),
            QuickLookSpectrumMetric(label: "m/z range", value: mzValues.min().flatMap { minMz in mzValues.max().map { "\(formatNumber(minMz, decimals: 1))-\(formatNumber($0, decimals: 1))" } } ?? "n/a"),
            QuickLookSpectrumMetric(label: "TIC", value: formatNumber(tic, decimals: 4)),
            QuickLookSpectrumMetric(label: "Annotated", value: "\(annotatedCount)/\(finitePeaks.count)")
        ]
        if plottedPeaks.count < finitePeaks.count {
            summary.append(QuickLookSpectrumMetric(label: "Displayed", value: "\(plottedPeaks.count)/\(finitePeaks.count) peaks"))
        }
        let primary = QuickLookSpectrumDocument(
            id: "spectrum-1",
            title: title,
            xLabel: "m/z",
            yLabel: "Intensity",
            peaks: plottedPeaks,
            summary: summary,
            topPeaks: Array(sortedTopPeaks),
            fragmentFormulas: Array(topFormulas)
        )
        return QuickLookSpectrum(format: format, title: title, primary: primary, metadata: metadata)
    }

    private static func boundedSpectrumPeaks(_ peaks: [QuickLookSpectrumPeak], limit: Int) -> [QuickLookSpectrumPeak] {
        guard peaks.count > limit else { return peaks }
        var selectedIndices = Set<Int>()
        for (index, peak) in peaks.enumerated() where (peak.label?.isEmpty == false) || !peak.annotations.isEmpty {
            selectedIndices.insert(index)
            if selectedIndices.count >= limit { break }
        }
        if selectedIndices.count < limit {
            let remaining = peaks.indices
                .filter { !selectedIndices.contains($0) }
                .sorted { peaks[$0].y > peaks[$1].y }
                .prefix(limit - selectedIndices.count)
            selectedIndices.formUnion(remaining)
        }
        return selectedIndices.sorted().map { peaks[$0] }
    }

    private static func normalizeSpectrumPeaks(_ peaks: [QuickLookSpectrumPeak]) -> [QuickLookSpectrumPeak] {
        let maxIntensity = peaks.map(\.y).max() ?? 0
        guard maxIntensity > 0 else { return peaks }
        return peaks.map { peak in
            QuickLookSpectrumPeak(x: peak.x, y: peak.y / maxIntensity * 100, label: peak.label, annotations: peak.annotations)
        }
    }

    private static func numericPair(from line: String) -> (Double, Double)? {
        let parts = line.replacingOccurrences(of: ",", with: " ")
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        guard parts.count >= 2, let x = Double(parts[0]), let y = Double(parts[1]), x.isFinite, y.isFinite else { return nil }
        return (x, y)
    }

    private static func zipSpectrumPeaks(_ xValues: [Double], _ yValues: [Double]) -> [QuickLookSpectrumPeak] {
        let count = min(xValues.count, yValues.count)
        guard count > 0 else { return [] }
        return (0..<count).compactMap { index in
            let x = xValues[index]
            let y = yValues[index]
            guard x.isFinite, y.isFinite else { return nil }
            return QuickLookSpectrumPeak(x: x, y: y, label: nil, annotations: [:])
        }
    }

    private static func decodeMzmlArray(_ element: XMLElement?) -> [Double] {
        guard let element,
              (try? element.nodes(forXPath: ".//*[local-name()='cvParam'][@accession='MS:1000574']"))?.isEmpty != false,
              let binary = (try? element.nodes(forXPath: ".//*[local-name()='binary']").first)?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !binary.isEmpty else {
            return []
        }
        let precision = xmlElementHasCV(element, accession: "MS:1000523") ? 64 : 32
        return decodeBase64FloatArray(binary, precision: precision, endian: "little")
    }

    private static func xmlPeakList(in element: XMLElement) -> [QuickLookSpectrumPeak] {
        let peakElements = (try? element.nodes(forXPath: ".//*[local-name()='peak']").compactMap { $0 as? XMLElement }) ?? []
        return peakElements.compactMap { peak in
            let x = xmlDoubleAttribute(peak, names: ["mz", "m_z", "mOverZ", "x"])
            let y = xmlDoubleAttribute(peak, names: ["intensity", "inten", "abundance", "y"])
            guard let x, let y else { return nil }
            return QuickLookSpectrumPeak(x: x, y: y, label: peak.attribute(forName: "label")?.stringValue, annotations: [:])
        }
    }

    private static func xmlDoubleAttribute(_ element: XMLElement, names: [String]) -> Double? {
        for name in names {
            if let value = element.attribute(forName: name)?.stringValue,
               let number = Double(value.trimmingCharacters(in: .whitespacesAndNewlines)),
               number.isFinite {
                return number
            }
        }
        return nil
    }

    private static func xmlElementHasCV(_ element: XMLElement, accession: String) -> Bool {
        ((try? element.nodes(forXPath: ".//*[local-name()='cvParam'][@accession='\(accession)']"))?.isEmpty == false)
    }

    private static func decodeBase64FloatArray(_ text: String, precision: Int, endian: String) -> [Double] {
        guard let data = Data(base64Encoded: text, options: .ignoreUnknownCharacters) else { return [] }
        let step = precision == 64 ? 8 : 4
        guard data.count >= step else { return [] }
        return stride(from: 0, through: data.count - step, by: step).compactMap { offset in
            let chunk = data[offset..<(offset + step)]
            if step == 8 {
                let bits = chunk.reduce(UInt64(0)) { value, byte in
                    endian == "big" ? (value << 8) | UInt64(byte) : (value >> 8) | (UInt64(byte) << 56)
                }
                return Double(bitPattern: bits)
            }
            let bits = chunk.reduce(UInt32(0)) { value, byte in
                endian == "big" ? (value << 8) | UInt32(byte) : (value >> 8) | (UInt32(byte) << 24)
            }
            return Double(Float(bitPattern: bits))
        }
    }

    private static func numericArray(from value: Any?) -> [Double] {
        guard let values = value as? [Any] else { return [] }
        return values.compactMap { item in
            if let number = item as? NSNumber { return number.doubleValue }
            if let string = item as? String { return Double(string) }
            return nil
        }
    }

    private static func stringArray(from value: Any?) -> [String] {
        guard let values = value as? [Any] else { return [] }
        return values.map { String(describing: $0) }
    }

    private static func parseDelimitedLine(_ line: String, delimiter: Character) -> [String] {
        var values: [String] = []
        var current = ""
        var quoted = false
        for character in line {
            if character == "\"" {
                quoted.toggle()
            } else if character == delimiter && !quoted {
                values.append(current)
                current.removeAll(keepingCapacity: true)
            } else {
                current.append(character)
            }
        }
        values.append(current)
        return values
    }

    private static func normalizedColumnName(_ value: String) -> String {
        var normalized = ""
        for character in value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            if character.isLetter || character.isNumber {
                normalized.append(character)
            } else {
                normalized.append("_")
            }
        }
        while normalized.contains("__") {
            normalized = normalized.replacingOccurrences(of: "__", with: "_")
        }
        return normalized.trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    }

    private static func formatNumber(_ value: Double, decimals: Int) -> String {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.minimumFractionDigits = 0
        formatter.maximumFractionDigits = decimals
        return formatter.string(from: NSNumber(value: value)) ?? "\(value)"
    }

    static func spectrumConfigJSON(
        title: String,
        fileExtension: String,
        byteCount: Int,
        requestID: String,
        format: String
    ) throws -> String {
        let payload: [String: Any] = [
            "mode": "spectrum",
            "renderer": "spectrum",
            "format": format,
            "sourceExtension": fileExtension,
            "label": title,
            "documentId": title,
            "byteCount": byteCount,
            "previewByteCount": byteCount,
            "previewRequestID": requestID
        ]
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard let json = String(data: data, encoding: .utf8) else { throw PreviewError.couldNotCreatePreviewConfig }
        return json
    }

    static func spectrumInlineHTML(title: String, spectrum: QuickLookSpectrum, requestID: String) -> String {
        let payload = (try? JSONEncoder().encode(spectrum)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <meta http-equiv="Content-Security-Policy" content="\(minimalRuntimeCSP)">
          <title>\(escapeHTML(title))</title>
          <style>
            :root {
              color-scheme: light dark;
              font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
              --bg: #ffffff;
              --fg: #1a1c1f;
              --line-12: rgba(26, 28, 31, 0.12);
              --line-10: rgba(26, 28, 31, 0.10);
              --line-8: rgba(26, 28, 31, 0.08);
              --line-16: rgba(26, 28, 31, 0.16);
              --surface-5: rgba(26, 28, 31, 0.05);
              --surface-6: rgba(26, 28, 31, 0.06);
              --fg-55: rgba(26, 28, 31, 0.55);
              --fg-56: rgba(26, 28, 31, 0.56);
              --fg-58: rgba(26, 28, 31, 0.58);
              --fg-65: rgba(26, 28, 31, 0.65);
              --fg-68: rgba(26, 28, 31, 0.68);
              --fg-76: rgba(26, 28, 31, 0.76);
              --selected-row: rgba(177, 75, 234, 0.18);
            }
            @media (prefers-color-scheme: dark) {
              :root {
                --bg: #181818;
                --fg: #f3f4f6;
                --line-12: rgba(243, 244, 246, 0.12);
                --line-10: rgba(243, 244, 246, 0.10);
                --line-8: rgba(243, 244, 246, 0.08);
                --line-16: rgba(243, 244, 246, 0.16);
                --surface-5: rgba(243, 244, 246, 0.05);
                --surface-6: rgba(243, 244, 246, 0.06);
                --fg-55: rgba(243, 244, 246, 0.55);
                --fg-56: rgba(243, 244, 246, 0.56);
                --fg-58: rgba(243, 244, 246, 0.58);
                --fg-65: rgba(243, 244, 246, 0.65);
                --fg-68: rgba(243, 244, 246, 0.68);
                --fg-76: rgba(243, 244, 246, 0.76);
              }
            }
            body { margin: 0; background: var(--bg); color: var(--fg); overflow: hidden; }
            .app { height: 100vh; display: grid; grid-template-columns: minmax(360px, 1fr) 360px; }
            .plot-pane { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid var(--line-12); }
            header { height: 54px; display: flex; align-items: center; gap: 10px; padding: 0 16px; border-bottom: 1px solid var(--line-10); }
            h1 { margin: 0; font-size: 15px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .badge { border-radius: 999px; padding: 3px 9px; background: var(--line-10); color: var(--fg-65); font-size: 12px; font-weight: 700; }
            .plot-wrap { flex: 1; min-height: 0; padding: 18px; }
            svg { width: 100%; height: 100%; display: block; }
            .axis, .grid { stroke: var(--line-16); }
            .axis { stroke-width: 1.2; }
            .grid { stroke-width: 1; }
            .tick-label, .axis-label { fill: var(--fg-58); font-size: 11px; }
            .axis-label { font-weight: 650; }
            .peak { fill: #4f8cff; cursor: pointer; }
            .peak.unannotated { fill: #7c8798; }
            .peak.selected { fill: #b456e8; }
            .selected-ring { fill: rgba(180,86,232,0.22); stroke: #b456e8; stroke-width: 2.5; pointer-events: none; }
            .peak-label { fill: var(--fg-68); font-size: 11px; text-anchor: middle; pointer-events: none; }
            .table { height: 210px; overflow: auto; border-top: 1px solid var(--line-10); }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line-8); white-space: nowrap; }
            th { color: var(--fg-55); font-weight: 700; position: sticky; top: 0; background: var(--bg); }
            tr.selected { background: var(--selected-row); }
            .controls { margin-left: auto; display: flex; align-items: center; gap: 8px; }
            .toggle { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line-10); border-radius: 8px; padding: 6px 9px; background: var(--surface-5); color: var(--fg-76); font-size: 12px; font-weight: 650; }
            .toggle input { accent-color: #b456e8; }
            aside { overflow: auto; padding: 16px; }
            .subtitle { margin: 4px 0 16px; color: var(--fg-58); font-size: 13px; }
            section { margin: 0 0 18px; }
            h2 { margin: 0 0 8px; font-size: 14px; }
            .metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
            .card { border: 1px solid var(--line-10); border-radius: 8px; padding: 10px; }
            .label { color: var(--fg-56); font-size: 12px; }
            .value { margin-top: 3px; font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
            .chips { display: flex; flex-wrap: wrap; gap: 6px; }
            button.chip { border: 1px solid var(--line-10); border-radius: 999px; background: var(--surface-6); color: var(--fg); padding: 5px 9px; font: inherit; font-size: 12px; cursor: pointer; }
            .meta { display: grid; gap: 7px; }
            .meta-row { display: grid; grid-template-columns: minmax(80px, .7fr) 1fr; gap: 8px; border: 1px solid var(--line-10); border-radius: 7px; padding: 8px; }
          </style>
        </head>
        <body>
          <script id="spectrum-data" type="application/json">\(payload.replacingOccurrences(of: "</", with: "<\\/"))</script>
          <div class="app">
            <main class="plot-pane">
              <header>
                <h1>\(escapeHTML(title))</h1>
                <span class="badge">\(escapeHTML(spectrum.format))</span>
                <div class="controls">
                  <label class="toggle"><input id="normalize" type="checkbox" checked><span>Normalize</span></label>
                  <label class="toggle"><input id="top-labels" type="checkbox" checked><span>Top labels</span></label>
                </div>
              </header>
              <div class="plot-wrap"><svg id="plot" role="img" aria-label="Spectrum plot"></svg></div>
              <div class="table"><table><thead><tr><th>m/z</th><th>Relative intensity</th><th>Annotation</th></tr></thead><tbody id="peak-rows"></tbody></table></div>
            </main>
            <aside>
              <h1>\(escapeHTML(title))</h1>
              <div class="subtitle">\(escapeHTML(spectrum.format)) · \(spectrum.primary.peaks.count) peaks</div>
              <section><h2>Spectrum summary</h2><div class="metrics" id="metrics"></div></section>
              <section><h2>Fragment formulas</h2><div class="chips" id="formulas"></div></section>
              <section><h2>Source metadata</h2><div class="meta" id="metadata"></div></section>
            </aside>
          </div>
          <script>
            window.addEventListener('error', (event) => {
              window.webkit?.messageHandlers?.burette?.postMessage({
                type: 'error',
                requestID: '\(requestID)',
                message: String((event.error && event.error.stack) || event.message || 'Spectrum preview error')
              });
            });
            window.addEventListener('unhandledrejection', (event) => {
              const reason = event.reason || {};
              window.webkit?.messageHandlers?.burette?.postMessage({
                type: 'error',
                requestID: '\(requestID)',
                message: String(reason.stack || reason.message || reason)
              });
            });
            const data = JSON.parse(document.getElementById('spectrum-data').textContent);
            const doc = data.primary || { peaks: [], summary: [], fragmentFormulas: [] };
            let selected = -1;
            const svg = document.getElementById('plot');
            const tbody = document.getElementById('peak-rows');
            const metrics = document.getElementById('metrics');
            const formulas = document.getElementById('formulas');
            const metadata = document.getElementById('metadata');
            const normalizeInput = document.getElementById('normalize');
            const topLabelsInput = document.getElementById('top-labels');
            function fmt(value, digits = 4) {
              return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits });
            }
            function appendText(parent, tagName, className, value) {
              const element = document.createElement(tagName);
              if (className) element.className = className;
              element.textContent = value == null ? '' : String(value);
              parent.appendChild(element);
              return element;
            }
            function appendCell(row, value) {
              return appendText(row, 'td', '', value);
            }
            function scaledPeaks() {
              const peaks = doc.peaks || [];
              if (!normalizeInput.checked) return peaks;
              let maxY = 1e-9;
              for (let i = 0; i < peaks.length; i++) {
                const y = Number(peaks[i].y) || 0;
                if (y > maxY) maxY = y;
              }
              return peaks.map((peak) => ({ ...peak, y: ((Number(peak.y) || 0) / maxY) * 100 }));
            }
            function topLabelSet(peaks) {
              if (!topLabelsInput.checked) return new Set();
              return new Set(peaks
                .map((peak, index) => ({ index, y: Number(peak.y) || 0 }))
                .sort((a, b) => b.y - a.y)
                .slice(0, 8)
                .map((item) => item.index));
            }
            function renderMetrics() {
              metrics.innerHTML = '';
              for (const item of doc.summary || []) {
                const card = document.createElement('div');
                card.className = 'card';
                appendText(card, 'div', 'label', item.label);
                appendText(card, 'div', 'value', item.value);
                metrics.appendChild(card);
              }
            }
            function renderMetadata() {
              metadata.innerHTML = '';
              const entries = Object.entries(data.metadata || {});
              if (!entries.length) {
                metadata.innerHTML = '<div class="label">No metadata</div>';
                return;
              }
              for (const [key, value] of entries) {
                const row = document.createElement('div');
                row.className = 'meta-row';
                appendText(row, 'div', 'label', key);
                appendText(row, 'div', 'value', value);
                metadata.appendChild(row);
              }
            }
            function selectPeak(index) {
              selected = selected === index ? -1 : index;
              renderPlot();
              renderRows();
              const row = document.querySelector(`tr[data-index="${selected}"]`);
              if (row) row.scrollIntoView({ block: 'nearest' });
            }
            function renderFormulas() {
              formulas.innerHTML = '';
              for (const formula of doc.fragmentFormulas || []) {
                const button = document.createElement('button');
                button.className = 'chip';
                button.textContent = formula;
                button.addEventListener('click', () => {
                  const index = (doc.peaks || []).findIndex((peak) => peak.label === formula);
                  if (index >= 0) selectPeak(index);
                });
                formulas.appendChild(button);
              }
            }
            function renderRows() {
              tbody.innerHTML = '';
              const rows = (doc.peaks || []).slice(0, 2000);
              rows.forEach((peak, index) => {
                const row = document.createElement('tr');
                row.dataset.index = index;
                row.className = index === selected ? 'selected' : '';
                appendCell(row, fmt(peak.x, 4));
                appendCell(row, fmt(peak.y, 4));
                appendCell(row, peak.label || '');
                row.addEventListener('click', () => selectPeak(index));
                tbody.appendChild(row);
              });
            }
            function renderPlot() {
              const peaks = scaledPeaks();
              const rect = svg.getBoundingClientRect();
              const width = Math.max(320, rect.width || 640);
              const height = Math.max(240, rect.height || 420);
              const pad = { left: 58, right: 20, top: 18, bottom: 48 };
              if (!peaks.length) {
                svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
                svg.innerHTML = '';
                svg.onclick = null;
                return;
              }
              let minX = Infinity;
              let maxX = -Infinity;
              let maxY = normalizeInput.checked ? 100 : 1;
              for (let i = 0; i < peaks.length; i++) {
                const x = Number(peaks[i].x);
                const y = Number(peaks[i].y);
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
              const sx = (x) => pad.left + ((x - minX) / Math.max(1e-9, maxX - minX)) * (width - pad.left - pad.right);
              const sy = (y) => height - pad.bottom - (y / maxY) * (height - pad.top - pad.bottom);
              svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
              svg.innerHTML = '';
              const ns = 'http://www.w3.org/2000/svg';
              function line(x1, y1, x2, y2, cls) {
                const item = document.createElementNS(ns, 'line');
                item.setAttribute('x1', x1); item.setAttribute('y1', y1);
                item.setAttribute('x2', x2); item.setAttribute('y2', y2);
                item.setAttribute('class', cls);
                svg.appendChild(item);
                return item;
              }
              function text(x, y, value, cls, anchor = 'middle') {
                const item = document.createElementNS(ns, 'text');
                item.setAttribute('x', x); item.setAttribute('y', y);
                item.setAttribute('class', cls);
                item.setAttribute('text-anchor', anchor);
                item.textContent = value;
                svg.appendChild(item);
                return item;
              }
              function rectBar(x, y, w, h, cls) {
                const item = document.createElementNS(ns, 'rect');
                item.setAttribute('x', x); item.setAttribute('y', y);
                item.setAttribute('width', w); item.setAttribute('height', h);
                item.setAttribute('rx', Math.min(1.5, w / 2));
                item.setAttribute('class', cls);
                svg.appendChild(item);
                return item;
              }
              for (let i = 0; i <= 4; i++) {
                const y = pad.top + i * (height - pad.top - pad.bottom) / 4;
                line(pad.left, y, width - pad.right, y, 'grid');
                text(pad.left - 10, y + 4, fmt(maxY - (i * maxY / 4), 0), 'tick-label', 'end');
              }
              for (let i = 0; i <= 5; i++) {
                const x = pad.left + i * (width - pad.left - pad.right) / 5;
                const value = minX + i * (maxX - minX) / 5;
                text(x, height - pad.bottom + 22, fmt(value, 0), 'tick-label');
              }
              line(pad.left, height - pad.bottom, width - pad.right, height - pad.bottom, 'axis');
              line(pad.left, pad.top, pad.left, height - pad.bottom, 'axis');
              text((pad.left + width - pad.right) / 2, height - 10, 'm/z', 'axis-label');
              text(16, (pad.top + height - pad.bottom) / 2, normalizeInput.checked ? 'Relative intensity' : (doc.yLabel || 'Intensity'), 'axis-label', 'middle')
                .setAttribute('transform', `rotate(-90 16 ${(pad.top + height - pad.bottom) / 2})`);
              const labelSet = topLabelSet(peaks);
              const sortedXs = peaks.map((peak) => peak.x).sort((a, b) => a - b);
              const minDelta = sortedXs.slice(1).reduce((best, value, index) => Math.min(best, value - sortedXs[index]), Infinity);
              const barWidth = Math.max(1.2, Math.min(5, ((width - pad.left - pad.right) / Math.max(1, maxX - minX)) * (Number.isFinite(minDelta) ? minDelta : 1) * 0.55));
              peaks.forEach((peak, index) => {
                const x = sx(peak.x);
                const y = sy(peak.y);
                const cls = `${peak.label ? 'peak' : 'peak unannotated'}${index === selected ? ' selected' : ''}`;
                const item = rectBar(x - barWidth / 2, y, barWidth, height - pad.bottom - y, cls);
                item.dataset.peakIndex = String(index);
                if (index === selected) {
                  const ring = document.createElementNS(ns, 'circle');
                  ring.setAttribute('cx', x);
                  ring.setAttribute('cy', y);
                  ring.setAttribute('r', 10);
                  ring.setAttribute('class', 'selected-ring');
                  svg.appendChild(ring);
                }
                if (labelSet.has(index)) {
                  text(x, Math.max(12, y - 7), fmt(peak.x, 1), 'peak-label');
                }
              });
              svg.onclick = (event) => {
                const target = event.target && event.target.closest ? event.target.closest('rect[data-peak-index]') : null;
                if (target) {
                  const idx = Number(target.dataset.peakIndex);
                  if (Number.isInteger(idx)) { selectPeak(idx); return; }
                }
                selected = -1; renderPlot(); renderRows();
              };
            }
            normalizeInput.addEventListener('change', renderPlot);
            topLabelsInput.addEventListener('change', renderPlot);
            renderMetrics(); renderMetadata(); renderFormulas(); renderRows(); renderPlot();
            window.addEventListener('resize', renderPlot);
            window.BurettePreviewReady = true;
            window.webkit?.messageHandlers?.burette?.postMessage({
              type: 'ready',
              requestID: '\(requestID)',
              message: 'ready',
              mode: 'spectrum',
              renderer: 'spectrum',
              format: '\(escapeHTML(spectrum.format))',
              peakCount: \(spectrum.primary.peaks.count)
            });
          </script>
        </body>
        </html>
        """
    }

}
