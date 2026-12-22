import { version as PACKAGE_VERSION } from "../../../package.json";
import { compareVersions } from "./lib/semver";
import { desktopPlatform, type DesktopPlatform } from "./lib/platform";

export type UpdateChannel = "stable" | "beta";
export type LinuxPackageFormat = "appimage" | "deb" | "rpm";

export type UpdatePreferences = {
  checkAutomatically: boolean;
  channel: UpdateChannel;
};

export type UpdateAsset = {
  name: string;
  browserDownloadUrl: string;
  size: number;
  sha256AssetName?: string;
  sha256BrowserDownloadUrl?: string;
  sha256Size?: number;
  ed25519AssetName?: string;
  ed25519BrowserDownloadUrl?: string;
  ed25519Size?: number;
  manifestAssetName?: string;
  manifestBrowserDownloadUrl?: string;
  manifestSize?: number;
  manifestSignatureAssetName?: string;
  manifestSignatureBrowserDownloadUrl?: string;
  manifestSignatureSize?: number;
};

export type UpdateRelease = {
  tagName: string;
  displayName: string;
  htmlUrl: string;
  prerelease: boolean;
  installAsset: UpdateAsset | null;
  replacesCurrentBuild: boolean;
};

export type UpdateState = {
  nativeUpdates?: boolean;
  sparkleReady?: boolean;
  linuxPackage?: LinuxPackageFormat | null;
  preferences: UpdatePreferences;
  isChecking: boolean;
  isInstalling: boolean;
  installProgress?: number | null;
  installPhase?: string | null;
  statusText: string;
  availableRelease: UpdateRelease | null;
};

type GitHubAsset = {
  name?: string;
  browser_download_url?: string;
  size?: number;
};

type GitHubRelease = {
  tag_name?: string;
  name?: string | null;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
};

const RELEASES_URL = "https://api.github.com/repos/SergeiNikolenko/Burette/releases";
const RELEASES_PAGE_URL = "https://github.com/SergeiNikolenko/Burette/releases";
const AUTOMATIC_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const AUTOMATIC_FAILURE_RETRY_MS = 60 * 60 * 1000;
const STORAGE_PREFIX = "buret.update.";
export const UPDATE_DISMISSED_EVENT = "burette:update-dismissed";

export const CURRENT_VERSION = PACKAGE_VERSION;
const CURRENT_BUILD_CHANNEL = import.meta.env.VITE_BURETTE_BUILD_CHANNEL ?? (import.meta.env.DEV ? "dev" : "release");
const IS_RELEASE_BUILD = CURRENT_BUILD_CHANNEL === "release";

export const defaultUpdatePreferences: UpdatePreferences = {
  checkAutomatically: true,
  channel: "stable",
};

export function loadUpdatePreferences(): UpdatePreferences {
  return {
    checkAutomatically: storedBoolean("checkAutomatically", defaultUpdatePreferences.checkAutomatically),
    channel: storedChannel("channel", defaultUpdatePreferences.channel),
  };
}

export function saveUpdatePreferences(preferences: UpdatePreferences) {
  try {
    localStorage.setItem(STORAGE_PREFIX + "checkAutomatically", String(preferences.checkAutomatically));
    localStorage.setItem(STORAGE_PREFIX + "channel", preferences.channel);
  } catch (_) {}
}

export function shouldCheckAutomatically(preferences: UpdatePreferences) {
  if (!preferences.checkAutomatically) return false;
  const lastSuccess = storedNumber("lastAutomaticSuccessAt", 0);
  const lastFailure = storedNumber("lastAutomaticFailureAt", 0);
  const now = Date.now();
  return now - lastSuccess >= AUTOMATIC_CHECK_INTERVAL_MS && now - lastFailure >= AUTOMATIC_FAILURE_RETRY_MS;
}

export function markAutomaticCheck(success: boolean) {
  try {
    localStorage.setItem(STORAGE_PREFIX + (success ? "lastAutomaticSuccessAt" : "lastAutomaticFailureAt"), String(Date.now()));
    if (success) localStorage.removeItem(STORAGE_PREFIX + "lastAutomaticFailureAt");
  } catch (_) {}
}

export function shouldPromptForUpdate(release: UpdateRelease, automatic: boolean) {
  if (!automatic) return true;
  return !isUpdateDismissed(release.tagName);
}

export function isUpdateDismissed(tagName: string) {
  try {
    return localStorage.getItem(STORAGE_PREFIX + "dismissedVersion") === tagName;
  } catch (_) {
    return false;
  }
}

export function dismissUpdate(release: UpdateRelease) {
  try {
    localStorage.setItem(STORAGE_PREFIX + "dismissedVersion", release.tagName);
  } catch (_) {}
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(UPDATE_DISMISSED_EVENT, { detail: release.tagName }));
  }
}

