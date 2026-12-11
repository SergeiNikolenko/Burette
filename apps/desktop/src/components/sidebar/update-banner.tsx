import { useEffect, useState } from "react";
import {
  UPDATE_DISMISSED_EVENT,
  dismissUpdate,
  isUpdateDismissed,
  type UpdateState,
} from "../../update";
import type { ShellActions } from "../types";
import { X } from "../ui/app-icons";
import { Button, ButtonStyleContext } from "../ui/button";
import { Spinner } from "../ui/spinner";

export function compactUpdatePhase(phase: string | null | undefined, version: string | null): string {
  const normalized = (phase ?? "").toLowerCase();
  if (normalized.includes("verif")) return "Verifying signature…";
  if (normalized.includes("download")) return version ? "Downloading " + version + "…" : "Downloading update…";
  if (normalized.includes("restart")) return "Restarting…";
  return version ? "Installing " + version + "…" : "Installing update…";
}

export function UpdateBanner({
  update,
  actions,
}: {
  update: UpdateState;
  actions: Pick<ShellActions, "installUpdate" | "openUpdateRelease" | "checkForUpdates">;
}) {
  const release = update.availableRelease;
  const [dismissedTag, setDismissedTag] = useState<string | null>(() => (
    release && isUpdateDismissed(release.tagName) ? release.tagName : null
  ));
  const [sparkleDismissed, setSparkleDismissed] = useState(false);

  useEffect(() => {
    if (!release) {
      setDismissedTag(null);
      return;
    }
    setDismissedTag(isUpdateDismissed(release.tagName) ? release.tagName : null);
  }, [release]);

  useEffect(() => {
    if (!update.sparkleReady) setSparkleDismissed(false);
  }, [update.sparkleReady]);

  useEffect(() => {
    const onDismissChanged = () => {
      if (!release) {
        setDismissedTag(null);
        return;
      }
      setDismissedTag(isUpdateDismissed(release.tagName) ? release.tagName : null);
    };
    window.addEventListener(UPDATE_DISMISSED_EVENT, onDismissChanged);
    return () => window.removeEventListener(UPDATE_DISMISSED_EVENT, onDismissChanged);
  }, [release]);

  const hasRelease = release !== null && dismissedTag !== release.tagName;
  const hasSparkleReady = Boolean(update.sparkleReady) && !sparkleDismissed;

  if (!update.isInstalling && !hasRelease && !hasSparkleReady) return null;

  const versionLabel = release?.tagName ?? null;
  const progress = typeof update.installProgress === "number" && Number.isFinite(update.installProgress)
    ? Math.max(0, Math.min(1, update.installProgress))
    : null;

  if (update.isInstalling) {
    const percent = progress !== null ? Math.round(progress * 100) : null;
    return (
      <div className="sidebar-update-banner" data-sidebar-update-banner data-state="installing" role="status" aria-live="polite">
        <div className="sidebar-update-header">
          <Spinner className="size-3.5 shrink-0 text-(--text-icon-muted)" />
          <span className="sidebar-update-title">{compactUpdatePhase(update.installPhase, versionLabel)}</span>
          {percent !== null ? <span className="sidebar-update-meta tabular-nums">{percent}%</span> : null}
        </div>
        {progress !== null ? (
          <div className="sidebar-update-progress" aria-hidden="true">
            <div className="sidebar-update-progress-fill" style={{ width: Math.max(4, Math.round(progress * 100)) + "%" }} />
          </div>
        ) : null}
      </div>
    );
  }

  const canInstallInPlace = hasSparkleReady || Boolean(release?.installAsset);
  const primaryLabel = hasSparkleReady
    ? "Restart to update"
    : canInstallInPlace
      ? "Update and restart"
      : "View release";

  const handlePrimary = () => {
    if (hasSparkleReady) {
      void actions.checkForUpdates();
      return;
    }
    if (canInstallInPlace) {
      void actions.installUpdate();
      return;
    }
    void actions.openUpdateRelease();
  };

  const handleDismiss = () => {
    if (release) {
      dismissUpdate(release);
      setDismissedTag(release.tagName);
    } else {
      setSparkleDismissed(true);
    }
  };

  return (
    <div className="sidebar-update-banner" data-sidebar-update-banner data-state="available" role="region" aria-label="Update available">
      <div className="sidebar-update-header">
        <span className="sidebar-update-dot" aria-hidden="true" />
        <span className="sidebar-update-title tabular-nums">
          {versionLabel ? "Burette " + versionLabel : "Update ready"}
        </span>
        <button
          type="button"
          className="sidebar-update-dismiss"
          aria-label="Dismiss update"
          onClick={handleDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <ButtonStyleContext value="app">
        <div className="sidebar-update-actions">
          <Button
            type="button"
            variant="default"
            size="xs"
            className="sidebar-update-primary"
            onClick={handlePrimary}
          >
            {primaryLabel}
          </Button>
          {release ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void actions.openUpdateRelease()}
            >
              Notes
            </Button>
          ) : null}
        </div>
      </ButtonStyleContext>
    </div>
  );
}
