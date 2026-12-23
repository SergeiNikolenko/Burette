import Foundation

// MARK: - FEP GraphML & Edge-List Preview

extension PreviewViewController {
    struct FepGraphMLPreview {
        let nodes: [FepGraphMLNode]
        let edges: [FepGraphMLEdge]
    }

    struct FepGraphMLNode {
        let id: String
        let label: String
        let atoms: Int
        let heavyAtoms: Int
        let bonds: Int
        let dockingScore: Double?
        let molblock: String
        let x: Double
        let y: Double
    }

    struct FepGraphMLEdge {
        let source: String
        let target: String
        let score: Double?
    }


    static func fepGraphMLPreview(from data: Data) throws -> FepGraphMLPreview {
        let text = decodeText(data)
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("<") {
            return try fepEdgeListPreview(from: text)
        }
        let document = try XMLDocument(data: data, options: [.nodeLoadExternalEntitiesNever])
        let keys = try graphMLKeys(in: document)
        guard let moldictKey = graphMLKeyID(keys, target: "node", name: "moldict") else {
            throw PreviewError.unsupportedStructureFile("GraphML is missing node moldict data")
        }
        let annotationsKey = graphMLKeyID(keys, target: "edge", name: "annotations")
        let nodeElements = try document.nodes(forXPath: "//*[local-name()='node']").compactMap { $0 as? XMLElement }
        let edgeElements = try document.nodes(forXPath: "//*[local-name()='edge']").compactMap { $0 as? XMLElement }
        guard !nodeElements.isEmpty else {
            throw PreviewError.emptyStructureFile("GraphML network has no ligand nodes")
        }

        let nodeCount = max(nodeElements.count, 1)
        var nodeIDs = Set<String>()
        let nodes = try nodeElements.enumerated().map { index, element in
            let id = element.attribute(forName: "id")?.stringValue ?? "mol\(index)"
            guard nodeIDs.insert(id).inserted else {
                throw PreviewError.unsupportedStructureFile("GraphML contains duplicate node ID: \(id)")
            }
            guard let text = graphMLDataText(in: element, key: moldictKey) else {
                throw PreviewError.unsupportedStructureFile("GraphML node \(id) is missing moldict data")
            }
            let moldict = try graphMLJSONObject(text)
            let props = moldict["molprops"] as? [String: Any] ?? [:]
            let atoms = moldict["atoms"] as? [Any] ?? []
            let bonds = moldict["bonds"] as? [Any] ?? []
            let label = graphMLString(props["ofe-name"]) ?? id
            let angle = nodeCount == 1 ? 0 : (Double(index) / Double(nodeCount)) * Double.pi * 2 - Double.pi / 2
            let radius = nodeCount == 1 ? 0 : 34.0
            let heavyAtoms = atoms.filter { graphMLAtomicNumber($0) != 1 }.count
            return FepGraphMLNode(
                id: id,
                label: label,
                atoms: atoms.count,
                heavyAtoms: heavyAtoms,
                bonds: bonds.count,
                dockingScore: graphMLDouble(props["docking score"]),
                molblock: graphMLMolblock(label: label, atoms: atoms, bonds: bonds),
                x: 50 + cos(angle) * radius,
                y: 50 + sin(angle) * radius
            )
        }

        let edges = try edgeElements.compactMap { element -> FepGraphMLEdge? in
            guard let source = element.attribute(forName: "source")?.stringValue,
                  let target = element.attribute(forName: "target")?.stringValue,
                  !source.isEmpty,
                  !target.isEmpty else {
                return nil
            }
            let annotations = try annotationsKey.flatMap { key -> [String: Any]? in
                guard let text = graphMLDataText(in: element, key: key) else { return nil }
                return try graphMLJSONObject(text)
            } ?? [:]
            return FepGraphMLEdge(source: source, target: target, score: graphMLDouble(annotations["score"]))
        }

        return layoutFepGraphMLPreview(FepGraphMLPreview(nodes: nodes, edges: edges))
    }

