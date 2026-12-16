import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { waitingSessionsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { Avatar, cn, MenuItem, Text, Link as TextLink } from "@werft-ai/ui";
import {
  Bell,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Gauge,
  Globe,
  House,
  KeyRound,
  Link as LinkIcon,
  LogOut,
  type LucideIcon,
  MessagesSquare,
  Monitor,
  MonitorSmartphone,
  Moon,
  Sun,
  Trophy,
  Users,
} from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent,
  type SVGProps,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useCan, useHasPermission, useMe, useRole } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import {
  isMessageKey,
  LOCALE_NAMES,
  LOCALES,
  type MessageKey,
  useI18n,
} from "../i18n/i18n.tsx";
import { EgressRequestMarker } from "./egress-request-marker.tsx";
import { MAIN_CONTENT_ID } from "./main.tsx";
import { SkillPendingMarker } from "./skill-pending-marker.tsx";
import { chooseTheme, THEMES, type Theme, useTheme } from "./theme.ts";

type NavPath =
  | "/"
  | "/sessions"
  | "/agents"
  | "/dm"
  | "/operations"
  | "/achievements"
  | "/members"
  | "/settings/workspace"
  | "/settings/workspace/achievement-rules"
  | "/settings/workspace/integrations/slack"
  | "/settings/workspace/api-keys"
  | "/settings/workspace/login"
  | "/settings/workspace/limits"
  | "/settings/workspace/runtime/packages"
  | "/settings/workspace/audit-log"
  | "/settings/workspace/ownerless-agents"
  | "/settings/workspace/session-cleanups"
  | "/settings/workspace/model-connections"
  | "/settings/workspace/mcp-servers"
  | "/settings/workspace/network-access"
  | "/settings/workspace/skills"
  | "/settings/linked-accounts"
  | "/settings/login-sessions"
  | "/settings/api-keys"
  | "/settings/preferences";

type NavIcon = ComponentType<{
  readonly className?: string;
  readonly strokeWidth?: number;
  readonly "aria-hidden"?: "true";
}>;

export interface NavItem {
  readonly to: NavPath;
  readonly label: MessageKey;
  readonly icon: NavIcon;
  /** The path prefix the item stands for when it is wider than `to`. */
  readonly match?: string;
  /**
   * The item stands for its own address only, not for what sits under it.
   * An address with no screen then reads as the wider item (the settings
   * root), not as this one.
   */
  readonly exact?: boolean;
}

// These two keep their Lucide 0.468 paths, which Lucide has since redrawn. The
// others still match the package.
const RAIL_SVG = {
  xmlns: "http://www.w3.org/2000/svg",
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

function ListIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden="true" {...RAIL_SVG} {...props}>
      <path d="M3 12h.01" />
      <path d="M3 18h.01" />
      <path d="M3 6h.01" />
      <path d="M8 12h13" />
      <path d="M8 18h13" />
      <path d="M8 6h13" />
    </svg>
  );
}

function SettingsIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden="true" {...RAIL_SVG} {...props}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

// The stroke for every rail icon.
const RAIL_STROKE = 1.5;

export interface NavGroup {
  readonly label: MessageKey;
  readonly items: readonly NavItem[];
}

const MEMBERS_ITEM: NavItem = {
  to: "/members",
  label: "nav.members",
  icon: Users,
};
// Every workspace settings page sits behind one item; the settings nav beside
// the page lists them. Personal settings open from the account menu and have a
// nav of their own.
const WORKSPACE_SETTINGS_ITEM: NavItem = {
  to: "/settings/workspace",
  match: "/settings/workspace",
  label: "nav.workspaceSettings",
  icon: SettingsIcon,
};

/**
 * The items only the workspace managers see in the sidebar. The top bar
 * still names their pages for anyone who opens one by address, such as a
 * member on the teams they are in.
 */
export const MANAGER_NAV_GROUP: NavGroup = {
  label: "shell.group.workspace",
  items: [MEMBERS_ITEM, WORKSPACE_SETTINGS_ITEM],
};

