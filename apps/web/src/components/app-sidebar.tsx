import { useQuery } from "@tanstack/react-query";
import { Link, useLinkProps, useRouterState } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  AppNav,
  AppNavFoot,
  AppNavGroup,
  AppNavHead,
  AppNavItem,
  type AppNavItemProps,
  AppNavList,
  AppNavTitle,
  MenuItem,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import {
  ArrowLeft,
  BookOpen,
  Ellipsis,
  ExternalLink,
  LayoutDashboard,
  LogIn,
  LogOut,
  User,
  Users,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { myTeamsQuery, teamsQuery } from "../api/queries.ts";
import { useMe, useOwnRoleLabel } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { KeyIcon, ListIcon, SettingsIcon } from "../menu/icons.tsx";
import {
  isSettingsPath,
  type NavItem,
  type NavScreens,
  rowAt,
  useWorkspaceSettingsNavGroups,
} from "../menu/menus.ts";
import {
  Holds,
  keepsParts,
  PartFlyout,
  PartRows,
  type PartScreen,
  usePart,
} from "../menu/parts.tsx";
import { menuTeams, TEAM_ROLE_LABEL } from "../routes/team-directory.tsx";
import { MyAvatar } from "./agent-avatar.tsx";
import { AgentNavList, useMenuAgent } from "./agent-menu.tsx";
import { useEgressRequestAttention } from "./egress-request-marker.tsx";
import { MAIN_CONTENT_ID } from "./main.tsx";
import { MenuSearch } from "./menu-search.tsx";
import { useSidebarFold } from "./sidebar-fold.ts";
import {
  type Attention,
  attentionOf,
  useSkillAttention,
} from "./skill-pending-marker.tsx";
import { WorkNavList } from "./work-nav.tsx";

export function AppSidebar({
  id,
  openBelowMd,
  screens,
  onNavigate,
  logout,
}: {
  readonly id: string;
  readonly openBelowMd: boolean;
  readonly screens: NavScreens;
  readonly onNavigate: () => void;
  readonly logout: { readonly pending: boolean; readonly run: () => void };
}) {
  const { t } = useI18n();
  const me = useMe();
  const fold = useSidebarFold();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // A settings page lists the settings pages in place of the menu, for those
  // who have any: the few a member may open by address leave the menu. The
  // teams are a settings page only for who has their row there.
  const settings = useWorkspaceSettingsNavGroups();
  const inSettings =
    isSettingsPath(pathname) &&
    settings.length > 0 &&
    rowAt(screens.work, pathname)?.id !== "teams";
  // So does the person's own account, whose parts are its menu.
  const inAccount = usePart()?.screen === "account";
  const list = useRowInSight(pathname);
  // An agent's pages list each other the same way.
  const agent = useMenuAgent();
  const back = agent
    ? ({ to: "/agents", label: "shell.backToAgents" } as const)
    : inSettings || inAccount
      ? ({ to: "/inbox", label: "shell.backToMenu" } as const)
      : null;
  const appName = t("common.appName");
  const workspace = me?.workspace?.name;
  return (
    // From md the sidebar stays beside the page in this box, and the account
    // menu hangs from the box, not from the sidebar: the sidebar cuts what
    // passes its edge while it folds, and the menu opens past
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
        <MenuSearch screens={screens} onNavigate={onNavigate} />
        {agent ? (
          <AgentNavList agent={agent} onNavigate={onNavigate} />
        ) : inSettings ? (
          <AppNavList ref={list} aria-label={t("nav.label")}>
            <AppNavTitle>{t("menu.workspaceSettings")}</AppNavTitle>
            {settings.map((group) => (
              <AppNavGroup key={group.label} label={t(group.label)} tight>
                {group.items.map((item) => (
                  <MenuRow key={item.id} item={item} onNavigate={onNavigate} />
                ))}
              </AppNavGroup>
            ))}
          </AppNavList>
        ) : inAccount ? (
          <AppNavList ref={list} aria-label={t("nav.label")}>
            <AppNavTitle>{t("menu.account")}</AppNavTitle>
            <PartRows
              screen="account"
              icons={[
                <User key="details" aria-hidden="true" />,
                <LogIn key="signIn" aria-hidden="true" />,
                <KeyIcon key="keys" />,
              ]}
            />
          </AppNavList>
        ) : (
          <>
            <WorkNavList label={t("nav.label")} onNavigate={onNavigate} />
            <FootRows items={screens.rest} onNavigate={onNavigate} />
          </>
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

/**
 * What people open now and then, always at the list's foot: the sessions, the
 * overview with the usage and the achievements under it while one of them is
 * open, and the settings. Whoever has no overview starts at the usage.
 */
function FootRows({
  items,
  onNavigate,
}: {
  readonly items: readonly NavItem[];
  readonly onNavigate: () => void;
}) {
  const { t } = useI18n();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const find = (id: NavItem["id"]) => items.find((item) => item.id === id);
  const home = find("home");
  const under = items.filter(
    ({ id }) => id === "usage" || id === "achievements",
  );
  const settings = find("workspaceSettings");
  const here = rowAt(items, pathname)?.id;
  const inFigures =
    here === "home" || here === "usage" || here === "achievements";
  const inSessions = /^\/(?:my-)?sessions(?:\/|$)/.test(pathname);
  const inRules = usePart()?.screen === "achievementRules";
  // Not a <Link>: one marks its address current by itself, and without an
  // overview the row under this one has the same address.
  const overview = useLinkProps({
    to: (home ?? under[0])?.to ?? "/",
    onClick: onNavigate,
  });
  return (
    <nav
      aria-label={t("shell.tab.more")}
      data-slot="app-nav-foot-rows"
      className="mt-2 flex flex-none flex-col"
    >
      <AppNavItem icon={<ListIcon aria-hidden="true" />} asChild={true}>
        <Link
          to="/my-sessions"
          aria-current={inSessions ? "page" : undefined}
          onClick={onNavigate}
        >
          {t("shell.tab.sessions")}
        </Link>
      </AppNavItem>
      <AppNavItem
        icon={<LayoutDashboard aria-hidden="true" />}
        end={<Holds open={inFigures} />}
        current={here === "home"}
        href={overview.href}
        onClick={overview.onClick as AppNavItemProps["onClick"]}
        aria-expanded={inFigures}
      >
        {t("menu.home")}
      </AppNavItem>
      {inFigures
        ? under.map((item) =>
            item.id === "achievements" && inRules ? (
              <PartedRow
                key={item.id}
                item={item}
                screen="achievementRules"
                name={t("menu.achievementRules")}
                onNavigate={onNavigate}
                className={UNDER}
              />
            ) : (
              <NavRow
                key={item.id}
                item={item}
                onNavigate={onNavigate}
                className={UNDER}
              />
            ),
          )
        : null}
      {settings ? (
        <SettingsRow item={settings} onNavigate={onNavigate} />
      ) : null}
    </nav>
  );
}

const UNDER = "pl-8 group-data-[collapsed=true]/app-nav:pl-2";

/** In a short window the list scrolls: keep the row on show in sight. */
function useRowInSight(pathname: string) {
  const list = useRef<HTMLElement>(null);
  const part = usePart()?.part.name;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
  useEffect(() => {
    list.current
      ?.querySelector("[aria-current=page]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [pathname, part]);
  return list;
}

/** A page kept in parts: their rows are under its own while it is open. */
function PartedRow({
  item,
  screen,
  name,
  onNavigate,
  className,
}: NavRowProps & {
  readonly screen: PartScreen;
  /** What the parts are of, where it is not what the row says. */
  readonly name?: string;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const open = usePart()?.screen === screen;
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // A page further in, such as the App being made, keeps the row lit.
  const further = !open && rowAt([item], pathname) !== undefined;
  const { collapsed } = useSidebarFold();
  // Not a <Link>: one marks its address current by itself, and the row under
  // it is the one on show.
  const link = useLinkProps({ to: item.to, onClick: onNavigate });
  const icon = <item.icon aria-hidden="true" />;
  if (collapsed)
    return (
      <PartFlyout
        screen={screen}
        name={name ?? t(item.label)}
        icon={icon}
        further={further}
        className={className}
      />
    );
  return (
    <>
      <AppNavItem
        icon={icon}
        end={<Holds open={open} />}
        current={further}
        href={link.href}
        onClick={link.onClick as AppNavItemProps["onClick"]}
        aria-expanded={open}
        className={className}
      >
        {t(item.label)}
      </AppNavItem>
      <PartRows screen={screen} className={className ? "pl-14" : "pl-8"} />
    </>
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
    | "className"
    | "count"
    | "countFolded"
    | "countLabel"
    | "countTone"
    | "end"
    | "title"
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
}: NavRowProps &
  Pick<AppNavItemProps, "end"> & { readonly attention: Attention }) {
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

/** The one row for every settings page adds up what waits on them. */
function SettingsRow(props: NavRowProps) {
  const attention = attentionOf([
    useSkillAttention(),
    useEgressRequestAttention(),
  ]);
  return <CountedRow {...props} end={<Holds />} attention={attention} />;
}

/** A settings page's row with its badge, if it counts anything. */
function MenuRow(props: NavRowProps) {
  const { id } = props.item;
  const at = usePart();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // A page that turned out to have one part alone is a plain row.
  if (keepsParts(id) && (at?.screen === id || pathname !== props.item.to))
    return <PartedRow {...props} screen={id} />;
  switch (id) {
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

const MENU_ICON = "size-4 shrink-0 text-muted-foreground";
const MENU_RULE = "-mx-1 my-1 border-0 border-t";

function menuItems(root: HTMLElement | null) {
  return Array.from(
    root?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ??
      [],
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
  const { t, locale } = useI18n();
  const me = useMe();
  const roleLabel = useOwnRoleLabel();
  const [open, setOpen] = useState(false);
  const triggerId = useId();
  const menuId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const name = me?.user?.display_name ?? t("shell.account");

  useEffect(() => {
    if (!open) return;
    menuItems(sectionRef.current)[0]?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!sectionRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  // The followed item goes away with the menu; focus lands on the page.
  const followLink = () => {
    setOpen(false);
    onNavigate();
    document.getElementById(MAIN_CONTENT_ID)?.focus();
  };

  const onMenuKey = (event: KeyboardEvent) => {
    if (event.key === "Tab") setOpen(false);
    if (!ARROWS.includes(event.key)) return;
    event.preventDefault();
    moveFocus(menuItems(sectionRef.current), event.key);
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
          className="absolute inset-x-0 top-full z-20 mt-1 flex flex-col rounded-menu bg-popover p-1 text-popover-foreground shadow-pop md:top-auto md:right-auto md:bottom-11 md:left-2 md:mt-0 md:w-[calc(var(--werft-layout-sidebar-width)-2*var(--werft-space-2))]"
          onKeyDown={onMenuKey}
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
              tabIndex={-1}
              onClick={followLink}
            >
              {/* Lucide's stroke, like the menu's other icons. */}
              <SettingsIcon strokeWidth={2} className={MENU_ICON} />
              {t("menu.account")}
            </Link>
          </MenuItem>
          {/* The public site, not the API reference the API keys page links. */}
          <MenuItem asChild>
            <TextLink
              href={docsSiteUrl(locale)}
              target="_blank"
              newTabLabel={t("shell.docsNewTab")}
              role="menuitem"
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
