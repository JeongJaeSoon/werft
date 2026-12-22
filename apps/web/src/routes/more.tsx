import { Link } from "@tanstack/react-router";
import { useMinute } from "@werft-ai/react/components";
import {
  Avatar,
  Badge,
  Button,
  ItemCount,
  PageHeader,
  PhoneMenu,
  PhoneMenuRow,
  PhoneMenuTile,
  Section,
} from "@werft-ai/ui";
import { LogOut, Search, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useMe, useRole } from "../auth/guard.tsx";
import { personInitials } from "../components/agent-avatar.tsx";
import {
  type NavItem,
  PERSONAL_SETTINGS_GROUP,
  useNavGroups,
  WORKSPACE_SETTINGS_ITEM,
} from "../components/app-sidebar.tsx";
import { openMenuSearch } from "../components/menu-search.tsx";
import { isMessageKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useHomeTodos } from "./home-todos.tsx";
import { useShellLogout } from "./layout.tsx";

// The phone's way to the teams page, in the account menu's words for it.
const TEAMS_ITEM: NavItem = {
  to: "/teams",
  label: "teams.menu.mine",
  icon: Users,
};

// What each admin row holds, under its name.
const NOTES: Partial<Record<NavItem["to"], MessageKey>> = {
  "/": "shell.more.note.home",
  "/agents": "shell.more.note.agents",
  "/sessions": "shell.more.note.sessions",
  "/operations": "shell.more.note.operations",
  "/achievements": "shell.more.note.achievements",
  "/members": "shell.more.note.members",
  "/settings/workspace": "shell.more.note.workspaceSettings",
};

/**
 * The phone's fourth tab: the admin side's rows, the same the sidebar gives
 * this person, then their account. From md the sidebar holds all of it; the
 * page still opens there by address.
 */
export function MoreScreen() {
  const { t } = useI18n();
  const [, admin] = useNavGroups();
  // Every member reads the achievement rules, so the phone's list of the
  // workspace's settings is theirs too, though the sidebar's row is the
  // managers' alone. Its note names the managers' pages, so a member's row
  // has none.
  const manages = admin.items.includes(WORKSPACE_SETTINGS_ITEM);
  const items = manages
    ? admin.items
    : [...admin.items, WORKSPACE_SETTINGS_ITEM];
  return (
    <>
      {/* The phone's header line says the title; the head stays for screen
          readers and the focus a page change gives the h1. */}
      <PageHeader
        className="max-md:sr-only"
        title={t("shell.tab.more")}
        description={t("shell.more.desc")}
      />
      <div className="flex flex-col gap-[var(--werft-space-section)]">
        {/* A phone has no sidebar, so its search starts here. */}
        <Button
          type="button"
          variant="outline"
          aria-haspopup="dialog"
          className="h-10 w-full justify-start gap-2 px-3 font-normal text-subtle-foreground md:hidden"
          onClick={openMenuSearch}
        >
          <Search aria-hidden="true" />
          {t("shell.search.placeholder")}
        </Button>
        <Section title={t("shell.side.admin")}>
          <PhoneMenu>
            {items.map((item) => (
              <li key={item.to}>
                <MenuLink
                  end={item.to === "/" ? <TodoCount /> : undefined}
                  item={item}
                  note={
                    item === WORKSPACE_SETTINGS_ITEM && !manages
                      ? undefined
                      : NOTES[item.to]
                  }
                  // The settings row opens the phone's list of the pages.
                  to={
                    item.to === "/settings/workspace"
                      ? "/more/settings"
                      : item.to
                  }
                />
              </li>
            ))}
          </PhoneMenu>
        </Section>
        <Section title={t("shell.more.account")}>
          <PhoneMenu>
            <li>
              <Person />
            </li>
            <li>
              <MenuLink item={TEAMS_ITEM} />
            </li>
            {PERSONAL_SETTINGS_GROUP.items.map((item) => (
              <li key={item.to}>
                <MenuLink item={item} />
              </li>
            ))}
            <li>
              <Logout />
            </li>
          </PhoneMenu>
        </Section>
      </div>
    </>
  );
}

/** The overview's to-do count, the same rows it lists. */
function TodoCount() {
  const { todos } = useHomeTodos(useMinute(true), false);
  return (
    <ItemCount
      count={todos.length > 0 ? todos.length : undefined}
      countLabel={undefined}
      tone="attention"
    />
  );
}

export function MenuLink({
  item,
  note,
  to = item.to,
  end,
}: {
  readonly end?: ReactNode;
  readonly item: NavItem;
  readonly note?: MessageKey | undefined;
  /** Where the row leads, when not to the item's own page. */
  readonly to?: NavItem["to"] | "/more/settings";
}) {
  const { t } = useI18n();
  return (
    <PhoneMenuRow
      asChild={true}
      lead={<PhoneMenuTile icon={<item.icon aria-hidden="true" />} />}
      title={t(item.label)}
      description={note ? t(note) : undefined}
      end={end}
      chevron={true}
    >
      <Link to={to}>{t(item.label)}</Link>
    </PhoneMenuRow>
  );
}

/** Who is signed in: name, address and role, as the account menu's head. */
function Person() {
  const { t } = useI18n();
  const me = useMe();
  const role = useRole();
  const roleKey = `role.${role}`;
  const name = me?.user?.display_name ?? me?.workspace?.name ?? "";
  return (
    <PhoneMenuRow
      lead={<Avatar tone={2} initials={personInitials(name)} />}
      title={name}
      description={me?.user?.email}
      end={
        role && isMessageKey(roleKey) ? (
          <Badge variant={role === "admin" ? "violet" : "gray"}>
            {t(roleKey)}
          </Badge>
        ) : undefined
      }
    />
  );
}

function Logout() {
  const { t } = useI18n();
  const logout = useShellLogout();
  return (
    <PhoneMenuRow
      asChild={true}
      lead={<PhoneMenuTile icon={<LogOut aria-hidden="true" />} />}
      title={logout.pending ? t("common.loggingOut") : t("common.logout")}
    >
      <button type="button" disabled={logout.pending} onClick={logout.run}>
        {t("common.logout")}
      </button>
    </PhoneMenuRow>
  );
}
