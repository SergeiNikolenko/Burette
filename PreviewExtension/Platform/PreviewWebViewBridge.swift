import AppKit
import Foundation
import WebKit

// MARK: - WKScriptMessageHandler & JS Bridge

extension PreviewViewController {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard isTrustedScriptMessage(message) else { return }
        if let body = message.body as? [String: Any] {
            let type = body["type"] as? String ?? "unknown"
            let text = body["message"] as? String ?? String(describing: body)
            let messageRequestID = (body["requestID"] as? String).flatMap(UUID.init(uuidString:))
            if let messageRequestID, messageRequestID != activePreviewRequestID {
                appendLog("ignoring stale JS message type=\(type) requestID=\(messageRequestID.uuidString)")
                return
            }
            if type == "action" {
                handleJavaScriptAction(text)
                return
            }
            if type == "viewerZoom", let value = body["value"] as? NSNumber {
                setViewerPageZoom(CGFloat(value.doubleValue))
                return
            }
            if type == "setRenderer", let value = body["value"] as? String {
                appendLog("JS message type=setRenderer value=\(value)")
                setRendererOverride(value, orientationRefText: body["orientationRef"] as? String)
                return
            }
            if type == "openSdfGridDocument" {
                openGridPreview()
                return
            }
            if type == "setXyzrenderPreset", let value = body["value"] as? String {
                setXyzrenderPresetOverride(value)
                return
            }
            if type == "setXyzrenderControls" {
                setXyzrenderControlsOverride(body["controls"] as? [String: Any] ?? [:])
                return
            }
            if type == "setXyzrenderOrientation" {
                setXyzrenderOrientation(body["text"] as? String ?? body["value"] as? String)
                return
            }
            if type == "requestData" {
                handleJavaScriptStructureDataRequest(body)
                return
            }
            if type == "requestRuntimeFile" {
                handleJavaScriptRuntimeFileRequest(body)
                return
            }
            if type == "exportText" {
                handleJavaScriptTextExport(body)
                return
            }
            if type == "exportData" {
                handleJavaScriptDataExport(body)
                return
            }
            appendLog("JS message type=\(type): \(text.prefix(1600))")
            if let evidence = Self.previewEvidenceLogLine(type: type, body: body) {
                appendLog(evidence)
            }
            if type == "ready" || type == "mesoscale_ready" {
                appendLog("elapsed.jsReadyMs=0")
                guard let messageRequestID else {
                    appendLog("ignoring ready without requestID")
                    return
                }
                appendPreviewTrace(
                    state: "completed",
                    requestID: messageRequestID.uuidString,
                    fileURL: currentPreviewURL,
                    runtimeDirectory: currentRuntimeDirectory,
                    message: "ready"
                )
                finishPreviewIfNeeded(nil, requestID: messageRequestID)
            } else if type == "status" && text.hasPrefix("[web] Rendered") {
                appendLog("elapsed.renderCompleteMs=0")
            } else if type == "error" {
                guard let messageRequestID else {
                    appendLog("ignoring error without requestID")
                    return
                }
                appendPreviewTrace(
                    state: "failed",
                    requestID: messageRequestID.uuidString,
                    fileURL: currentPreviewURL,
                    runtimeDirectory: currentRuntimeDirectory,
                    errorCode: "BRT-QL-WEB-ERROR",
                    message: String(text.prefix(400))
                )
                finishPreviewIfNeeded(nil, requestID: messageRequestID)
            }
            if Self.showDebugOverlay || type == "error" {
                previewStatus = "[web:\(type)] \(text.prefix(900))"
            }
        } else {
            appendLog("JS message raw: \(String(describing: message.body))")
        }
    }

    private func handleJavaScriptTextExport(_ body: [String: Any]) {
        guard let text = body["text"] as? String else {
            appendLog("exportText.missingText")
            return
        }
        let name = Self.safeExportFileName(body["name"] as? String ?? "molstar-export.txt")
        presentJavaScriptExportSavePanel(data: Data(text.utf8), name: name, requestID: body["requestId"] as? String)
    }

    private func handleJavaScriptDataExport(_ body: [String: Any]) {
        guard let base64 = body["base64"] as? String, let data = Data(base64Encoded: base64) else {
            appendLog("exportData.invalidBase64")
            return
        }
        let name = Self.safeExportFileName(body["name"] as? String ?? "molstar-export.bin")
        presentJavaScriptExportSavePanel(data: data, name: name)
    }

    private func presentJavaScriptExportSavePanel(data: Data, name: String, requestID: String? = nil) {
        let reply: (String) -> Void = { [weak self] status in
            guard let self, let requestID,
                  let data = try? JSONSerialization.data(withJSONObject: [
                    "source": "burette-host",
                    "body": ["type": "structureExportResult", "requestId": requestID, "status": status]
                  ]), let json = String(data: data, encoding: .utf8) else { return }
            self.webView.evaluateJavaScript("window.postMessage(\(json), '*');", completionHandler: nil)
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        if let currentPreviewURL {
            panel.directoryURL = currentPreviewURL.deletingLastPathComponent()
        }
        let completion: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard let self else { return }
            guard response == .OK, let url = panel.url else {
                self.appendLog("export.cancelled name=\(name)")
                reply("cancelled")
                return
            }
            do {
                try data.write(to: url, options: [.atomic])
                self.appendLog("export.saved path=\(url.path) bytes=\(data.count)")
                self.previewStatus = "[native] Exported \(url.lastPathComponent)"
                reply("saved")
            } catch {
                self.appendLog("export.failed path=\(url.path) error=\(Self.describe(error))")
                self.previewStatus = "[native] Export failed\n\(Self.describe(error))"
                reply("error")
            }
        }
        if let window = view.window {
            panel.beginSheetModal(for: window, completionHandler: completion)
        } else {
            panel.begin(completionHandler: completion)
        }
    }

    private static func safeExportFileName(_ name: String) -> String {
        let invalid = CharacterSet(charactersIn: "\\/:*?\"<>|")
        var cleaned = name
            .components(separatedBy: invalid)
            .joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        while cleaned.first == "." {
            cleaned.removeFirst()
        }
        if cleaned.count > 120 {
            cleaned = String(cleaned.prefix(120))
        }
        return cleaned.isEmpty ? "molstar-export.bin" : cleaned
    }

    private func isTrustedScriptMessage(_ message: WKScriptMessage) -> Bool {
        guard message.name == "burette" else { return false }
        guard message.webView === webView, message.frameInfo.isMainFrame else { return false }
        let messageURL = message.frameInfo.request.url ?? webView.url
        guard let messageURL, messageURL.isFileURL else { return false }
        return isTrustedRuntimeURL(messageURL)
    }

    func isTrustedRuntimeURL(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        guard let currentRuntimeDirectory else { return false }
        let rootPath = currentRuntimeDirectory.standardizedFileURL.path
        let messagePath = url.standardizedFileURL.path
        return messagePath == rootPath || messagePath.hasPrefix(rootPath + "/")
    }

    private func handleJavaScriptAction(_ action: String) {
        appendLog("JS action=\(action)")
        if action == "open-vesta" {
            openCurrentPreviewInVesta()
            return
        }
        appendLog("unknown JS action=\(action)")
    }

    private func handleJavaScriptStructureDataRequest(_ body: [String: Any]) {
        guard let requestToken = body["requestToken"] as? String, !requestToken.isEmpty else {
            appendLog("requestData.missingToken")
            return
        }
        guard let currentRuntimeDirectory else {
            appendLog("requestData.missingRuntimeDirectory")
            sendJavaScriptStructureDataResponse(requestToken: requestToken, base64: nil, error: "Quick Look runtime directory is unavailable.")
            return
        }
        let dataURL = currentRuntimeDirectory.appendingPathComponent("preview-data.bin")
        let expectedRequestID = activePreviewRequestID
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let data = try? Data(contentsOf: dataURL)
            let encoded = (data?.isEmpty == false) ? data?.base64EncodedString() : nil
            DispatchQueue.main.async { [weak self] in
                guard let self, self.activePreviewRequestID == expectedRequestID else { return }
                guard let data, let encoded else {
                    self.appendLog("requestData.missingPayload path=\(dataURL.path)")
                    self.sendJavaScriptStructureDataResponse(requestToken: requestToken, base64: nil, error: "Quick Look payload file is unavailable.")
                    return
                }
                self.appendLog("requestData.bytes=\(data.count)")
                self.sendJavaScriptStructureDataResponse(requestToken: requestToken, base64: encoded, error: nil)
            }
        }
    }

    private func handleJavaScriptRuntimeFileRequest(_ body: [String: Any]) {
        guard let requestToken = body["requestToken"] as? String, !requestToken.isEmpty else {
            appendLog("requestRuntimeFile.missingToken")
            return
        }
        guard let requestedPath = body["path"] as? String else {
            appendLog("requestRuntimeFile.missingPath")
            sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: nil, error: "Runtime file path is missing.")
            return
        }
        guard let currentRuntimeDirectory else {
            appendLog("requestRuntimeFile.missingRuntimeDirectory")
            sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: nil, error: "Quick Look runtime directory is unavailable.")
            return
        }
        var normalizedPath = requestedPath
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "/")
        while normalizedPath.hasPrefix("./") {
            normalizedPath.removeFirst(2)
        }
        guard !normalizedPath.isEmpty, !normalizedPath.hasPrefix("/") else {
            appendLog("requestRuntimeFile.invalidPath=\(requestedPath)")
            sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: nil, error: "Runtime file path is invalid.")
            return
        }
        let rootPath = currentRuntimeDirectory.standardizedFileURL.path
        let fileURL = currentRuntimeDirectory
            .appendingPathComponent(normalizedPath, isDirectory: false)
            .standardizedFileURL
        guard fileURL.path.hasPrefix(rootPath + "/") else {
            appendLog("requestRuntimeFile.rejectedPath=\(requestedPath)")
            sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: nil, error: "Runtime file path is outside the preview directory.")
            return
        }
        let expectedRequestID = activePreviewRequestID
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let data = try? Data(contentsOf: fileURL)
            let encoded = (data?.isEmpty == false) ? data?.base64EncodedString() : nil
            DispatchQueue.main.async { [weak self] in
                guard let self, self.activePreviewRequestID == expectedRequestID else { return }
                guard let data, let encoded else {
                    self.appendLog("requestRuntimeFile.missingPayload path=\(fileURL.path)")
                    self.sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: nil, error: "Runtime file is unavailable.")
                    return
                }
                self.appendLog("requestRuntimeFile.bytes=\(data.count) path=\(normalizedPath)")
                self.sendJavaScriptRuntimeFileResponse(requestToken: requestToken, base64: encoded, error: nil)
            }
        }
    }

    private func sendJavaScriptStructureDataResponse(requestToken: String, base64: String?, error: String?) {
        var payload: [String: Any] = ["requestToken": requestToken]
        if let base64 {
            payload["base64"] = base64
        }
        if let error {
            payload["error"] = error
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            appendLog("requestData.responseEncodingFailed")
            return
        }
        webView.evaluateJavaScript("window.BuretteReceiveNativeData && window.BuretteReceiveNativeData(\(json));") { [weak self] _, evaluationError in
            guard let self, let evaluationError else { return }
            self.appendLog("requestData.injectFailed=\(Self.describe(evaluationError))")
        }
    }

    private func sendJavaScriptRuntimeFileResponse(requestToken: String, base64: String?, error: String?) {
        var payload: [String: Any] = ["requestToken": requestToken]
        if let base64 {
            payload["base64"] = base64
        }
        if let error {
            payload["error"] = error
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            appendLog("requestRuntimeFile.responseEncodingFailed")
            return
        }
        webView.evaluateJavaScript("window.BuretteReceiveNativeRuntimeFile && window.BuretteReceiveNativeRuntimeFile(\(json));") { [weak self] _, evaluationError in
            guard let self, let evaluationError else { return }
            self.appendLog("requestRuntimeFile.injectFailed=\(Self.describe(evaluationError))")
        }
    }

    private func openCurrentPreviewInVesta() {
        guard let url = currentPreviewURL else {
            appendLog("openInVesta.missingCurrentURL")
            return
        }
        guard Self.canOpenInVesta(fileExtension: Self.structurePathExtension(for: url), previewPlan: nil) else {
            appendLog("openInVesta.unsupportedExtension=\(Self.structurePathExtension(for: url))")
            return
        }
        VestaLauncher.open(fileURL: url) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success:
                self.appendLog("openInVesta.launched=\(url.path)")
            case .failure(let error):
                self.appendLog("openInVesta.failed=\(error.localizedDescription)")
            }
        }
    }

    private func setRendererOverride(_ value: String, orientationRefText: String? = nil) {
        let renderer = BuretteRendererMode.normalize(value)
        let hasNewOrientation = setXyzrenderOrientation(orientationRefText)
        if renderer != BuretteRendererMode.xyzrenderExternal {
            xyzrenderOrientationRefText = nil
        }
        guard rendererOverride != renderer || hasNewOrientation else { return }
        rendererOverride = renderer
        reloadCurrentPreview()
    }

    private func openGridPreview() {
        guard rendererOverride != nil || xyzrenderPresetOverride != nil || xyzrenderControlsOverride != nil || xyzrenderOrientationRefText != nil else {
            reloadCurrentPreview()
            return
        }
        rendererOverride = nil
        xyzrenderPresetOverride = nil
        xyzrenderControlsOverride = nil
        xyzrenderOrientationRefText = nil
        reloadCurrentPreview()
    }

    private func setXyzrenderPresetOverride(_ value: String) {
        let preset = BuretteXyzrenderPreset.normalize(value)
        guard xyzrenderPresetOverride != preset || rendererOverride != BuretteRendererMode.xyzrenderExternal else { return }
        xyzrenderPresetOverride = preset
        rendererOverride = BuretteRendererMode.xyzrenderExternal
        reloadCurrentPreview()
    }

    private func setXyzrenderControlsOverride(_ value: [String: Any]) {
        var safeValue = value
        safeValue.removeValue(forKey: "customConfigPath")
        safeValue.removeValue(forKey: "extraArguments")
        let normalized = PreviewExternalXyzrenderWorker.normalizedControls(safeValue)
        guard NSDictionary(dictionary: xyzrenderControlsOverride ?? [:]).isEqual(to: normalized) == false
            || rendererOverride != BuretteRendererMode.xyzrenderExternal else { return }
        xyzrenderControlsOverride = normalized
        rendererOverride = BuretteRendererMode.xyzrenderExternal
        reloadCurrentPreview()
    }

    @discardableResult
    private func setXyzrenderOrientation(_ text: String?) -> Bool {
        let normalized = Self.normalizedXyzrenderOrientationRef(text)
        guard xyzrenderOrientationRefText != normalized else { return false }
        xyzrenderOrientationRefText = normalized
        return true
    }

    private static func normalizedXyzrenderOrientationRef(_ text: String?) -> String? {
        guard let text else { return nil }
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        guard normalized.utf8.count <= 4 * 1024 * 1024 else { return nil }
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        guard let first = lines.first?.trimmingCharacters(in: .whitespacesAndNewlines),
              let atomCount = Int(first),
              atomCount > 0,
              lines.count >= 2, atomCount <= lines.count - 2 else {
            return nil
        }
        return normalized.hasSuffix("\n") ? normalized : normalized + "\n"
    }

}

