import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import {
  memberSummariesQuery,
  PRIVATE_CHANNELS_PENDING_REFETCH_MS,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableNarrowOnly,
  GridTableRow,
  Link,
  RowLines,
  Section,
  Skeleton,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useMe } from "../../auth/guard.tsx";
import { EndedFold } from "../../components/ended-fold.tsx";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { TurnOffWatchDialog } from "../../components/turn-off-watch.tsx";
import {
  dayOf,
  labelOf,
  WaitDetails,
  WaitStatus,
  WaitTitle,
  WaitWhen,
  type Watch,
  waitTitle,
} from "../../components/watched-wait.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";

type FollowUp = Extract<Watch, { type: "follow_up" }>["follow_up"];
type Show = "open" | "ended";

export const FOLLOW_UP_PAGE_SIZE = 50;

// A value a later server adds still lists, as unknown.
const STATE_LABEL = {
  pending: "agent.followUps.state.pending",
  held: "agent.followUps.state.held",
  woken: "agent.followUps.state.woken",
  cancelled: "agent.followUps.state.cancelled",
  replaced: "agent.followUps.state.replaced",
  dropped: "agent.followUps.state.dropped",
} as const satisfies Record<FollowUp["state"], MessageKey>;

const REASON_LABEL = {
  cancelled_by_person: "agent.followUps.reason.cancelled_by_person",
  cancelled_by_agent: "agent.followUps.reason.cancelled_by_agent",
  arming_turn_unfinished: "agent.followUps.reason.arming_turn_unfinished",
  source_deleted: "agent.followUps.reason.source_deleted",
  agent_stopped: "agent.followUps.reason.agent_stopped",
  no_admin: "agent.followUps.reason.no_admin",
  channel_unreachable: "agent.followUps.reason.channel_unreachable",
  channel_shared: "agent.followUps.reason.channel_shared",
  sharing_unconfirmed: "agent.followUps.reason.sharing_unconfirmed",
  conversation_off: "agent.followUps.reason.conversation_off",
  budget_refused: "agent.followUps.reason.budget_refused",
  provider_refused: "agent.followUps.reason.provider_refused",
  waits_for_person: "agent.followUps.reason.waits_for_person",
  server_down: "agent.followUps.reason.server_down",
  thread_quiet: "agent.followUps.reason.thread_quiet",
} as const satisfies Record<NonNullable<FollowUp["end_reason"]>, MessageKey>;

// Fixed: Slack's answer to a press of [Turn off] links here.
const ANCHOR = "watch";

// The states the server turns off.
const OPEN_STATES: readonly string[] = ["pending", "held", "waiting", "waking"];

const watchesKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-watches", agentId);

