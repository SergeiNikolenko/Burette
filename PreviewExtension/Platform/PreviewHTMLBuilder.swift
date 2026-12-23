import Foundation

// MARK: - HTML, Config & CSP Builders

extension PreviewViewController {
    static func previewConfigJSON(
        format: StructureFormat,
        label: String,
        requestID: String,
        requestedRendererMode: String,
        byteCount: Int,
        previewByteCount: Int,
        renderer: String,
        externalArtifact: PreviewExternalXyzrenderArtifact?,
        externalStatus: [String: Any]?,
        xyzrenderPreset: String,
        xyzrenderControls: [String: Any]?,
        stagedEntries: [[String: Any]],
        trajectoryFrameCount: Int?,
        originalFileExtension: String,
        rendererPolicy: BuretteRendererPolicy,
        previewPlan: BurettePreviewPlan?,
        molstarAvailable: Bool,
        dockingConfig: [String: Any]?,
        usesMesoscaleViewer: Bool,
        preferences: PreviewPreferences
    ) throws -> String {
        let resolvedTrajectoryFrameCount = trajectoryFrameCount ?? 0
        let normalizedOriginalExtension = originalFileExtension.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let usesStagedMaestroSolvent = !stagedEntries.isEmpty && ["cms", "mae", "maegz"].contains(normalizedOriginalExtension)
        let resolvedMolstarStyle = usesStagedMaestroSolvent ? "default" : preferences.resolvedMolstarStyle
        var payload: [String: Any] = [
            "format": format.molstarFormat,
            "molstarFormat": format.molstarFormat,
            "binary": format.isBinary,
            "renderer": renderer,
            "requestedRenderer": requestedRendererMode,
            "allowMolstarFallback": true,
            "label": label,
            "previewRequestID": requestID,
            "byteCount": byteCount,
            "previewByteCount": previewByteCount,
            "dataPath": "./preview-data.bin",
            "sourceExtension": normalizedOriginalExtension,
            "viewerProfile": usesMesoscaleViewer ? "mesoscale" : "structure",
            "stagedEntries": stagedEntries,
            "quickLookBuild": "v10-product",
            "quickLookViewer": true,
            "autoFocusStructure": true,
            "debug": showDebugOverlay,
            "theme": preferences.runtimeViewerTheme,
            "themeTokens": preferences.themeTokens,
            "canvasBackground": preferences.runtimeCanvasBackground,
            "molstarStyle": resolvedMolstarStyle,
            "waterRepresentation": "line",
            "uiScale": 0.9,
            "overlayOpacity": preferences.overlayOpacity,
            "transparentBackground": preferences.resolvedTransparentBackground,
            "sdfGrid": true,
            "sdfPosePager": renderer == BuretteRendererMode.molstar && format.molstarFormat == "sdf" && !format.isBinary,
            "trajectoryControls": renderer == BuretteRendererMode.molstar && resolvedTrajectoryFrameCount > 1,
            "trajectoryFrameCount": resolvedTrajectoryFrameCount,
            "showPanelControls": preferences.showPanelControls,
            "defaultLayoutState": preferences.defaultLayoutState,
            "canOpenInVesta": canOpenInVesta(fileExtension: originalFileExtension, previewPlan: previewPlan)
        ]
        if renderer == BuretteRendererMode.xyzrenderExternal {
            payload["xyzrenderViewer"] = true
            payload["molstarAvailable"] = molstarAvailable
            payload["xyzrenderPreset"] = xyzrenderPreset
            payload["xyzrenderPresetOptions"] = BuretteXyzrenderPreset.pickerOptions.map { ["value": $0.0, "label": $0.1] }
            if let xyzrenderControls { payload["xyzrenderControls"] = xyzrenderControls }
        }
        if format.molstarFormat == "xyz" && !format.isBinary {
            payload["xyzrenderPreset"] = xyzrenderPreset
            payload["xyzrenderPresetOptions"] = BuretteXyzrenderPreset.pickerOptions.map { ["value": $0.0, "label": $0.1] }
            if let xyzrenderControls { payload["xyzrenderControls"] = xyzrenderControls }
        }
        if let dockingConfig {
            payload["docking"] = dockingConfig
        }
        if let externalArtifact {
            var artifactPayload: [String: Any] = [
                "path": externalArtifact.relativePath,
                "inlineSvg": externalArtifact.inlineSvg,
                "type": externalArtifact.outputType,
                "renderer": "xyzrender",
                "preset": externalArtifact.preset,
                "configArgument": externalArtifact.configArgument,
                "orientationRef": externalArtifact.usedOrientationRef,
                "cacheKey": externalArtifact.cacheKey,
                "cacheHit": externalArtifact.cacheHit,
                "cacheMiss": !externalArtifact.cacheHit,
                "elapsedMs": externalArtifact.elapsedMs,
                "log": externalArtifact.log
            ]
            if let surfaceMode = externalArtifact.surfaceMode { artifactPayload["surfaceMode"] = surfaceMode }
            payload["externalArtifact"] = artifactPayload
            payload["xyzrenderPreset"] = externalArtifact.preset
        }
        if let externalStatus { payload["externalRendererStatus"] = externalStatus }
        let jsonData = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard let json = String(data: jsonData, encoding: .utf8) else { throw PreviewError.couldNotCreatePreviewConfig }
        return json
    }


