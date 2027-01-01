import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import {
  type ErrorComponentProps,
  Link,
  Outlet,
  useRouter,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { ApiError, isApiError, unwrap } from "@werft-ai/client";
import { queryScopeOf, sessionQuery } from "@werft-ai/core";
import {
  QueryScopeProvider,
  useConsoleStream,
  useWerft,
} from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  APP_NAV_BESIDE,
  cn,
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  PageBreadcrumb,
  PageBreadcrumbLink,
  PageBreadcrumbProvider,
  PageFrame,
  PageIconProvider,
  PhoneHeader,
  PhoneHeaderButton,
  PhoneTab,
  PhoneTabBar,
  RefusalNote,
  SkipLink,
  useMediaQuery,
} from "@werft-ai/ui";
import { Bot, ChevronLeft, Inbox, List, Menu, SquarePen } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { assistantQuery } from "../api/assistant.ts";
import { dmAgentQuery } from "../api/dm-agent.ts";
import { agentQuery, agentsQuery } from "../api/queries.ts";
import { useCan, useMe, useScopeReason } from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import { useLeaveSignedOut } from "../auth/signed-out.ts";
import { agentPageOf } from "../components/agent-menu.tsx";
import { AppSidebar } from "../components/app-sidebar.tsx";
import { InstallationNotices } from "../components/installation-notices.tsx";
import { MAIN_CONTENT_ID, Main } from "../components/main.tsx";
import { NewConversation } from "../components/new-conversation.tsx";
import { PhoneHeaderSlotProvider } from "../components/phone-header-slot.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useTabTitle } from "../components/tab-title.ts";
import { applyTheme, storedTheme } from "../components/theme.ts";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { WindowSteps } from "../components/window-steps.tsx";
import {
  CARRY_PATH,
  isAccountPath,
  isWorkPath,
  SESSION_PATH,
  startsConversations,
  useInboxCount,
  useWorkAgents,
} from "../components/work-nav.tsx";
import {
  errorKey,
  LOCALE_NAMES,
  LOCALES,
  type Locale,
  type MessageKey,
  useI18n,
} from "../i18n/i18n.tsx";
import { useSavedLocale } from "../i18n/saved-locale.ts";
import {
  isSettingsPath,
  keepsSettingsColumn,
  listedScreenAt,
  type NavGroup,
  type NavItem,
  navItemFor,
  useNavGroups,
  useWorkspaceSettingsNavGroups,
} from "../menu/menus.ts";
import { SCREENS } from "../menu/screens.ts";
import { useAppServices } from "../services.tsx";
import { AGENT_TAB_LABEL } from "./agent-detail/navigation.ts";
import { routineRunsQuery } from "./agent-detail/routines.tsx";
import { threadTitle } from "./dm-state.ts";
import { useOpenThread } from "./dm-talk-data.ts";

export function RootLayout() {
  const { t } = useI18n();
  const authed = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.routeId === "/authed"),
  });
  useLayoutEffect(() => applyTheme(storedTheme()), []);
  useFocusOnPageChange();
  useTabTitle();
  return (
    <div className="group/root flex min-h-dvh flex-col">
      <SkipLink href={`#${MAIN_CONTENT_ID}`}>
        {t("common.skipToContent")}
      </SkipLink>
      {/* On an AuthPage this spacer and the footer split the spare height,
          so the page sits in the middle of the viewport and, once taller,
          scrolls from its top. Other public screens keep to the top. Both
          grow from a 0px basis with no padding of their own: the root's
          height is indefinite, so a 0% basis would fall back to content. */}
      {authed ? null : (
        <div className="hidden grow basis-0 group-has-[>.auth-page]/root:block" />
      )}
      <WindowSteps>
        <ToastProvider dismissLabel={t("common.dismiss")}>
          <LeftBehind />
          <Outlet />
        </ToastProvider>
      </WindowSteps>
      {authed ? null : (
        <footer className="mt-auto flex justify-end group-has-[>.auth-page]/root:grow group-has-[>.auth-page]/root:basis-0 group-has-[>.auth-page]/root:items-end">
          <div className="p-4">
            <LocaleSwitch />
          </div>
        </footer>
      )}
    </div>
  );
}