function watchPagesQuery(
  client: ApiClient,
  agentId: string,
  show: Show,
  enabled: boolean,
) {
  return infiniteQueryOptions({
    queryKey: [...watchesKey(client, agentId), show],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/watches", {
          params: {
            query: {
              agent_id: agentId,
              state: show,
              limit: FOLLOW_UP_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled,
    retry: false,
    // The first read may leave out a private channel the server had yet to
    // confirm. It does not say so, so the list is read once more every time.
    refetchInterval: (query) =>
      query.state.dataUpdateCount === 1 && PRIVATE_CHANNELS_PENDING_REFETCH_MS,
  });
}

function useWatchPages(agentId: string, show: Show, enabled: boolean) {
  const { client } = useWerft();
  return useInfiniteQuery(watchPagesQuery(client, agentId, show, enabled));
}

const lineOf = (watch: Watch) =>
  watch.type === "wait" ? watch.wait : watch.follow_up;

/**
 * What the agent set for itself while working, open ones first: threads to
 * look at again and pull requests it waits on. The server lists only the
 * lines this reader may see. The turn-off button shows only where the server
 * would take it: for the agent's managers and the person who asked.
 */
export function FollowUpsSection({
  agentId,
  manages,
  mounted,
}: {
  readonly agentId: string;
  /** Holds `routine.manage` on the agent, as the server judges a turn-off. */
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe()?.user?.id;
  const [notice, setNotice] = useState("");
  const [turningOff, setTurningOff] = useState<Watch | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pages = useWatchPages(agentId, "open", mounted);
  const counts = pages.data?.pages[0];
  // The agent is gone or not this reader's: the turns below say so.
  if (
    isApiError(pages.error, "NOT_FOUND") ||
    isApiError(pages.error, "FORBIDDEN")
  ) {
    return null;
  }
  const mayTurnOff = (watch: Watch) => {
    const { state, asked_by } = lineOf(watch);
    return (
      OPEN_STATES.includes(state) &&
      (manages ||
        (me !== undefined &&
          asked_by.kind === "user" &&
          asked_by.user_id.toLowerCase() === me.toLowerCase()))
    );
  };
  return (
    <Section
      id={ANCHOR}
      className="min-w-0"
      title={t("agent.followUps.title")}
      titleProps={{ ref: heading, tabIndex: -1, className: "outline-none" }}
      badge={
        counts ? (
          <Text as="span" variant="meta" className="tabular-nums">
            {counts.open_count}
          </Text>
        ) : undefined
      }
      description={t("agent.followUps.hint")}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <output
          aria-live="polite"
          className={notice ? "text-control" : "sr-only"}
        >
          {notice}
        </output>
        <WatchPages
          pages={pages}
          turnOff={(watch) =>
            mayTurnOff(watch) ? (
              <TurnOffButton
                watch={watch}
                onClick={() => {
                  setNotice("");
                  setTurningOff(watch);
                }}
              />
            ) : null
          }
        />
        {counts && counts.ended_count > 0 ? (
          <EndedFold count={counts.ended_count}>
            <EndedWatches agentId={agentId} />
          </EndedFold>
        ) : null}
      </div>
      {turningOff ? (
        <TurnOffWatchDialog
          watch={turningOff}
          onDone={async (said) => {
            setNotice(said);
            await queryClient.invalidateQueries({
              queryKey: watchesKey(client, agentId),
            });
          }}
          onClose={() => setTurningOff(null)}
          fallbackFocus={() => heading.current}
        />
      ) : null}
    </Section>
  );
}

function EndedWatches({ agentId }: { readonly agentId: string }) {
  return <WatchPages pages={useWatchPages(agentId, "ended", true)} />;
}

/** One list, the open or the ended, a page at a time. */
function WatchPages({
  pages,
  turnOff,
}: {
  readonly pages: ReturnType<typeof useWatchPages>;
  readonly turnOff?: TurnOff | undefined;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: FOLLOW_UP_PAGE_SIZE,
    onPageChange: setPage,
  });
  if (pages.isPending) {
    return <Skeleton lines={2} label={t("agent.followUps.loading")} />;
  }
  if (pages.error && !pages.data?.pages.some((one) => one.items.length > 0)) {
    return (
      <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
    );
  }
  if (listed.items.length === 0) {
    return (
      <EmptyState
        framed
        size="sm"
        title={t("agent.followUps.emptyOpen")}
        description={t("agent.followUps.emptyOpenHint")}
      />
    );
  }
  return (
    <div
      aria-busy={listed.busy}
      data-busy={listed.busy}
      className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
    >
      <WatchTable rows={listed.items} turnOff={turnOff} />
      <CursorListFailure list={pages} page={listed} />
      <ListPagination list={listed} />
    </div>
  );
}

function TurnOffButton({
  watch,
  onClick,
}: {
  readonly watch: Watch;
  readonly onClick: () => void;
}) {
  const { t, locale } = useI18n();
  const name =
    watch.type === "wait"
      ? waitTitle(t, watch.wait)
      : (watch.follow_up.note ?? t("agent.followUps.look"));
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t("agent.followUps.cancelOf", {
        name,
        time: new Date(lineOf(watch).created_at).toLocaleString(locale),
      })}
      once={true}
      onClick={onClick}
    >
      {t("waits.off")}
    </Button>
  );
}

// What it watches | state | when | asked by | thread, and in the open list
// turn off. At 640px or less the first and last stay: state and when go under
// the first, who asked and the thread into the opened row or, for a line that
// does not open, there.
const COLUMNS =
  "minmax(0,2fr) minmax(0,1fr) minmax(0,1.2fr) minmax(0,0.8fr) max-content";

/** The open list's last column: a button, or nothing where it is refused. */
type TurnOff = (watch: Watch) => ReactNode;

