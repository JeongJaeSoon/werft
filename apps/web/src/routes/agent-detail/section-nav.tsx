import { type SideNavSectionGroup, SideNavSections } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { SECTIONS } from "../workspace-settings.tsx";

/**
 * An integration tab's page (GitHub, Slack) with the list of its sections
 * beside it: a link jumps to its section and marks it current.
 */
export function SectionNavLayout({
  label,
  groups,
  children,
}: {
  readonly label: string;
  readonly groups: readonly SideNavSectionGroup[];
  readonly children: ReactNode;
}) {
  return (
    <SideNavSections aria-label={label} groups={groups}>
      <div className={SECTIONS}>{children}</div>
    </SideNavSections>
  );
}
