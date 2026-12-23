import AppKit
import QuickLookUI
import SwiftUI
import WebKit

struct RuntimeAuxiliaryFile {
    let path: String
    let data: Data
}

fileprivate final class WeakPreviewScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: (any WKScriptMessageHandler)?

    init(delegate: any WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

final class PreviewViewController: NSViewController, QLPreviewingController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    var webView: WKWebView!
    var previewStatus = ""
    var pendingCompletion: ((Error?) -> Void)?
    var activePreviewRequestID = UUID()
    var activePreviewNavigation: WKNavigation?
    var renderTimeoutWorkItem: DispatchWorkItem?
    private var previewSourceMonitor: DispatchSourceTimer?
    var previewSourceFingerprint: PreviewSourceFingerprint?
    var pendingPreviewSourceFingerprint: PreviewSourceFingerprint?
    private var pendingPreviewSourceReloadWorkItem: DispatchWorkItem?
    var logLines: [String] = []
    let previewID = String(UUID().uuidString.prefix(8))
    var hasRenderedTerminationError = false
    var currentViewerPageZoom: CGFloat = 0.9
    var currentPreviewURL: URL?
    var currentRuntimeDirectory: URL?
    var rendererOverride: String?
    var xyzrenderPresetOverride: String?
    var xyzrenderOrientationRefText: String?
    var xyzrenderControlsOverride: [String: Any]?
    static let showDebugOverlay = false
    static let verboseLogging = false
    static let defaultViewerPageZoom: CGFloat = 0.9
    static let minViewerPageZoom: CGFloat = 0.9
    static let maxViewerPageZoom: CGFloat = 0.9
    private static let previewSourceMonitorQueue = DispatchQueue(label: "com.local.BuretteV10.preview-source-monitor")
    private static let logWriteQueue = DispatchQueue(label: "com.local.BuretteV10.preview-log-writer", qos: .utility)
    static let gridRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'self' blob:;"
    static let molstarRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file: https://data.rcsb.org; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'self' blob:;"
    static let externalArtifactRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file:; script-src 'self' 'unsafe-inline' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'none';"
    static let minimalRuntimeCSP = "default-src 'self' file: data: blob:; connect-src 'self' file:; script-src 'self' 'unsafe-inline' file:; style-src 'self' 'unsafe-inline' file:; img-src 'self' file: data: blob:; worker-src 'none';"


    static let defaultRenderTimeoutSeconds: TimeInterval = 30
    static let largeStructureRenderTimeoutSeconds: TimeInterval = 120
    static let largeStructureRenderTimeoutThresholdBytes = 16 * 1024 * 1024
    static let textFallbackPreviewReadLimit = 1024 * 1024

    // MARK: - Lifecycle

    deinit {
        renderTimeoutWorkItem?.cancel()
        pendingPreviewSourceReloadWorkItem?.cancel()
        previewSourceMonitor?.cancel()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "burette")
        appendLog("deinit")
    }

    override func loadView() {
        let transparentBackground = PreviewPreferences.load().resolvedTransparentBackground
        let userContentController = WKUserContentController()
        userContentController.add(WeakPreviewScriptMessageHandler(delegate: self), name: "burette")
        if Self.showDebugOverlay {
            userContentController.addUserScript(WKUserScript(source: Self.documentStartProbeJavaScript, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            userContentController.addUserScript(WKUserScript(source: Self.documentEndProbeJavaScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
        }

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        if #available(macOS 11.0, *) {
            let prefs = WKWebpagePreferences()
            prefs.allowsContentJavaScript = true
            configuration.defaultWebpagePreferences = prefs
        } else {
            configuration.preferences.javaScriptEnabled = true
        }
        configuration.userContentController = userContentController

        let webView = WKWebView(frame: .zero, configuration: configuration)
        if Self.showDebugOverlay, #available(macOS 13.3, *) {
            webView.isInspectable = true
        }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.pageZoom = Self.defaultViewerPageZoom
        webView.wantsLayer = true
        webView.setValue(false, forKey: "drawsBackground")
        let backgroundColor = transparentBackground ? NSColor.clear : NSColor(calibratedWhite: 0.055, alpha: 1.0)
        webView.layer?.backgroundColor = backgroundColor.cgColor
        if #available(macOS 11.0, *) {
            webView.underPageBackgroundColor = backgroundColor
        }

        self.webView = webView
        self.view = NSHostingView(rootView: QuickLookPreviewSurface(webView: webView, transparentBackground: transparentBackground))
        appendLog("loadView finished; SwiftUI WKWebView surface created")
    }

    func preparePreviewOfFile(at url: URL, completionHandler handler: @escaping (Error?) -> Void) {
        let requestID = UUID()
        activePreviewRequestID = requestID
        activePreviewNavigation = nil
        renderTimeoutWorkItem?.cancel()
        renderTimeoutWorkItem = nil
        pendingCompletion = handler
        stopPreviewSourceMonitoring()
        currentPreviewURL = url
        currentRuntimeDirectory = nil
        rendererOverride = nil
        xyzrenderPresetOverride = nil
        xyzrenderOrientationRefText = nil
        xyzrenderControlsOverride = nil
        resetLog()
        hasRenderedTerminationError = false
        appendLog("preparePreviewOfFile called")
        appendLog("previewID=\(previewID)")
        appendLog("file.path=\(url.path)")
        appendLog("file.absoluteString=\(url.absoluteString)")
        appendPreviewTrace(
            state: "created",
            requestID: requestID.uuidString,
            fileURL: url,
            message: "preparePreviewOfFile"
        )
        appendFileDiagnostics(url)
        webView.stopLoading()
        startPreviewSourceMonitoring(for: url)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                let result: BuildResult
                do {
                    result = try Self.buildInlinePreviewHTML(for: url, requestID: requestID.uuidString)
                } catch {
                    // A file that exceeds the preview limit is a definite answer, not
                    // a build failure to paper over. Falling back to the raw text
                    // preview showed the first megabyte of atom lines with nothing to
                    // say the molecular preview had been skipped, which reads as a
                    // broken preview. Let the outer handler render the real reason.
                    if Self.deservesExplicitPreviewError(error)
                        || Self.shouldAllowSystemFallback(for: error, fileExtension: Self.structurePathExtension(for: url)) {
                        throw error
                    }
                    result = try Self.buildTextFallbackPreviewResult(for: url, requestID: requestID.uuidString, originalError: error)
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self else {
                        handler(nil)
                        return
                    }
                    guard self.activePreviewRequestID == requestID else {
                        self.appendLog("ignoring stale preview build for \(url.lastPathComponent)")
                        handler(nil)
                        return
                    }
                    for line in result.diagnostics { self.appendLog(line) }
                    self.previewStatus = "[native] Loading file preview into WKWebView...\n\(url.lastPathComponent)"
                    self.appendLog("calling WKWebView.loadFileURL; html.bytes=\(result.html.utf8.count); indexURL=\(result.indexURL.path); readAccessURL=\(result.readAccessURL.path)")
                    self.appendLog("elapsed.wkLoadStartMs=0")
                    self.currentRuntimeDirectory = result.indexURL.deletingLastPathComponent()
                    self.previewSourceFingerprint = Self.previewSourceFingerprint(for: url)
                    self.pendingPreviewSourceFingerprint = nil
                    self.activePreviewNavigation = self.webView.loadFileURL(result.indexURL, allowingReadAccessTo: result.readAccessURL)
                    self.scheduleRenderTimeout(for: requestID, timeoutSeconds: result.renderTimeoutSeconds)
                    self.finishPreviewIfNeeded(nil, requestID: requestID, cancelRenderTimeout: false)
                    if Self.showDebugOverlay {
                        self.scheduleJavaScriptProbes()
                    }
                }
            } catch {
                DispatchQueue.main.async { [weak self] in
                    guard let self else {
                        handler(nil)
                        return
                    }
                    guard self.activePreviewRequestID == requestID else {
                        self.appendLog("ignoring stale preview error for \(url.lastPathComponent): \(Self.describe(error))")
                        handler(nil)
                        return
                    }
                    self.appendLog("native build error: \(Self.describe(error))")
                    self.appendPreviewTrace(
                        state: "failed",
                        requestID: requestID.uuidString,
                        fileURL: url,
                        error: error,
                        message: "native build error"
                    )
                    if Self.shouldAllowSystemFallback(for: error, fileExtension: Self.structurePathExtension(for: url)) {
                        self.finishPreviewIfNeeded(error, requestID: requestID)
                    } else {
                        self.renderNativeError(error, fileURL: url)
                        self.finishPreviewIfNeeded(nil, requestID: requestID)
                    }
                }
            }
        }
    }


    // MARK: - Source File Monitoring

    private func startPreviewSourceMonitoring(for url: URL) {
        stopPreviewSourceMonitoring()
        Self.previewSourceMonitorQueue.async { [weak self] in
            let initial = Self.previewSourceFingerprint(for: url)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.currentPreviewURL?.standardizedFileURL == url.standardizedFileURL else { return }
                if self.previewSourceFingerprint == nil {
                    self.previewSourceFingerprint = initial
                }
            }
        }
        let timer = DispatchSource.makeTimerSource(queue: Self.previewSourceMonitorQueue)
        timer.schedule(deadline: .now() + 0.75, repeating: 0.75)
        timer.setEventHandler { [weak self] in
            let fingerprint = Self.previewSourceFingerprint(for: url)
            DispatchQueue.main.async {
                self?.pollPreviewSourceIfNeeded(url: url, fingerprint: fingerprint)
            }
        }
        previewSourceMonitor = timer
        timer.resume()
        appendLog("previewSourceMonitor.started path=\(url.path)")
    }

    private func stopPreviewSourceMonitoring() {
        pendingPreviewSourceReloadWorkItem?.cancel()
        pendingPreviewSourceReloadWorkItem = nil
        pendingPreviewSourceFingerprint = nil
        previewSourceMonitor?.cancel()
        previewSourceMonitor = nil
        previewSourceFingerprint = nil
    }

    private func pollPreviewSourceIfNeeded(url: URL, fingerprint: PreviewSourceFingerprint?) {
        guard renderTimeoutWorkItem == nil else { return }
        guard currentPreviewURL?.standardizedFileURL == url.standardizedFileURL else { return }
        guard let fingerprint else { return }
        guard let currentFingerprint = previewSourceFingerprint else {
            previewSourceFingerprint = fingerprint
            return
        }
        guard fingerprint != currentFingerprint else { return }
        guard pendingPreviewSourceFingerprint != fingerprint else { return }
        schedulePreviewSourceReload(for: url, fingerprint: fingerprint)
    }

    private func schedulePreviewSourceReload(for url: URL, fingerprint: PreviewSourceFingerprint) {
        pendingPreviewSourceReloadWorkItem?.cancel()
        pendingPreviewSourceFingerprint = fingerprint
        appendLog("previewSource.changed size=\(fingerprint.size) fileID=\(fingerprint.fileID.map(String.init) ?? "nil")")
        let workItem = DispatchWorkItem { [weak self] in
            guard let self else { return }
            guard self.renderTimeoutWorkItem == nil else { return }
            guard self.currentPreviewURL?.standardizedFileURL == url.standardizedFileURL else { return }
            Self.previewSourceMonitorQueue.async { [weak self] in
                let latestFingerprint = Self.previewSourceFingerprint(for: url)
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    guard self.renderTimeoutWorkItem == nil else { return }
                    guard self.currentPreviewURL?.standardizedFileURL == url.standardizedFileURL else { return }
                    guard let latestFingerprint else { return }
                    guard latestFingerprint == fingerprint else {
                        self.schedulePreviewSourceReload(for: url, fingerprint: latestFingerprint)
                        return
                    }
                    guard self.previewSourceFingerprint != latestFingerprint else { return }
                    self.appendLog("preview source changed on disk; reloading current preview")
                    self.reloadCurrentPreview(sourceFingerprint: latestFingerprint, reason: "source-changed")
                }
            }
        }
        pendingPreviewSourceReloadWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: workItem)
    }


    // MARK: - Render Timeout & Reload

    func scheduleRenderTimeout(for requestID: UUID, timeoutSeconds: TimeInterval) {
        renderTimeoutWorkItem?.cancel()
        let workItem = DispatchWorkItem { [weak self] in
            guard let self else { return }
            guard self.activePreviewRequestID == requestID else { return }
            let error = PreviewError.webRenderTimedOut
            self.appendLog("render timeout waiting for JS ready after \(Int(timeoutSeconds)) seconds")
            self.appendFailedPreviewTrace(requestID: requestID, error: error, message: "render timeout waiting for JS ready")
            self.renderNativeError(error, fileURL: nil)
            self.finishPreviewIfNeeded(nil, requestID: requestID)
        }
        renderTimeoutWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds, execute: workItem)
    }

    func finishPreviewIfNeeded(_ error: Error?, requestID: UUID? = nil, cancelRenderTimeout: Bool = true) {
        if let requestID, requestID != activePreviewRequestID {
            appendLog("skipping Quick Look completion for stale preview request")
            return
        }
        if cancelRenderTimeout {
            renderTimeoutWorkItem?.cancel()
            renderTimeoutWorkItem = nil
        }
        guard let completion = pendingCompletion else { return }
        pendingCompletion = nil
        appendLog("calling Quick Look completion handler; error=\(error.map { Self.describe($0) } ?? "nil")")
        completion(error)
    }


    func reloadCurrentPreview(sourceFingerprint: PreviewSourceFingerprint? = nil, reason: String = "manual") {
        guard let url = currentPreviewURL else { return }
        let requestID = UUID()
        activePreviewRequestID = requestID
        activePreviewNavigation = nil
        renderTimeoutWorkItem?.cancel()
        hasRenderedTerminationError = false
        let rendererOverride = rendererOverride
        let xyzrenderPresetOverride = xyzrenderPresetOverride
        let xyzrenderOrientationRefText = xyzrenderOrientationRefText
        let xyzrenderControlsOverride = xyzrenderControlsOverride
        appendLog("reloading preview reason=\(reason) rendererOverride=\(rendererOverride ?? "nil") xyzrenderPresetOverride=\(xyzrenderPresetOverride ?? "nil") orientationRef=\(xyzrenderOrientationRefText == nil ? "nil" : "set") controls=\(xyzrenderControlsOverride == nil ? "nil" : "set")")
        previewStatus = reason == "source-changed"
            ? "[native] Reloading updated preview...\n\(url.lastPathComponent)"
            : "[native] Switching renderer...\n\(url.lastPathComponent)"
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                let result = try Self.buildInlinePreviewHTML(
                    for: url,
                    requestID: requestID.uuidString,
                    rendererOverride: rendererOverride,
                    xyzrenderPresetOverride: xyzrenderPresetOverride,
                    xyzrenderOrientationRefText: xyzrenderOrientationRefText,
                    xyzrenderControlsOverride: xyzrenderControlsOverride
                )
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.activePreviewRequestID == requestID else { return }
                    for line in result.diagnostics { self.appendLog(line) }
                    self.currentRuntimeDirectory = result.indexURL.deletingLastPathComponent()
                    self.previewSourceFingerprint = sourceFingerprint ?? Self.previewSourceFingerprint(for: url)
                    self.pendingPreviewSourceFingerprint = nil
                    self.appendLog("elapsed.wkLoadStartMs=0")
                    self.activePreviewNavigation = self.webView.loadFileURL(result.indexURL, allowingReadAccessTo: result.readAccessURL)
                    self.scheduleRenderTimeout(for: requestID, timeoutSeconds: result.renderTimeoutSeconds)
                }
            } catch {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.activePreviewRequestID == requestID else { return }
                    self.previewSourceFingerprint = sourceFingerprint ?? Self.previewSourceFingerprint(for: url)
                    self.pendingPreviewSourceFingerprint = nil
                    self.appendLog("native renderer switch error: \(Self.describe(error))")
                    self.appendFailedPreviewTrace(requestID: requestID, error: error, message: "native renderer switch error")
                    self.renderNativeError(error, fileURL: url)
                    self.finishPreviewIfNeeded(nil, requestID: requestID)
                }
            }
        }
    }

    func setViewerPageZoom(_ scale: CGFloat) {
        let clamped = min(max(scale, Self.minViewerPageZoom), Self.maxViewerPageZoom)
        guard abs(currentViewerPageZoom - clamped) > 0.001 else { return }
        currentViewerPageZoom = clamped
        webView.pageZoom = clamped
        appendLog("viewer pageZoom=\(String(format: "%.2f", Double(clamped)))")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            self?.webView.evaluateJavaScript("window.BuretteHandleResize && window.BuretteHandleResize();", completionHandler: nil)
        }
    }


    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        appendLog("WK didStartProvisionalNavigation url=\(webView.url?.absoluteString ?? "nil")")
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            appendLog("blocked navigation with missing URL")
            decisionHandler(.cancel)
            return
        }
        if isTrustedRuntimeURL(url) || url.scheme == "about" {
            decisionHandler(.allow)
            return
        }
        appendLog("blocked navigation to \(url.absoluteString)")
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        appendLog("WK didCommit url=\(webView.url?.absoluteString ?? "nil")")
        if Self.showDebugOverlay {
            probeJavaScript(label: "didCommit")
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        appendLog("WK didFinish url=\(webView.url?.absoluteString ?? "nil")")
        if Self.showDebugOverlay {
            probeJavaScript(label: "didFinish")
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard let navigation, navigation === activePreviewNavigation else { return }
        guard (error as NSError).domain != NSURLErrorDomain || (error as NSError).code != NSURLErrorCancelled else { return }
        appendLog("WK didFail error=\(Self.describe(error))")
        appendFailedPreviewTrace(requestID: activePreviewRequestID, error: error, message: "WK didFail")
        renderNativeError(error, fileURL: nil)
        finishPreviewIfNeeded(nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard let navigation, navigation === activePreviewNavigation else { return }
        guard (error as NSError).domain != NSURLErrorDomain || (error as NSError).code != NSURLErrorCancelled else { return }
        appendLog("WK didFailProvisionalNavigation error=\(Self.describe(error))")
        appendFailedPreviewTrace(requestID: activePreviewRequestID, error: error, message: "WK didFailProvisionalNavigation")
        renderNativeError(error, fileURL: nil)
        finishPreviewIfNeeded(nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        appendLog("WK webContentProcessDidTerminate")
        guard !hasRenderedTerminationError else { return }
        hasRenderedTerminationError = true
        renderTimeoutWorkItem?.cancel()
        renderTimeoutWorkItem = nil
        let error = PreviewError.webRenderFailed("The embedded WebKit process terminated while loading the Quick Look preview.")
        appendFailedPreviewTrace(requestID: activePreviewRequestID, error: error, message: "WK webContentProcessDidTerminate")
        renderNativeError(error, fileURL: currentPreviewURL)
        finishPreviewIfNeeded(nil, requestID: activePreviewRequestID)
    }


    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        appendLog("JS alert: \(message)")
        completionHandler()
    }

    private func scheduleJavaScriptProbes() {
        [0.25, 1.0, 2.5, 5.0, 10.0, 20.0].forEach { delay in
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.probeJavaScript(label: "t+\(delay)s")
            }
        }
    }

    private func probeJavaScript(label: String) {
        let safeLabel = label.replacingOccurrences(of: "'", with: "\\'")
        let js = """
        (function () {
          var status = document.getElementById('status');
          var app = document.getElementById('app');
          var info = {
            label: '\(safeLabel)',
            href: String(location.href),
            readyState: document.readyState,
            title: document.title,
            hasBody: !!document.body,
            bodyTextPrefix: document.body ? document.body.innerText.slice(0, 1000) : null,
            statusText: status ? status.innerText.slice(0, 2000) : null,
            appChildren: app ? app.children.length : -1,
            canvasCount: document.getElementsByTagName('canvas').length,
            scriptCount: document.getElementsByTagName('script').length,
            typeofMolstar: typeof window.molstar,
            typeofViewer: window.molstar ? typeof window.molstar.Viewer : 'no molstar',
            typeofConfig: typeof window.BuretteConfig,
            dataBytes: window.BuretteDataBytes ? window.BuretteDataBytes.length : -1,
            webgl2: (function(){ try { var c = document.createElement('canvas'); return !!c.getContext('webgl2'); } catch(e) { return 'error:' + e; } })(),
            webgl1: (function(){ try { var c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('experimental-webgl')); } catch(e) { return 'error:' + e; } })()
          };
          return JSON.stringify(info, null, 2);
        })();
        """
        webView.evaluateJavaScript(js) { [weak self] result, error in
            if let error = error {
                self?.appendLog("JS probe \(label) error=\(Self.describe(error))")
            } else {
                self?.appendLog("JS probe \(label) result=\(String(describing: result))")
            }
        }
    }


    // MARK: - Diagnostics, Logging & Native Errors

    private func appendFileDiagnostics(_ url: URL) {
        let fm = FileManager.default
        appendLog("file.exists=\(fm.fileExists(atPath: url.path))")
        if let attrs = try? fm.attributesOfItem(atPath: url.path) {
            if let size = attrs[.size] { appendLog("file.size=\(size) bytes") }
            if let modified = attrs[.modificationDate] { appendLog("file.modified=\(modified)") }
        }
        if let values = try? url.resourceValues(forKeys: [.typeIdentifierKey, .localizedTypeDescriptionKey, .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]) {
            appendLog("resource.typeIdentifier=\(values.typeIdentifier ?? "nil")")
            appendLog("resource.localizedTypeDescription=\(values.localizedTypeDescription ?? "nil")")
            appendLog("resource.isUbiquitousItem=\(String(describing: values.isUbiquitousItem))")
            appendLog("resource.ubiquitousItemDownloadingStatus=\(String(describing: values.ubiquitousItemDownloadingStatus))")
        } else {
            appendLog("resourceValues unavailable")
        }
        appendLog("Bundle.main.bundlePath=\(Bundle.main.bundlePath)")
        appendLog("Bundle(for: PreviewViewController.self).bundlePath=\(Bundle(for: PreviewViewController.self).bundlePath)")
    }


    private func resetLog() {
        logLines.removeAll()
        Self.resetLogFiles()
    }

    func appendLog(_ message: String) {
        guard Self.shouldRecordLog(message) else { return }
        let line = "[\(Self.timestamp())] [\(previewID)] \(message)"
        NSLog("[BuretteV10] \(line)")
        Self.writeLogLine(line)
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.logLines.append(line)
            if self.logLines.count > 800 { self.logLines.removeFirst(self.logLines.count - 800) }
            if self.previewStatus.isEmpty { self.previewStatus = line }
        }
    }

    private static func shouldRecordLog(_ message: String) -> Bool {
        if verboseLogging { return true }
        if message == "preparePreviewOfFile called" { return true }
        if message.hasPrefix("file.path=") { return true }
        if message.hasPrefix("resource.typeIdentifier=") { return true }
        if message.hasPrefix("elapsed.") { return true }
        if message.hasPrefix("[build] detected.format=") { return true }
        if message.hasPrefix("[build] detected.previewMode=") { return true }
        if message.hasPrefix("[build] textFallback.originalError=") { return true }
        if message.hasPrefix("[build] trajectory.frames=") { return true }
        if message.hasPrefix("[build] elapsed.") { return true }
        if message.hasPrefix("[build] runtimeDirectory=") { return true }
        if message.hasPrefix("[build] runtime.index.exists=") { return true }
        if message.hasPrefix("trace.requestID=") { return true }
        if message.hasPrefix("calling WKWebView.loadFileURL") { return true }
        if message.hasPrefix("WK didCommit") { return true }
        if message.hasPrefix("WK didFinish") { return true }
        if message.hasPrefix("WK didFail") { return true }
        if message.hasPrefix("WK webContentProcessDidTerminate") { return true }
        if message.hasPrefix("native build error") { return true }
        if message.hasPrefix("renderNativeError") { return true }
        if message.hasPrefix("JS action=") { return true }
        if message.hasPrefix("fit action ignored") { return true }
        if message.hasPrefix("JS alert:") { return true }
        if message.contains("JS message type=error") { return true }
        if message.contains("JS message type=console.error") { return true }
        if message.contains("JS message type=status: [web] About to load molstar.js") { return true }
        if message.contains("JS message type=status: [web] molstar.js parsed") { return true }
        if message.contains("JS message type=status: [web] About to load viewer.js") { return true }
        if message.contains("JS message type=status: [web] Loading Mol* engine") { return true }
        if message.contains("JS message type=status: [web] Mol* engine loaded") { return true }
        if message.contains("JS message type=status: [web] WebGL viewer created") { return true }
        if message.contains("JS message type=status: [web] Parsing structure") { return true }
        if message.contains("JS message type=status: [web] Rendered") { return true }
        if message.contains("JS message type=ready: ready") { return true }
        if message.hasPrefix("preview.evidence ") { return true }
        if message.hasPrefix("previewSourceMonitor.started") { return true }
        if message.hasPrefix("previewSource.changed") { return true }
        if message.hasPrefix("preview source changed on disk") { return true }
        if message.hasPrefix("reloading preview reason=source-changed") { return true }
        return false
    }

    static func previewEvidenceLogLine(type: String, body: [String: Any]) -> String? {
        let keys = [
            "mode",
            "renderer",
            "format",
            "sourceExtension",
            "peakCount",
            "rowCount",
            "moleculeRowCount",
            "renderedCount",
            "edgeCount",
            "moleculesWithAtoms",
            "atomCount",
            "rdkitLoaded",
            "rdkitImages",
            "rdkitPending",
            "xyzrenderImages",
            "externalArtifact",
            "xyzrenderSvgBytes",
            "molstarStructureCount",
            "molstarVolumeCount",
            "poseCount",
            "trajectoryFrameCount"
        ]
        let parts = keys.compactMap { key -> String? in
            guard let value = body[key], !(value is NSNull) else { return nil }
            return "\(key)=\(previewEvidenceValue(value))"
        }
        guard !parts.isEmpty else { return nil }
        return "preview.evidence type=\(type) " + parts.joined(separator: " ")
    }

    private static func previewEvidenceValue(_ value: Any) -> String {
        if let value = value as? String {
            let sanitized = value.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
            return sanitized.isEmpty ? "\"\"" : sanitized
        }
        if let value = value as? Bool { return value ? "true" : "false" }
        return String(describing: value)
    }

    private static func timestamp() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss.SSS"
        return formatter.string(from: Date())
    }

    private static var logURLs: [URL] {
        var urls: [URL] = []
        let fileManager = FileManager.default
        for directory in [.cachesDirectory, .applicationSupportDirectory] as [FileManager.SearchPathDirectory] {
            if let base = fileManager.urls(for: directory, in: .userDomainMask).first {
                let logDirectory = base.appendingPathComponent("Burette", isDirectory: true)
                urls.append(logDirectory.appendingPathComponent("BuretteV10.log"))
                urls.append(logDirectory.appendingPathComponent("Burette.log"))
            }
        }
        var seen = Set<String>()
        return urls.filter { seen.insert($0.path).inserted }
    }

    private static func resetLogFiles() {
        let urls = logURLs
        logWriteQueue.async {
            for url in urls { try? FileManager.default.removeItem(at: url) }
        }
    }

    private static func writeLogLine(_ line: String) {
        let data = Data((line + "\n").utf8)
        let urls = logURLs
        logWriteQueue.async {
            for url in urls {
                do {
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                    if FileManager.default.fileExists(atPath: url.path) {
                        let handle = try FileHandle(forWritingTo: url)
                        handle.seekToEndOfFile()
                        handle.write(data)
                        handle.closeFile()
                    } else {
                        try data.write(to: url, options: [.atomic])
                    }
                } catch {
                    NSLog("[BuretteV10] could not write log to \(url.path): \(String(describing: error))")
                }
            }
        }
    }

    private static var previewTraceURL: URL? {
        let fileManager = FileManager.default
        guard let base = fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base
            .appendingPathComponent("Burette", isDirectory: true)
            .appendingPathComponent("preview-trace.jsonl")
    }

    func appendPreviewTrace(
        state: String,
        requestID: String,
        fileURL: URL?,
        runtimeDirectory: URL? = nil,
        error: Error? = nil,
        errorCode: String? = nil,
        message: String? = nil
    ) {
        var payload: [String: Any] = [
            "schemaVersion": 1,
            "timestampMs": Int(Date().timeIntervalSince1970 * 1000),
            "documentId": requestID,
            "state": state,
            "subsystem": "quicklook",
            "requestID": requestID
        ]
        if let fileURL {
            payload["sourceExtension"] = Self.structurePathExtension(for: fileURL)
        }
        if let runtimeDirectory {
            payload["runtimePath"] = runtimeDirectory.path
        }
        if let error {
            payload["errorCode"] = errorCode ?? Self.previewErrorCode(error)
        } else if let errorCode {
            payload["errorCode"] = errorCode
        }
        if let message {
            payload["message"] = message.replacingOccurrences(of: "\n", with: " ")
        }
        appendLog("trace.requestID=\(requestID) state=\(state)")
        Self.writePreviewTracePayload(payload)
    }

    private func appendFailedPreviewTrace(requestID: UUID, error: Error, message: String) {
        appendPreviewTrace(
            state: "failed",
            requestID: requestID.uuidString,
            fileURL: currentPreviewURL,
            runtimeDirectory: currentRuntimeDirectory,
            error: error,
            message: message
        )
    }

    private static func writePreviewTracePayload(_ payload: [String: Any]) {
        guard let url = previewTraceURL else { return }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else { return }
        var line = data
        line.append(Data("\n".utf8))
        logWriteQueue.async {
            do {
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                if FileManager.default.fileExists(atPath: url.path) {
                    let handle = try FileHandle(forWritingTo: url)
                    handle.seekToEndOfFile()
                    handle.write(line)
                    handle.closeFile()
                } else {
                    try line.write(to: url, options: [.atomic])
                }
            } catch {
                NSLog("[BuretteV10] could not write preview trace to \(url.path): \(String(describing: error))")
            }
        }
    }

    private static func previewErrorCode(_ error: Error) -> String {
        guard let previewError = error as? PreviewError else { return "BRT-QL-RUNTIME-ERROR" }
        switch previewError {
        case .missingWebDirectory, .missingWebAsset, .molstarAssetsNotVendored:
            return "BRT-QL-MISSING-ASSETS"
        case .emptyStructureFile:
            return "BRT-QL-EMPTY-FILE"
        case .unsupportedStructureFile, .gridFileTypeDisabled:
            return "BRT-QL-UNSUPPORTED"
        case .fileTooLarge, .couldNotExtractBoundedMaestroPreview:
            return "BRT-QL-FILE-TOO-LARGE"
        case .notRenderableStandaloneStructure:
            return "BRT-QL-NOT-RENDERABLE"
        case .ubiquitousFileNotDownloaded:
            return "BRT-QL-ICLOUD-NOT-DOWNLOADED"
        case .webRenderFailed:
            return "BRT-QL-WEB-ERROR"
        case .webRenderTimedOut:
            return "BRT-QL-WEB-TIMEOUT"
        case .couldNotCreatePreviewConfig, .couldNotCreateRuntimePreview:
            return "BRT-QL-RUNTIME-WRITE"
        }
    }

    func renderNativeError(_ error: Error, fileURL: URL?) {
        activePreviewNavigation = nil
        let fileName = fileURL?.lastPathComponent ?? "file"
        appendLog("renderNativeError for \(fileName): \(Self.describe(error))")
        webView.loadHTMLString(Self.staticErrorHTML(title: "Burette could not preview \(fileName)", details: Self.describe(error)), baseURL: nil)
    }

    static func describe(_ error: Error) -> String {
        let ns = error as NSError
        var lines = ["\(type(of: error)): \(error.localizedDescription)", "domain=\(ns.domain) code=\(ns.code)"]
        if !ns.userInfo.isEmpty { lines.append("userInfo=\(ns.userInfo)") }
        return lines.joined(separator: "\n")
    }

}