export function clearDismissedUpdate() {
  try {
    localStorage.removeItem(STORAGE_PREFIX + "dismissedVersion");
  } catch (_) {}
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(UPDATE_DISMISSED_EVENT, { detail: null }));
  }
}

export async function checkForUpdates(
  channel: UpdateChannel,
  linuxPackage: LinuxPackageFormat | null = null,
): Promise<UpdateRelease | null> {
  const response = await fetch(RELEASES_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    cache: "no-store",
  });
  if (!response.ok) {
    let message = "";
    try {
      const body = await response.json() as { message?: string };
      message = body.message ? ": " + body.message : "";
    } catch (_) {}
    throw new Error("GitHub returned HTTP " + response.status + message);
  }
  const releases = await response.json() as GitHubRelease[];
  return newestUpdate(releases, channel, linuxPackage);
}

export function releasePageUrl(release: UpdateRelease | null) {
  return release?.htmlUrl || RELEASES_PAGE_URL;
}

function newestUpdate(
  releases: GitHubRelease[],
  channel: UpdateChannel,
  linuxPackage: LinuxPackageFormat | null,
): UpdateRelease | null {
  const candidates = releases
    .filter((release) => !release.draft)
    .filter((release) => channel === "beta" || !release.prerelease)
    .map((release) => normalizeRelease(release, linuxPackage))
    .filter((release): release is UpdateRelease => release !== null)
    .filter((release) => {
      const comparison = compareVersions(release.tagName, CURRENT_VERSION);
      return comparison > 0 || (!IS_RELEASE_BUILD && comparison === 0);
    })
    .sort((a, b) => compareVersions(b.tagName, a.tagName));
  return candidates[0] ?? null;
}

function normalizeRelease(
  release: GitHubRelease,
  linuxPackage: LinuxPackageFormat | null,
): UpdateRelease | null {
  if (!release.tag_name || !release.html_url) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const installAsset = installAssetFor(assets, desktopPlatform(), linuxPackage);
  const displayName = (release.name || "").trim() || release.tag_name;
  return {
    tagName: release.tag_name,
    displayName,
    htmlUrl: release.html_url,
    prerelease: release.prerelease === true,
    installAsset,
    replacesCurrentBuild: !IS_RELEASE_BUILD && compareVersions(release.tag_name, CURRENT_VERSION) === 0,
  };
}

