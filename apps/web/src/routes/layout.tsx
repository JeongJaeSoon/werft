import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import {
  defaultParseSearch,
  type ErrorComponentProps,
  Link,
  Outlet,
  useLocation,
  useRouter,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { ApiError, isApiError, unwrap } from "@werft-ai/client";
import { queryScopeOf, sessionQuery } from "@werft-ai/core";
import {
  QueryScopeProvider,
  UNDER_MENU,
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
  PagePartTitleContext,
  PhoneHeader,
  PhoneHeaderButton,
  PhonePlacesProvider,
  PhoneTab,
  PhoneTabBar,
  RefusalNote,
  SkipLink,
  useMediaQuery,
} from "@werft-ai/ui";
import { Bot, ChevronLeft, Inbox, LifeBuoy, List, Menu } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { assistantQuery } from "../api/assistant.ts";
import { dmAgentQuery } from "../api/dm-agent.ts";
import { agentQuery, agentsQuery } from "../api/queries.ts";
import { useCan, useMe } from "../auth/guard.tsx";
import { useLeaveSignedOut } from "../auth/signed-out.ts";
import { agentPageOf } from "../components/agent-menu.tsx";
import { AppSidebar } from "../components/app-sidebar.tsx";
import {
  isAssistantPath,
  useAssistantLink,
  useMyAssistant,
} from "../components/assistant.tsx";
import { InstallationNotices } from "../components/installation-notices.tsx";
import { ListBeforeProvider } from "../components/list-before.tsx";
import { MAIN_CONTENT_ID, Main } from "../components/main.tsx";
import { useUsableAgents } from "../components/outside-agents.ts";
import { PhoneHeaderSlotProvider } from "../components/phone-header-slot.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useTabTitle } from "../components/tab-title.ts";
import { applyTheme, storedTheme } from "../components/theme.ts";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { WindowSteps } from "../components/window-steps.tsx";
import {
  CARRY_PATH,
  isAccountPath,
  SESSION_PATH,
  useInboxCount,
} from "../components/work-nav.tsx";
import {
  errorKey,
  LOCALE_NAMES,
  LOCALES,
  type Locale,
  useI18n,
} from "../i18n/i18n.tsx";
import { useSavedLocale } from "../i18n/saved-locale.ts";
import {
  isSettingsPath,
  keepsSettingsColumn,
  listedScreenAt,
  type NavItem,
  type NavScreens,
  rowAt,
  useNavScreens,
  useWorkspaceSettingsNavGroups,
} from "../menu/menus.ts";
import {
  PartsProvider,
  partNamed,
  usePart,
  usePartTitle,
} from "../menu/parts.tsx";
import { SCREENS } from "../menu/screens.ts";
import { useAppServices } from "../services.tsx";
import { useAskedFile } from "./agent-detail/memory-files-data.ts";
import { AGENT_TAB_LABEL } from "./agent-detail/navigation.ts";
import { routineRunsQuery } from "./agent-detail/routines.tsx";
import { useAgentMcpTitle } from "./agent-detail/workspace-mcp-data.ts";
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
 * top. Not on the first load, not when only the search or the hash changes (but
 * for an agent's page or a part of a page, which they name), and not when something else took focus while the page changed (a dialog, a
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
    select: ({ resolvedLocation: at }) => {
      const page = at && agentPageOf(at);
      return (
        at &&
        `${at.pathname} ${page?.tab ?? partNamed(at)} ${page?.server ?? ""}`
      );
    },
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
      <ListBeforeProvider>
        <PartsProvider>
          <AuthedShell />
        </PartsProvider>
      </ListBeforeProvider>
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
  const screens = useNavScreens();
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
  const partTitle = usePartTitle();
  const head = usePartHead(usePhoneHead(screens, pathname), partTitle);
  const threadHead = useThreadHead(pathname);
  const icon = usePageIcon(pathname);
  useTabTitle(head.title);
  // Drawn on a phone only, not merely hidden from md: the tabs would repeat
  // the sidebar's rows by name in the document.
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [phoneSlot, setPhoneSlot] = useState<HTMLElement | null>(null);
  const [titlePlace, setTitlePlace] = useState<HTMLElement | null>(null);
  const [underPlace, setUnderPlace] = useState<HTMLElement | null>(null);
  const [tabsPlace, setTabsPlace] = useState<HTMLElement | null>(null);
  const places = useMemo(
    () =>
      phone
        ? {
            title: titlePlace,
            under: underPlace,
            actions: phoneSlot,
            tabs: tabsPlace,
          }
        : null,
    [phone, titlePlace, underPlace, phoneSlot, tabsPlace],
  );
  // Agents are drawn by the characters these lists hold, on every screen.
  useQuery(agentsQuery(client));
  useUsableAgents();
  // The assistant is a tab, so its talk keeps the tabs under it.
  const onAssistant = isAssistantPath(pathname, useMyAssistant()?.id);
  const tabs =
    phone &&
    ((onAssistant && threadHead === null) ||
      ![SESSION_PATH, CARRY_PATH, DM_AGENT_PATH].some((path) =>
        path.test(pathname),
      ));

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
            titleRef={setTitlePlace}
            underRef={setUnderPlace}
          />
        ) : null}
        <AppSidebar
          id={sidebarId}
          openBelowMd={false}
          screens={screens}
          onNavigate={() => {}}
          logout={run}
        />
        <ShellMain
          pathname={pathname}
          tabs={tabs}
          tabsRef={phone ? setTabsPlace : undefined}
        >
          <RefusalNote>{localeRefused && t(localeRefused)}</RefusalNote>
          {logout.error ? (
            <RefusalNote>
              {t("common.logoutFailed")} {t(errorKey(logout.error.code))}
            </RefusalNote>
          ) : null}
          <PagePartTitleContext.Provider value={partTitle}>
            <PageBreadcrumbProvider
              breadcrumb={<PageTrail screens={screens} />}
            >
              <PageIconProvider icon={icon}>
                <PhoneHeaderSlotProvider value={phone ? phoneSlot : null}>
                  <PhonePlacesProvider value={places}>
                    <Outlet />
                  </PhonePlacesProvider>
                </PhoneHeaderSlotProvider>
              </PageIconProvider>
            </PageBreadcrumbProvider>
          </PagePartTitleContext.Provider>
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

