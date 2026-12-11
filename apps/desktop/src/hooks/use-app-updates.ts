import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { BuildInfo } from "../components/types";
import { toast } from "../components/ui/toast";
import { isTauriRuntime } from "../lib/tauri";
import { isMacPlatform } from "../lib/platform";
import {
  checkForUpdates as requestUpdateCheck,
  clearDismissedUpdate,
  dismissUpdate,
  loadUpdatePreferences,
  markAutomaticCheck,
  releasePageUrl,
  saveUpdatePreferences,
  shouldCheckAutomatically,
  shouldPromptForUpdate,
  type UpdatePreferences,
  type UpdateRelease,
  type UpdateState,
} from "../update";
import { useAppBootstrap } from "./use-app-bootstrap";
import { useNativeUpdates } from "./use-native-updates";

type UseAppUpdatesArgs = {
  enabled?: boolean;
  pushErrorStatus: (error: unknown, prefix?: string, details?: string[]) => void;
  pushStatus: (message: string, kind?: "info" | "success" | "error", details?: string[]) => void;
};

type UpdateProgressPayload = {
  message: string;
  detail?: string;
  progress?: number | null;
  done?: boolean;
};

export function useAppUpdates({ enabled = true, pushErrorStatus, pushStatus }: UseAppUpdatesArgs) {
  const [update, setUpdate] = useState<UpdateState>(() => ({
    preferences: loadUpdatePreferences(),
    isChecking: false,
    isInstalling: false,
    installProgress: null,
    installPhase: null,
    statusText: "No update check has run yet.",
    availableRelease: null,
  }));
  const { buildInfo, buildInfoLoaded } = useAppBootstrap(setUpdate);
  const native = useNativeUpdates(enabled && buildInfoLoaded && !buildInfo.isDevBuild, update.preferences, setUpdate);
  const updatesDisabledText = buildInfo.isBrowserDev ? "Updates are disabled in browser sessions." : "Updates are disabled for dev builds.";

  const setUpdatePreferences = useCallback((preferences: UpdatePreferences) => {
    saveUpdatePreferences(preferences);
    setUpdate((previous) => ({
      ...previous,
      preferences,
      availableRelease: preferences.channel === previous.preferences.channel ? previous.availableRelease : null,
      statusText: preferences.channel === previous.preferences.channel ? previous.statusText : "Update channel changed. Check for updates again.",
    }));
  }, []);

  const installUpdate = useCallback(async (releaseOverride?: UpdateRelease | null) => {
    if (!enabled) return;
    if (buildInfo.isBrowserDev) {
      pushStatus("Updates are disabled in browser sessions.");
      return;
    }
    if (native.engine !== "legacy") {
      try { await native.check(); } catch (error) { pushErrorStatus(error, "Update check failed"); }
      return;
    }
    const release = releaseOverride ?? update.availableRelease;
    if (!release) return;
    if (!release.installAsset) {
      const url = releasePageUrl(release);
      if (isTauriRuntime()) {
        await invoke("open_external_url", { url });
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      pushStatus("Opened release page");
      return;
    }

    if (!isTauriRuntime()) {
      window.open(release.htmlUrl, "_blank", "noopener,noreferrer");
      return;
    }

    setUpdate((previous) => ({
      ...previous,
      isInstalling: true,
      installProgress: null,
      installPhase: "Downloading update…",
      statusText: "Installing " + release.displayName + "... Burette will restart when the update is ready.",
    }));
    pushStatus("Installing update...");
    try {
      clearDismissedUpdate();
      const restarting = await invoke<boolean>("install_update", {
        request: {
          tagName: release.tagName,
          assetName: release.installAsset.name,
          browserDownloadUrl: release.installAsset.browserDownloadUrl,
          size: release.installAsset.size,
          sha256AssetName: release.installAsset.sha256AssetName,
          sha256BrowserDownloadUrl: release.installAsset.sha256BrowserDownloadUrl,
          sha256Size: release.installAsset.sha256Size,
          ed25519AssetName: release.installAsset.ed25519AssetName,
          ed25519BrowserDownloadUrl: release.installAsset.ed25519BrowserDownloadUrl,
          ed25519Size: release.installAsset.ed25519Size,
          manifestAssetName: release.installAsset.manifestAssetName,
          manifestBrowserDownloadUrl: release.installAsset.manifestBrowserDownloadUrl,
          manifestSize: release.installAsset.manifestSize,
          manifestSignatureAssetName: release.installAsset.manifestSignatureAssetName,
          manifestSignatureBrowserDownloadUrl: release.installAsset.manifestSignatureBrowserDownloadUrl,
          manifestSignatureSize: release.installAsset.manifestSignatureSize,
          allowSameVersion: release.replacesCurrentBuild,
        },
      });
      if (!restarting) {
        setUpdate((previous) => ({
          ...previous,
          isInstalling: false,
          installProgress: null,
          installPhase: null,
          statusText: "Update restart cancelled. Your downloaded update remains staged.",
        }));
        pushStatus("Update restart cancelled");
      }
    } catch (error) {
      setUpdate((previous) => ({
        ...previous,
        isInstalling: false,
        installProgress: null,
        installPhase: null,
        statusText: "Update install failed: " + (error instanceof Error ? error.message : String(error)),
      }));
      pushErrorStatus(error, "Update install failed");
    }
  }, [buildInfo.isBrowserDev, enabled, native, pushErrorStatus, pushStatus, update.availableRelease]);

  const openUpdateReleaseFor = useCallback(async (release: UpdateRelease | null) => {
    const url = releasePageUrl(release);
    if (isTauriRuntime()) {
      await invoke("open_external_url", { url });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
    pushStatus("Opened release page");
  }, [pushStatus]);

  const promptForUpdate = useCallback(async (release: UpdateRelease, automatic: boolean) => {
    if (!enabled) return;
    if (buildInfo.isBrowserDev) return;
    if (!shouldPromptForUpdate(release, automatic)) return;
    const canInstall = release.installAsset !== null;
    let noticeId: string | number | null = null;
    noticeId = toast.add({
      type: "info",
      title: "Update to " + release.tagName,
      actionPlacement: "inline",
      timeout: automatic ? 12000 : 16000,
      actionProps: {
        children: canInstall ? "Update" : "Release notes",
        onClick: () => {
          if (noticeId !== null) toast.close(noticeId);
          if (canInstall) {
            void installUpdate(release);
          } else {
            dismissUpdate(release);
            void openUpdateReleaseFor(release);
          }
        },
      },
    });
  }, [buildInfo.isBrowserDev, enabled, installUpdate, openUpdateReleaseFor]);

  const checkForUpdates = useCallback(async (automatic = false, channelOverride?: UpdatePreferences["channel"]) => {
    if (!enabled) return;
    if (!buildInfoLoaded) {
      if (!automatic) pushStatus("Update checks are not ready yet.");
      return;
    }
    if (buildInfo.isDevBuild) {
      setUpdate((previous) => ({
        ...previous,
        isChecking: false,
        availableRelease: null,
        statusText: updatesDisabledText,
      }));
      if (!automatic) pushStatus(updatesDisabledText);
      return;
    }
    const channel = channelOverride ?? update.preferences.channel;
    if (native.engine !== "legacy") {
      if (!automatic) {
        try { await native.check(); } catch (error) { pushErrorStatus(error, "Update check failed"); }
      }
      return;
    }
    setUpdate((previous) => ({
      ...previous,
      isChecking: true,
      statusText: automatic ? previous.statusText : "Checking GitHub releases...",
    }));
    try {
      const release = await requestUpdateCheck(channel, native.linuxPackage);
      setUpdate((previous) => ({
        ...previous,
        isChecking: false,
        availableRelease: release,
        statusText: release
          ? "Update available: " + release.displayName + " (" + release.tagName + ")." + (release.installAsset ? "" : isMacPlatform() ? " No downloadable app archive is attached to this release." : " Open the release page to download it.")
          : "Burette is up to date on " + channel + ".",
      }));
      if (automatic) markAutomaticCheck(true);
      if (release) {
        await promptForUpdate(release, automatic);
      } else {
        clearDismissedUpdate();
      }
    } catch (error) {
      setUpdate((previous) => ({
        ...previous,
        isChecking: false,
        statusText: "Update check failed: " + (error instanceof Error ? error.message : String(error)),
      }));
      if (automatic) markAutomaticCheck(false);
      if (!automatic) pushErrorStatus(error, "Update check failed");
    }
  }, [buildInfo.isDevBuild, buildInfoLoaded, enabled, native, promptForUpdate, pushErrorStatus, pushStatus, update.preferences.channel, updatesDisabledText]);

  const openUpdateRelease = useCallback(async () => {
    if (!enabled) return;
    if (buildInfo.isBrowserDev) {
      pushStatus("Updates are disabled in browser sessions.");
      return;
    }
    try {
      await openUpdateReleaseFor(update.availableRelease);
    } catch (error) {
      pushErrorStatus(error, "Open release page failed");
    }
  }, [buildInfo.isBrowserDev, enabled, openUpdateReleaseFor, pushErrorStatus, pushStatus, update.availableRelease]);

  useEffect(() => {
    if (!enabled || !isTauriRuntime() || native.engine !== "legacy") return undefined;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listen<UpdateProgressPayload>("burette://update-progress", ({ payload }) => {
      if (cancelled || !payload || payload.done) return;
      const detail = payload.detail?.trim();
      const text = detail ? payload.message + " (" + detail + ")" : payload.message;
      const progress = typeof payload.progress === "number" && Number.isFinite(payload.progress)
        ? Math.max(0, Math.min(1, payload.progress))
        : null;
      setUpdate((previous) => (
        previous.isInstalling
          ? { ...previous, installPhase: payload.message, installProgress: progress, statusText: text }
          : previous
      ));
    }).then((dispose) => {
      if (cancelled) {
        dispose();
      } else {
        unlisten = dispose;
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [enabled, native.engine]);

  useEffect(() => {
    if (!enabled || !buildInfoLoaded || buildInfo.isDevBuild || native.engine !== "legacy") return undefined;
    const loadedPreferences = loadUpdatePreferences();
    if (!shouldCheckAutomatically(loadedPreferences)) return undefined;
    const timeout = window.setTimeout(() => {
      void checkForUpdates(true, loadedPreferences.channel);
    }, 1200);
    return () => window.clearTimeout(timeout);
  }, [buildInfo.isDevBuild, buildInfoLoaded, checkForUpdates, enabled, native.engine]);

  return {
    buildInfo: buildInfo as BuildInfo,
    checkForUpdates,
    installUpdate,
    openUpdateRelease,
    setUpdatePreferences,
    update,
  };
}