export function useNavGroups(): readonly NavGroup[] {
  const workspaceManage = useHasPermission("workspace.manage");
  const retentionManage = useHasPermission("audit_retention.manage");
  const memberManage = useHasPermission("member.manage");
  // Members and settings are the workspace managers'. A member's own settings
  // open from the account menu; the screens and the server keep the rights.
  const workspace: NavItem[] = [
    { to: "/operations", label: "nav.operations", icon: Gauge },
    { to: "/achievements", label: "nav.achievements", icon: Trophy },
  ];
  if (memberManage) workspace.push(MEMBERS_ITEM);
  if (workspaceManage || retentionManage) {
    workspace.push(WORKSPACE_SETTINGS_ITEM);
  }
  return [
    {
      label: "shell.group.work",
      items: [
        { to: "/", label: "nav.home", icon: House },
        { to: "/sessions", label: "nav.sessions", icon: ListIcon },
        { to: "/agents", label: "nav.agents", icon: Bot },
        { to: "/dm", label: "nav.dm", icon: MessagesSquare },
      ],
    },
    { label: "shell.group.workspace", items: workspace },
  ];
}

/** The signed-in person's own settings, the same for every role. */
export const PERSONAL_SETTINGS_GROUP: NavGroup = {
  label: "nav.personalSettings",
  items: [
    { to: "/settings/preferences", label: "nav.preferences", icon: Globe },
    {
      to: "/settings/linked-accounts",
      label: "nav.linkedAccounts",
      icon: LinkIcon,
    },
    {
      to: "/settings/login-sessions",
      label: "nav.loginSessions",
      icon: MonitorSmartphone,
    },
    { to: "/settings/api-keys", label: "nav.apiKeys", icon: KeyRound },
  ],
};

export type SettingsArea = "workspace" | "personal";

/** Which settings area a path under /settings belongs to. */
export function settingsAreaOf(pathname: string): SettingsArea | undefined {
  if (/^\/settings\/workspace(\/|$)/.test(pathname)) return "workspace";
  if (/^\/settings(\/|$)/.test(pathname)) return "personal";
  return undefined;
}

export const SETTINGS_AREA_LABEL: Record<SettingsArea, MessageKey> = {
  workspace: "nav.workspaceSettings",
  personal: "nav.personalSettings",
};

