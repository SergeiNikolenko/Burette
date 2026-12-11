import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import type { UpdateRelease, UpdateState } from "../apps/desktop/src/update";

const browser = new Window();
for (const key of ["DocumentFragment", "HTMLFormElement", "HTMLSelectElement", "MouseEvent"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: browser[key] });
}
for (const key of ["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "DOMRect", "HTMLInputElement", "Node", "NodeFilter", "CustomEvent", "Event", "KeyboardEvent", "MutationObserver", "ResizeObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? browser : browser[key] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { createRoot } = await import("react-dom/client");
const { UpdateBanner } = await import("../apps/desktop/src/components/sidebar/update-banner");
const { clearDismissedUpdate } = await import("../apps/desktop/src/update");

const signedRelease: UpdateRelease = {
  tagName: "2026.11.40",
  displayName: "Burette 2026.11.40",
  htmlUrl: "https://github.com/SergeiNikolenko/Burette/releases/tag/2026.11.40",
  prerelease: false,
  replacesCurrentBuild: false,
  installAsset: {
    name: "Burette_2026.11.40_amd64.deb",
    browserDownloadUrl: "https://example.invalid/Burette_2026.11.40_amd64.deb",
    size: 56_623_104,
    sha256AssetName: "Burette_2026.11.40_amd64.deb.sha256",
    sha256BrowserDownloadUrl: "https://example.invalid/Burette_2026.11.40_amd64.deb.sha256",
    sha256Size: 96,
    ed25519AssetName: "Burette_2026.11.40_amd64.deb.ed25519",
    ed25519BrowserDownloadUrl: "https://example.invalid/Burette_2026.11.40_amd64.deb.ed25519",
    ed25519Size: 88,
  },
};

function baseUpdateState(overrides: Partial<UpdateState> = {}): UpdateState {
  return {
    preferences: { checkAutomatically: true, channel: "stable" },
    isChecking: false,
    isInstalling: false,
    installProgress: null,
    installPhase: null,
    statusText: "Update available",
    availableRelease: signedRelease,
    ...overrides,
  };
}

test("UpdateBanner triggers install, persists version dismissal, and reappears for newer releases", async () => {
  clearDismissedUpdate();
  const container = document.createElement("div");
  container.className = "app-shell";
  document.body.append(container);
  const root = createRoot(container);
  const calls: string[] = [];
  const actions = {
    installUpdate: () => { calls.push("install"); },
    openUpdateRelease: () => { calls.push("notes"); },
    checkForUpdates: () => { calls.push("check"); },
  };

  await act(async () => {
    root.render(<UpdateBanner update={baseUpdateState()} actions={actions} />);
  });
  const banner = container.querySelector("[data-sidebar-update-banner]");
  expect(banner?.getAttribute("data-state")).toBe("available");
  expect(banner?.textContent).toContain("Burette 2026.11.40");
  expect(banner?.textContent).toContain("Update and restart");

  await act(async () => {
    (container.querySelector(".sidebar-update-primary") as HTMLButtonElement).click();
  });
  expect(calls).toEqual(["install"]);

  await act(async () => {
    (container.querySelector('[aria-label="Dismiss update"]') as HTMLButtonElement).click();
  });
  expect(container.querySelector("[data-sidebar-update-banner]")).toBeNull();

  await act(async () => {
    root.render(<UpdateBanner update={baseUpdateState({ availableRelease: { ...signedRelease, tagName: "2026.11.41" } })} actions={actions} />);
  });
  expect(container.querySelector("[data-sidebar-update-banner]")?.textContent).toContain("Burette 2026.11.41");

  await act(async () => root.unmount());
  container.remove();
  clearDismissedUpdate();
});

test("UpdateBanner renders truthful progress during signature verification and omits unknown percentages", async () => {
  clearDismissedUpdate();
  const container = document.createElement("div");
  container.className = "app-shell";
  document.body.append(container);
  const root = createRoot(container);
  const actions = { installUpdate: () => {}, openUpdateRelease: () => {}, checkForUpdates: () => {} };

  await act(async () => {
    root.render(<UpdateBanner update={baseUpdateState({ isInstalling: true, installPhase: "Verifying publisher Ed25519 signature", installProgress: 0.74 })} actions={actions} />);
  });
  expect(container.textContent).toContain("Verifying signature…");
  expect(container.textContent).toContain("74%");
  expect(container.querySelector(".sidebar-update-progress-fill")).not.toBeNull();

  await act(async () => {
    root.render(<UpdateBanner update={baseUpdateState({ isInstalling: true, installPhase: "Restarting Burette", installProgress: null })} actions={actions} />);
  });
  expect(container.textContent).toContain("Restarting…");
  expect(container.textContent).not.toContain("%");
  expect(container.querySelector(".sidebar-update-progress-fill")).toBeNull();

  await act(async () => root.unmount());
  container.remove();
});
