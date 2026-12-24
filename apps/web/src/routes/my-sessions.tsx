import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type {
  CountSessionsResponse,
  SessionSummary,
  StoppedWaitItem,
} from "@werft-ai/contracts";
import { answerablePendingRequestsQuery } from "@werft-ai/core";
import { usePendingRequests, useWerft } from "@werft-ai/react";
import { InboxRequest } from "@werft-ai/react/blocks";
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
  Heading,
  KeyValueList,
  Page,
  RelativeTime,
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
} from "@werft-ai/ui";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { SessionAgentTile } from "../components/agent-avatar.tsx";
import {
  CursorListFailure,
  type GoToPage,
  isPaged,
  ListPagination,
  pageParam,
  useCursorPage,
} from "../components/list-pages.tsx";
import { isPlainClick } from "../components/row-link.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { StoppedWait } from "../components/stopped-wait.tsx";
import { stoppedWhy, type Watch } from "../components/watched-wait.tsx";
import { allWatchesQuery } from "../components/watches.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { MyWatches } from "./my-watches.tsx";
import {
  pageCost,
  useSessionRequester,
  useSessionRowStatus,
  useSessionSource,
} from "./session-overview.tsx";
import {
  loadError,
  SESSIONS_PAGE_SIZE,
  sessionCountsQuery,
  useListedSessions,
  useSessionCounts,
  useUnavailable,
} from "./sessions.tsx";

/** What each tab asks the API for; every one is a single read. */
const TAB_FILTER = {
  all: {},
  waiting: { status: "needs_input" },
  running: { status: "queued,running" },
  // Lists what is watched, not sessions; the table's read stays "all".
  watching: {},
  ended: { admission_state: "closed,stopped" },
} as const;
type MySessionsTab = keyof typeof TAB_FILTER;
const TABS = Object.keys(TAB_FILTER) as MySessionsTab[];

const STARTED = { relation: "started" } as const;

export interface MySessionsSearch {
  readonly tab?: Exclude<MySessionsTab, "all">;
  readonly page?: number;
}

export function mySessionsSearch(
  search: Record<string, unknown>,
): MySessionsSearch {
  const tab = TABS.find((name) => name === search.tab);
  const page = pageParam(search.page);
  return {
    ...(tab && tab !== "all" ? { tab } : {}),
    ...(page ? { page } : {}),
  };
}

function tabCounts(
  counts: CountSessionsResponse | undefined,
  ended: CountSessionsResponse | undefined,
  watching: number | undefined,
): Partial<Record<MySessionsTab, number>> {
  return {
    ...(watching === undefined ? {} : { watching }),
    ...(counts
      ? {
          all: counts.total,
          waiting: counts.counts.needs_input,
          running: counts.counts.queued + counts.counts.running,
        }
      : {}),
    ...(ended ? { ended: ended.total } : {}),
  };
}

