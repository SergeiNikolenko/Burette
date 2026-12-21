import type { ComponentType, ReactNode } from "react";
import type { MoleculeTab } from "../../stores/molecule-store";
import { pageKind, type Location } from "./page-kinds";
import type { PageComponentProps } from "./page-kinds/types";

export function TabMemoryRouter({ children }: { tab: MoleculeTab; children: ReactNode }) {
  return children;
}

export function TabPageRoutes(props: PageComponentProps<Location>) {
  const Page = pageKind(props.location).Component as ComponentType<PageComponentProps<Location>>;
  return <Page {...props} />;
}