export function useWorkspaceSettingsNavGroups(): readonly NavGroup[] {
  const workspaceManage = useHasPermission("workspace.manage");
  const retentionManage = useHasPermission("audit_retention.manage");
  const workspace: NavItem[] = [];
  if (workspaceManage || retentionManage) {
    workspace.push({
      to: "/settings/workspace",
      label: "workspace.general",
      icon: SettingsIcon,
      // Its siblings sit under this address; an unknown one is not "General".
      exact: true,
    });
  }
  // Every member reads the rules; only admins change them.
  workspace.push({
    to: "/settings/workspace/achievement-rules",
    label: "achievementRules.nav",
    icon: SettingsIcon,
  });
  // What agents connect to: Slack and GitHub for the workspace managers, the
  // model connections and MCP servers for the installation's admins. One group,
  // a page each.
  const agentConnections: NavItem[] = [];
  if (workspaceManage) {
    agentConnections.push({
      to: "/settings/workspace/integrations/slack",
      match: "/settings/workspace/integrations",
      label: "integrations.nav",
      icon: SettingsIcon,
    });
  }
  const installationManage = useHasPermission("installation.settings.manage");
  if (installationManage) {
    // Who signs in, and through which provider, is an admin's to set.
    workspace.push({
      to: "/settings/workspace/login",
      label: "loginProviders.nav",
      icon: SettingsIcon,
    });
    workspace.push({
      to: "/settings/workspace/limits",
      label: "limits.nav",
      icon: SettingsIcon,
    });
    agentConnections.push({
      to: "/settings/workspace/model-connections",
      label: "settings.connections.nav",
      icon: SettingsIcon,
    });
  }
  // The workspace's servers, registered by its admins.
  if (workspaceManage || installationManage) {
    agentConnections.push({
      to: "/settings/workspace/mcp-servers",
      label: "settings.mcp.nav",
      icon: SettingsIcon,
    });
  }
  // The addresses agents reach without a credential: the managers' to change.
  if (workspaceManage) {
    agentConnections.push({
      to: "/settings/workspace/network-access",
      label: "networkAccess.nav",
      icon: SettingsIcon,
    });
  }
  // The managers register and approve skills. A member reads the library at
  // its address, as with the other pages this group leaves out for them.
  if (workspaceManage) {
    agentConnections.push({
      to: "/settings/workspace/skills",
      label: "skills.nav",
      icon: SettingsIcon,
    });
  }
  // The admin key's place is the workspace managers'; the server says who.
  if (useHasPermission("api_key.manage")) {
    workspace.push({
      to: "/settings/workspace/api-keys",
      label: "apiKeys.orgTitle",
      icon: KeyRound,
    });
  }
  // Naming an admin of an agent no one administers is the workspace managers'.
  if (useHasPermission("agent.ownerless.manage")) {
    workspace.push({
      to: "/settings/workspace/ownerless-agents",
      label: "ownerlessAgents.nav",
      icon: SettingsIcon,
    });
  }
  // The sessions the cleanup told, hid or put off: the workspace managers'.
  if (useHasPermission("session.admin_list")) {
    workspace.push({
      to: "/settings/workspace/session-cleanups",
      label: "sessionCleanups.nav",
      icon: SettingsIcon,
    });
  }
  if (useHasPermission("audit_log.read")) {
    workspace.push({
      to: "/settings/workspace/audit-log",
      label: "auditLog.nav",
      icon: SettingsIcon,
    });
  }
  // What the worker images can run: every member reads it at its address.
  const runtime: NavItem[] = workspaceManage
    ? [
        {
          to: "/settings/workspace/runtime/packages",
          label: "runtimePackages.nav",
          icon: SettingsIcon,
        },
      ]
    : [];
  const groups: NavGroup[] = [
    { label: "shell.group.workspace", items: workspace },
    { label: "shell.group.agentConnections", items: agentConnections },
    { label: "runtimePackages.group", items: runtime },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function navItemFor(
  groups: readonly NavGroup[],
  pathname: string,
): { group: NavGroup; item: NavItem } | undefined {
  // The deepest item wins: /settings/workspace/integrations over /settings.
  let found: { group: NavGroup; item: NavItem; base: string } | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      const base = item.match ?? item.to;
      const match =
        base === "/"
          ? pathname === "/"
          : pathname === base ||
            (item.exact
              ? pathname === `${base}/`
              : pathname.startsWith(`${base}/`));
      if (match && base.length > (found?.base.length ?? -1)) {
        found = { group, item, base };
      }
    }
  }
  return found && { group: found.group, item: found.item };
}

function useWaitingSessions() {
  const { client } = useWerft();
  const canRead = useCan("sessions:read");
  return useQuery({
    ...waitingSessionsQuery(client),
    select: (page) => ({
      count: page.items.length,
      more: page.next_cursor !== null,
    }),
    enabled: canRead,
  });
}

function WaitingBadge() {
  const { t } = useI18n();
  const waiting = useWaitingSessions().data;
  if (!waiting || waiting.count === 0) return null;
  const { count, more } = waiting;
  // A plain grey count; the accent dot marks what waits on the reader.
  return (
    <>
      <span
        data-slot="nav-count"
        aria-hidden="true"
        className="ml-auto flex items-center gap-1.5 text-caption text-muted-foreground tabular-nums"
      >
        <span className="size-1.5 rounded-full bg-(--werft-color-accent)" />
        {more ? `${count}+` : count}
      </span>
      <span className="sr-only">
        {t(more ? "shell.waitingMore" : "shell.waiting", { count })}
      </span>
    </>
  );
}