    static func gridInlineHTML(title: String, format: String, preferences: PreviewPreferences) -> String {
        let safeTitle = escapeHTML(title)
        let backgroundClass = preferences.resolvedTransparentBackground ? "burette-transparent-background" : "burette-opaque-background"
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta http-equiv="Content-Security-Policy" content="\(gridRuntimeCSP)" />
          <title>Burette Grid - \(safeTitle)</title>
          <link rel="stylesheet" href="../assets/grid.css" />
          <script>
            (function () {
              function post(type, message, payload) {
                var body = Object.assign({ type: type, message: String(message || '') }, payload || {});
                if (window.BuretteConfig && window.BuretteConfig.previewRequestID) body.requestID = String(window.BuretteConfig.previewRequestID);
                try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage(body); } catch (_) {}
              }
              window.__mqlPost = post;
            })();
          </script>
        </head>
        <body class="\(backgroundClass) burette-quicklook-host">
          <div id="app"></div>
          <div id="status">Loading molecule grid...</div>
          <script>
            window.BuretteInlineMode = true;
            window.BuretteGridMode = true;
            window.BuretteDebug = \(showDebugOverlay ? "true" : "false");
          </script>
          <script src="preview-config.js"></script>
          <script src="preview-grid-records.js"></script>
          <script src="../assets/rdkit/rdkit-wasm.js"></script>
          \(format == "dwar" ? #"<script src="../assets/openchemlib/openchemlib.js"></script>"# : "")
          <script src="../assets/rdkit/RDKit_minimal.js"></script>
          <script src="../assets/viewer-react.js"></script>
          <script src="../assets/grid-ui.js"></script>
          <script src="../assets/grid-viewer.js"></script>
        </body>
        </html>
        """
    }


    static func inlineHTML(
        title: String,
        preferences: PreviewPreferences,
        renderer: String,
        usesMesoscaleViewer: Bool = false,
        hasDockingPayloads: Bool = false
    ) -> String {
        if usesMesoscaleViewer {
            return mesoscaleInlineHTML(title: title, preferences: preferences)
        }
        let safeTitle = escapeHTML(title)
        let backgroundClass = preferences.resolvedTransparentBackground ? "burette-transparent-background" : "burette-opaque-background"
        let csp = runtimeCSP(for: renderer)
        let initialStatus: String
        let rendererAssets: String
        let rdkitWasmAsset: String
        let dockingPayloadsAsset = hasDockingPayloads ? #"  <script src="preview-docking-payloads.js"></script>"# : ""
        if renderer == "xyzrender-external" {
            initialStatus = "[web] HTML body created. Waiting for xyzrender artifact…"
            rendererAssets = ""
            rdkitWasmAsset = ""
        } else {
            initialStatus = "[web] HTML body created. Waiting for embedded data and Mol* script…"
            rdkitWasmAsset = """
              <script>window.BuretteRDKitWasmDataURL = '../assets/rdkit/rdkit-wasm.js';</script>
            """
            rendererAssets = """
              <script>
                window.__mqlStatus && window.__mqlStatus('[web] About to load molstar.js from bundled resource…');
              </script>
              <script src="../assets/molstar.js"></script>
              <script>
                window.__mqlStatus && window.__mqlStatus('[web] molstar.js parsed. typeof molstar=' + typeof window.molstar + '; Viewer=' + (window.molstar && typeof window.molstar.Viewer));
              </script>
            """
        }
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta http-equiv="Content-Security-Policy" content="\(csp)" />
          <title>Burette - \(safeTitle)</title>
          <link rel="stylesheet" href="../assets/molstar.css" />
          <link rel="stylesheet" href="../assets/viewer-runtime.css" />
          <script>
            (function () {
              function post(type, message, payload) {
                var body = Object.assign({ type: type, message: String(message || '') }, payload || {});
                if (window.BuretteConfig && window.BuretteConfig.previewRequestID) body.requestID = String(window.BuretteConfig.previewRequestID);
                try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage(body); } catch (_) {}
              }
              function shouldReportStatus(text, kind) {
                if (kind === 'error' || window.BuretteDebug) return true;
                return text.indexOf('[web] About to load molstar.js') === 0 ||
                  text.indexOf('[web] molstar.js parsed') === 0 ||
                  text.indexOf('[web] About to load viewer.js') === 0 ||
                  text.indexOf('[web] Loading Mol* engine') === 0 ||
                  text.indexOf('[web] Mol* engine loaded') === 0 ||
                  text.indexOf('[web] Loading xyzrender artifact') === 0 ||
                  text.indexOf('[web] WebGL viewer created') === 0 ||
                  text.indexOf('[web] Parsing structure') === 0 ||
                  text.indexOf('[web] Rendered ') === 0;
              }
              window.__mqlPost = post;
              window.__mqlStatus = function (message, kind) {
                var text = String(message || '');
                var el = document.getElementById('status');
                if (el) {
                  el.textContent = text;
                  if (kind === 'error') el.classList.add('error'); else el.classList.remove('error');
                  if (kind === 'error' || window.BuretteDebug) el.classList.remove('hidden'); else el.classList.add('hidden');
                }
                if (shouldReportStatus(text, kind)) {
                  post(kind === 'error' ? 'error' : 'status', text);
                }
              };
              window.__mqlAction = function (name) { post('action', name); };
              window.__mqlDebug = function (message) {
                if (window.BuretteDebug) post('debug', String(message || ''));
              };
              ['log', 'warn', 'error'].forEach(function (name) {
                var original = console[name];
                console[name] = function () {
                  try {
                    if (window.BuretteDebug || name === 'error') {
                      post('console.' + name, Array.prototype.map.call(arguments, function (x) { try { return typeof x === 'string' ? x : JSON.stringify(x); } catch (_) { return String(x); } }).join(' '));
                    }
                  } catch (_) {}
                  return original.apply(console, arguments);
                };
              });
              window.addEventListener('error', function (event) {
                var message = (event.error && event.error.stack) || event.message || String(event);
                window.__mqlStatus('[web] JavaScript error\\n\\n' + message, 'error');
              });
              window.addEventListener('unhandledrejection', function (event) {
                var reason = event.reason || {};
                var message = reason.stack || reason.message || String(reason);
                window.__mqlStatus('[web] Unhandled promise rejection\\n\\n' + message, 'error');
              });
              window.__mqlDebug('[web] inline head bootstrap installed');
            })();
          </script>
        </head>
        <body class="\(backgroundClass) burette-quicklook-host">
          <div id="app"></div>
          <script src="../assets/viewer-shell.js"></script>
          <div id="status" class="hidden">\(initialStatus)</div>
          <script>
            window.BuretteInlineMode = true;
            window.BuretteDebug = \(showDebugOverlay ? "true" : "false");
            window.BurettePanelControlsVisible = \(preferences.showPanelControls ? "true" : "false");
            window.BuretteCacheBuster = String(Date.now());
            window.BuretteSdfCollectionURL = '../assets/sdf-collection-scene.js';
            window.BurettePolymerPickURL = '../assets/polymer-pick.js';
            window.BuretteSceneMediaURL = '../assets/scene-media.js';
            window.BuretteAtomDragURL = '../assets/atom-drag.js';
          </script>
          \(rendererAssets)
          <script src="preview-config.js"></script>
          \(dockingPayloadsAsset)
          \(rdkitWasmAsset)
          <script>
            window.__mqlStatus && window.__mqlStatus('[web] About to load viewer.js from bundled resource…');
          </script>
          \(viewerScriptTags)
          <script>
            window.__mqlDebug && window.__mqlDebug('[web] viewer.js script tag parsed. async startup may still be running.');
          </script>
        </body>
        </html>
        """
    }

