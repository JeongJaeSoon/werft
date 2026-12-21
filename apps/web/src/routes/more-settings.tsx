import { Link, Navigate } from "@tanstack/react-router";
import {
  APP_NAV_BESIDE,
  PageHeader,
  PhoneMenu,
  useMediaQuery,
} from "@werft-ai/ui";
import { ArrowLeft } from "lucide-react";
import {
  PERSONAL_SETTINGS_GROUP,
  useWorkspaceSettingsNavGroups,
} from "../components/app-sidebar.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { MenuLink } from "./more.tsx";

/**
 * The phone's list of the settings pages, in the sidebar's groups, the
 * person's own last, and the way back to More at its foot. From md the sidebar
 * lists them beside the page, so this address goes on to the first of them.
 */
export function MoreSettingsScreen() {
  const { t } = useI18n();
  const groups = [...useWorkspaceSettingsNavGroups(), PERSONAL_SETTINGS_GROUP];
  const beside = useMediaQuery(APP_NAV_BESIDE, true);
  const first = groups[0]?.items[0];
  if (beside && first) return <Navigate to={first.to} replace={true} />;
  return (
    <>
      {/* The phone's header line says the title; the head stays for screen
          readers and the focus a page change gives the h1. */}
      <PageHeader
        className="max-md:sr-only"
        title={t("nav.workspaceSettings")}
      />
      {/* The groups are told apart by the space between them, as in the
          prototype; each is a region named for screen readers. */}
      <div className="flex flex-col gap-9 pt-9">
        {groups.map((group) => (
          <section key={group.label} aria-label={t(group.label)}>
            <PhoneMenu>
              {group.items.map((item) => (
                <li key={item.to}>
                  <MenuLink item={item} />
                </li>
              ))}
            </PhoneMenu>
          </section>
        ))}
      </div>
      {/* As in the sidebar, the way back sits at the foot of the list. */}
      <Link
        to="/more"
        className="mt-4 flex min-h-(--werft-row-min-height) items-center gap-3 py-2.5 text-control text-muted-foreground no-underline hover:bg-hover hover:no-underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 [&>svg]:size-4 [&>svg]:flex-none [&>svg]:stroke-[1.5]"
      >
        <ArrowLeft aria-hidden="true" />
        {t("shell.backToAdmin")}
      </Link>
    </>
  );
}
