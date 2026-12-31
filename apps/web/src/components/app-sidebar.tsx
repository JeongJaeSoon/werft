import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  AppNav,
  AppNavFoot,
  AppNavGroup,
  AppNavHead,
  AppNavItem,
  type AppNavItemProps,
  AppNavList,
  AppNavSwitch,
  AppNavSwitchItem,
  AppNavTitle,
  cn,
  MenuItem,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import {
  ArrowLeft,
  BookOpen,
  Briefcase,
  Check,
  ChevronRight,
  Ellipsis,
  ExternalLink,
  Globe,
  KeyRound,
  Link as LinkIcon,
  LogOut,
  type LucideIcon,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
  Users,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { myTeamsQuery, teamsQuery } from "../api/queries.ts";
import { useMe, useOwnRoleLabel } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { LOCALE_NAMES, LOCALES, useI18n } from "../i18n/i18n.tsx";
import { ListIcon, SettingsIcon } from "../menu/icons.tsx";
import {
  isSettingsPath,
  type NavGroup,
  type NavItem,
  navItemFor,
  useWorkspaceSettingsNavGroups,
} from "../menu/menus.ts";
import { menuTeams, TEAM_ROLE_LABEL } from "../routes/team-directory.tsx";
import { MyAvatar } from "./agent-avatar.tsx";
import { AgentNavList, useMenuAgent } from "./agent-menu.tsx";
import { useOwnerlessAttention } from "./agent-ownerless.tsx";
import { useEgressRequestAttention } from "./egress-request-marker.tsx";
import { MAIN_CONTENT_ID } from "./main.tsx";
import { MenuSearch } from "./menu-search.tsx";
import { useSidebarFold } from "./sidebar-fold.ts";
import {
  type Attention,
  attentionOf,
  useSkillAttention,
} from "./skill-pending-marker.tsx";
import { useSlackApprovals } from "./slack-approvals.tsx";
import { chooseTheme, THEMES, type Theme, useTheme } from "./theme.ts";
import { isWorkPath, WorkNavList } from "./work-nav.tsx";

export function AppSidebar({
  id,
  openBelowMd,
  groups,
  onNavigate,
  logout,
}: {
  readonly id: string;
  readonly openBelowMd: boolean;
  readonly groups: readonly [work: NavGroup, admin: NavGroup];
  readonly onNavigate: () => void;
  readonly logout: { readonly pending: boolean; readonly run: () => void };
}) {
  const { t } = useI18n();
  const me = useMe();
  const navigate = useNavigate();
  const fold = useSidebarFold();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [work, admin] = groups;
  // The address says which side shows: the work side's own addresses, and
  // the owner side for everything else, the settings included. The teams are
  // the owner side's for who has their row there.
  const side =
    isWorkPath(pathname) && navItemFor([admin], pathname)?.item.id !== "teams"
      ? work
      : admin;
  // A settings page lists the settings pages in place of the side's rows, for
  // those who have any: the few a member may open by address leave the rows.
  const settings = useWorkspaceSettingsNavGroups();
  const inSettings = isSettingsPath(pathname) && settings.length > 0;
  // An agent's pages list each other the same way.
  const agent = useMenuAgent();
  const back = agent
    ? ({ to: "/agents", label: "shell.backToAgents" } as const)
    : inSettings && admin.items[0]
      ? ({ to: admin.items[0].to, label: "shell.backToAdmin" } as const)
      : null;
  const appName = t("common.appName");
  const workspace = me?.workspace?.name;
  return (
    // From md the sidebar stays beside the page in this box, and the account
    // menu hangs from the box, not from the sidebar: the sidebar cuts what
    // passes its edge while it folds, and the menu and its submenus open past
    // it, over the page. z-20: over a page's own sticky bars (z-10), which
    // come later in the document, and under dialogs and toasts.
    <div className="md:sticky md:top-0 md:z-20 md:col-start-1 md:row-start-1 md:h-dvh">
      <AppNav
        id={id}
        data-open={openBelowMd}
        collapsed={fold.collapsed}
        onCollapsedChange={fold.onCollapsedChange}
        // Below md it is the menu under its button, capped to the screen
        // under the menu line; only the list scrolls, so the person stays in
        // view. It never folds there, and the account menu may open taller
        // than a short list, so nothing is cut.
        className="max-md:hidden max-md:h-auto max-md:max-h-[calc(100dvh-var(--werft-topbar-h))] max-md:w-full max-md:overflow-visible max-md:border-r-0 max-md:border-b max-md:data-[open=true]:flex"
      >
        {/* The workspace this console is signed in to. */}
        <AppNavHead
          className="max-md:hidden"
          home={<Link to="/" onClick={onNavigate} />}
          mark={initial(workspace ?? appName)}
          name={workspace ? `${workspace} · ${appName}` : appName}
          collapseLabel={t("shell.collapse")}
          expandLabel={t("shell.expand")}
        />
        <AppNavSwitch
          aria-label={t("shell.side")}
          value={side.label}
          // The other side's first row. Below md the open menu stays open,
          // showing that side's rows: the row wanted may be another of them.
          onValueChange={(label) => {
            const first = (label === work.label ? work : admin).items[0];
            if (first) void navigate({ to: first.to });
          }}
        >
          <AppNavSwitchItem
            value={work.label}
            icon={<Briefcase aria-hidden="true" />}
          >
            {t(work.label)}
          </AppNavSwitchItem>
          <AppNavSwitchItem
            value={admin.label}
            icon={<SlidersHorizontal aria-hidden="true" />}
          >
            {t(admin.label)}
          </AppNavSwitchItem>
        </AppNavSwitch>
        <MenuSearch groups={groups} onNavigate={onNavigate} />
        {agent ? (
          <AgentNavList agent={agent} onNavigate={onNavigate} />
        ) : inSettings ? (
          <AppNavList aria-label={t("nav.label")}>
            <AppNavTitle>{t("menu.workspaceSettings")}</AppNavTitle>
            {settings.map((group) => (
              <AppNavGroup key={group.label} label={t(group.label)} tight>
                {group.items.map((item) => (
                  <MenuRow key={item.id} item={item} onNavigate={onNavigate} />
                ))}
              </AppNavGroup>
            ))}
          </AppNavList>
        ) : side === work ? (
          <WorkNavList label={t("nav.label")} onNavigate={onNavigate} />
        ) : (
          <AppNavList aria-label={t("nav.label")}>
            {side.items.map((item) => (
              <MenuRow key={item.id} item={item} onNavigate={onNavigate} />
            ))}
          </AppNavList>
        )}
        {/* Below md the account menu takes the foot's width, the screen's
            less the gutters. */}
        <AppNavFoot className="max-md:relative">
          {/* Out of the settings or the agent, just above the person: the top stays the
              head every side has. */}
          {back ? (
            <AppNavItem
              variant="back"
              icon={<ArrowLeft aria-hidden="true" />}
              asChild={true}
            >
              <Link
                to={back.to}
                activeOptions={{ exact: true }}
                onClick={onNavigate}
              >
                {t(back.label)}
              </Link>
            </AppNavItem>
          ) : null}
          <UserMenu logout={logout} onNavigate={onNavigate} />
        </AppNavFoot>
      </AppNav>
    </div>
  );
}

interface NavRowProps {
  readonly item: NavItem;
  readonly onNavigate: () => void;
}

function NavRow({
  item,
  onNavigate,
  ...row
}: NavRowProps &
  Pick<
    AppNavItemProps,
    "count" | "countFolded" | "countLabel" | "countTone" | "title"
  >) {
  const { t } = useI18n();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <AppNavItem icon={<item.icon aria-hidden="true" />} asChild={true} {...row}>
      <Link
        to={item.to}
        activeOptions={{ exact: item.to === "/" || item.exact === true }}
        aria-current={
          item.match !== undefined &&
          (pathname === item.match || pathname.startsWith(`${item.match}/`))
            ? "page"
            : undefined
        }
        onClick={onNavigate}
      >
        {t(item.label)}
      </Link>
    </AppNavItem>
  );
}