    static func mesoscaleInlineHTML(title: String, preferences: PreviewPreferences) -> String {
        let safeTitle = escapeHTML(title)
        let backgroundClass = preferences.resolvedTransparentBackground ? "burette-transparent-background" : "burette-opaque-background"
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta http-equiv="Content-Security-Policy" content="\(molstarRuntimeCSP)" />
          <title>Burette Mesoscale - \(safeTitle)</title>
          <link rel="stylesheet" href="../assets/mesoscale.css" />
          <style>html,body,#app{width:100%;height:100%;margin:0;overflow:hidden}#status{position:fixed;left:16px;bottom:16px;z-index:10000;padding:10px 12px;border-radius:8px;background:#17191f;color:#fff;font:13px -apple-system,BlinkMacSystemFont,sans-serif}.hidden{display:none}</style>
          <script>
            function postMesoscaleError(message) {
              var payload = { type: 'error', message: String(message || 'Mesoscale script error') };
              if (window.BuretteConfig && window.BuretteConfig.previewRequestID) payload.requestID = String(window.BuretteConfig.previewRequestID);
              try { window.webkit.messageHandlers.burette.postMessage(payload); } catch (_) {}
            }
            window.addEventListener('error', function (event) {
              postMesoscaleError((event.error && event.error.stack) || event.message || 'Mesoscale script error');
            });
            window.addEventListener('unhandledrejection', function (event) {
              var reason = event.reason || {};
              postMesoscaleError(reason.stack || reason.message || String(reason));
            });
            window.BuretteDataURL = './preview-data.bin';
          </script>
        </head>
        <body class="\(backgroundClass) burette-quicklook-host">
          <div id="app"></div>
          <div id="status" class="hidden">Loading \(safeTitle)…</div>
          <script src="preview-config.js"></script>
          <script src="../assets/mesoscale.js"></script>
        </body>
        </html>
        """
    }

    static func isMesoscalePreview(fileName: String, fileExtension: String, data: Data) -> Bool {
        let normalizedExtension = fileExtension.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if ["molj", "molx", "mesozip"].contains(normalizedExtension) { return true }
        let normalizedName = fileName.lowercased()
        if normalizedExtension == "bcif" {
            return normalizedName.contains("cellpack") || normalizedName.contains("petworld") || normalizedName.contains("mesoscale")
        }
        guard ["cif", "mmcif", "mcif"].contains(normalizedExtension) else { return false }
        let prefix = data.prefix(256 * 1024)
        let header = String(decoding: prefix, as: UTF8.self).uppercased()
        return header.contains("CELLPACK") || header.contains("_PDBX_MODEL.") || header.contains("_PDBX_MODEL ")
    }

    static func runtimeCSP(for renderer: String) -> String {
        if renderer == "xyzrender-external" { return externalArtifactRuntimeCSP }
        return molstarRuntimeCSP
    }

    static func inlineTextArtifactHTML(
        title: String,
        fileExtension: String,
        byteCount: Int,
        content: String,
        requestID: String,
        renderer: String
    ) -> String {
        let safeTitle = escapeHTML(title)
        let safeExtension = escapeHTML(fileExtension)
        let safeContent = escapeHTML(content)
        let rendererJSON = jsonStringLiteral(renderer)
        let extensionJSON = jsonStringLiteral(fileExtension)
        let requestIDJSON = jsonStringLiteral(requestID)
        return """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline';" />
          <title>Burette - \(safeTitle)</title>
          <style>
            :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
            body { margin: 0; background: Canvas; color: CanvasText; }
            main { min-height: 100vh; display: grid; grid-template-rows: auto 1fr; }
            header { padding: 14px 18px 10px; border-bottom: 1px solid rgba(127, 127, 127, 0.24); }
            h1 { margin: 0 0 6px; font-size: 15px; font-weight: 600; letter-spacing: 0; }
            .meta { display: flex; gap: 10px; color: #6b7280; font-size: 12px; }
            @media (prefers-color-scheme: dark) { .meta { color: #9ca3af; } }
            pre { margin: 0; padding: 16px 18px 28px; overflow: auto; white-space: pre; font: 12px/1.45 "SF Mono", Menlo, Consolas, monospace; tab-size: 2; }
          </style>
        </head>
        <body>
          <main>
            <header>
              <h1>\(safeTitle)</h1>
              <div class="meta"><span>.\(safeExtension)</span><span>\(byteCount) bytes</span></div>
            </header>
            <pre>\(safeContent)</pre>
          </main>
          <script>
            window.addEventListener('load', function () {
              try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage({ type: 'ready', message: 'ready', requestID: \(requestIDJSON), mode: 'text', renderer: \(rendererJSON), sourceExtension: \(extensionJSON) }); } catch (_) {}
            });
          </script>
        </body>
        </html>
        """
    }

    static func textArtifactConfigJSON(
        title: String,
        fileExtension: String,
        byteCount: Int,
        requestID: String,
        renderer: String = "text"
    ) throws -> String {
        let payload: [String: Any] = [
            "label": title,
            "format": "text",
            "sourceExtension": fileExtension,
            "renderer": renderer,
            "byteCount": byteCount,
            "previewByteCount": byteCount,
            "quickLookBuild": "burette-text-quicklook",
            "quickLookViewer": true,
            "previewRequestID": requestID,
        ]
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard let json = String(data: data, encoding: .utf8) else { throw PreviewError.couldNotCreatePreviewConfig }
        return json
    }


    // MARK: - Error HTML, Debug Probes & Escaping

    static func staticErrorHTML(title: String, details: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;width:100%;height:100%;background:#111317;color:#f2f2f2}
        body{box-sizing:border-box;padding:24px;font:13px -apple-system,BlinkMacSystemFont,sans-serif}
        h1{font-size:18px;margin:0 0 12px}pre{white-space:pre-wrap;background:#24262a;padding:12px;border-radius:8px}
        </style></head><body><h1>\(escapeHTML(title))</h1><pre>\(escapeHTML(details))</pre></body></html>
        """
    }

    static var documentStartProbeJavaScript: String {
        """
        (function(){
          function post(type, message) {
            try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage({ type: type, message: String(message || '') }); } catch (_) {}
          }
          post('debug', '[probe] document-start. href=' + String(location.href));
          window.addEventListener('DOMContentLoaded', function(){ post('debug', '[probe] DOMContentLoaded. body=' + !!document.body); });
          window.addEventListener('load', function(){ post('debug', '[probe] window-load. bodyText=' + (document.body ? document.body.innerText.slice(0, 300) : 'no body')); });
          window.addEventListener('error', function(e){ post('error', '[probe] error: ' + ((e.error && e.error.stack) || e.message || e)); });
          window.addEventListener('unhandledrejection', function(e){ var r=e.reason||{}; post('error', '[probe] unhandledrejection: ' + (r.stack || r.message || String(r))); });
        })();
        """
    }

    static var documentEndProbeJavaScript: String {
        """
        (function(){
          try { window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.burette.postMessage({ type: 'debug', message: '[probe] document-end. readyState=' + document.readyState + '; title=' + document.title }); } catch (_) {}
        })();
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

    static func jsonStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value], options: [.withoutEscapingSlashes]),
              let json = String(data: data, encoding: .utf8),
              json.hasPrefix("["),
              json.hasSuffix("]") else {
            return "\"\""
        }
        return String(json.dropFirst().dropLast())
    }

    static func escapeScriptEnd(_ value: String) -> String {
        value.replacingOccurrences(of: "</script", with: "<\\/script", options: [.caseInsensitive])
    }

    static func escapeStyleEnd(_ value: String) -> String {
        value.replacingOccurrences(of: "</style", with: "<\\/style", options: [.caseInsensitive])
    }
}
