import { PageHeader, PhoneMenu, Section } from "@werft-ai/ui";
import { useWorkspaceSettingsNavGroups } from "../components/app-sidebar.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { MenuLink } from "./more.tsx";

/**
 * The phone's list of the workspace settings pages, in the sidebar's groups.
 * From md the sidebar lists them beside the page.
 */
export function MoreSettingsScreen() {
  const { t } = useI18n();
  const groups = useWorkspaceSettingsNavGroups();
  return (
    <>
      {/* The phone's header line says the title; the head stays for screen
          readers and the focus a page change gives the h1. */}
      <PageHeader
        className="max-md:sr-only"
        title={t("nav.workspaceSettings")}
      />
      <div className="flex flex-col gap-[var(--werft-space-section)]">
        {groups.map((group) => (
          <Section key={group.label} title={t(group.label)}>
            <PhoneMenu>
              {group.items.map((item) => (
                <li key={item.to}>
                  <MenuLink item={item} />
                </li>
              ))}
            </PhoneMenu>
          </Section>
        ))}
      </div>
    </>
  );
}