// `new` is a window over the list.
const HIDDEN_CONVERSATION_PATH = /^\/sessions\/hidden\/(?!new\/?$)[^/]+/;

interface PhoneHead {
  /** The words on the line: the page's title, or the list a screen is under. */
  readonly title?: string;
  /** Beside the title, whose page it is. */
  readonly sub?: string;
  /** The page is an item's own, so its h1 says what the line says. */
  readonly own: boolean;
  readonly back?:
    | NavItem["to"]
    | "/more"
    | "/more/settings"
    | "/my-sessions"
    | { readonly session: string }
    /** The screen's own address, from a part of it. */
    | { readonly whole: true }
    /** The address of the list a thread was opened from. */
    | { readonly list: string }
    /** A page of an agent, its overview without one. */
    | { readonly agent: string; readonly tab?: "memory" | "routines" | "mcp" }
    /**
     * The person's own talk with an agent, or the list of its threads; or the
     * agent's talk with its team.
     */
    | {
        readonly talkWith: string;
        readonly threads: boolean;
        readonly team?: true;
      };
}

function phoneBackLink(back: NonNullable<PhoneHead["back"]>) {
  if (typeof back === "string") return { to: back } as const;
  if ("whole" in back) return { to: ".", search: true, hash: "" } as const;
  if ("list" in back) {
    const { pathname, search } = new URL(back.list, location.origin);
    return {
      to: pathname as "/my-sessions",
      search: defaultParseSearch(search),
    } as const;
  }
  if ("session" in back)
    return { to: "/sessions/$id", params: { id: back.session } } as const;
  if ("talkWith" in back)
    return {
      to: "/dm/$agentId",
      params: { agentId: back.talkWith },
      search: {
        ...(back.team ? { tab: "team" as const } : {}),
        ...(back.threads ? { threads: true as const } : {}),
      },
    } as const;
  return {
    to: "/agents/$id",
    params: { id: back.agent },
    search: back.tab ? { tab: back.tab } : {},
  } as const;
}