export function AppSidebar({
  id,
  openBelowMd,
  groups,
  onNavigate,
  logout,
}: {
  readonly id: string;
  readonly openBelowMd: boolean;
  readonly groups: readonly NavGroup[];
  readonly onNavigate: () => void;
  readonly logout: { readonly pending: boolean; readonly run: () => void };
}) {
  const { t } = useI18n();
  const me = useMe();
  return (
    <div
      id={id}
      data-slot="app-sidebar"
      data-open={openBelowMd}
      // Only the nav scrolls, so the user block stays in view at any height;
      // below md the open menu is capped to the screen under the header.
      // z-10: the language submenu opens past the sidebar, over the page.
      className="hidden max-h-[calc(100dvh-var(--werft-topbar-h))] flex-col gap-2 border-b bg-sidebar px-2 py-3 text-foreground data-[open=true]:flex md:sticky md:top-0 md:z-10 md:col-start-1 md:row-span-2 md:row-start-1 md:flex md:h-dvh md:max-h-none md:border-r md:border-b-0 md:pt-0"
    >
      {/* The top bar's height and lower line, so one rule runs across the shell. */}
      <div className="-mx-2 hidden h-[var(--werft-topbar-h)] shrink-0 items-center gap-2 border-b px-4 md:flex">
        {me?.workspace ? (
          <>
            <Avatar
              shape="square"
              initials={initial(me.workspace.name)}
              className="bg-primary text-primary-foreground"
            />
            <Text truncate>
              <span className="sr-only">{t("shell.group.workspace")}: </span>
              <span className="font-medium">{me.workspace.name}</span>
              <span className="text-muted-foreground">
                {" · "}
                {t("common.appName")}
              </span>
            </Text>
          </>
        ) : (
          <p className="m-0 truncate font-medium text-control leading-5">
            {t("common.appName")}
          </p>
        )}
      </div>
      <nav
        aria-label={t("nav.label")}
        className="-mx-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2"
      >
        {groups.map((group, index) => (
          <NavSection
            key={group.label}
            group={group}
            // The work group leads the rail unlabelled on screen; the group
            // keeps its name for screen readers.
            headingHidden={index === 0}
            onNavigate={onNavigate}
          />
        ))}
      </nav>
      <UserBar logout={logout} onNavigate={onNavigate} />
    </div>
  );
}

function NavSection({
  group,
  headingHidden,
  onNavigate,
}: {
  readonly group: NavGroup;
  readonly headingHidden: boolean;
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const headingId = useId();
  const itemsId = useId();
  const [open, setOpen] = useState(true);
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  if (group.items.length === 0) return null;
  return (
    // Not a list: the home checklist's items are the page's only list items.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, these are links
    <div role="group" aria-labelledby={headingId} className="flex flex-col">
      {headingHidden ? (
        <p id={headingId} className="sr-only">
          {t(group.label)}
        </p>
      ) : (
        <button
          id={headingId}
          type="button"
          aria-expanded={open}
          aria-controls={itemsId}
          onClick={() => setOpen((value) => !value)}
          className="mt-2 mb-0.5 flex h-6 w-fit items-center gap-1 rounded-control px-2 text-caption text-subtle-foreground hover:text-foreground"
        >
          {t(group.label)}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-[var(--werft-motion-fast)] motion-reduce:transition-none",
              !open && "-rotate-90",
            )}
          />
        </button>
      )}
      <div id={itemsId} hidden={!open} className={open ? "flex flex-col" : ""}>
        {group.items.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ exact: item.to === "/" }}
            aria-current={
              item.match !== undefined &&
              (pathname === item.match || pathname.startsWith(`${item.match}/`))
                ? "page"
                : undefined
            }
            onClick={onNavigate}
            // The current page takes a light primary row; the icon follows the
            // text colour, so it turns primary with it.
            className={cn(
              "flex h-8 items-center gap-2 rounded-control px-2 font-medium text-control text-foreground no-underline",
              "hover:bg-sidebar-hover",
              "data-[status=active]:bg-sidebar-selected data-[status=active]:text-sidebar-selected-text",
              "aria-[current=page]:bg-sidebar-selected aria-[current=page]:text-sidebar-selected-text",
            )}
          >
            <item.icon
              aria-hidden="true"
              strokeWidth={RAIL_STROKE}
              className="size-4 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">{t(item.label)}</span>
            {item.to === "/sessions" ? <WaitingBadge /> : null}
            {item.to === "/settings/workspace" ? <SkillPendingMarker /> : null}
            {item.to === "/settings/workspace" ? <EgressRequestMarker /> : null}
          </Link>
        ))}
      </div>
    </div>
  );
}

