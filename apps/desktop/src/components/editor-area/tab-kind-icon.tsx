import { findIndexedDocument } from "./document-index";
import type { ShellViewState } from "../types";
import { FileKindIcon, fileKindForPath } from "../sidebar/file-kind-icon";
import { Compare, Compass, FileDocument, Flask, InfoCircle, Plus, SettingsCog } from "../ui/app-icons";
import { AnimatedComposeIcon, AnimatedProjectsIcon, AnimatedTasksIcon } from "../ui/animated-icons";
import type { Location } from "./page-kinds";
import "../workspace-panes/workspace-panes.css";

// Every screen shows what it is by its glyph, the way Codex marks a chat tab
// apart from a browser tab. Files reuse the sidebar's scientific file kinds, so
// a receptor reads the same in the tree, the strip and the side panel.
export function TabKindIcon({ location, state }: { location: Location; state: Pick<ShellViewState, "documents"> }) {
  switch (location.kind) {
    case "file": {
      const document = findIndexedDocument(state.documents, location, "first");
      return <FileKindIcon kind={fileKindForPath(location.path, document?.extension)} />;
    }
    case "text-file":
    case "document":
      return <FileKindIcon kind={fileKindForPath(location.path)} />;
    case "launcher":
      return <Plus size={16} className="anim-icon anim-icon-plus" aria-hidden />;
    case "tool":
      if (location.tool === "files") return <AnimatedProjectsIcon size={16} />;
      if (location.tool === "inspector") return <InfoCircle size={16} aria-hidden />;
      if (location.tool === "text") return <FileDocument size={16} aria-hidden />;
      return <SettingsCog size={16} className="anim-icon anim-icon-spin" aria-hidden />;
    case "settings":
      return <SettingsCog size={16} className="anim-icon anim-icon-spin" aria-hidden />;
    case "ketcher":
      return <AnimatedComposeIcon size={16} />;
    case "fep-setup":
    case "fep-network":
      return <Flask size={16} aria-hidden />;
    case "pose-review":
      return <Compare size={16} aria-hidden />;
    case "jobs":
      return <AnimatedTasksIcon size={16} />;
    case "chemical-space":
      return <Compass size={16} aria-hidden />;
  }
}