/** Over a part of a page: its name beside the page's, and back to the page. */
function usePartHead(
  head: PhoneHead,
  partTitle: string | undefined,
): PhoneHead {
  const at = usePart();
  return {
    ...head,
    ...(partTitle && { title: partTitle }),
    ...(partTitle && head.title && { sub: head.title }),
    ...(at?.back && { back: { whole: true } }),
  };
}

/** A settings page leads back to the phone's list of them. */
function settingsBack(pathname: string): "/more" | "/more/settings" {
  return isSettingsPath(pathname) ? "/more/settings" : "/more";
}

/**
 * What a phone's header line says. An item's own page has its title there,
 * the h1's words; one without a tab at the foot leads back to "More", where
 * the phone reaches it. A screen under an item names that item's list and
 * leads back to it, its own title staying in the page.
 */
function usePhoneHead({ work, rest }: NavScreens, pathname: string): PhoneHead {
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
  const file = useAskedFile();
  const server = useAgentMcpTitle(managedId ?? "", useAgentServer());
  if (managed.data && !managed.isError) {
    const { id, name } = managed.data.agent;
    // The page's own title says which file it is.
    if (agentTab === "memory" && file !== null)
      return {
        title: t(AGENT_TAB_LABEL.memory),
        own: false,
        back: { agent: id, tab: "memory" },
      };
    return agentTab === "overview"
      ? { title: name, own: true, back: "/agents" }
      : {
          title: server ?? t(AGENT_TAB_LABEL[agentTab]),
          sub: name,
          own: true,
          back: server ? { agent: id, tab: "mcp" } : { agent: id },
        };
  }
  if (managedId === "new")
    return { title: t("agents.newTitle"), own: true, back: "/agents" };
  if (managedId === "assistant")
    return {
      title: t("assistant.settings"),
      own: true,
      ...(assistant?.usable && assistant.ready
        ? { back: { talkWith: assistant.id, threads: false } }
        : {}),
    };
  const routineName = routine.data?.pages[0]?.routine.name;
  if (routinesOf && routineName && !routine.isError)
    return {
      title: routineName,
      own: true,
      back: { agent: routinesOf, tab: "routines" },
    };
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
  // The account page, with its key forms and the accounts' callbacks.
  if (isAccountPath(pathname)) {
    const own = /^\/account\/?$/.test(pathname);
    return { title: t("menu.account"), own, back: own ? "/more" : "/account" };
  }
  // The settings come first: the menu's "Workspace settings" row and the
  // settings' "General" share an address, and the line says the page's own
  // word, as its h1 does.
  const pages = settings.flatMap(({ items }) => items);
  const here = rowAt([...pages, ...work, ...rest], pathname);
  if (talkId !== undefined) {
    // Read from the cache the screen fills, as a session's title is.
    const name = (
      agents.data?.items.find((item) => item.id === talkId) ?? talked
    )?.name;
    // The person's assistant has a tab of its own; the rest open from the list.
    return assistant?.id === talkId
      ? { title: t("assistant.mine"), own: true }
      : { title: name ?? t("dm.title"), own: true, back: "/agents" };
  }
  if (HIDDEN_CONVERSATION_PATH.test(pathname)) {
    return {
      title: t("menu.hiddenConversations"),
      own: false,
      back: "/sessions/hidden",
    };
  }
  // A PC has these as tabs of the agents; a phone opens them from the list's ⋯.
  const besideAgents = UNDER_MENU.find(
    ({ under, to }) => under === "agents" && pathname.startsWith(to),
  );
  if (besideAgents)
    return {
      title: t(`menu.${besideAgents.id}`),
      own: true,
      back: "/agents",
    };
  // A page no item names for this person still leads back to "More".
  if (!here) return { own: false, back: settingsBack(pathname) };
  const own =
    pathname === here.to ||
    pathname === `${here.to}/` ||
    ONE_PAGE_ITEMS.test(pathname);
  const title = t(here.label);
  if (!own) return { title, own, back: here.to };
  switch (here.id) {
    // These have a tab of their own at the foot.
    case "inbox":
    case "mySessions":
    case "agents":
      return { title, own };
    // The person's own come first, and lead to everyone's.
    case "sessions":
      return { title, own, back: "/my-sessions" };
    default:
      return {
        title,
        own,
        back: pages.includes(here) ? "/more/settings" : "/more",
      };
  }
}