/** The work side's list of the sessions the person started, with the picked one's details beside it. */
export function MySessionsScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { tab = "all", page = 1 } = mySessionsSearch(
    useSearch({ from: "/authed/my-sessions" }),
  );
  const navigate = useNavigate({ from: "/my-sessions" });
  const started = useSessionCounts(STARTED);
  const ended = useQuery(
    sessionCountsQuery(client, { ...STARTED, ...TAB_FILTER.ended }),
  );
  const watches = useQuery(allWatchesQuery(client, {}, "open"));
  const marks = useSessionMarks(watches.data?.items);
  const counts = tabCounts(started.data, ended.data, watches.data?.open_count);
  const sessions = useListedSessions({ ...STARTED, ...TAB_FILTER[tab] });
  const stale = sessions.isPlaceholderData;
  const total = counts[tab];
  const goToPage = useCallback<GoToPage>(
    (next, options) =>
      void navigate({
        search: {
          ...(tab === "all" ? {} : { tab }),
          ...(next > 1 ? { page: next } : {}),
        },
        replace: options?.replace ?? false,
      }),
    [navigate, tab],
  );
  const listed = useCursorPage({
    list: sessions,
    page,
    pageSize: SESSIONS_PAGE_SIZE,
    // "1,000+" is no total: the pages run on by the list alone.
    total:
      total === undefined || typeof piledCountText(total) === "string"
        ? undefined
        : total,
    stale,
    onPageChange: goToPage,
  });
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  // A picked row's details take the keyboard; a sheet takes it by itself.
  useEffect(() => {
    if (picks > 0) heading.current?.focus({ preventScroll: true });
  }, [picks]);

  const read = sessions.data?.pages.some((one) => one.items.length > 0);
  const rows = listed.items;
  const picked = rows.find((session) => session.id === pickedId) ?? rows[0];
  const busy = stale || listed.busy;
  return (
    <Page title={t("shell.mySessions")} description={t("mySessions.intro")}>
      <DetailPanelRoot open={open} onOpenChange={setOpen}>
        <DetailLayout>
          <div
            className={cn(
              "flex min-w-0 flex-col gap-4 md:gap-6",
              // No row to pick, so no panel beside it.
              tab === "watching" && "col-span-full",
            )}
          >
            <Tabs
              value={tab}
              activationMode="manual"
              onValueChange={(next) =>
                void navigate({
                  search: mySessionsSearch({ tab: next }),
                  replace: true,
                })
              }
            >
              <TabsList
                variant="line"
                aria-label={t("sessionList.filter.label")}
                className="w-auto justify-start gap-4.5 overflow-x-auto [scrollbar-width:none] border-b max-md:-mx-4 max-md:px-4 md:w-full"
              >
                {TABS.filter(
                  // A tab with nothing in it is left out; the open one stays.
                  (name) =>
                    name === "all" || name === tab || (counts[name] ?? 0) > 0,
                ).map((name) => (
                  <TabsTrigger
                    key={name}
                    value={name}
                    count={
                      counts[name] === undefined
                        ? undefined
                        : piledCountText(counts[name])
                    }
                    countTone={name === "waiting" ? "attention" : undefined}
                    className="group-data-[variant=line]/tabs-list:h-9.25"
                  >
                    {t(TAB_LABEL[name])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {tab === "watching" ? null : sessions.isPending ||
              (stale && !read) ? (
              <StatusScreen kind="loading" />
            ) : sessions.error && !read ? (
              loadError(sessions.error, () => void sessions.refetch())
            ) : !read ? (
              <EmptyState
                size="sm"
                title={t(
                  tab === "all"
                    ? "mySessions.empty"
                    : "sessionList.filter.empty",
                )}
              />
            ) : (
              <div
                aria-busy={busy}
                data-busy={busy}
                className="flex flex-col items-start gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
              >
                <MySessionsTable
                  sessions={rows}
                  marks={marks}
                  paged={isPaged(listed)}
                  picked={picked?.id}
                  onPick={(id) => {
                    setPickedId(id);
                    setOpen(true);
                    setPicks((n) => n + 1);
                  }}
                />
                <CursorListFailure list={sessions} page={listed} />
                {stale ? null : <ListPagination list={listed} />}
              </div>
            )}
            {tab === "watching" ||
            (tab === "all" &&
              watches.data &&
              watches.data.open_count + watches.data.ended_count > 0) ? (
              <MyWatches open={watches} />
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
      </DetailPanelRoot>
    </Page>
  );
}

const TAB_LABEL = {
  all: "sessionList.filter.all",
  waiting: "sessions.status.needs_input",
  running: "sessions.status.running",
  watching: "mySessions.watching",
  ended: "mySessions.tab.ended",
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
        <span className="text-subtle-foreground">
          {" "}
          · {t("mySessions.watching")}
        </span>
      ) : null}
      {stopped ? (
        <span className="text-foreground">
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
  return (
    <TableContainer label={t("shell.mySessions")} className="w-full">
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
        <TableFooter>
          <TableRow>
            <TableCell>
              {t(paged ? "sessionList.admin.pageCount" : "mySessions.count", {
                count: sessions.length,
              })}
            </TableCell>
            <TableCell />
            <TableCell variant="numeric">
              {t("sessionList.admin.costSum")}
            </TableCell>
            <TableCell variant="numeric" keepOnPhone={true}>
              <TableSum label={t("sessionList.admin.costSum")}>
                {cost === null ? t("sessionList.unknown") : usd(cost)}
              </TableSum>
            </TableCell>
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
  const { dot, status, detail } = useSessionRowStatus(session, now);
  const title = useSessionTitle()(session);
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const at = session.last_event_at ?? session.created_at;
  return (
    <TableRow
      aria-selected={picked}
      selected={picked}
      className="cursor-pointer"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a, button")) return;
        // A closed sheet gives focus back to the row's link.
        event.currentTarget
          .querySelector<HTMLElement>("a")
          ?.focus({ preventScroll: true });
        onPick(session.id);
      }}
    >
      <TableCell
        summary={
          <span className="*:mr-1.5 *:last:mr-0">
            <StatusText status={dot}>{status}</StatusText>
            {detail}
            <MarkWords session={session} marks={marks} />
            {session.agent || session.agent_hidden ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{session.agent?.name ?? t("session.agent.hidden")}</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <RelativeTime
              value={at}
              locale={locale}
              now={now}
              tableForm
              tabIndex={-1}
            />
          </span>
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <SessionAgentTile session={session} />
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
        <RelativeTime
          value={at}
          locale={locale}
          now={now}
          tableForm
          tabIndex={-1}
        />
      </TableCell>
      <TableCell variant="numeric" tabIndex={-1}>
        {session.cost_usd === undefined
          ? t("sessionList.unknown")
          : usd(session.cost_usd)}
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
  const { dot, status, detail } = useSessionRowStatus(session, useMinute(true));
  const title = useSessionTitle()(session);
  const source = useSessionSource()(session);
  const requester = useSessionRequester()(session);
  const unavailable = useUnavailable();
  const usd = OPERATIONS_MESSAGES[locale].format.usd;
  const none = t("sessionList.unknown");
  const pending = usePendingRequests(
    session.id,
    session.status === "needs_input",
  );
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="my-session-panel">
      <div className="flex min-w-0 flex-col gap-1">
        <Heading
          ref={heading}
          level={2}
          tabIndex={-1}
          className="[overflow-wrap:anywhere]"
        >
          {title}
        </Heading>
        <Text as="div" variant="meta">
          <StatusText status={dot}>{status}</StatusText>
          {detail}
          <MarkWords session={session} marks={marks} />
        </Text>
      </div>
      {marks.stopped
        .filter((wait) => wait.session_id === session.id)
        .map((wait) => (
          <StoppedWait key={wait.wait_id} wait={wait} />
        ))}
      {session.status === "needs_input"
        ? pending.data?.items.map((request) => (
            <InboxRequest
              key={request.request_id}
              sessionId={session.id}
              request={{
                ...request,
                answerable: request.answerable ?? pending.data.answerable,
              }}
              unavailable={unavailable}
              refusal={(error) => t(errorKey(error.code))}
              labels={{
                allow: t("inbox.allow"),
                deny: t("inbox.deny"),
                showInput: t("inbox.showInput"),
              }}
            />
          ))
        : null}
      <div>
        <Button asChild={true} size="sm" variant="outline">
          <Link to="/sessions/$id" params={{ id: session.id }}>
            {t("roster.openChat")}
          </Link>
        </Button>
      </div>
      <KeyValueList
        variant="grid"
        className="mt-1 grid-cols-[max-content_minmax(0,1fr)] gap-x-6 border-t pt-3"
        items={[
          {
            label: t("session.info.agent"),
            value:
              session.agent || session.agent_hidden ? (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <SessionAgentTile session={session} />
                  {session.agent?.name ?? t("session.agent.hidden")}
                </span>
              ) : (
                none
              ),
          },
          {
            label: t("session.info.requester"),
            value: requester ?? none,
          },
          { label: t("session.info.source"), value: source },
          {
            label: t("session.info.started"),
            value: <TableTime value={session.created_at} locale={locale} />,
          },
          {
            label: t("session.info.cost"),
            value:
              session.cost_usd === undefined ? none : usd(session.cost_usd),
          },
        ]}
      />
    </div>
  );
}
