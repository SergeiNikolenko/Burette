import { SidebarFolderOpen, SidebarGlobe } from "../ui/app-icons";
import { AnimatedProjectsIcon } from "../ui/animated-icons";

// Globe badges are available for sources that supply a network identity.
// Local filesystem folders deliberately carry no network badge.
export function SidebarFolderIcon({ expanded, badge }: {
  expanded: boolean;
  badge?: "cyan" | "blue" | "purple";
}) {
  return (
    <span className="project-folder-icon" aria-hidden="true">
      {expanded ? (
        <SidebarFolderOpen size={16} strokeWidth={1.7} className="anim-icon anim-icon-folder-open" />
      ) : (
        <AnimatedProjectsIcon size={16} />
      )}
      {badge && <SidebarGlobe className={`project-folder-badge project-folder-badge-${badge}`} size={8} strokeWidth={2} />}
    </span>
  );
}