// By code point, so a name starting with an emoji or a surrogate pair is not
// cut in half.
function initial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "";
}

const THEME_ICONS: Record<Theme, LucideIcon> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

const ICON = "size-4 shrink-0";
const MENU_CARD =
  "absolute z-20 flex flex-col rounded-card border bg-popover p-1 text-popover-foreground shadow-pop";
const MENU_ICON = cn(ICON, "text-muted-foreground");
const MENU_RULE = "-mx-1 my-1 border-0 border-t";

type Submenu = "language" | "theme";

// Items are tagged by the menu they belong to, so arrow keys in the account
// menu skip the submenus nested inside it.
function menuItems(root: HTMLElement | null, menu: "account" | Submenu) {
  return Array.from(
    root?.querySelectorAll<HTMLElement>(
      `[data-menu="${menu}"]:not(:disabled)`,
    ) ?? [],
  );
}

function moveFocus(items: readonly HTMLElement[], key: string) {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? items.length - 1
        : (at + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}

const ARROWS = ["ArrowDown", "ArrowUp", "Home", "End"];

/** The account pill and, beside it, the bell for sessions waiting on me. */
function UserBar({
  logout,
  onNavigate,
}: {
  readonly logout: { readonly pending: boolean; readonly run: () => void };
  readonly onNavigate: () => void;
}) {
  return (
    // Below md the account menu takes this bar's width, the screen's less the
    // gutters; from md it sits on the pill at the sidebar's width.
    <div className="relative flex shrink-0 items-center justify-between gap-2 border-t pt-2">
      <UserMenu logout={logout} onNavigate={onNavigate} />
      <WaitingBell onNavigate={onNavigate} />
    </div>
  );
}

function WaitingBell({ onNavigate }: { readonly onNavigate: () => void }) {
  const { t } = useI18n();
  const waiting = useWaitingSessions().data;
  const count = waiting?.count ?? 0;
  const label =
    count === 0
      ? t("shell.waitingNone")
      : t(waiting?.more ? "shell.waitingMore" : "shell.waiting", { count });
  return (
    <Link
      to="/sessions"
      aria-label={label}
      title={label}
      onClick={onNavigate}
      className="relative grid size-8 shrink-0 place-items-center rounded-control text-muted-foreground hover:bg-sidebar-hover hover:text-foreground"
    >
      <Bell aria-hidden="true" strokeWidth={RAIL_STROKE} className={ICON} />
      {count > 0 ? (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 size-2 rounded-full bg-(--werft-tone-attention-fg)"
        />
      ) : null}
    </Link>
  );
}

function UserMenu({
  logout,
  onNavigate,
}: {
  readonly logout: { readonly pending: boolean; readonly run: () => void };
  readonly onNavigate: () => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const me = useMe();
  const role = useRole();
  const roleKey = `role.${role}`;
  const roleLabel = role && isMessageKey(roleKey) ? t(roleKey) : undefined;
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const triggerId = useId();
  const menuId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const submenuItemRefs = useRef<Record<Submenu, HTMLButtonElement | null>>({
    language: null,
    theme: null,
  });
  const name = me?.user?.display_name ?? t("shell.account");

  useEffect(() => {
    if (!open) {
      setSubmenu(null);
      return;
    }
    menuItems(sectionRef.current, "account")[0]?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!sectionRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  useEffect(() => {
    if (!submenu) return;
    const items = menuItems(sectionRef.current, submenu);
    (
      items.find((item) => item.getAttribute("aria-checked") === "true") ??
      items[0]
    )?.focus();
  }, [submenu]);

  // The followed item goes away with the menu; focus lands on the page.
  const followLink = () => {
    setOpen(false);
    onNavigate();
    document.getElementById(MAIN_CONTENT_ID)?.focus();
  };

  const closeSubmenu = () => {
    if (!submenu) return;
    const item = submenuItemRefs.current[submenu];
    setSubmenu(null);
    item?.focus();
  };

  const onAccountKey = (event: KeyboardEvent) => {
    if (event.key === "Tab") setOpen(false);
    if (!ARROWS.includes(event.key)) return;
    event.preventDefault();
    moveFocus(menuItems(sectionRef.current, "account"), event.key);
  };

  const onSubmenuKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu();
      return;
    }
    if (!ARROWS.includes(event.key) || !submenu) return;
    event.preventDefault();
    event.stopPropagation();
    moveFocus(menuItems(sectionRef.current, submenu), event.key);
  };

  const submenuParent = (
    which: Submenu,
    icon: LucideIcon,
    label: string,
    value: string,
  ) => {
    const Icon = icon;
    const itemId = `${menuId}-${which}`;
    const listId = `${menuId}-${which}-menu`;
    const expanded = submenu === which;
    return (
      <div className="relative">
        <MenuItem
          ref={(node) => {
            submenuItemRefs.current[which] = node;
          }}
          id={itemId}
          role="menuitem"
          data-menu="account"
          aria-haspopup="menu"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          tabIndex={-1}
          className={cn(expanded && "bg-hover")}
          onClick={() => setSubmenu(expanded ? null : which)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight") return;
            event.preventDefault();
            setSubmenu(which);
          }}
        >
          <Icon aria-hidden="true" className={MENU_ICON} />
          {label}
          <Text as="span" variant="meta" className="ml-auto">
            {value}
          </Text>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
        </MenuItem>
        {expanded ? (
          <div
            id={listId}
            role="menu"
            aria-labelledby={itemId}
            // Beside the menu where the sidebar leaves room; on a phone the
            // sidebar is the screen's width, so it covers the item instead.
            className={cn(
              MENU_CARD,
              "inset-x-0 bottom-0 md:inset-x-auto md:left-full md:ml-2 md:w-44",
            )}
            onKeyDown={onSubmenuKey}
          >
            {which === "language"
              ? LOCALES.map((value) => (
                  <MenuItem
                    key={value}
                    role="menuitemradio"
                    data-menu="language"
                    aria-checked={locale === value}
                    tabIndex={-1}
                    onClick={() => {
                      setLocale(value);
                      closeSubmenu();
                    }}
                  >
                    <span lang={value}>{LOCALE_NAMES[value]}</span>
                    {locale === value ? (
                      <Check aria-hidden="true" className="ml-auto size-3.5" />
                    ) : null}
                  </MenuItem>
                ))
              : THEMES.map((value) => {
                  const ThemeIcon = THEME_ICONS[value];
                  return (
                    <MenuItem
                      key={value}
                      role="menuitemradio"
                      data-menu="theme"
                      aria-checked={theme === value}
                      tabIndex={-1}
                      onClick={() => {
                        chooseTheme(value);
                        closeSubmenu();
                      }}
                    >
                      <ThemeIcon aria-hidden="true" className={MENU_ICON} />
                      {t(`shell.theme.${value}`)}
                      {theme === value ? (
                        <Check
                          aria-hidden="true"
                          className="ml-auto size-3.5"
                        />
                      ) : null}
                    </MenuItem>
                  );
                })}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <section
      ref={sectionRef}
      aria-label={t("shell.account")}
      className="min-w-0 md:relative"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          // As wide as the sidebar, not the pill it opens from.
          className={cn(
            MENU_CARD,
            "inset-x-0 bottom-full mb-1 md:right-auto md:w-[calc(var(--werft-layout-sidebar-width)-1rem)]",
          )}
          onKeyDown={onAccountKey}
        >
          {me?.user ? (
            <div role="presentation" className="flex flex-col px-2 py-2">
              <Text as="span" truncate>
                {me.user.email}
              </Text>
              <Text as="span" variant="meta" truncate>
                {[roleLabel, me.workspace?.name].filter(Boolean).join(" · ")}
              </Text>
            </div>
          ) : null}
          <hr className={MENU_RULE} />
          <MenuItem asChild>
            <Link
              to="/settings/preferences"
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              {/* Lucide's stroke, like the menu's other icons. */}
              <SettingsIcon strokeWidth={2} className={MENU_ICON} />
              {t("nav.personalSettings")}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <Link
              to="/settings/linked-accounts"
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              <LinkIcon aria-hidden="true" className={MENU_ICON} />
              {t("nav.linkedAccounts")}
            </Link>
          </MenuItem>
          <hr className={MENU_RULE} />
          {submenuParent(
            "language",
            Globe,
            t("common.language"),
            LOCALE_NAMES[locale],
          )}
          {submenuParent(
            "theme",
            THEME_ICONS[theme],
            t("shell.theme"),
            t(`shell.theme.${theme}`),
          )}
          <hr className={MENU_RULE} />
          <MenuItem asChild>
            <Link
              to="/settings/api-keys"
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              <KeyRound aria-hidden="true" className={MENU_ICON} />
              {t("nav.apiKeys")}
            </Link>
          </MenuItem>
          {/* The public site, not the API reference the API keys page links. */}
          <MenuItem asChild>
            <TextLink
              href={docsSiteUrl(locale)}
              target="_blank"
              newTabLabel={t("shell.docsNewTab")}
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              className="font-normal hover:no-underline"
              // The page stays; the menu goes away with the focused item, so
              // focus returns to the pill it opened from.
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <BookOpen aria-hidden="true" className={MENU_ICON} />
              {t("shell.docs")}
              <ExternalLink
                aria-hidden="true"
                className="ml-auto size-3.5 shrink-0 text-muted-foreground"
              />
            </TextLink>
          </MenuItem>
          <hr className={MENU_RULE} />
          <MenuItem
            role="menuitem"
            data-menu="account"
            tabIndex={-1}
            disabled={logout.pending}
            onClick={logout.run}
          >
            <LogOut aria-hidden="true" className={MENU_ICON} />
            {logout.pending ? t("common.loggingOut") : t("common.logout")}
          </MenuItem>
        </div>
      ) : null}
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
        className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full px-2 py-1 text-left hover:bg-sidebar-hover aria-expanded:bg-sidebar-accent"
      >
        <Avatar
          initials={initial(
            me?.user?.display_name ?? me?.workspace?.name ?? "",
          )}
        />
        <span className="flex min-w-0 flex-col">
          <Text as="span" weight="medium" truncate>
            {name}
          </Text>
          {/* Heard between the name and the address; the column hides it. */}{" "}
          {me?.user?.email ? (
            // A long address is cut; the whole one shows on hover.
            <Text as="span" variant="meta" truncate title={me.user.email}>
              {me.user.email}
            </Text>
          ) : null}
        </span>
        {/* The role shows in the menu head, not on the pill; it is still
            heard after the name. No aria-label: the name must begin with the
            text people see (WCAG 2.5.3). */}
        {roleLabel ? (
          <span className="sr-only">
            {" "}
            {t("shell.accountRole", { role: roleLabel })}
          </span>
        ) : null}
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </button>
    </section>
  );
}
