import { type SideNavSectionGroup, SideNavSections } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import { SECTIONS } from "../workspace-settings.tsx";

/**
 * An integration tab's page (GitHub, Slack) with the list of its sections
 * beside it: a link jumps to its section and marks it current.
 */
export function SectionNavLayout({
  label,
  groups,
  quiet,
  children,
}: {
  readonly label: string;
  readonly groups: readonly SideNavSectionGroup[];
  /** On an agent's page: the sidebar already marks a row of its menu. */
  readonly quiet?: boolean;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <SideNavSections
      aria-label={label}
      closeLabel={t("common.close")}
      groups={groups}
      quiet={quiet}
    >
      <div className={SECTIONS}>{children}</div>
    </SideNavSections>
  );
}
