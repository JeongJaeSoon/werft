import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type ErrorComponentProps,
  Link,
  Outlet,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { ApiError, isApiError, unwrap } from "@werft-ai/client";
import { queryScopeOf, sessionQuery } from "@werft-ai/core";
import {
  QueryScopeProvider,
  useConsoleStream,
  useWerft,
} from "@werft-ai/react";
import {
  Button,
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  PageBreadcrumb,
  PageBreadcrumbLink,
  PageBreadcrumbProvider,
  PageFrame,
  SkipLink,
} from "@werft-ai/ui";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { agentQuery } from "../api/queries.ts";
import { useCan, useMe } from "../auth/guard.tsx";
import { useLeaveSignedOut } from "../auth/signed-out.ts";
import {
  AppSidebar,
  type NavGroup,
  navItemFor,
  SETTINGS_AREA_LABEL,
  settingsAreaOf,
  useNavGroups,
} from "../components/app-sidebar.tsx";
import { FormError } from "../components/auth-page.tsx";
import { InstallationNotices } from "../components/installation-notices.tsx";
import { MAIN_CONTENT_ID, Main } from "../components/main.tsx";
import { SettingsLayout } from "../components/settings-nav.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { applyTheme, storedTheme } from "../components/theme.ts";
import {
  errorKey,
  LOCALE_NAMES,
  LOCALES,
  type Locale,
  useI18n,
} from "../i18n/i18n.tsx";
import { useSavedLocale } from "../i18n/saved-locale.ts";

export function RootLayout() {
  const { t } = useI18n();
  const authed = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.routeId === "/authed"),
  });
  useLayoutEffect(() => applyTheme(storedTheme()), []);
  useFocusOnPageChange();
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
      <Outlet />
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
 * A move to another page puts focus on its h1, or on <main> without one, so
 * the next Tab and a screen reader start there rather than at the document's
 * top. Not on the first load, not when only the search or hash changes, and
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
    select: (state) => state.resolvedLocation?.pathname,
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
    // The sidebar open as the menu below md counts too: its switch changes
    // the page and leaves the menu open on the other side's rows.
    const open = active?.closest(
      '[role="menu"], [role="dialog"], [role="alertdialog"], [data-slot="app-sidebar"][data-open="true"]',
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
      <FieldLabel>{t("common.language")}</FieldLabel>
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

// The router opens these with a trailing slash too.
const SESSION_PATH = /^\/sessions\/([^/]+)\/?$/;
const AGENT_PATH = /^\/agents\/([^/]+)\/?$/;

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
  useSavedLocale();
  // One stream per tab: the waiting badge, the inbox and the session lists
  // take what others change from it before their own next read. Here and
  // nowhere else: the shell mounts again on every sign-in, so a stream a
  // refusal ended opens again with it.
  useConsoleStream(useCan("sessions:read"));
  const groups = useNavGroups();
  const { client } = useWerft();
  const leaveSignedOut = useLeaveSignedOut();
  const sidebarId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const logout = useMutation<unknown, ApiError>({
    // A 401 means the session is already gone, which is what was asked.
    meta: { public: true },
    mutationFn: () =>
      unwrap(client.POST("/v1/auth/logout")).catch((error: unknown) => {
        if (!isApiError(error, "UNAUTHORIZED")) throw error;
      }),
    onSuccess: leaveSignedOut,
  });

  return (
    // Menu line, sidebar, main in reading order: below md the open menu
    // unfolds under its button; from md on there is no line across the top,
    // and the grid puts the sidebar beside the page. The first column is as
    // wide as the sidebar draws itself, open or folded, so the page moves
    // with it while it folds.
    <div className="flex flex-1 flex-col md:grid md:grid-cols-[auto_minmax(0,1fr)]">
      <header className="flex min-h-[var(--werft-topbar-h)] items-center border-b bg-surface px-4 md:hidden">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={menuOpen}
          aria-controls={sidebarId}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? t("shell.closeMenu") : t("shell.openMenu")}
        </Button>
      </header>
      <AppSidebar
        id={sidebarId}
        openBelowMd={menuOpen}
        groups={groups}
        onNavigate={() => {
          if (!menuOpen) return;
          setMenuOpen(false);
          // The followed link hides with the menu; focus lands on the page.
          document.getElementById(MAIN_CONTENT_ID)?.focus();
        }}
        logout={{ pending: logout.isPending, run: () => logout.mutate() }}
      />
      <ShellMain>
        {logout.error ? (
          <FormError>
            {t("common.logoutFailed")} {t(errorKey(logout.error.code))}
          </FormError>
        ) : null}
        <PageBreadcrumbProvider breadcrumb={<PageTrail groups={groups} />}>
          <Outlet />
        </PageBreadcrumbProvider>
      </ShellMain>
    </div>
  );
}

// The screen on show: while the next one loads, the leaving page keeps its
// own trail instead of losing it under its title.
function usePathname() {
  return useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
}

/**
 * Whether the address is a screen under a sidebar item, not the item's own
 * list, that has its title: a session or an agent the screen has read, or the
 * new-agent form. Read from the cache the screen fills, so the trail asks for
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
  if (agentId === "new") return true;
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
  const area = settingsAreaOf(pathname);
  if (area) {
    // Which of the two settings a page belongs to shows on every one of
    // them, also on one the viewer's settings list leaves out but lets them
    // read by address. Words, not a link: the area is no page of its own.
    return (
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        {t(SETTINGS_AREA_LABEL[area])}
      </PageBreadcrumb>
    );
  }
  if (!leaf) return null;
  // A session is opened from the work side; it leads back to the person's own.
  if (SESSION_PATH.test(pathname)) {
    return (
      <PageBreadcrumb label={t("shell.breadcrumb")}>
        <PageBreadcrumbLink asChild>
          <Link to="/sessions" search={{ relation: "started" }}>
            {t("shell.mySessions")}
          </Link>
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
    </PageBreadcrumb>
  );
}

function ShellMain({ children }: { readonly children: ReactNode }) {
  // A session's chat fills the screen's height, so its detail frames its own
  // body; every other screen sits in the shared frame.
  // Read from the screen on show: switching the frame while the next one
  // loads would remount the leaving screen, which reads its queries again.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const flush = SESSION_PATH.test(pathname);
  const area = settingsAreaOf(pathname);
  return (
    <Main className="web-shell__main flex w-full min-w-0 flex-col bg-surface md:col-start-2 md:row-start-1">
      <InstallationNotices />
      {flush ? (
        <div
          data-slot="page-flush"
          className="flex w-full min-w-0 flex-1 flex-col"
        >
          {children}
        </div>
      ) : (
        <PageFrame className="flex-1">
          {area ? (
            <SettingsLayout area={area}>{children}</SettingsLayout>
          ) : (
            children
          )}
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