/**
 * A write refused after its screen was left: nothing there is left to say so.
 * In general words, as the screen's own went with it.
 */
function LeftBehind() {
  const { t } = useI18n();
  const notify = useNotify();
  const services = useAppServices();
  useEffect(() => {
    services.onLeftBehind = (error) =>
      notify(t(errorKey(isApiError(error) ? error.code : "")), {
        tone: "error",
      });
    return () => {
      services.onLeftBehind = () => {};
    };
  }, [services, notify, t]);
  return null;
}

/**
 * A move to another page puts focus on its h1, or on <main> without one, so
 * the next Tab and a screen reader start there rather than at the document's
 * top. Not on the first load, not when only the search (but for an agent's
 * page, which it names) or hash changes, and
 * not when something else took focus while the page changed (a dialog, a
 * notice) or focus sits in a menu or dialog still open (back pressed from
 * the account menu). <main> itself counts as untaken: links whose menu
 * closes park focus there on the way.
 */
function useFocusOnPageChange() {
  const router = useRouter();
  const before = useRef<Element | null>(null);
  useEffect(() => {
    // The router follows a redirect with a replace while the first
    // navigation is still pending; the focus to compare against is the one
    // from before that first navigation. Any other move, such as a second
    // link followed while the first page loads, starts over. The app's own
    // replace navigations start from a page already shown, not mid-load.
    let pending = false;
    const offHistory = router.history.subscribe(({ action }) => {
      if (pending && action.type === "REPLACE") return;
      before.current = document.activeElement;
      pending = true;
    });
    const offResolved = router.subscribe("onResolved", () => {
      pending = false;
    });
    return () => {
      offHistory();
      offResolved();
    };
  }, [router]);
  // After the render the resolved path commits, not on the router's
  // onRendered: ShellMain swaps the page's frame in that render, which
  // remounts a title focused any earlier.
  const pathname = useRouterState({
    select: ({ resolvedLocation: at }) =>
      at && `${at.pathname} ${agentPageOf(at)?.tab ?? ""}`,
  });
  const shown = useRef(pathname);
  useEffect(() => {
    const last = shown.current;
    shown.current = pathname;
    if (last === undefined || last === pathname) return;
    const main = document.getElementById(MAIN_CONTENT_ID);
    const active = document.activeElement;
    const taken =
      active !== null &&
      active !== before.current &&
      active !== document.body &&
      active !== main &&
      active.isConnected;
    const open = active?.closest(
      '[role="menu"], [role="dialog"], [role="alertdialog"]',
    );
    if (taken || open || !main) return;
    const target = main.querySelector<HTMLElement>("h1") ?? main;
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
    // The page's scroll stays where the router left it.
    target.focus({ preventScroll: true });
  }, [pathname]);
}