function WatchTable({
  rows,
  turnOff,
}: {
  readonly rows: readonly Watch[];
  readonly turnOff?: TurnOff | undefined;
}) {
  const { t } = useI18n();
  const nameOf = useAskerNames(rows);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const detailsId = useId();
  const toggle = (id: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <GridTable
      aria-label={t(turnOff ? "agent.followUps.title" : "waits.ended")}
      columns={turnOff ? `${COLUMNS} max-content` : COLUMNS}
      align={["start", "start", "start", "start", "start", "action"]}
      narrowAt={640}
      narrowColumns={turnOff ? "minmax(0,1fr) max-content" : "minmax(0,1fr)"}
      framed
    >
      <GridTableHeader>
        <GridTableColumnHeader>
          {t("agent.followUps.column.what")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.state")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.when")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.asker")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.thread")}
        </GridTableColumnHeader>
        {turnOff ? (
          <GridTableColumnHeader>
            {t("agent.followUps.column.actions")}
          </GridTableColumnHeader>
        ) : null}
      </GridTableHeader>
      {rows.map((watch) => {
        const { id, state, asked_by, slack_thread } = lineOf(watch);
        const open = opened.has(id);
        const asker =
          asked_by.kind === "user"
            ? (nameOf.get(asked_by.user_id) ??
              t("agent.conversations.requester.user", {
                id: asked_by.user_id.slice(0, 8),
              }))
            : t("agent.conversations.requester.slack_user");
        const thread = slack_thread ? (
          <Link
            href={slack_thread.url}
            target="_blank"
            rel="noreferrer"
            variant="table"
          >
            {t("agent.conversations.slackThread")}
          </Link>
        ) : null;
        const isWait = watch.type === "wait";
        const status = isWait ? (
          <WaitStatus wait={watch.wait} />
        ) : (
          <FollowUpStatus followUp={watch.follow_up} />
        );
        const when = isWait ? (
          <WaitWhen wait={watch.wait} />
        ) : (
          <FollowUpWhen followUp={watch.follow_up} />
        );
        return (
          <Fragment key={id}>
            <GridTableRow
              data-state={state}
              className={open ? "border-b-0" : undefined}
            >
              <GridTableCell>
                <RowLines>
                  {isWait ? (
                    <WaitTitle
                      wait={watch.wait}
                      open={open}
                      detailsId={`${detailsId}-${id}`}
                      onToggle={() => toggle(id)}
                    />
                  ) : (
                    <FollowUpNote followUp={watch.follow_up} />
                  )}
                  <NarrowLine>
                    {status}
                    {when}
                  </NarrowLine>
                  {isWait ? null : (
                    <NarrowLine>
                      {asker}
                      {thread}
                    </NarrowLine>
                  )}
                </RowLines>
              </GridTableCell>
              <GridTableCell hideNarrow>{status}</GridTableCell>
              <GridTableCell hideNarrow>{when}</GridTableCell>
              <GridTableCell hideNarrow>
                <Text as="span" className="min-w-0 truncate">
                  {asker}
                </Text>
              </GridTableCell>
              <GridTableCell hideNarrow>{thread}</GridTableCell>
              {turnOff ? <GridTableCell>{turnOff(watch)}</GridTableCell> : null}
            </GridTableRow>
            {isWait && open ? (
              <GridTableRow id={`${detailsId}-${id}`}>
                <GridTableCell
                  className="col-span-full"
                  aria-colspan={turnOff ? 6 : 5}
                >
                  <WaitDetails
                    wait={watch.wait}
                    narrowOnly={[
                      { label: t("waits.detail.asker"), value: asker },
                      ...(thread
                        ? [{ label: t("waits.detail.thread"), value: thread }]
                        : []),
                    ]}
                  />
                </GridTableCell>
              </GridTableRow>
            ) : null}
          </Fragment>
        );
      })}
    </GridTable>
  );
}

function NarrowLine({ children }: { readonly children: ReactNode }) {
  return (
    <GridTableNarrowOnly className="flex-wrap gap-x-2 gap-y-0.5 ps-5 text-caption text-subtle-foreground">
      {children}
    </GridTableNarrowOnly>
  );
}

/** Starts where a wait's title does, past the arrow it has not. */
function FollowUpNote({ followUp }: { readonly followUp: FollowUp }) {
  const { t } = useI18n();
  return (
    <Text
      as="span"
      className="line-clamp-2 whitespace-normal ps-5 font-medium wrap-anywhere"
      title={followUp.note ?? undefined}
    >
      {/* The note goes when the follow-up ends. */}
      {followUp.note ?? t("agent.followUps.look")}
    </Text>
  );
}

function FollowUpStatus({ followUp }: { readonly followUp: FollowUp }) {
  const { t } = useI18n();
  return (
    <StatusText
      status={followUp.state === "pending" ? "run" : "idle"}
      className="whitespace-normal"
    >
      {t(
        labelOf(STATE_LABEL, followUp.state) ?? "agent.followUps.state.unknown",
      )}
    </StatusText>
  );
}

/** Its next reminder; for a held or an ended one, since when and why. */
function FollowUpWhen({ followUp }: { readonly followUp: FollowUp }) {
  const { t, locale } = useI18n();
  const reason =
    followUp.end_reason && labelOf(REASON_LABEL, followUp.end_reason);
  if (followUp.state === "pending") {
    return (
      <span className="flex flex-wrap gap-x-1">
        {t("agent.followUps.nextReminder")}
        <TableTime value={followUp.due_at} locale={locale} />
      </span>
    );
  }
  const since = followUp.ended_at
    ? dayOf(followUp.ended_at, locale)
    : followUp.held_at &&
      t("agent.followUps.since", { date: dayOf(followUp.held_at, locale) });
  return (
    <span className="min-w-0">
      {[since, reason && t(reason)].filter(Boolean).join(" · ")}
    </span>
  );
}

/** Werft people by name where the reader may read them; the rest by id. */
function useAskerNames(rows: readonly Watch[]) {
  const { client } = useWerft();
  const userIds = [
    ...new Set(
      rows.flatMap((row) => {
        const { asked_by } = lineOf(row);
        return asked_by.kind === "user" ? [asked_by.user_id] : [];
      }),
    ),
  ].sort();
  const people = useQuery({
    ...memberSummariesQuery(client, userIds),
    enabled: userIds.length > 0,
  });
  const nameOf = new Map(
    (people.data?.items ?? []).map((member) => [
      member.user_id,
      member.display_name,
    ]),
  );
  const self = useMe()?.user;
  if (self && !nameOf.has(self.id)) nameOf.set(self.id, self.display_name);
  return nameOf;
}
