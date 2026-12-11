import { SidebarTooltip } from "./sidebar-tooltip";
import { appInstanceLabel } from "../../lib/instance";
import { defaultShortcutLabel } from "../../lib/keyboard-shortcuts";
import { NativeDropdownMenu } from "../native-dropdown-menu";
import { ChevronUpDown } from "../ui/app-icons";
import { AnimatedSettingsIcon } from "../ui/animated-icons";
import type { ShellActions } from "../types";
import type { UpdateState } from "../../update";
import { UpdateBanner } from "./update-banner";
import { WhatsNew } from "./whats-new";

export function WorkspaceSwitcher({ actions, update }: { actions: ShellActions; update?: UpdateState }) {
  return (
    <div className="sidebar-footer">
      {update ? <UpdateBanner update={update} actions={actions} /> : null}
      <NativeDropdownMenu
        side="top"
        align="start"
        items={[
        {
          kind: "item",
          id: "add-project-folder",
          text: "Add project folder…",
          icon: "FolderPlus",
          action: () => {
            void actions.chooseWorkspace();
          },
        },
        {
          kind: "item",
          id: "open-active-project-folder",
          text: "Open active project folder",
          icon: "FolderOpen",
          action: () => {
            void actions.openWorkspaceFolder();
          },
        },
        ]}
        trigger={(
          <SidebarTooltip label="Workspace menu">
            <button
              type="button"
              className="sidebar-product"
              aria-label={"Open workspace menu for " + appInstanceLabel}
            >
              <span className="sidebar-product-icon" aria-hidden="true">
                <ChevronUpDown size={16} />
              </span>
              <span className="sidebar-product-label">{appInstanceLabel}</span>
            </button>
          </SidebarTooltip>
        )}
      />
      <WhatsNew />
      <SidebarTooltip label={`Settings (${defaultShortcutLabel("settings.open")})`}>
        <button
          type="button"
          className="sidebar-settings-button"
          onClick={actions.openSettings}
          aria-label="Open settings"
        >
          <span className="sidebar-settings-icon" aria-hidden="true">
            <AnimatedSettingsIcon size={18} />
          </span>
          <span className="sidebar-settings-label">Settings</span>
        </button>
      </SidebarTooltip>
    </div>
  );
}
