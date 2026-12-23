import { Link, Navigate } from "@tanstack/react-router";
import {
  APP_NAV_BESIDE,
  PageHeader,
  PhoneMenu,
  useMediaQuery,
} from "@werft-ai/ui";
import { ArrowLeft } from "lucide-react";
import { useWorkspaceSettingsNavGroups } from "../components/app-sidebar.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { MenuLink } from "./more.tsx";

/**
 * The phone's list of the settings pages, in the sidebar's groups, and the way
 * back to More at its foot. From md the sidebar lists them beside the page, so
 * this address goes on to the first of them. Who has none goes back to More.
 */
export function MoreSettingsScreen() {
  const { t } = useI18n();
  const groups = useWorkspaceSettingsNavGroups();
  const beside = useMediaQuery(APP_NAV_BESIDE, true);
  const first = groups[0]?.items[0];
  if (beside || !first)
    return <Navigate to={first?.to ?? "/more"} replace={true} />;
  return (
    <>
      {/* The phone's header line says the title; the head stays for screen
          readers and the focus a page change gives the h1. */}
      <PageHeader
        className="max-md:sr-only"
        title={t("nav.workspaceSettings")}
      />
      <div className="flex flex-col gap-5 pt-5">
        {groups.map((group) => (
          <section key={group.label} aria-labelledby={group.label}>
            <h2
              id={group.label}
              className="m-0 mb-1.5 font-medium text-caption text-muted-foreground leading-4"
            >
              {t(group.label)}
            </h2>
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