// The decided rule for large counts: exact up to 1,000, "1,000+" past it, and
// on the folded icon's corner, where about three figures fit, "1k" and "1k+".
const COUNT_EXACT_UP_TO = 1000;

/** A row counting what waits on the reader, in the inbox's badge. */
function CountedRow({
  attention,
  ...props
}: NavRowProps & { readonly attention: Attention }) {
  const { t } = useI18n();
  const { count, label } = attention;
  if (count === 0) return <NavRow {...props} />;
  const more = count > COUNT_EXACT_UP_TO;
  return (
    <NavRow
      {...props}
      count={more ? "1,000+" : count.toLocaleString("en-US")}
      countFolded={
        more ? "1k+" : count === COUNT_EXACT_UP_TO ? "1k" : undefined
      }
      countLabel={label}
      countTone="attention"
      // The figure is a sum; the tooltip says what it adds up.
      title={`${t(props.item.label)} · ${label}`}
    />
  );
}

function SkillsRow(props: NavRowProps) {
  return <CountedRow {...props} attention={useSkillAttention()} />;
}

function NetworkAccessRow(props: NavRowProps) {
  return <CountedRow {...props} attention={useEgressRequestAttention()} />;
}

function AgentsRow(props: NavRowProps) {
  const { t } = useI18n();
  const count = useSlackApprovals().left;
  const attention = attentionOf([
    useOwnerlessAttention(),
    { count, label: t("slackApprovals.todo", { count }) },
  ]);
  return <CountedRow {...props} attention={attention} />;
}

/** The one row for every settings page adds up what waits on them. */
function SettingsRow(props: NavRowProps) {
  const attention = attentionOf([
    useSkillAttention(),
    useEgressRequestAttention(),
  ]);
  return <CountedRow {...props} attention={attention} />;
}