/**
 * What the line says while a thread of a talk, or their list, covers it; null
 * otherwise. It leads back one step: to the list a thread was opened from, of
 * the talk or of sessions, or to the talk.
 */
function useThreadHead(pathname: string): PhoneHead | null {
  const { t } = useI18n();
  const agentId = DM_AGENT_PATH.exec(pathname)?.[1] ?? "";
  const { topic, threads, tab, session } = useSearch({ strict: false });
  const { thread } = useOpenThread(agentId, topic ?? null, false);
  const { client } = useWerft();
  const work = useQuery({
    ...sessionQuery(client, session ?? ""),
    enabled: false,
  }).data;
  const list = useLocation({ select: ({ state }) => state.listBefore });
  if (agentId === "") return null;
  if (tab === "team")
    return session === undefined
      ? null
      : {
          title: work?.title ?? t("dm.talk.threads"),
          own: true,
          back: list
            ? { list }
            : { talkWith: agentId, threads: false, team: true },
        };
  if (topic === undefined && threads !== true) return null;
  return {
    title: thread ? threadTitle(t, thread) : t("dm.talk.threads"),
    own: true,
    back:
      list && topic !== undefined
        ? { list }
        : {
            talkWith: agentId,
            threads: topic !== undefined && threads === true,
          },
  };
}

function ShellPhoneHeader({
  head,
  icon,
  slotRef,
  titleRef,
  underRef,
}: {
  readonly head: PhoneHead;
  readonly icon: ReactNode;
  /** Receives where a screen's own header button goes. */
  readonly slotRef: (element: HTMLElement | null) => void;
  /** Receives where a page under this one's list says its own title. */
  readonly titleRef: (element: HTMLElement | null) => void;
  /** Receives where a page puts a quiet line under its title. */
  readonly underRef: (element: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  return (
    <PhoneHeader
      underRef={underRef}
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
        ) : head.own ? (
          head.title
        ) : (
          // Its own title once the page is drawn, its list's until then.
          <>
            <span ref={titleRef} className="peer/title empty:hidden" />
            <span className="peer-[:not(:empty)]/title:hidden">
              {head.title}
            </span>
          </>
        )
      }
      actions={<span ref={slotRef} data-slot="phone-header-actions" />}
    />
  );
}

type PhoneTabId = "inbox" | "agents" | "assistant" | "sessions" | "more";

const PHONE_TABS = [
  { id: "inbox", to: "/inbox", label: "menu.inbox", icon: Inbox },
  { id: "agents", to: "/agents", label: "menu.agents", icon: Bot },
  { id: "assistant", label: "assistant.short", icon: LifeBuoy },
  {
    id: "sessions",
    to: "/my-sessions",
    label: "shell.tab.sessions",
    icon: List,
  },
  { id: "more", to: "/more", label: "shell.tab.more", icon: Menu },
] as const;

/** The tab a path belongs to: "More" for what has none of its own. */
export function phoneTabOf(
  pathname: string,
  assistantId?: string | undefined,
): PhoneTabId {
  if (isAssistantPath(pathname, assistantId)) return "assistant";
  if (/^\/inbox(?:\/|$)/.test(pathname)) return "inbox";
  if (/^\/(?:dm|agents)(?:\/|$)/.test(pathname)) return "agents";
  if (/^\/(?:my-)?sessions(?:\/|$)/.test(pathname)) return "sessions";
  return "more";
}