function LocaleSwitch() {
  const { t, locale, setLocale } = useI18n();
  return (
    <Field orientation="horizontal" className="w-auto gap-2">
      {/* Each choice is its language's own name. */}
      <FieldLabel className="sr-only">{t("common.language")}</FieldLabel>
      <NativeSelect
        value={locale}
        onChange={(event) => setLocale(event.target.value as Locale)}
      >
        {LOCALES.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {LOCALE_NAMES[value]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

// The router opens it with a trailing slash too.
const AGENT_PATH = /^\/agents\/([^/]+)\/?$/;
const ROUTINE_PATH = /^\/agents\/([^/]+)\/routines\/([^/]+)\/?$/;

export function AuthedLayout() {
  const me = useMe();
  const scope = me ? queryScopeOf(me) : null;
  // Everything below caches under who is signed in; until that is known
  // there is nothing of theirs to show.
  if (!scope) return null;
  return (
    <QueryScopeProvider scope={scope}>
      <AuthedShell />
    </QueryScopeProvider>
  );
}

function AuthedShell() {
  const { t } = useI18n();
  const localeRefused = useSavedLocale();
  // One stream per tab: the waiting badge, the inbox and the session lists
  // take what others change from it before their own next read. Here and
  // nowhere else: the shell mounts again on every sign-in, so a stream a
  // refusal ended opens again with it.
  useConsoleStream(useCan("sessions:read"));
  const groups = useNavGroups();
  const { client } = useWerft();
  const leaveSignedOut = useLeaveSignedOut();
  const sidebarId = useId();
  const logout = useMutation<unknown, ApiError>({
    // A 401 means the session is already gone, which is what was asked.
    meta: { public: true },
    mutationFn: () =>
      unwrap(client.POST("/v1/auth/logout")).catch((error: unknown) => {
        if (!isApiError(error, "UNAUTHORIZED")) throw error;
      }),
    onSuccess: leaveSignedOut,
  });
  const run = { pending: logout.isPending, run: () => logout.mutate() };
  const pathname = usePathname();
  const head = usePhoneHead(groups, pathname);
  const threadHead = useThreadHead(pathname);
  const icon = usePageIcon(pathname);
  useTabTitle(head.title);
  // Drawn on a phone only, not merely hidden from md: the tabs would repeat
  // the sidebar's rows by name in the document.
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [phoneSlot, setPhoneSlot] = useState<HTMLElement | null>(null);
  // Agents are drawn by the characters this list holds, on every screen.
  useQuery(agentsQuery(client));
  const tabs =
    phone &&
    ![SESSION_PATH, CARRY_PATH, DM_AGENT_PATH, HIDDEN_STEP_PATH].some((path) =>
      path.test(pathname),
    );

  return (
    // Phone header, sidebar, main, phone tabs in reading order. Below md
    // there is no sidebar: the header line is on top and the tab line at the
    // foot, its "More" holding what the sidebar would. From md both lines
    // are gone and the grid puts the sidebar beside the page. The first
    // column is as wide as the sidebar draws itself, open or folded, so the
    // page moves with it while it folds.
    <LogoutContext.Provider value={run}>
      <div className="flex flex-1 flex-col md:grid md:grid-cols-[auto_minmax(0,1fr)]">
        {phone ? (
          <ShellPhoneHeader
            head={threadHead ?? head}
            icon={head.own ? icon : null}
            slotRef={setPhoneSlot}
            // A phone's header starts a new conversation on the work side's
            // screens, the agent roster too, as the design draws it: it has
            // no sidebar to hold the button. The account page and the teams
            // are settings, where the design draws none.
            work={threadHead === null && startsConversations(pathname)}
          />
        ) : null}
        <AppSidebar
          id={sidebarId}
          openBelowMd={false}
          groups={groups}
          onNavigate={() => {}}
          logout={run}
        />
        <ShellMain pathname={pathname} titled={phone && head.own} tabs={tabs}>
          <RefusalNote>{localeRefused && t(localeRefused)}</RefusalNote>
          {logout.error ? (
            <RefusalNote>
              {t("common.logoutFailed")} {t(errorKey(logout.error.code))}
            </RefusalNote>
          ) : null}
          <PageBreadcrumbProvider breadcrumb={<PageTrail groups={groups} />}>
            <PageIconProvider icon={icon}>
              <PhoneHeaderSlotProvider value={phone ? phoneSlot : null}>
                <Outlet />
              </PhoneHeaderSlotProvider>
            </PageIconProvider>
          </PageBreadcrumbProvider>
        </ShellMain>
        {tabs ? <ShellPhoneTabs pathname={pathname} /> : null}
      </div>
    </LogoutContext.Provider>
  );
}

const LogoutContext = createContext<{
  readonly pending: boolean;
  readonly run: () => void;
}>({ pending: false, run: () => {} });

/** The shell's one logout, for a page that offers it too (the phone's "More"). */
export function useShellLogout() {
  return useContext(LogoutContext);
}

// The conversation screens fill the phone; they have their own way back and
// no tab line under the message box.
const DM_AGENT_PATH = /^\/dm\/([^/]+)\/?$/;
const DM_LIST_PATH = /^\/dm\/?$/;

// Under these items every address is a tab of one page, under the item's
// title, not a screen of its own.
const ONE_PAGE_ITEMS =
  /^\/(?:members|operations|package-security|settings\/workspace\/integrations|agents\/(?:ownerless|slack-approvals)|sessions\/hidden|achievements\/rules)(?:\/|$)/;

/**
 * What a title has before it: an agent's face, or the logo of the service a
 * page connects. No other page has a picture there.
 */
function usePageIcon(pathname: string): ReactNode {
  const { client } = useWerft();
  const tab = useAgentTab();
  const agentId = AGENT_PATH.exec(pathname)?.[1];
  const ofAgent = agentId !== undefined && agentId !== "new";
  // Read from the cache the screen fills.
  const read = useQuery({
    ...agentQuery(client, ofAgent ? agentId : ""),
    enabled: false,
  });
  if (ofAgent && tab === "overview")
    return read.data && !read.isError ? (
      <AgentFace agent={read.data.agent} />
    ) : null;
  const screen = ofAgent ? tab : listedScreenAt(pathname);
  if (screen !== "slack" && screen !== "github") return null;
  const Logo = SCREENS[screen].icon;
  return <Logo aria-hidden="true" />;
}

const HIDDEN_CONVERSATION_PATH = /^\/sessions\/hidden\/[^/]+/;
// Their buttons stand at the screen's foot, where the tabs would be.
const HIDDEN_STEP_PATH = /^\/sessions\/hidden\/(?:new|[^/]+\/delete)\/?$/;

interface PhoneHead {
  /** The words on the line: the page's title, or the list a screen is under. */
  readonly title?: string;
  /** Beside the title, whose page it is. */
  readonly sub?: string;
  /** The page is an item's own, so its h1 says what the line says. */
  readonly own: boolean;
  readonly back?:
    | NavItem["to"]
    | "/dm"
    | "/more"
    | "/more/settings"
    | "/my-sessions"
    | { readonly session: string }
    /** An agent's overview. */
    | { readonly agent: string }
    /** An agent's routines. */
    | { readonly routinesOf: string }
    /** The person's own talk with an agent, or the list of its threads. */
    | { readonly talkWith: string; readonly threads: boolean };
}

function phoneBackLink(back: NonNullable<PhoneHead["back"]>) {
  if (typeof back === "string") return { to: back } as const;
  if ("session" in back)
    return { to: "/sessions/$id", params: { id: back.session } } as const;
  if ("talkWith" in back)
    return {
      to: "/dm/$agentId",
      params: { agentId: back.talkWith },
      search: back.threads ? { threads: true } : {},
    } as const;
  if ("agent" in back)
    return {
      to: "/agents/$id",
      params: { id: back.agent },
      search: {},
    } as const;
  return {
    to: "/agents/$id",
    params: { id: back.routinesOf },
    search: { tab: "routines" },
  } as const;
}

/** A settings page leads back to the phone's list of them. */
function settingsBack(pathname: string): "/more" | "/more/settings" {
  return isSettingsPath(pathname) ? "/more/settings" : "/more";
}

/**
 * What a phone's header line says. An item's own page has its title there,
 * the h1's words; the owner side's and the settings' lead back to "More",
 * where the phone reaches them. A screen under an item names that item's
 * list and leads back to it, its own title staying in the page.
 */
function usePhoneHead(
  groups: readonly NavGroup[],
  pathname: string,
): PhoneHead {
  const { t } = useI18n();
  const settings = useWorkspaceSettingsNavGroups();
  const { client } = useWerft();
  const sessionId = SESSION_PATH.exec(pathname)?.[1];
  // Read from the cache the session screen fills, as the trail does.
  const sessionRead = useQuery({
    ...sessionQuery(client, sessionId ?? ""),
    enabled: false,
  });
  const agents = useQuery({ ...agentsQuery(client), enabled: false });
  const assistant = useQuery({ ...assistantQuery(client), enabled: false }).data
    ?.assistant;
  const talkId = DM_AGENT_PATH.exec(pathname)?.[1];
  const talked = useQuery({
    ...dmAgentQuery(client, talkId ?? ""),
    enabled: false,
  }).data;
  const managedId = AGENT_PATH.exec(pathname)?.[1];
  const managed = useQuery({
    ...agentQuery(client, managedId === "new" ? "" : (managedId ?? "")),
    enabled: false,
  });
  const [, routinesOf, routineId] = ROUTINE_PATH.exec(pathname) ?? [];
  const routine = useInfiniteQuery({
    ...routineRunsQuery(client, routineId ?? ""),
    enabled: false,
  });
  const agentTab = useAgentTab();
  if (managed.data && !managed.isError) {
    const { id, name } = managed.data.agent;
    return agentTab === "overview"
      ? { title: name, own: true, back: "/agents" }
      : {
          title: t(AGENT_TAB_LABEL[agentTab]),
          sub: name,
          own: true,
          back: { agent: id },
        };
  }
  if (managedId === "new")
    return { title: t("agents.newTitle"), own: true, back: "/agents" };
  if (managedId === "assistant")
    return { title: t("assistant.name"), own: true, back: "/agents" };
  const routineName = routine.data?.pages[0]?.routine.name;
  if (routinesOf && routineName && !routine.isError)
    return { title: routineName, own: true, back: { routinesOf } };
  if (sessionId !== undefined) {
    // A session's line says its title and leads back to the person's own
    // sessions, as the design draws it; untitled, unread or failed, that
    // list's name stands in.
    const title = sessionRead.isError ? null : sessionRead.data?.title;
    return {
      title: title ?? t("menu.mySessions"),
      own: false,
      back: "/my-sessions",
    };
  }
  const carriedId = CARRY_PATH.exec(pathname)?.[1];
  if (carriedId !== undefined) {
    return {
      title: t("sessionCarry.title"),
      own: true,
      back: { session: carriedId },
    };
  }
  if (/^\/more\/?$/.test(pathname)) {
    return { title: t("shell.tab.more"), own: true };
  }
  if (/^\/more\/settings\/?$/.test(pathname)) {
    return { title: t("menu.workspaceSettings"), own: true, back: "/more" };
  }
  // On either side's menu, the phone reaches the teams from "More".
  if (/^\/teams\/?$/.test(pathname)) {
    return { title: t("menu.teams"), own: true, back: "/more" };
  }
  // Nor is the account page, with its key forms and the accounts' callbacks.
  if (isAccountPath(pathname)) {
    const own = /^\/account\/?$/.test(pathname);
    return { title: t("menu.account"), own, back: own ? "/more" : "/account" };
  }
  const work = groups[0];
  // The settings come first: the owner side's "Workspace settings" row and the
  // settings' "General" share an address, and the line says the page's own
  // word, as its h1 does.
  const here = navItemFor([...settings, ...groups], pathname);
  // The conversations are no row of the nav (the work side draws them), so
  // the h1's own word stands for them: the agent roster at /dm says the
  // agents' tab, and a conversation leads back to it.
  if (DM_LIST_PATH.test(pathname)) {
    return { title: t("shell.tab.agents"), own: true };
  }
  // Nor are the person's own sessions.
  if (/^\/my-sessions\/?$/.test(pathname)) {
    return { title: t("menu.mySessions"), own: true };
  }
  if (talkId !== undefined) {
    // Read from the cache the screen fills, as a session's title is.
    const name =
      assistant?.id === talkId
        ? t("assistant.mine")
        : (agents.data?.items.find((item) => item.id === talkId) ?? talked)
            ?.name;
    return { title: name ?? t("dm.title"), own: true, back: "/dm" };
  }
  if (HIDDEN_CONVERSATION_PATH.test(pathname)) {
    return {
      title: t("menu.hiddenConversations"),
      own: false,
      back: "/sessions/hidden",
    };
  }
  // A page no item names for this person still leads back to where the
  // phone reaches the owner side, unless it is the work side's.
  if (!here) {
    return isWorkPath(pathname)
      ? { own: false }
      : { own: false, back: settingsBack(pathname) };
  }
  const own =
    pathname === here.item.to ||
    pathname === `${here.item.to}/` ||
    ONE_PAGE_ITEMS.test(pathname);
  const title = t(here.item.label);
  if (!own) return { title, own, back: here.item.to };
  return here.group === work
    ? { title, own }
    : { title, own, back: settingsBack(pathname) };
}

/**
 * What the line says while a thread of a talk, or their list, covers it; null
 * otherwise. It leads back one step: to the list a thread was opened from, or
 * to the talk.
 */
function useThreadHead(pathname: string): PhoneHead | null {
  const { t } = useI18n();
  const agentId = DM_AGENT_PATH.exec(pathname)?.[1] ?? "";
  const { topic, threads } = useSearch({ strict: false });
  const { thread } = useOpenThread(agentId, topic ?? null, false);
  if (agentId === "" || (topic === undefined && threads !== true)) return null;
  return {
    title: thread ? threadTitle(t, thread) : t("dm.talk.threads"),
    own: true,
    back: {
      talkWith: agentId,
      threads: topic !== undefined && threads === true,
    },
  };
}

function ShellPhoneHeader({
  head,
  icon,
  work,
  slotRef,
}: {
  readonly head: PhoneHead;
  readonly icon: ReactNode;
  readonly work: boolean;
  /** Receives where a screen's own header button goes. */
  readonly slotRef: (element: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  return (
    <PhoneHeader
      back={
        head.back ? (
          <PhoneHeaderButton
            asChild={true}
            aria-label={t("shell.back")}
            title={t("shell.back")}
          >
            {/* The list above is not the page shown. */}
            <Link {...phoneBackLink(head.back)} activeOptions={{ exact: true }}>
              <ChevronLeft aria-hidden="true" />
            </Link>
          </PhoneHeaderButton>
        ) : undefined
      }
      icon={icon}
      title={
        head.sub ? (
          <>
            {head.title}
            <span className="ml-3 font-normal text-description text-muted-foreground">
              {head.sub}
            </span>
          </>
        ) : (
          head.title
        )
      }
      actions={
        <>
          <span ref={slotRef} className="contents" />
          <ShellNewChat work={work} />
        </>
      }
    />
  );
}

function ShellNewChat({ work }: { readonly work: boolean }) {
  const { t } = useI18n();
  const reason = useScopeReason("sessions:write");
  const agents = useWorkAgents();
  return !work ? null : reason === undefined ? (
    <NewConversation
      agents={agents}
      trigger={
        <PhoneHeaderButton
          aria-label={t("shell.newChat")}
          title={t("shell.newChat")}
        >
          <SquarePen aria-hidden="true" />
        </PhoneHeaderButton>
      }
    />
  ) : (
    // Without the permission the pen stays and is off, saying why in
    // the words the sidebar's [New conversation] uses; a phone has no
    // hover, so the reason opens on a tap.
    <PhoneHeaderButton
      asChild={true}
      className="aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground"
      aria-label={t("shell.newChat")}
    >
      <ReasonButton reason={reason}>
        <SquarePen aria-hidden="true" />
      </ReasonButton>
    </PhoneHeaderButton>
  );
}

type PhoneTabId = "inbox" | "agents" | "sessions" | "more";

const PHONE_TABS: readonly {
  readonly id: PhoneTabId;
  readonly to: "/inbox" | "/dm" | "/my-sessions" | "/more";
  readonly label: MessageKey;
  readonly icon: typeof Inbox;
}[] = [
  { id: "inbox", to: "/inbox", label: "menu.inbox", icon: Inbox },
  { id: "agents", to: "/dm", label: "shell.tab.agents", icon: Bot },
  {
    id: "sessions",
    to: "/my-sessions",
    label: "shell.tab.sessions",
    icon: List,
  },
  { id: "more", to: "/more", label: "shell.tab.more", icon: Menu },
];

/** The tab a path belongs to: the work side's three, and "More" for the rest. */
export function phoneTabOf(pathname: string): PhoneTabId {
  if (/^\/inbox(?:\/|$)/.test(pathname)) return "inbox";
  if (/^\/dm(?:\/|$)/.test(pathname)) return "agents";
  if (/^\/my-sessions(?:\/|$)/.test(pathname)) return "sessions";
  return "more";
}

function ShellPhoneTabs({ pathname }: { readonly pathname: string }) {
  const { t } = useI18n();
  const inbox = useInboxCount();
  const current = phoneTabOf(pathname);
  return (
    <PhoneTabBar aria-label={t("shell.tabs")}>
      {PHONE_TABS.map((tab) => {
        const count = tab.id === "inbox" ? inbox : undefined;
        return (
          <PhoneTab
            key={tab.id}
            asChild={true}
            icon={<tab.icon aria-hidden="true" />}
            current={tab.id === current}
            count={count ? `${count.count}${count.more ? "+" : ""}` : undefined}
            countLabel={
              count
                ? t(
                    count.more
                      ? "shell.inboxWaitingMore"
                      : "shell.inboxWaiting",
                    {
                      count: count.count,
                    },
                  )
                : undefined
            }
            countTone="attention"
          >
            <Link
              to={tab.to}
              // The current tab is this shell's to say: "More" stands for
              // every owner page, and a link marks only its own address.
              aria-current={tab.id === current ? "page" : undefined}
            >
              {t(tab.label)}
            </Link>
          </PhoneTab>
        );
      })}
    </PhoneTabBar>
  );
}

// The screen on show: while the next one loads, the leaving page keeps its
// own trail instead of losing it under its title.
function usePathname() {
  return useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
}

/** The page of an agent on show, by the same location as `usePathname`. */
function useAgentTab() {
  return useRouterState({
    select: (state) =>
      agentPageOf(state.resolvedLocation ?? state.location)?.tab ?? "overview",
  });
}

/**
 * Whether the address is a screen under a sidebar item, not the item's own
 * list, that has its title: a session or an agent the screen has read, or the
 * new-agent form or the assistant's settings. Read from the cache the screen fills, so the trail asks for
 * nothing.
 */
function useLeafShown(pathname: string): boolean {
  const { client } = useWerft();
  const sessionId = SESSION_PATH.exec(pathname)?.[1];
  const agentId = AGENT_PATH.exec(pathname)?.[1];
  const sessionRead = useQuery({
    ...sessionQuery(client, sessionId ?? ""),
    enabled: false,
  });
  const agentRead = useQuery({
    ...agentQuery(client, agentId === "new" ? "" : (agentId ?? "")),
    enabled: false,
  });
  if (agentId === "new" || agentId === "assistant") return true;
  // A refetch that failed keeps the old data; the screen has dropped it (a
  // share taken back, a deletion) and shows its own way back, so the trail
  // goes too.
  const read = sessionId !== undefined ? sessionRead : agentRead;
  return !read.isError && read.data !== undefined;
}

/**
 * The way up from the page, for the line above its title. A sidebar item's own
 * page has none: its title already says where it is.
 */
function PageTrail({ groups }: { readonly groups: readonly NavGroup[] }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const here = navItemFor(groups, pathname);
  const leaf = useLeafShown(pathname);
  const agent = useTrailAgent(pathname);
  if (isSettingsPath(pathname)) {
    // On every settings page, also on one the viewer's settings list leaves
    // out but lets them read by address. Words, not a link: the settings are
    // no page of their own.
    return (
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        {t("menu.workspaceSettings")}
      </PageBreadcrumb>
    );
  }
  if (!leaf) return null;
  // A session is opened from the work side; it leads back to the person's own.
  if (SESSION_PATH.test(pathname)) {
    return (
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        <PageBreadcrumbLink asChild>
          <Link to="/my-sessions">{t("menu.mySessions")}</Link>
        </PageBreadcrumbLink>
      </PageBreadcrumb>
    );
  }
  if (!here) return null;
  // A screen under an item leads back to the item's list, in the sidebar
  // item's own words.
  return (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        {/* The list is above this page, not this page. */}
        <Link to={here.item.to} activeOptions={{ exact: true }}>
          {t(here.item.label)}
        </Link>
      </PageBreadcrumbLink>
      {agent ? (
        <PageBreadcrumbLink asChild>
          <Link
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{}}
            activeOptions={{ exact: true, includeSearch: true }}
          >
            {agent.name}
          </Link>
        </PageBreadcrumbLink>
      ) : null}
    </PageBreadcrumb>
  );
}

/** The agent whose overview is above the page on show; none on the overview. */
function useTrailAgent(pathname: string) {
  const { client } = useWerft();
  const id = AGENT_PATH.exec(pathname)?.[1];
  const read = useQuery({ ...agentQuery(client, id ?? ""), enabled: false });
  return useAgentTab() === "overview" || read.isError
    ? undefined
    : read.data?.agent;
}

function ShellMain({
  pathname,
  titled,
  tabs,
  children,
}: {
  /** The screen on show (see `usePathname`). */
  readonly pathname: string;
  /** The phone's header line says the page's title. */
  readonly titled: boolean;
  /** The phone's tab line is under the page. */
  readonly tabs: boolean;
  readonly children: ReactNode;
}) {
  // A session's chat and a conversation fill the screen's height, so they
  // frame their own body; every other screen sits in the shared frame.
  // Read from the screen on show: switching the frame while the next one
  // loads would remount the leaving screen, which reads its queries again.
  const flush = [SESSION_PATH, CARRY_PATH, DM_AGENT_PATH].some((path) =>
    path.test(pathname),
  );
  const agentPage = useRouterState({
    select: (state) =>
      agentPageOf(state.resolvedLocation ?? state.location)?.tab,
  });
  return (
    <Main
      phoneTitled={titled}
      className={cn(
        "web-shell__main flex w-full min-w-0 flex-col bg-background md:col-start-2 md:row-start-1",
        // Below md the header's back button is the way up, so the line above
        // the title goes.
        "max-md:[&_[data-slot=page-breadcrumb]]:hidden",
        // The fixed tab line covers the page's last 56px; the frame's own
        // 16 and this 16 keep 32 above it, and what sticks to the screen's
        // foot stands on the line instead of under it.
        tabs &&
          "max-md:pb-[calc(var(--werft-layout-mobile-tabbar-height)+var(--werft-space-4))] max-md:[--werft-shell-foot:var(--werft-layout-mobile-tabbar-height)]",
      )}
    >
      <InstallationNotices />
      {flush ? (
        <div
          data-slot="page-flush"
          className="flex w-full min-w-0 flex-1 flex-col"
        >
          {children}
        </div>
      ) : (
        <PageFrame
          className="flex-1"
          fit={
            keepsSettingsColumn(pathname, agentPage) ? "settings" : undefined
          }
        >
          {children}
        </PageFrame>
      )}
    </Main>
  );
}

export function AuthedError({ error }: ErrorComponentProps) {
  const router = useRouter();
  if (isApiError(error, "FORBIDDEN")) {
    return (
      <Main className="mx-auto w-full max-w-md px-4 py-10">
        <StatusScreen kind="forbidden" />
      </Main>
    );
  }
  return (
    <Main className="mx-auto w-full max-w-md px-4 py-10">
      <StatusScreen
        kind="error"
        detail={
          error instanceof ApiError ? errorKey(error.code) : "error.UNKNOWN"
        }
        // reset() only clears the boundary; the failure is in beforeLoad,
        // which runs again only when the router reloads.
        onRetry={() => void router.invalidate()}
      />
    </Main>
  );
}
