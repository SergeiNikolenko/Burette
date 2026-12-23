import SwiftUI
import WebKit

private final class WeakMobileScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: (any WKScriptMessageHandler)?

    init(delegate: any WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

struct MobilePreviewWebView: UIViewRepresentable {
    let document: MobilePreviewDocument
    let theme: MobilePreviewTheme
    let style: MobileMolecularStyle
    let waterRepresentation: MobileWaterRepresentation
    let molstarQuality: MobileMolstarQuality
    let panelState: MobileMolstarPanelState
    let controlAction: MobileMolstarControlAction?
    let contextMenuCommand: MobileMolstarContextMenuCommand?
    @Binding var contextMenu: MobileContextMenu?
    @Binding var inspectorTarget: MobileInspectorTarget?
    @Binding var logEntries: [MobileLogEntry]
    @Binding var status: String
    @Binding var lastError: String?

    func makeCoordinator() -> Coordinator {
        Coordinator(
            contextMenu: $contextMenu,
            inspectorTarget: $inspectorTarget,
            logEntries: $logEntries,
            status: $status,
            lastError: $lastError
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let userContentController = WKUserContentController()
        userContentController.add(WeakMobileScriptMessageHandler(delegate: context.coordinator), name: "burette")

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController = userContentController
        let preferences = WKWebpagePreferences()
        preferences.allowsContentJavaScript = true
        configuration.defaultWebpagePreferences = preferences

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        #if DEBUG
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        #endif
        webView.isOpaque = false
        webView.backgroundColor = theme.uiBackgroundColor
        webView.scrollView.backgroundColor = theme.uiBackgroundColor
        webView.scrollView.minimumZoomScale = 1
        webView.scrollView.maximumZoomScale = 1
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        context.coordinator.loadPreview(in: webView, document: document, theme: theme, style: style, waterRepresentation: waterRepresentation, molstarQuality: molstarQuality)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        uiView.backgroundColor = theme.uiBackgroundColor
        uiView.scrollView.backgroundColor = theme.uiBackgroundColor
        if context.coordinator.loadedDocument != document ||
            context.coordinator.loadedTheme != theme ||
            context.coordinator.loadedStyle != style ||
            context.coordinator.loadedWaterRepresentation != waterRepresentation ||
            context.coordinator.loadedMolstarQuality != molstarQuality {
            context.coordinator.loadPreview(in: uiView, document: document, theme: theme, style: style, waterRepresentation: waterRepresentation, molstarQuality: molstarQuality)
        }
        context.coordinator.applyPanelState(panelState, in: uiView)
        context.coordinator.runControlAction(controlAction, in: uiView)
        context.coordinator.runContextMenuCommand(contextMenuCommand, in: uiView)
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.cancelPreparation()
        coordinator.removeRetiredRuntimes()
        uiView.stopLoading()
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "burette")
        uiView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let status: Binding<String>
        private let lastError: Binding<String?>
        private let contextMenu: Binding<MobileContextMenu?>
        private let inspectorTarget: Binding<MobileInspectorTarget?>
        private let logEntries: Binding<[MobileLogEntry]>
        private(set) var loadedDocument: MobilePreviewDocument?
        private(set) var loadedTheme: MobilePreviewTheme?
        private(set) var loadedStyle: MobileMolecularStyle?
        private(set) var loadedWaterRepresentation: MobileWaterRepresentation?
        private(set) var loadedMolstarQuality: MobileMolstarQuality?
        private var desiredPanelState: MobileMolstarPanelState?
        private var appliedPanelState: MobileMolstarPanelState?
        private var generation = UUID()
        private var readyGeneration: UUID?
        private var pageURL: URL?
        private var readAccessURL: URL?
        private var runtimeDirectories: [URL] = []
        private var preparation: DispatchWorkItem?

        func cancelPreparation() {
            generation = UUID()
            readyGeneration = nil
            preparation?.cancel()
            pageURL = nil
            readAccessURL = nil
            pendingActionID = nil
            pendingContextCommandID = nil
        }

        func removeRetiredRuntimes() {
            let current = pageURL?.deletingLastPathComponent()
            let retired = runtimeDirectories.filter { $0 != current }
            runtimeDirectories.removeAll { $0 != current }
            MobilePreviewRuntime.preparationQueue.async {
                for directory in retired { try? FileManager.default.removeItem(at: directory) }
            }
        }

        private var pendingActionID: UUID?
        private var pendingContextCommandID: UUID?
        private var activeNavigation: WKNavigation?
        private var desiredAction: MobileMolstarControlAction?
        private var desiredContextCommand: MobileMolstarContextMenuCommand?
        private var appliedActionID: UUID?
        private var appliedContextCommandID: UUID?

        init(
            contextMenu: Binding<MobileContextMenu?>,
            inspectorTarget: Binding<MobileInspectorTarget?>,
            logEntries: Binding<[MobileLogEntry]>,
            status: Binding<String>,
            lastError: Binding<String?>
        ) {
            self.contextMenu = contextMenu
            self.inspectorTarget = inspectorTarget
            self.logEntries = logEntries
            self.status = status
            self.lastError = lastError
        }

        func loadPreview(
            in webView: WKWebView,
            document: MobilePreviewDocument,
            theme: MobilePreviewTheme,
            style: MobileMolecularStyle,
            waterRepresentation: MobileWaterRepresentation,
            molstarQuality: MobileMolstarQuality
        ) {
            loadedDocument = document
            loadedTheme = theme
            loadedStyle = style
            loadedWaterRepresentation = waterRepresentation
            loadedMolstarQuality = molstarQuality
            appliedPanelState = nil
            contextMenu.wrappedValue = nil
            inspectorTarget.wrappedValue = nil
            logEntries.wrappedValue = []
            cancelPreparation()
            let requestGeneration = generation
            webView.stopLoading()
            status.wrappedValue = "Preparing \(document.displayName)"
            lastError.wrappedValue = nil
            let work = DispatchWorkItem { [weak self, weak webView] in
                let result = Result {
                    try MobilePreviewRuntime.build(
                        document: document, theme: theme, style: style,
                        waterRepresentation: waterRepresentation, molstarQuality: molstarQuality
                    )
                }
                DispatchQueue.main.async {
                    guard let self, let webView, self.generation == requestGeneration else {
                        if case .success(let preview) = result {
                            MobilePreviewRuntime.preparationQueue.async {
                                try? FileManager.default.removeItem(at: preview.indexURL.deletingLastPathComponent())
                            }
                        }
                        return
                    }
                    switch result {
                    case .success(let preview):
                        self.runtimeDirectories.append(preview.indexURL.deletingLastPathComponent())
                        self.pageURL = preview.indexURL
                        self.readAccessURL = preview.readAccessURL
                        self.activeNavigation = webView.loadFileURL(preview.indexURL, allowingReadAccessTo: preview.readAccessURL)
                        self.status.wrappedValue = "Loading \(document.displayName) (\(style.displayName))"
                        self.appendLog(kind: .status, message: self.status.wrappedValue)
                    case .failure(let error):
                        let message = error.localizedDescription
                        self.activeNavigation = nil
                        self.status.wrappedValue = ""
                        self.lastError.wrappedValue = message
                        self.appendLog(kind: .error, message: message)
                        webView.loadHTMLString(Self.errorHTML(message: message), baseURL: nil)
                    }
                }
            }
            preparation = work
            MobilePreviewRuntime.preparationQueue.async(execute: work)
        }

        func applyPanelState(_ panelState: MobileMolstarPanelState, in webView: WKWebView) {
            desiredPanelState = panelState
            guard let pageURL, webView.url == pageURL, appliedPanelState != panelState else { return }
            let requestGeneration = generation
            webView.evaluateJavaScript("(() => { const bridge = window.BuretteMobileControls; if (!bridge || typeof bridge.setLayout !== 'function') return false; bridge.setLayout(\(panelState.jsonString)); return true; })()") { result, error in
                guard self.generation == requestGeneration, webView.url == pageURL,
                      self.desiredPanelState == panelState else { return }
                if error == nil, result as? Bool == true {
                    self.appliedPanelState = panelState
                }
            }
        }

        func runControlAction(_ action: MobileMolstarControlAction?, in webView: WKWebView) {
            desiredAction = action
            guard readyGeneration == generation, let action, let pageURL, webView.url == pageURL, appliedActionID != action.id, pendingActionID != action.id else { return }
            pendingActionID = action.id
            let requestGeneration = generation
            webView.evaluateJavaScript("(() => { if (typeof window.BuretteRunMobileControlAction !== 'function') return false; window.BuretteRunMobileControlAction(\(Self.javascriptString(action.name))); return true; })()") { result, error in
                guard self.generation == requestGeneration, webView.url == pageURL else { return }
                if self.pendingActionID == action.id { self.pendingActionID = nil }
                if error == nil, result as? Bool == true { self.appliedActionID = action.id }
            }
        }

        func runContextMenuCommand(_ command: MobileMolstarContextMenuCommand?, in webView: WKWebView) {
            desiredContextCommand = command
            guard readyGeneration == generation, let command, let pageURL, webView.url == pageURL, appliedContextCommandID != command.id, pendingContextCommandID != command.id else { return }
            pendingContextCommandID = command.id
            let requestGeneration = generation
            webView.evaluateJavaScript("(() => { if (typeof window.BuretteRunMobileContextMenuAction !== 'function') return false; window.BuretteRunMobileContextMenuAction(\(Self.javascriptString(command.action)), \(Self.javascriptString(command.mode))); return true; })()") { result, error in
                guard self.generation == requestGeneration, webView.url == pageURL else { return }
                if self.pendingContextCommandID == command.id { self.pendingContextCommandID = nil }
                if error == nil, result as? Bool == true { self.appliedContextCommandID = command.id }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard webView.url == pageURL else { return }
            removeRetiredRuntimes()
            runControlAction(desiredAction, in: webView)
            runContextMenuCommand(desiredContextCommand, in: webView)
            if let desiredPanelState {
                applyPanelState(desiredPanelState, in: webView)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.absoluteString == "about:blank" {
                decisionHandler(.allow)
                return
            }
            guard url.isFileURL, let readAccessURL else {
                decisionHandler(.cancel)
                return
            }
            let rootPath = readAccessURL.standardizedFileURL.path
            let targetPath = url.standardizedFileURL.path
            let allowed = targetPath == rootPath || targetPath.hasPrefix(rootPath + "/")
            decisionHandler(allowed ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            guard navigation == nil || navigation === activeNavigation else { return }
            handleNavigationFailure(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard navigation == nil || navigation === activeNavigation else { return }
            handleNavigationFailure(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            let message = "The preview renderer ran out of memory and stopped. Reload or choose a simpler representation."
            readyGeneration = nil
            status.wrappedValue = ""
            lastError.wrappedValue = message
            appendLog(kind: .error, message: message)
            webView.loadHTMLString(Self.errorHTML(message: message), baseURL: nil)
        }

        private func handleNavigationFailure(_ error: Error) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            let message = error.localizedDescription
            status.wrappedValue = ""
            lastError.wrappedValue = message
            appendLog(kind: .error, message: message)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let pageURL, message.frameInfo.request.url == pageURL,
                  let body = message.body as? [String: Any] else { return }
            let type = body["type"] as? String ?? ""
            let text = body["message"] as? String ?? ""
            let requestGeneration = generation
            DispatchQueue.main.async {
                guard self.generation == requestGeneration else { return }
                if type == "mobileContextMenu" {
                    self.contextMenu.wrappedValue = Self.mobileContextMenu(from: body)
                } else if type == "mobileInspectorTarget" {
                    let label = body["label"] as? String ?? text
                    let scope = body["scope"] as? String ?? "Selection"
                    self.inspectorTarget.wrappedValue = MobileInspectorTarget(
                        label: label.isEmpty ? "Selection" : label,
                        scope: scope.isEmpty ? "Selection" : scope
                    )
                    self.appendLog(kind: .action, message: "Selected \(label.isEmpty ? "structure target" : label)")
                } else if type == "error" || type == "console.error" {
                    self.lastError.wrappedValue = text.isEmpty ? "Preview failed" : text
                    self.status.wrappedValue = ""
                    self.appendLog(kind: .error, message: text.isEmpty ? "Preview failed" : text)
                } else if type == "status" {
                    self.status.wrappedValue = text
                    self.lastError.wrappedValue = nil
                    self.appendLog(kind: .status, message: text)
                } else if type == "ready" || type == "mesoscale_ready" {
                    self.readyGeneration = requestGeneration
                    if let webView = message.webView {
                        if let desiredPanelState = self.desiredPanelState {
                            self.applyPanelState(desiredPanelState, in: webView)
                        }
                        self.runControlAction(self.desiredAction, in: webView)
                        self.runContextMenuCommand(self.desiredContextCommand, in: webView)
                    }
                    self.status.wrappedValue = ""
                    self.lastError.wrappedValue = nil
                    self.appendLog(kind: .ready, message: text.isEmpty ? "Preview ready" : text)
                } else if type == "action" {
                    self.appendLog(kind: .action, message: text)
                }
            }
        }

        private func appendLog(kind: MobileLogEntry.Kind, message: String) {
            let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            var entries = logEntries.wrappedValue
            entries.append(MobileLogEntry(kind: kind, message: trimmed))
            if entries.count > 80 {
                entries.removeFirst(entries.count - 80)
            }
            logEntries.wrappedValue = entries
        }

        private static func mobileContextMenu(from body: [String: Any]) -> MobileContextMenu? {
            let label = body["label"] as? String ?? body["message"] as? String ?? "Selection"
            let scope = body["scope"] as? String ?? "selection"
            let modeValue = body["mode"] as? String ?? MobileContextMenuMode.molecule.rawValue
            let initialMode = MobileContextMenuMode(rawValue: modeValue) ?? .molecule
            let moleculeActions = mobileContextActions(from: body["moleculeActions"])
            let atomActions = mobileContextActions(from: body["atomActions"])
            guard !moleculeActions.isEmpty || !atomActions.isEmpty else { return nil }
            return MobileContextMenu(
                label: label.isEmpty ? "Selection" : label,
                scope: scope.isEmpty ? "selection" : scope,
                initialMode: initialMode,
                moleculeActions: moleculeActions,
                atomActions: atomActions
            )
        }

        private static func mobileContextActions(from value: Any?) -> [MobileContextAction] {
            guard let rawActions = value as? [[String: Any]] else { return [] }
            return rawActions.compactMap { rawAction in
                let name = rawAction["name"] as? String ?? ""
                let title = rawAction["title"] as? String ?? ""
                guard !name.isEmpty, !title.isEmpty else { return nil }
                return MobileContextAction(name: name, title: title)
            }
        }

        private static func javascriptString(_ value: String) -> String {
            guard let data = try? JSONSerialization.data(withJSONObject: [value], options: []),
                  let json = String(data: data, encoding: .utf8),
                  json.count >= 2 else {
                return "\"\""
            }
            return String(json.dropFirst().dropLast())
        }

        private static func errorHTML(message: String) -> String {
            """
            <!doctype html>
            <html>
            <body style="margin:0;background:#111;color:#fff;font:16px -apple-system;padding:24px">
              <h1>Burette preview failed</h1>
              <pre style="white-space:pre-wrap">\(MobilePreviewRuntime.escapeHTML(message))</pre>
            </body>
            </html>
            """
        }
    }
}

struct MobileMolstarPanelState: Equatable {
    var left = false
    var right = false
    var sequence = false
    var log = false
    var molstarControls = false

    var jsonString: String {
        let payload: [String: Bool] = [
            "left": left,
            "right": right,
            "sequence": sequence,
            "log": log,
            "molstarControls": molstarControls
        ]
        let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }
}

struct MobileMolstarControlAction: Equatable {
    let id = UUID()
    let name: String
}

struct MobileMolstarContextMenuCommand: Equatable {
    let id = UUID()
    let action: String
    let mode: String
}

private extension MobilePreviewTheme {
    var uiBackgroundColor: UIColor {
        switch self {
        case .dark: .black
        case .light: UIColor(red: 0.965, green: 0.965, blue: 0.949, alpha: 1)
        }
    }
}