export function installAssetFor(
  assets: GitHubAsset[],
  platform: DesktopPlatform = desktopPlatform(),
  linuxPackage: LinuxPackageFormat | null = null,
): UpdateAsset | null {
  if (platform === "macos") {
    const installExtensions = [".zip"];
    const candidates = assets
      .filter((asset) => asset.name && asset.browser_download_url && Number(asset.size || 0) > 0)
      .filter((asset) => installExtensions.some((extension) => asset.name!.toLowerCase().endsWith(extension)))
      .map((asset) => ({
        asset,
        digest: sha256AssetFor(assets, asset.name!),
        manifest: manifestAssetFor(assets, asset.name!),
        signature: manifestSignatureAssetFor(assets, asset.name!),
      }))
      .filter((entry): entry is { asset: GitHubAsset; digest: GitHubAsset; manifest: GitHubAsset | null; signature: GitHubAsset | null } =>
        entry.digest !== null);
    const selected = candidates.find((entry) => /burette/i.test(entry.asset.name!)) ?? candidates[0];
    if (!selected) return null;
    const signedManifest = selected.manifest && selected.signature
      ? {
          manifestAssetName: selected.manifest.name!,
          manifestBrowserDownloadUrl: selected.manifest.browser_download_url!,
          manifestSize: Number(selected.manifest.size || 0),
          manifestSignatureAssetName: selected.signature.name!,
          manifestSignatureBrowserDownloadUrl: selected.signature.browser_download_url!,
          manifestSignatureSize: Number(selected.signature.size || 0),
        }
      : {};
    return {
      name: selected.asset.name!,
      browserDownloadUrl: selected.asset.browser_download_url!,
      size: Number(selected.asset.size || 0),
      sha256AssetName: selected.digest.name!,
      sha256BrowserDownloadUrl: selected.digest.browser_download_url!,
      sha256Size: Number(selected.digest.size || 0),
      ...signedManifest,
    };
  }

  if (platform === "windows") {
    // Windows in-place updates require both the SHA-256 digest and the pinned
    // Ed25519 publisher signature; older releases fall back to the release page.
    const candidates = assets
      .filter((asset) => asset.name && asset.browser_download_url && Number(asset.size || 0) > 0)
      .filter((asset) => asset.name!.toLowerCase().endsWith("-setup.exe"))
      .map((asset) => ({
        asset,
        digest: sha256AssetFor(assets, asset.name!),
        ed25519: ed25519AssetFor(assets, asset.name!),
      }))
      .filter((entry): entry is { asset: GitHubAsset; digest: GitHubAsset; ed25519: GitHubAsset } =>
        entry.digest !== null && entry.ed25519 !== null);
    const selected =
      candidates.find((entry) => /burette.*x64-setup.exe$/i.test(entry.asset.name!)) ??
      candidates.find((entry) => /burette/i.test(entry.asset.name!)) ??
      candidates[0];
    if (!selected) return null;
    return {
      name: selected.asset.name!,
      browserDownloadUrl: selected.asset.browser_download_url!,
      size: Number(selected.asset.size || 0),
      sha256AssetName: selected.digest.name!,
      sha256BrowserDownloadUrl: selected.digest.browser_download_url!,
      sha256Size: Number(selected.digest.size || 0),
      ed25519AssetName: selected.ed25519.name!,
      ed25519BrowserDownloadUrl: selected.ed25519.browser_download_url!,
      ed25519Size: Number(selected.ed25519.size || 0),
    };
  }

  if (platform === "linux" && linuxPackage) {
    // Linux in-place updates match the active package kind (AppImage, deb, or rpm)
    // and require both SHA-256 and pinned Ed25519 publisher signature sidecars.
    const extension = linuxPackage === "appimage" ? ".appimage" : "." + linuxPackage;
    const candidates = assets
      .filter((asset) => asset.name && asset.browser_download_url && Number(asset.size || 0) > 0)
      .filter((asset) => asset.name!.toLowerCase().endsWith(extension))
      .map((asset) => ({
        asset,
        digest: sha256AssetFor(assets, asset.name!),
        ed25519: ed25519AssetFor(assets, asset.name!),
      }))
      .filter((entry): entry is { asset: GitHubAsset; digest: GitHubAsset; ed25519: GitHubAsset } =>
        entry.digest !== null && entry.ed25519 !== null);
    const preferredPattern =
      linuxPackage === "rpm"
        ? /burette.*x86_64\.rpm$/i
        : new RegExp("burette.*amd64\\" + extension + "$", "i");
    const selected =
      candidates.find((entry) => preferredPattern.test(entry.asset.name!)) ??
      candidates.find((entry) => /burette/i.test(entry.asset.name!)) ??
      candidates[0];
    if (!selected) return null;
    return {
      name: selected.asset.name!,
      browserDownloadUrl: selected.asset.browser_download_url!,
      size: Number(selected.asset.size || 0),
      sha256AssetName: selected.digest.name!,
      sha256BrowserDownloadUrl: selected.digest.browser_download_url!,
      sha256Size: Number(selected.digest.size || 0),
      ed25519AssetName: selected.ed25519.name!,
      ed25519BrowserDownloadUrl: selected.ed25519.browser_download_url!,
      ed25519Size: Number(selected.ed25519.size || 0),
    };
  }

  return null;
}

function sha256AssetFor(assets: GitHubAsset[], archiveName: string): GitHubAsset | null {
  const expectedName = archiveName + ".sha256";
  return assets.find((asset) =>
    asset.name === expectedName &&
    asset.browser_download_url &&
    Number(asset.size || 0) > 0 &&
    Number(asset.size || 0) <= 4096
  ) ?? null;
}

function ed25519AssetFor(assets: GitHubAsset[], assetName: string): GitHubAsset | null {
  const expectedName = assetName + ".ed25519";
  return assets.find((asset) =>
    asset.name === expectedName &&
    asset.browser_download_url &&
    Number(asset.size || 0) > 0 &&
    Number(asset.size || 0) <= 512
  ) ?? null;
}

function manifestAssetFor(assets: GitHubAsset[], archiveName: string): GitHubAsset | null {
  const expectedName = archiveName + ".manifest.json";
  return assets.find((asset) =>
    asset.name === expectedName &&
    asset.browser_download_url &&
    Number(asset.size || 0) > 0 &&
    Number(asset.size || 0) <= 16384
  ) ?? null;
}

function manifestSignatureAssetFor(assets: GitHubAsset[], archiveName: string): GitHubAsset | null {
  const expectedName = archiveName + ".manifest.json.sig";
  return assets.find((asset) =>
    asset.name === expectedName &&
    asset.browser_download_url &&
    Number(asset.size || 0) > 0 &&
    Number(asset.size || 0) <= 512
  ) ?? null;
}

function storedBoolean(key: string, fallback: boolean) {
  try {
    const value = localStorage.getItem(STORAGE_PREFIX + key);
    if (value === "true") return true;
    if (value === "false") return false;
  } catch (_) {}
  return fallback;
}

function storedChannel(key: string, fallback: UpdateChannel): UpdateChannel {
  try {
    const value = localStorage.getItem(STORAGE_PREFIX + key);
    if (value === "stable" || value === "beta") return value;
  } catch (_) {}
  return fallback;
}

function storedNumber(key: string, fallback: number) {
  try {
    const value = Number(localStorage.getItem(STORAGE_PREFIX + key));
    return Number.isFinite(value) ? value : fallback;
  } catch (_) {
    return fallback;
  }
}