function ShellPhoneTabs({ pathname }: { readonly pathname: string }) {
  const { t } = useI18n();
  const inbox = useInboxCount();
  const assistant = useAssistantLink();
  const current = phoneTabOf(pathname, useMyAssistant()?.id);
  return (
    <PhoneTabBar aria-label={t("shell.tabs")}>
      {PHONE_TABS.map((tab) => {
        const link = "to" in tab ? { to: tab.to } : assistant;
        // Whoever has no assistant has no tab for one.
        if (link === null) return null;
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
              {...link}
              // The current tab is this shell's to say: "More" stands for
              // many pages, and a link marks only its own address.
              activeOptions={{ exact: true }}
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

/** The MCP server whose page under an agent is on show. */
function useAgentServer() {
  return useRouterState({
    select: (state) =>
      agentPageOf(state.resolvedLocation ?? state.location)?.server,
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
function PageTrail({ screens }: { readonly screens: NavScreens }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const here = rowAt([...screens.work, ...screens.rest], pathname);
  const leaf = useLeafShown(pathname);
  const agent = useTrailAgent(pathname);
  const server = useAgentServer();
  const at = usePart();
  const parted = usePartTitle() !== undefined;
  // A part of a page stands under the page's name.
  const whole =
    parted && at ? (
      <PageBreadcrumbLink asChild>
        <Link
          to="."
          search={true}
          hash=""
          activeOptions={{ exact: true, includeHash: true }}
        >
          {t(`menu.${at.screen}`)}
        </Link>
      </PageBreadcrumbLink>
    ) : null;
  // The teams are a settings page only to who manages them.
  const inSettings =
    isSettingsPath(pathname) && !(here && screens.work.includes(here));
  if (inSettings || whole) {
    // On every settings page, also on one the viewer's settings list leaves
    // out but lets them read by address. Words, not a link: the settings are
    // no page of their own.
    return (
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        {inSettings ? <span>{t("menu.workspaceSettings")}</span> : null}
        {whole}
      </PageBreadcrumb>
    );
  }
  if (!leaf) return null;
  // A session leads back to the person's own.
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
        <Link to={here.to} activeOptions={{ exact: true }}>
          {t(here.label)}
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
      {agent && server ? (
        <PageBreadcrumbLink asChild>
          <Link
            to="/agents/$id"
            params={{ id: agent.id }}
            search={{ tab: "mcp" }}
            activeOptions={{ exact: true, includeSearch: true }}
          >
            {t("menu.mcp")}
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
  tabs,
  tabsRef,
  children,
}: {
  /** The screen on show (see `usePathname`). */
  readonly pathname: string;
  /** The phone's tab line is under the page. */
  readonly tabs: boolean;
  /** On a phone, receives where a page's own tabs go. */
  readonly tabsRef: ((element: HTMLElement | null) => void) | undefined;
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
      phoneTitled={tabsRef !== undefined}
      className={cn(
        "web-shell__main flex w-full min-w-0 flex-col bg-background md:col-start-2 md:row-start-1",
        // Below md the header's back button is the way up, so the line above
        // the title goes.
        "max-md:[&_[data-slot=page-breadcrumb]]:hidden",
        // The fixed tab line covers the page's last 56px; the frame's own
        // 16 and this 16 keep 32 above it, and what sticks to the screen's
        // foot stands on the line instead of under it. A talk's box to write
        // in stands right on it.
        tabs &&
          "max-md:pb-(--werft-shell-foot) max-md:[--werft-shell-foot:var(--werft-layout-mobile-tabbar-height)]",
        tabs &&
          !flush &&
          "max-md:pb-[calc(var(--werft-shell-foot)+var(--werft-space-4))]",
      )}
    >
      {tabsRef ? (
        <div
          ref={tabsRef}
          data-slot="phone-tabs-place"
          // The tabs' own look reads it off what is around them.
          data-orientation="horizontal"
          className="group/tabs"
        />
      ) : null}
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