/** A row with its badge, if it counts anything. */
function MenuRow(props: NavRowProps) {
  switch (props.item.id) {
    case "workspaceSettings":
      return <SettingsRow {...props} />;
    case "agents":
      return <AgentsRow {...props} />;
    case "skills":
      return <SkillsRow {...props} />;
    case "network":
      return <NetworkAccessRow {...props} />;
    default:
      return <NavRow {...props} />;
  }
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
  "absolute z-20 flex flex-col rounded-menu bg-popover p-1 text-popover-foreground shadow-pop";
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

/**
 * My teams by name, the first few with my role in each, and every team. Read
 * once the menu opens, not on every page; until then, or when the read fails,
 * the way to every team stands alone.
 */
function MenuTeams({ onFollow }: { readonly onFollow: () => void }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const captionId = useId();
  const mine = useQuery(myTeamsQuery(client)).data?.items;
  const teams = useQuery(teamsQuery(client)).data?.items;
  const { shown, more } = menuTeams(mine ?? []);
  const link = {
    role: "menuitem",
    "data-menu": "account",
    tabIndex: -1,
    onClick: onFollow,
  } as const;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, these are menu items
    <div role="group" aria-labelledby={captionId}>
      <Text
        as="div"
        id={captionId}
        variant="meta"
        className="flex gap-1 px-2 py-1.5"
      >
        {t("teams.menu.mine")}{" "}
        {mine ? <span className="tabular-nums">{mine.length}</span> : null}
      </Text>
      {mine?.length === 0 ? (
        <Text as="p" variant="meta" className="px-2 pb-1.5">
          {t("teams.menu.none")}
        </Text>
      ) : null}
      {shown.map((team) => (
        <MenuItem key={team.id} asChild>
          <Link to="/teams" search={{ team: team.id }} {...link}>
            <Users aria-hidden="true" className={MENU_ICON} />
            <span className="min-w-0 truncate">{team.name}</span>
            <Text as="span" variant="meta" className="ml-auto shrink-0">
              <span className="sr-only"> · </span>
              {t(TEAM_ROLE_LABEL[team.role])}
            </Text>
          </Link>
        </MenuItem>
      ))}
      {more > 0 ? (
        <MenuItem asChild>
          <Link to="/teams" {...link}>
            <Ellipsis aria-hidden="true" className={MENU_ICON} />
            {t("teams.menu.more", { count: more })}
          </Link>
        </MenuItem>
      ) : null}
      <MenuItem asChild>
        <Link to="/teams" {...link}>
          <ListIcon strokeWidth={2} className={MENU_ICON} />
          {t("teams.menu.all")}
          {teams ? (
            <Text as="span" variant="meta" className="ml-auto tabular-nums">
              <span className="sr-only"> · </span>
              {teams.length}
            </Text>
          ) : null}
        </Link>
      </MenuItem>
    </div>
  );
}

/** The person's row and the account menu it opens. */
function UserMenu({
  logout,
  onNavigate,
}: {
  readonly logout: { readonly pending: boolean; readonly run: () => void };
  readonly onNavigate: () => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const me = useMe();
  const roleLabel = useOwnRoleLabel();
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
      className="min-w-0"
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
          // Below md under the foot, at its width, over the page: a side
          // with one row leaves no room above the person's row. From md it
          // hangs from the sidebar's box: 4 above the person's row (the
          // box's 8 and the row's 32 from its bottom), 8 in from its left,
          // as wide as the open sidebar less its two 8s, also over the
          // folded one.
          className={cn(
            MENU_CARD,
            "inset-x-0 top-full mt-1 md:top-auto md:right-auto md:bottom-11 md:left-2 md:mt-0 md:w-[calc(var(--werft-layout-sidebar-width)-2*var(--werft-space-2))]",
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
          <MenuTeams onFollow={followLink} />
          <hr className={MENU_RULE} />
          <MenuItem asChild>
            <Link
              to="/account"
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              {/* Lucide's stroke, like the menu's other icons. */}
              <SettingsIcon strokeWidth={2} className={MENU_ICON} />
              {t("menu.account")}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <Link
              to="/account"
              hash="linked-accounts"
              activeOptions={{ includeHash: true }}
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              <LinkIcon aria-hidden="true" className={MENU_ICON} />
              {t("menu.linkedAccounts")}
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
              to="/account"
              hash="api-keys"
              activeOptions={{ includeHash: true }}
              role="menuitem"
              data-menu="account"
              tabIndex={-1}
              onClick={followLink}
            >
              <KeyRound aria-hidden="true" className={MENU_ICON} />
              {t("menu.personalKeys")}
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
              // focus returns to the row it opened from.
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
      {/* A row like the list's: the avatar, the name, the role at its end.
          Folded, the avatar alone. No aria-label: the name must begin with
          the text people see (WCAG 2.5.3). */}
      <AppNavItem
        ref={triggerRef}
        id={triggerId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
        icon={<MyAvatar />}
        end={
          roleLabel ? (
            <span className="text-subtle-foreground">
              {/* Heard between the name and the role. */}
              <span className="sr-only"> · </span>
              {roleLabel}
            </span>
          ) : undefined
        }
        // The address is in the menu's head; on the row it shows on hover.
        title={me?.user?.email ?? name}
        className="aria-expanded:bg-sidebar-accent"
      >
        {name}
      </AppNavItem>
    </section>
  );
}
