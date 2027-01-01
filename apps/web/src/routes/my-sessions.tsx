import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { SessionSummary, StoppedWaitItem } from "@werft-ai/contracts";
import { answerablePendingRequestsQuery } from "@werft-ai/core";
import { usePendingRequests, useWerft } from "@werft-ai/react";
import {
  InboxRequest,
  SessionGlanceRecord,
  SessionGlanceRename,
  SessionGlanceShare,
} from "@werft-ai/react/blocks";
import {
  OPERATIONS_MESSAGES,
  piledCountText,
  shortSessionId,
  useMinute,
} from "@werft-ai/react/components";
import {
  Button,
  cn,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  EmptyState,
  FilterBar,
  Heading,
  KeyValueList,
  Page,
  PHONE_QUERY,
  RelativeTime,
  Skeleton,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
  TableTime,
  Tabs,
  TabsList,
  TabsTrigger,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";
import { useMe } from "../auth/guard.tsx";
import { SessionAgentTile } from "../components/agent-avatar.tsx";
import { SessionRowMenu } from "../components/conversation-menu.tsx";
import { useHeldRequests } from "../components/held-requests.ts";
import {
  COUNT_STOPS,
  CursorListFailure,
  isPaged,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { isPlainClick } from "../components/row-link.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { StoppedWait } from "../components/stopped-wait.tsx";
import {
  TAB_ROW,
  TABS_ALONE,
  useActiveTabInView,
} from "../components/tab-row.ts";
import { LATE } from "../components/wait-time.ts";
import { stoppedWhy, type Watch } from "../components/watched-wait.tsx";
import { allWatchesQuery } from "../components/watches.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { MyWatches } from "./my-watches.tsx";
import {
  pageCost,
  SessionRequester,
  useSessionRequester,
  useSessionRowStatus,
  useSessionSource,
} from "./session-overview.tsx";
import {
  AgentFilter,
  agentNamed,
  loadError,
  SESSION_TAB_LABEL,
  type SessionTabCounts,
  tabRead,
  useListedSessions,
  useSessionTabCounts,
  useUnavailable,
} from "./sessions.tsx";

/** What each tab asks the API for; every one is a single read. */
const TAB_FILTER = {
  all: {},
  waiting: tabRead("needs_input"),
  running: tabRead("running"),
  idle: tabRead("idle"),
  needs_look: tabRead("needs_look"),
  ended: tabRead("ended"),
  // Lists what is watched, not sessions; the table's read stays "all".
  watching: {},
} as const;
type MySessionsTab = keyof typeof TAB_FILTER;
const TABS = Object.keys(TAB_FILTER) as MySessionsTab[];

const STARTED = { relation: "started" } as const;

export interface MySessionsSearch {
  readonly tab?: Exclude<MySessionsTab, "all">;
  /** One agent's sessions; absent for every agent's. */
  readonly agent_id?: string;
}

export function mySessionsSearch(
  search: Record<string, unknown>,
): MySessionsSearch {
  const tab = TABS.find((name) => name === search.tab);
  const agentId = agentNamed(search);
  return {
    ...(tab && tab !== "all" ? { tab } : {}),
    ...(agentId ? { agent_id: agentId } : {}),
  };
}

function tabCounts(
  counts: SessionTabCounts | undefined,
  watching: number | undefined,
): Partial<Record<MySessionsTab, number>> {
  const listed = counts?.listed;
  return {
    ...(watching === undefined ? {} : { watching }),
    ...(listed
      ? {
          all: listed.all,
          waiting: listed.needs_input,
          running: listed.running,
          idle: listed.idle,
          needs_look: listed.needs_look,
          ended: listed.ended,
        }
      : {}),
  };
}

/** The sessions the person started, with the picked one's details beside the list. */
export function MySessionsScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { tab = "all", agent_id: agentId } = mySessionsSearch(
    useSearch({ from: "/authed/my-sessions" }),
  );
  const of = agentId ? { agent_id: agentId } : {};
  const [from, goTo] = useListFrom();
  const navigate = useNavigate({ from: "/my-sessions" });
  const started = useSessionTabCounts({ ...STARTED, ...of });
  const watches = useQuery(allWatchesQuery(client, of, "open"));
  const marks = useSessionMarks(watches.data?.items);
  const counts = tabCounts(started.data, watches.data?.open_count);
  const tabRow = useActiveTabInView(tab, Object.values(counts).join());
  const sessions = useListedSessions({
    ...STARTED,
    ...of,
    ...TAB_FILTER[tab],
  });
  const stale = sessions.isPlaceholderData;
  const total = counts[tab];
  const listed = useCursorPage({
    list: sessions,
    from,
    // "1,000+" is no total: the pages run on by the list alone.
    ...(total !== undefined && typeof piledCountText(total) === "string"
      ? { over: COUNT_STOPS }
      : { total }),
    stale,
    goTo,
  });
  const opened = useOpened("session");
  const phone = useMediaQuery(PHONE_QUERY, false);
  const [picks, setPicks] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  // A picked row's details take the keyboard; a sheet takes it by itself.
  useEffect(() => {
    if (picks > 0) heading.current?.focus({ preventScroll: true });
  }, [picks]);

  const read = sessions.data?.pages.some((one) => one.items.length > 0);
  const rows = listed.items;
  const picked = rows.find((session) => session.id === opened.id) ?? rows[0];
  const busy = stale || listed.busy;
  return (
    <Page
      title={t("menu.mySessions")}
      description={t("mySessions.intro")}
      actions={
        <Button asChild variant="outline">
          <Link to="/sessions">{t("menu.sessions")}</Link>
        </Button>
      }
    >
      <DetailPanelRoot
        open={opened.open && picked?.id === opened.id}
        onOpenChange={opened.setOpen}
      >
        <div className="flex min-w-0 flex-col gap-4 [--werft-stack-gap:var(--werft-space-4)]">
          <Tabs
            className={TABS_ALONE}
            value={tab}
            activationMode="manual"
            onValueChange={(next) =>
              void navigate({
                search: mySessionsSearch({ tab: next, agent_id: agentId }),
                replace: true,
              })
            }
          >
            <TabsList
              variant="line"
              aria-label={t("sessionList.filter.label")}
              ref={tabRow}
              className={TAB_ROW}
            >
              {TABS.filter(
                // A tab with nothing in it is left out; the open one stays.
                (name) =>
                  name === "all" || name === tab || (counts[name] ?? 0) > 0,
              ).map((name) => (
                <Fragment key={name}>
                  {/* What is watched is no state of a session. */}
                  {name === "watching" ? (
                    <span
                      aria-hidden="true"
                      className="h-3.5 w-px flex-none bg-border"
                    />
                  ) : null}
                  <TabsTrigger
                    value={name}
                    count={
                      counts[name] ? piledCountText(counts[name]) : undefined
                    }
                  >
                    {t(TAB_LABEL[name])}
                  </TabsTrigger>
                </Fragment>
              ))}
            </TabsList>
          </Tabs>
          <FilterBar>
            <AgentFilter
              value={agentId}
              onChange={(next) =>
                void navigate({
                  search: mySessionsSearch({ tab, agent_id: next }),
                  replace: true,
                })
              }
            />
          </FilterBar>
          <DetailLayout>
            <div
              className={cn(
                "flex min-w-0 flex-col gap-[var(--werft-space-block)]",
                // No row to pick, so no panel beside it.
                tab === "watching" && "col-span-full",
              )}
            >
              {tab === "watching" ? null : sessions.isPending ||
                (stale && !read) ? (
                <StatusScreen kind="loading" />
              ) : sessions.error && !read ? (
                loadError(sessions.error, () => void sessions.refetch())
              ) : !read ? (
                <EmptyState
                  size="sm"
                  title={t(
                    tab !== "all"
                      ? "sessionList.filter.empty"
                      : agentId
                        ? "mySessions.emptyOf"
                        : "mySessions.empty",
                  )}
                />
              ) : (
                <div
                  aria-busy={busy}
                  data-busy={busy}
                  className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
                >
                  <MySessionsTable
                    sessions={rows}
                    marks={marks}
                    paged={isPaged(listed)}
                    picked={picked?.id}
                    onPick={(id) => {
                      opened.show(id);
                      if (!phone) setPicks((n) => n + 1);
                    }}
                  />
                  <CursorListFailure list={sessions} />
                  {stale ? null : <ListPagination list={listed} />}
                </div>
              )}
              {tab === "watching" ||
              (tab === "all" &&
                watches.data &&
                watches.data.open_count + watches.data.ended_count > 0) ? (
                <MyWatches open={watches} scope={of} />
              ) : tab === "all" && watches.isPending ? (
                <Skeleton lines={2} label={t("agent.followUps.loading")} />
              ) : null}
            </div>
            {tab !== "watching" && picked && read ? (
              <DetailPanel
                label={t("roster.panel")}
                closeLabel={t("roster.panelClose")}
              >
                <SessionPanel
                  key={picked.id}
                  session={picked}
                  marks={marks}
                  heading={heading}
                />
              </DetailPanel>
            ) : null}
          </DetailLayout>
        </div>
      </DetailPanelRoot>
    </Page>
  );
}

const TAB_LABEL = {
  all: "sessionList.filter.all",
  waiting: SESSION_TAB_LABEL.needs_input,
  running: SESSION_TAB_LABEL.running,
  idle: SESSION_TAB_LABEL.idle,
  needs_look: SESSION_TAB_LABEL.needs_look,
  ended: SESSION_TAB_LABEL.ended,
  watching: "agent.followUps.title",
} as const satisfies Record<MySessionsTab, string>;

/** What the reader's rows say beside a session's own state. */
interface SessionMarks {
  readonly watched: ReadonlySet<string>;
  /** Waits of the reader's that stopped, until they looked: theirs alone. */
  readonly stopped: readonly StoppedWaitItem[];
}

function useSessionMarks(open: readonly Watch[] | undefined): SessionMarks {
  const { client } = useWerft();
  const stopped = useQuery(answerablePendingRequestsQuery(client)).data
    ?.stopped_waits;
  return {
    watched: new Set(
      open?.flatMap((watch) => {
        const id =
          watch.type === "wait" ? watch.wait.session_id : watch.session_id;
        return id === null ? [] : [id];
      }),
    ),
    stopped: stopped ?? [],
  };
}

/** "· 지켜보는 중 · 사람이 볼 일 · 같은 실패 세 번", after the state's word. */
function MarkWords({
  session,
  marks,
}: {
  readonly session: SessionSummary;
  readonly marks: SessionMarks;
}) {
  const { t } = useI18n();
  const stopped = marks.stopped.find((wait) => wait.session_id === session.id);
  return (
    <>
      {marks.watched.has(session.id) ? (
        <span className="text-subtle-foreground as-rows:-ml-1">
          {" "}
          · {t("mySessions.watching")}
        </span>
      ) : null}
      {stopped ? (
        <span className="text-foreground as-rows:-ml-1">
          {" "}
          · {t("mySessions.stopped")} · {stoppedWhy(t, stopped)}
        </span>
      ) : null}
    </>
  );
}

function useSessionTitle(): (session: SessionSummary) => string {
  const { t } = useI18n();
  return (session) =>
    session.title ??
    (session.title_deleted_at
      ? t("session.sourceDeleted")
      : shortSessionId(session.id));
}

function MySessionsTable({
  sessions,
  marks,
  paged,
  picked,
  onPick,
}: {
  readonly sessions: readonly SessionSummary[];
  readonly marks: SessionMarks;
  readonly paged: boolean;
  readonly picked: string | undefined;
  readonly onPick: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const now = useMinute(true);
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const cost = pageCost(sessions);
  const costSum = t(paged ? "pagination.costSum" : "sessionList.admin.costSum");
  return (
    <TableContainer label={t("menu.mySessions")}>
      <Table stackOnPhone={true}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={3}>
              {t("sessionList.column.title")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={1}>
              {t("sessionList.column.status")}
            </TableHead>
            <TableHead scope="col" variant="nowrap" ratio={0.6}>
              {t("mySessions.when")}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {t("sessionList.admin.cost")}
            </TableHead>
            <TableHead scope="col" variant="actions">
              <span className="sr-only">{t("hiddenConversations.menu")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((session) => (
            <MySessionRow
              key={session.id}
              session={session}
              marks={marks}
              now={now}
              picked={session.id === picked}
              onPick={onPick}
            />
          ))}
        </TableBody>
        {/* Rows show no cost, so a sum there would be of nothing seen. */}
        <TableFooter className="as-rows:hidden">
          <TableRow>
            <TableCell />
            <TableCell />
            <TableCell variant="numeric">{costSum}</TableCell>
            <TableCell variant="numeric">
              <TableSum label={costSum}>
                {cost === null ? t("sessionList.unknown") : usd(cost)}
              </TableSum>
            </TableCell>
            <TableCell />
          </TableRow>
        </TableFooter>
      </Table>
    </TableContainer>
  );
}

function MySessionRow({
  session,
  marks,
  now,
  picked,
  onPick,
}: {
  readonly session: SessionSummary;
  readonly marks: SessionMarks;
  readonly now: number;
  readonly picked: boolean;
  readonly onPick: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const { dot, status, detail, wait } = useSessionRowStatus(session, now);
  const title = useSessionTitle()(session);
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const when = (
    <RelativeTime
      // One that waits is as old as what it waits for.
      value={wait?.since ?? session.last_event_at ?? session.created_at}
      locale={locale}
      now={now}
      tableForm
      tabIndex={-1}
      className={wait?.late ? LATE : undefined}
    />
  );
  return (
    <TableRow
      aria-selected={picked}
      selected={picked}
      className="cursor-pointer"
      onClick={(event) => {
        const on = event.target as HTMLElement;
        // A press in its menu's window comes up to the row as well.
        if (on.closest("a, button") || !event.currentTarget.contains(on))
          return;
        // A closed sheet gives focus back to the row's link.
        event.currentTarget
          .querySelector<HTMLElement>("a")
          ?.focus({ preventScroll: true });
        onPick(session.id);
      }}
    >
      <TableCell
        summary={
          // Too narrow, the agent's name gives way first, then the state; the
          // time stays whole.
          <span className="flex min-w-0 items-center gap-2 *:flex-none">
            <span className="min-w-0 shrink! truncate *:mr-2 *:last:mr-0">
              <StatusText status={dot}>{status}</StatusText>
              {detail}
              <MarkWords session={session} marks={marks} />
            </span>
            {session.agent || session.agent_hidden ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="min-w-5 shrink-[1e4]! truncate">
                  {session.agent?.name ?? t("session.agent.hidden")}
                </span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            {when}
          </span>
        }
        // A row's face is as tall as the two lines it stands beside.
        className="as-rows:relative as-rows:pl-11"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex flex-none as-rows:absolute as-rows:top-1/2 as-rows:left-0 as-rows:-translate-y-1/2 as-rows:*:size-8">
            <SessionAgentTile session={session} />
          </span>
          {/* The row is picked, not opened; the link still holds the address. */}
          <Link
            to="/sessions/$id"
            params={{ id: session.id }}
            title={title}
            className="-my-1 min-w-0 truncate py-1 font-medium text-foreground no-underline"
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              onPick(session.id);
            }}
          >
            {title}
          </Link>
        </span>
      </TableCell>
      <TableCell variant="nowrap" tabIndex={-1}>
        <StatusText status={dot}>{status}</StatusText>
        {detail}
        <MarkWords session={session} marks={marks} />
      </TableCell>
      <TableCell variant="nowrap" className="text-subtle-foreground">
        {when}
      </TableCell>
      <TableCell variant="numeric" tabIndex={-1}>
        {session.cost_usd === undefined
          ? t("sessionList.unknown")
          : usd(session.cost_usd)}
      </TableCell>
      <TableCell variant="actions" keepOnPhone>
        <span className="flex justify-end">
          <SessionRowMenu session={session} />
        </span>
      </TableCell>
    </TableRow>
  );
}

function SessionPanel({
  session,
  marks,
  heading,
}: {
  readonly session: SessionSummary;
  readonly marks: SessionMarks;
  readonly heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { t, locale } = useI18n();
  const { dot, status, detail, wait } = useSessionRowStatus(
    session,
    useMinute(true),
  );
  const title = useSessionTitle()(session);
  const source = useSessionSource()(session);
  const requester = useSessionRequester()(session);
  const principal = useMe()?.principal;
  const unavailable = useUnavailable();
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const none = t("sessionList.unknown");
  const pending = usePendingRequests(
    session.id,
    session.status === "needs_input",
  );
  const stopped = marks.stopped.filter(
    (wait) => wait.session_id === session.id,
  );
  const { asked, hold, release } = useHeldRequests(
    session.status === "needs_input"
      ? (pending.data?.items ?? []).map((request) => ({
          session_id: session.id,
          request,
        }))
      : [],
  );
  const openChat = (
    <Button asChild={true} size="sm" variant="outline" className="px-3">
      <Link to="/sessions/$id" params={{ id: session.id }}>
        {t("roster.openChat")}
      </Link>
    </Button>
  );
  // One permission alone keeps the way to its conversation beside its answers.
  const besideAnswers =
    stopped.length === 0 &&
    asked.length === 1 &&
    asked[0]?.request.kind === "permission";
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-slot="my-session-panel"
      // With more than one to answer, each keeps its answers under it.
      data-window-body={stopped.length + asked.length === 1 || undefined}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {/* Beside the title; its field, once open, on a line of its own. */}
        <div className="flex items-start gap-2 max-lg:min-h-11 max-lg:items-center has-[form]:flex-wrap">
          <Heading
            ref={heading}
            level={2}
            tabIndex={-1}
            className="min-w-0 [overflow-wrap:anywhere]"
          >
            {title}
          </Heading>
          <SessionGlanceRename sessionId={session.id} />
        </div>
        <Text as="div" variant="meta">
          <StatusText status={dot}>{status}</StatusText>
          {wait ? (
            <>
              {" "}
              <span className={wait.late ? LATE : undefined}>
                {t("inbox.waitedSuffix", { wait: wait.text })}
              </span>
            </>
          ) : null}
          {detail}
          <MarkWords session={session} marks={marks} />
        </Text>
      </div>
      {stopped.map((wait) => (
        <StoppedWait key={wait.wait_id} wait={wait} />
      ))}
      {asked.map(({ request }) => (
        <InboxRequest
          key={request.request_id}
          sessionId={session.id}
          request={{
            ...request,
            answerable: request.answerable ?? pending.data?.answerable,
          }}
          unavailable={unavailable}
          refusal={(error) => t(errorKey(error.code))}
          onSend={() => hold({ session_id: session.id, request })}
          onSettled={() => release({ session_id: session.id, request })}
          titled={true}
          beside={besideAnswers ? openChat : undefined}
        />
      ))}
      {besideAnswers ? null : <div>{openChat}</div>}
      <KeyValueList
        variant="grid"
        className="mt-1 grid-cols-[max-content_minmax(0,1fr)] gap-x-6 border-t pt-3"
        items={[
          {
            label: t("session.info.agent"),
            value:
              session.agent || session.agent_hidden ? (
                <span className="inline-flex min-w-0 items-center gap-2">
                  <SessionAgentTile session={session} />
                  {session.agent?.name ?? t("session.agent.hidden")}
                </span>
              ) : (
                none
              ),
          },
          {
            label: t("session.info.requester"),
            value: requester ? <SessionRequester session={session} /> : none,
          },
          { label: t("session.info.source"), value: source },
          {
            label: t("session.info.started"),
            value: <TableTime value={session.created_at} locale={locale} />,
          },
          {
            label: t("session.info.share"),
            value: (
              <SessionGlanceShare
                sessionId={session.id}
                viewerUserId={
                  principal?.kind === "user" ? principal.id : undefined
                }
              />
            ),
          },
          {
            label: t("session.info.cost"),
            value:
              session.cost_usd === undefined ? none : usd(session.cost_usd),
          },
        ]}
      />
      <SessionGlanceRecord sessionId={session.id} />
    </div>
  );
}