    private static func fepEdgeListPreview(from text: String) throws -> FepGraphMLPreview {
        var labelsByID: [String: String] = [:]
        var orderedIDs: [String] = []
        var edges: [FepGraphMLEdge] = []

        func registerNode(_ id: String, label: String?) {
            if labelsByID[id] == nil {
                labelsByID[id] = label?.isEmpty == false ? label : id
                orderedIDs.append(id)
            } else if let label, !label.isEmpty, labelsByID[id] == id {
                labelsByID[id] = label
            }
        }

        for line in text.components(separatedBy: .newlines) {
            let parts = line.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
            guard let edgeToken = parts.first?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !edgeToken.isEmpty,
                  let separator = edgeToken.firstIndex(of: ":") else {
                continue
            }
            let source = String(edgeToken[..<separator]).trimmingCharacters(in: .whitespacesAndNewlines)
            let targetRemainder = edgeToken[edgeToken.index(after: separator)...]
            let target = String(targetRemainder.split(whereSeparator: { $0.isWhitespace }).first ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !source.isEmpty, !target.isEmpty else { continue }
            let comment = parts.count > 1 ? String(parts[1]) : ""
            let arrow = comment.range(of: "->")
            let sourceLabel = arrow.map { String(comment[..<$0.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines) }
            let targetLabel = arrow.map { String(comment[$0.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines) }
            registerNode(source, label: sourceLabel)
            registerNode(target, label: targetLabel)
            edges.append(FepGraphMLEdge(source: source, target: target, score: nil))
        }

        guard !edges.isEmpty else {
            throw PreviewError.unsupportedStructureFile("FEP edge list has no source:target edges")
        }

        let nodeCount = max(orderedIDs.count, 1)
        let nodes = orderedIDs.enumerated().map { index, id in
            let angle = nodeCount == 1 ? 0 : (Double(index) / Double(nodeCount)) * Double.pi * 2 - Double.pi / 2
            let radius = nodeCount == 1 ? 0 : 34.0
            return FepGraphMLNode(
                id: id,
                label: labelsByID[id] ?? id,
                atoms: 0,
                heavyAtoms: 0,
                bonds: 0,
                dockingScore: nil,
                molblock: "",
                x: 50 + cos(angle) * radius,
                y: 50 + sin(angle) * radius
            )
        }

        return layoutFepGraphMLPreview(FepGraphMLPreview(nodes: nodes, edges: edges))
    }

    private static func layoutFepGraphMLPreview(_ graph: FepGraphMLPreview) -> FepGraphMLPreview {
        guard graph.nodes.count > 1 else { return graph }
        var degree = Dictionary(uniqueKeysWithValues: graph.nodes.map { ($0.id, 0) })
        for edge in graph.edges {
            degree[edge.source] = (degree[edge.source] ?? 0) + 1
            degree[edge.target] = (degree[edge.target] ?? 0) + 1
        }
        guard let center = graph.nodes.max(by: { (degree[$0.id] ?? 0) < (degree[$1.id] ?? 0) }),
              (degree[center.id] ?? 0) >= max(2, graph.nodes.count - 1) else {
            return graph
        }
        let leaves = graph.nodes
            .filter { $0.id != center.id }
            .sorted { $0.id.localizedStandardCompare($1.id) == .orderedAscending }
        let leafIndices = Dictionary(uniqueKeysWithValues: leaves.enumerated().map { ($0.element.id, $0.offset) })
        let compactSlots: [(x: Double, y: Double)] = [
            (25, 20),
            (75, 20),
            (75, 80),
            (25, 80)
        ]
        let positionedNodes = graph.nodes.map { node -> FepGraphMLNode in
            if node.id == center.id {
                return graphMLNode(node, x: 50, y: 50)
            }
            let index = leafIndices[node.id] ?? 0
            if leaves.count <= compactSlots.count {
                let slot = compactSlots[index]
                return graphMLNode(node, x: slot.x, y: slot.y)
            }
            let angle = (Double(index) / Double(max(leaves.count, 1))) * Double.pi * 2 - Double.pi / 2
            return graphMLNode(node, x: 50 + cos(angle) * 34, y: 50 + sin(angle) * 32)
        }
        return FepGraphMLPreview(nodes: positionedNodes, edges: graph.edges)
    }

    private static func graphMLNode(_ node: FepGraphMLNode, x: Double, y: Double) -> FepGraphMLNode {
        FepGraphMLNode(
            id: node.id,
            label: node.label,
            atoms: node.atoms,
            heavyAtoms: node.heavyAtoms,
            bonds: node.bonds,
            dockingScore: node.dockingScore,
            molblock: node.molblock,
            x: x,
            y: y
        )
    }

    private static func graphMLKeys(in document: XMLDocument) throws -> [String: (target: String, name: String)] {
        let elements = try document.nodes(forXPath: "//*[local-name()='key']").compactMap { $0 as? XMLElement }
        var keys: [String: (target: String, name: String)] = [:]
        for element in elements {
            guard let id = element.attribute(forName: "id")?.stringValue,
                  let name = element.attribute(forName: "attr.name")?.stringValue else {
                continue
            }
            keys[id] = (element.attribute(forName: "for")?.stringValue ?? "all", name)
        }
        return keys
    }

    private static func graphMLKeyID(_ keys: [String: (target: String, name: String)], target: String, name: String) -> String? {
        keys.first { _, value in
            (value.target == target || value.target == "all") && value.name == name
        }?.key
    }

    private static func graphMLDataText(in element: XMLElement, key: String) -> String? {
        for child in element.children ?? [] {
            guard let childElement = child as? XMLElement,
                  childElement.localName == "data",
                  childElement.attribute(forName: "key")?.stringValue == key else {
                continue
            }
            let text = childElement.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)
            return text?.isEmpty == false ? text : nil
        }
        return nil
    }

    private static func graphMLJSONObject(_ text: String) throws -> [String: Any] {
        let data = Data(text.utf8)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PreviewError.unsupportedStructureFile("GraphML data payload is not a JSON object")
        }
        return object
    }

    private static func graphMLAtomicNumber(_ atom: Any) -> Int {
        guard let values = atom as? [Any], let first = values.first else { return 0 }
        return graphMLInt(first) ?? 0
    }

    private static func graphMLInt(_ value: Any) -> Int? {
        if let value = value as? Int { return value }
        if let value = value as? NSNumber { return value.intValue }
        return nil
    }

    private static func graphMLDouble(_ value: Any?) -> Double? {
        if let value = value as? Double { return value }
        if let value = value as? NSNumber { return value.doubleValue }
        if let value = value as? String { return Double(value) }
        return nil
    }

    private static func graphMLMolblock(label: String, atoms: [Any], bonds: [Any]) -> String {
        var heavyIndexByAtom: [Int: Int] = [:]
        var atomLines: [String] = []
        for (atomIndex, atom) in atoms.enumerated() {
            let atomicNumber = graphMLAtomicNumber(atom)
            if atomicNumber == 1 { continue }
            heavyIndexByAtom[atomIndex] = atomLines.count + 1
            atomLines.append("\(molCoord(0))\(molCoord(0))\(molCoord(0)) \(graphMLAtomSymbol(atomicNumber).padding(toLength: 3, withPad: " ", startingAt: 0)) 0  0  0  0  0  0  0  0  0  0  0  0")
        }

        let aromaticBondTypes = graphMLKekuleAromaticBondTypes(atoms: atoms, bonds: bonds)
        var bondLines: [String] = []
        for (bondIndex, bond) in bonds.enumerated() {
            let indexes = graphMLBondAtomIndexes(bond)
            guard let left = indexes.left,
                  let right = indexes.right,
                  let from = heavyIndexByAtom[left],
                  let to = heavyIndexByAtom[right] else {
                continue
            }
            let bondType = aromaticBondTypes[bondIndex] ?? graphMLMolBondType(bond)
            bondLines.append("\(String(format: "%3d", from))\(String(format: "%3d", to))\(String(format: "%3d", bondType))  0  0  0  0")
        }

        return ([
            String(label.prefix(80)),
            "Burette FEP GraphML",
            "",
            "\(String(format: "%3d", atomLines.count))\(String(format: "%3d", bondLines.count))  0  0  0  0            999 V2000"
        ] + atomLines + bondLines + ["M  END", ""]).joined(separator: "\n")
    }

    private static func graphMLMolblocksJSON(_ nodes: [FepGraphMLNode]) -> String {
        let payload = nodes.map { ["id": $0.id, "molblock": $0.molblock] }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }

    private static func graphMLBondAtomIndexes(_ bond: Any) -> (left: Int?, right: Int?) {
        guard let values = bond as? [Any], values.count >= 2 else { return (nil, nil) }
        return (graphMLInt(values[0]), graphMLInt(values[1]))
    }

    private static func graphMLMolBondType(_ bond: Any) -> Int {
        guard let values = bond as? [Any], values.count >= 3 else { return 1 }
        let value = graphMLInt(values[2]) ?? 1
        if value == 12 { return 4 }
        return [1, 2, 3, 4].contains(value) ? value : 1
    }

    private static func graphMLKekuleAromaticBondTypes(atoms: [Any], bonds: [Any]) -> [Int: Int] {
        let aromaticEdges = bonds.enumerated().compactMap { bondIndex, bond -> (bondIndex: Int, left: Int, right: Int)? in
            guard graphMLBondIsAromatic(bond) else { return nil }
            let indexes = graphMLBondAtomIndexes(bond)
            guard let left = indexes.left,
                  let right = indexes.right,
                  graphMLAtomIsAromatic(graphMLAtom(atoms, at: left)),
                  graphMLAtomIsAromatic(graphMLAtom(atoms, at: right)) else {
                return nil
            }
            return (bondIndex, left, right)
        }
        var result: [Int: Int] = [:]
        var usedAtoms = Set<Int>()
        for edge in aromaticEdges {
            if usedAtoms.contains(edge.left) || usedAtoms.contains(edge.right) {
                result[edge.bondIndex] = 1
                continue
            }
            result[edge.bondIndex] = 2
            usedAtoms.insert(edge.left)
            usedAtoms.insert(edge.right)
        }
        for edge in aromaticEdges where result[edge.bondIndex] == nil {
            result[edge.bondIndex] = 1
        }
        return result
    }

    private static func graphMLBondIsAromatic(_ bond: Any) -> Bool {
        guard let values = bond as? [Any], values.count >= 3 else { return false }
        return graphMLInt(values[2]) == 12
    }

    private static func graphMLAtomIsAromatic(_ atom: Any?) -> Bool {
        guard let values = atom as? [Any], values.count >= 4 else { return false }
        return (values[3] as? Bool) == true
    }

    private static func graphMLAtom(_ atoms: [Any], at index: Int) -> Any? {
        guard index >= 0, index < atoms.count else { return nil }
        return atoms[index]
    }

    private static func graphMLAtomSymbol(_ atomicNumber: Int) -> String {
        switch atomicNumber {
        case 1: return "H"
        case 5: return "B"
        case 6: return "C"
        case 7: return "N"
        case 8: return "O"
        case 9: return "F"
        case 15: return "P"
        case 16: return "S"
        case 17: return "Cl"
        case 35: return "Br"
        case 53: return "I"
        default: return "C"
        }
    }

    private static func molCoord(_ value: Double) -> String {
        String(format: "%10.4f", value)
    }

    private static func graphMLString(_ value: Any?) -> String? {
        if let value = value as? String, !value.isEmpty { return value }
        return nil
    }

    static func fepGraphMLInlineHTML(title: String, graph: FepGraphMLPreview, requestID: String) -> String {
        let nodeByID = Dictionary(uniqueKeysWithValues: graph.nodes.map { ($0.id, $0) })
        let molblocksJSON = escapeScriptEnd(graphMLMolblocksJSON(graph.nodes))
        let denseMode = graph.nodes.count > 12
        let edges = graph.edges.compactMap { edge -> String? in
            guard let source = nodeByID[edge.source], let target = nodeByID[edge.target] else { return nil }
            return """
            <line x1="\(source.x)" y1="\(source.y)" x2="\(target.x)" y2="\(target.y)" />
            """
        }.joined(separator: "\n")
        // Score pills sit on the edge midpoints, as on the app's network page.
        let edgeLabels = denseMode ? "" : graph.edges.compactMap { edge -> String? in
            guard let source = nodeByID[edge.source], let target = nodeByID[edge.target], let score = edge.score else { return nil }
            return """
            <span class="edge-score" style="left:\((source.x + target.x) / 2)%;top:\((source.y + target.y) / 2)%"><span>Score</span>\(String(format: "%.2f", score))</span>
            """
        }.joined(separator: "\n")
        let nodes = graph.nodes.enumerated().map { index, node -> String in
            if denseMode {
                let label = graph.nodes.count <= 24 || index < 8 ? escapeHTML(shortGraphMLLabel(node.label)) : ""
                return """
                <article class="node-dot" style="left:\(node.x)%;top:\(node.y)%" title="\(escapeHTML(node.label))">
                  <i></i>
                  <span>\(label)</span>
                </article>
                """
            }
            let moleculeID = node.atoms > 0 ? " data-node-id=\"\(escapeHTML(node.id))\"" : ""
            let score = node.dockingScore.map { "<span class=\"node-score\" title=\"Docking score\">\(String(format: "%.2f", $0))</span>" } ?? ""
            return """
            <article class="node-card" style="left:\(node.x)%;top:\(node.y)%" title="\(escapeHTML(node.label))">
              <div class="node-molecule"\(moleculeID)></div>
              <footer><span>\(escapeHTML(shortGraphMLLabel(node.label)))</span>\(score)</footer>
            </article>
            """
        }.joined(separator: "\n")
        let bodyClass = denseMode ? "dense-network" : "card-network"
        let safeTitle = escapeHTML(title)
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta http-equiv="Content-Security-Policy" content="\(gridRuntimeCSP)" />
          <title>\(safeTitle)</title>
          <style>
            :root{color-scheme:light dark;--bg:#ffffff;--text:#1a1c1f;--text-secondary:rgba(26,28,31,0.65);--paper:#ffffff;--card-line:#d4d4d4;--edge:#8f8f8f;--atom-nitrogen:#2f4fd8}
            @media (prefers-color-scheme: dark){:root{--bg:#181818;--text:#ffffff;--text-secondary:rgba(255,255,255,0.65);--paper:#1b1b1b;--card-line:#404040;--edge:#8a8a8a;--atom-nitrogen:#7da2ff}}
            html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--bg);color:var(--text)}
            body{font:13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
            .stage{position:absolute;inset:24px}
            .edges{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
            line{stroke:var(--edge);stroke-width:2;stroke-linecap:round;vector-effect:non-scaling-stroke}
            .dense-network line{stroke-width:1.5}
            .edge-score{position:absolute;z-index:3;transform:translate(-50%,-50%);padding:3px 9px;border:1px solid var(--card-line);border-radius:999px;background:var(--bg);font-size:12px;font-weight:500;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}
            .edge-score span{margin-right:5px;color:var(--text-secondary);font-weight:400}
            .node-card{position:absolute;z-index:2;width:clamp(160px,22vw,232px);transform:translate(-50%,-50%);box-sizing:border-box;display:grid;grid-template-rows:auto 36px;overflow:hidden;border:1px solid var(--card-line);border-radius:12px;background:var(--paper);box-shadow:0 1px 3px rgb(0 0 0 / .1)}
            .node-molecule{aspect-ratio:232/150;display:grid;place-items:center;overflow:hidden;color:var(--text);background:var(--paper)}
            .node-molecule svg{display:block;width:100%;height:100%}
            .node-card footer{min-width:0;padding:0 12px;display:flex;align-items:center;gap:8px;font-weight:500;white-space:nowrap}
            .node-card footer span:first-child{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis}
            .node-score{color:var(--text-secondary);font-weight:400;font-variant-numeric:tabular-nums}
            .node-dot{position:absolute;z-index:2;transform:translate(-50%,-50%);display:grid;justify-items:center;gap:4px}
            .node-dot i{display:block;width:10px;height:10px;border-radius:50%;background:var(--text);box-shadow:0 0 0 2px var(--bg)}
            .node-dot span{max-width:96px;padding:2px 6px;border-radius:6px;background:var(--bg);font-size:11px;line-height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
            .node-dot span:empty{display:none}
          </style>
        </head>
        <body>
          <main class="stage \(bodyClass)" aria-label="FEP ligand network">
            <svg class="edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">\(edges)</svg>
            \(edgeLabels)
            \(nodes)
          </main>
          <script src="../assets/rdkit/rdkit-wasm.js"></script>
          <script src="../assets/rdkit/RDKit_minimal.js"></script>
          <script>
            const fepNodeMolblocks = \(molblocksJSON);
            function base64ToBytes(value) {
              const binary = atob(String(value || ''));
              const bytes = new Uint8Array(binary.length);
              for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
              return bytes;
            }
            function sanitizeSVG(svg) {
              const template = document.createElement('template');
              template.innerHTML = String(svg || '');
              template.content.querySelectorAll('script,foreignObject').forEach(node => node.remove());
              template.content.querySelectorAll('*').forEach(node => {
                for (const attribute of Array.from(node.attributes || [])) {
                  if (/^on/i.test(attribute.name)) node.removeAttribute(attribute.name);
                }
              });
              return template.content.querySelector('svg');
            }
            async function renderFepMolecules() {
              if (typeof window.initRDKitModule !== 'function') throw new Error('RDKit_minimal.js is missing');
              const options = { locateFile: () => '../assets/rdkit/RDKit_minimal.wasm' };
              if (window.BuretteRDKitWasmBase64) {
                options.wasmBinary = base64ToBytes(window.BuretteRDKitWasmBase64);
                window.BuretteRDKitWasmBase64 = '';
              }
              const rdkit = await window.initRDKitModule(options);
              let rendered = 0;
              for (const entry of fepNodeMolblocks) {
                const target = Array.from(document.querySelectorAll('.node-molecule')).find(node => node.getAttribute('data-node-id') === String(entry.id));
                if (!target) continue;
                let mol = null;
                try {
                  mol = rdkit.get_mol(String(entry.molblock || ''));
                  if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) throw new Error('invalid molecule');
                  try { mol.set_new_coords?.(); } catch (_) {}
                  // RDKit draws in fixed colours; swap them for the theme, as the app does.
                  const svg = sanitizeSVG(String(mol.get_svg(464, 300) || '')
                    .replace(/#FFFFFF/gi, 'var(--paper)')
                    .replace(/#000000/gi, 'currentColor')
                    .replace(/#(?:0000FF|3333FF)/gi, 'var(--atom-nitrogen)'));
                  if (!svg) throw new Error('empty drawing');
                  target.replaceChildren(svg);
                  rendered += 1;
                } catch (_) {
                  target.replaceChildren();
                } finally {
                  try { mol?.delete?.(); } catch (_) {}
                }
              }
              return rendered;
            }
            window.addEventListener('load', async function () {
              let rdkitImages = 0;
              try { rdkitImages = await renderFepMolecules(); } catch (_) {}
              try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage({
                type: 'ready',
                message: 'ready',
                requestID: '\(requestID)',
                mode: 'fep-graphml',
                renderer: 'fep-graphml',
                rowCount: \(graph.nodes.count),
                renderedCount: \(graph.edges.count),
                edgeCount: \(graph.edges.count),
                rdkitImages: rdkitImages,
                moleculesWithAtoms: \(graph.nodes.filter { $0.atoms > 0 }.count),
                atomCount: \(graph.nodes.reduce(0) { $0 + $1.atoms })
              }); } catch (_) {}
            });
          </script>
        </body>
        </html>
        """
    }

    private static func shortGraphMLLabel(_ label: String) -> String {
        let parts = label.split(separator: "_").filter { !$0.isEmpty }
        guard let last = parts.last else { return label }
        return String(last).isEmpty ? label : String(last)
    }

}