// MARK: - Sandbox-Safe VESTA Launcher

enum VestaLauncher {
    private static let vestaBundleIdentifiers = ["jp.minerals.VESTA", "jp.minerals.VESTA.VESTA"]

    static func open(fileURL: URL, completion: @escaping (Result<Void, Error>) -> Void) {
        guard let appURL = resolveVestaAppURL() else {
            DispatchQueue.main.async {
                completion(.failure(VestaLaunchError.failed("VESTA application was not found.")))
            }
            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        NSWorkspace.shared.open([fileURL], withApplicationAt: appURL, configuration: configuration) { _, error in
            DispatchQueue.main.async {
                if let error {
                    completion(.failure(VestaLaunchError.failed(error.localizedDescription)))
                } else {
                    completion(.success(()))
                }
            }
        }
    }

    private static func resolveVestaAppURL() -> URL? {
        for bundleID in vestaBundleIdentifiers {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) {
                return url
            }
        }
        for path in ["/Applications/VESTA/VESTA.app", "/Applications/VESTA.app"] {
            if FileManager.default.fileExists(atPath: path) {
                return URL(fileURLWithPath: path)
            }
        }
        return nil
    }
}

enum VestaLaunchError: LocalizedError {
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .failed(let message):
            return message.isEmpty ? "VESTA could not be opened." : message
        }
    }
}
