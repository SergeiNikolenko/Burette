import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../lib/tauri";
import type { UpdatePreferences, UpdateState } from "../update";

import type { LinuxPackageFormat } from "../update";

type Availability =
  | { engine: "legacy"; linuxPackage?: LinuxPackageFormat }
  | { engine: "sparkle" }
  | { engine: "unavailable"; reason: string };

export function useNativeUpdates(
  enabled: boolean,
  preferences: UpdatePreferences,
  setUpdate: Dispatch<SetStateAction<UpdateState>>,
) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    if (!isTauriRuntime()) {
      setAvailability({ engine: "legacy" });
      return;
    }
    void invoke<Availability>("native_update", {
      operation: { type: "configure", ...preferences },
    }).then((result) => {
      if (disposed) return;
      setAvailability(result);
      if (result.engine !== "legacy") {
        setUpdate((previous) => ({
          ...previous,
          nativeUpdates: result.engine === "sparkle",
          sparkleReady: false,
          linuxPackage: null,
          availableRelease: null,
          statusText: result.engine === "unavailable" ? result.reason : "Updates are managed by Sparkle.",
        }));
      } else {
        setUpdate((previous) => ({
          ...previous,
          linuxPackage: result.linuxPackage ?? null,
        }));
      }
    }).catch((error: unknown) => {
      if (disposed) return;
      const reason = "Update initialization failed: " + String(error);
      setAvailability({ engine: "unavailable", reason });
      setUpdate((previous) => ({ ...previous, statusText: reason }));
    });
    return () => { disposed = true; };
  }, [enabled, preferences.checkAutomatically, preferences.channel, setUpdate]);

  useEffect(() => {
    if (!enabled || availability?.engine !== "sparkle") return;
    const handlers: Array<[string, Partial<UpdateState> & { statusText: string }]> = [
      ["will-download-update", { isInstalling: true, installPhase: "Downloading update…", installProgress: null, sparkleReady: false, statusText: "Downloading update in the background…" }],
      ["did-extract-update", { isInstalling: false, installPhase: null, installProgress: null, sparkleReady: true, statusText: "Update ready to install." }],
      ["will-install-update-on-quit", { isInstalling: false, installPhase: null, installProgress: null, sparkleReady: true, statusText: "Update ready to install." }],
      ["user-did-cancel-download", { isInstalling: false, installPhase: null, installProgress: null, statusText: "Update download cancelled." }],
      ["did-finish-update-cycle", { isInstalling: false, installPhase: null, installProgress: null, statusText: "Up to date." }],
    ];
    const subscriptions = handlers.map(([event, patch]) => listen("sparkle://" + event, () => {
      setUpdate((previous) => ({ ...previous, ...patch }));
    }));
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [availability?.engine, enabled, setUpdate]);

  const check = useCallback(async () => {
    if (!availability) throw new Error("Update checks are not ready yet.");
    if (availability.engine === "unavailable") throw new Error(availability.reason);
    await invoke("native_update", { operation: { type: "check" } });
  }, [availability]);

  const linuxPackage = availability?.engine === "legacy" ? (availability.linuxPackage ?? null) : null;
  return useMemo(
    () => ({ engine: availability?.engine ?? "pending", linuxPackage, check }),
    [availability?.engine, check, linuxPackage],
  );
}
