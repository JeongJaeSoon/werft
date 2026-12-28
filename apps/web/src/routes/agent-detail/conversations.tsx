import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationTurnBodyState,
  ConversationTurnItem,
  ConversationTurnRequesterKind,
  Initiator,
  ListConversationTurnsResponse,
  NamedPerson,
} from "@werft-ai/contracts";
import { readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  FilterMenu,
  formatDay,
  Link,
  RowLines,
  Section,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableDay,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { shownOnly } from "../../api/conversation-lists.ts";
import { scopedKey } from "../../api/queries.ts";
import { MemberPhoto } from "../../components/agent-avatar.tsx";
import {
  CursorListFailure,
  LIST_READ,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { usePeopleNames } from "../../components/people-names.ts";
import { useOpened } from "../../components/window-steps.tsx";
import {
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";
import {
  TurnDetailDialog,
  WAITING_LABEL,
  withheldLabel,
} from "./conversation-turn-detail.tsx";
import { FollowUpsSection } from "./follow-ups.tsx";

type Turn = ConversationTurnItem;
type Show = "all" | Initiator;

const SHOWS = ["all", "person", "agent"] as const satisfies readonly Show[];
const SHOW_LABEL = {
  all: "agent.conversations.initiator.all",
  person: "agent.conversations.initiator.person",
  agent: "agent.conversations.initiator.agent",
} as const satisfies Record<Show, MessageKey>;

const REQUESTER_LABEL = {
  slack_user: "agent.conversations.requester.slack_user",
  slack_bot: "agent.conversations.requester.slack_bot",
  operator: "agent.conversations.requester.operator",
  agent: "agent.conversations.initiator.agent",
  // A routine's run is the agent's work too.
  routine: "agent.conversations.initiator.agent",
} as const satisfies Record<
  Exclude<ConversationTurnRequesterKind, "user">,
  MessageKey
>;

const DECISION_LABEL = {
  reply: "agent.conversations.decision.reply",
  route_to_task: "agent.conversations.decision.route_to_task",
  spawn_task: "agent.conversations.decision.spawn_task",
  no_reply: "agent.conversations.decision.no_reply",
  propose_task: "agent.conversations.decision.propose_task",
  propose_routine: "agent.conversations.decision.propose_routine",
  introduce: "agent.conversations.decision.introduce",
  report_channel: "agent.conversations.decision.report_channel",
} as const satisfies Record<NonNullable<Turn["decision"]>, MessageKey>;

const STATE_LABEL = {
  running: "agent.conversations.state.running",
  decided: "agent.conversations.state.decided",
  no_decision: "agent.conversations.state.no_decision",
  voided_by_delete: "agent.conversations.state.voided_by_delete",
} as const satisfies Record<Turn["state"], MessageKey>;

const STATE_DOT = {
  running: "run",
  decided: "done",
  no_decision: "failed",
  voided_by_delete: "idle",
} as const satisfies Record<Turn["state"], StatusDotStatus>;

const PLACE_LABEL = {
  channel: "agent.conversations.place.channel",
  dm: "agent.conversations.dm.title",
} as const satisfies Record<Turn["place"], MessageKey>;

const LIMIT_LABEL = {
  model_call_limit: "agent.conversations.limit.model_call_limit",
  tool_call_limit: "agent.conversations.limit.tool_call_limit",
  time_limit: "agent.conversations.limit.time_limit",
} as const satisfies Record<NonNullable<Turn["limit"]>["reached"], MessageKey>;

const LIMIT_SIDE_LABEL = {
  runner: "agent.conversations.limitBy.runner",
  server: "agent.conversations.limitBy.server",
} as const satisfies Record<NonNullable<Turn["limit"]>["by"], MessageKey>;

const REFUSAL_LABEL = {
  budget: "agent.conversations.refusal.budget",
  budget_zero: "agent.conversations.refusal.budget_zero",
  unknown_price_tokens: "agent.conversations.refusal.unknown_price_tokens",
} as const satisfies Record<NonNullable<Turn["refusal"]>, MessageKey>;

function turnPagesQuery(
  client: ApiClient,
  agentId: string,
  show: Show,
  enabled: boolean,
) {
  const initiator = show === "all" ? undefined : show;
  return infiniteQueryOptions({
    queryKey: scopedKey(client, "agent-conversation-turns", agentId, show),
    queryFn: async ({ pageParam }) =>
      shownOnly(
        (await unwrap(
          client.GET("/v1/agents/{id}/conversation-turns", {
            params: {
              path: { id: agentId },
              query: {
                limit: LIST_READ,
                ...(initiator ? { initiator } : {}),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
          }),
        )) as ListConversationTurnsResponse,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
    enabled,
    retry: false,
  });
}

/**
 * The agent's conversation turns, newest first: when, for whom, how each
 * ended and where; a row opens what was said, why, and what it cost. The
 * server lists only what the reader may see.
 */
export function ConversationsTab({
  agentId,
  manages,
  mounted,
}: {
  readonly agentId: string;
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [show, setShow] = useState<Show>("all");
  const [from, goTo] = useListFrom();
  const pages = useInfiniteQuery(
    turnPagesQuery(client, agentId, show, mounted),
  );
  const listed = useCursorPage({
    list: pages,
    from,
    goTo,
  });
  const forbidden = isApiError(pages.error, "FORBIDDEN");
  // The agent went away after the page read it: no rows of it stay.
  const gone = isApiError(pages.error, "NOT_FOUND");
  return (
    <>
      <FollowUpsSection agentId={agentId} manages={manages} mounted={mounted} />
      <Section
        className="min-w-0"
        title={t("agent.conversations.title")}
        description={`${t("agent.conversations.hint")} ${t("agent.conversations.privateChannels")}`}
      >
        {forbidden ? (
          <Text variant="sub">{t("agent.conversations.forbidden")}</Text>
        ) : gone ? (
          <EmptyState
            framed
            size="sm"
            title={t("agent.notFound.title")}
            description={t("agent.notFound.body")}
          />
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <FilterMenu
                className="max-md:w-full max-md:justify-between"
                label={t(
                  show === "all"
                    ? "agent.conversations.initiator.any"
                    : "agent.conversations.initiator.label",
                )}
                options={SHOWS.map((value) => ({
                  value,
                  label: t(SHOW_LABEL[value]),
                }))}
                value={show}
                onValueChange={(value) => {
                  setShow(value as Show);
                  if (from > 1) goTo(1, { replace: true });
                }}
              />
            </div>
            {pages.isPending ? (
              <Skeleton lines={3} label={t("agent.conversations.loading")} />
            ) : pages.error &&
              !pages.data?.pages.some((one) => one.items.length > 0) ? (
              <LoadFailure
                error={pages.error}
                onRetry={() => void pages.refetch()}
              />
            ) : listed.items.length === 0 ? (
              <EmptyState
                framed
                size="sm"
                title={t("agent.conversations.empty")}
                description={t("agent.conversations.emptyHint")}
              />
            ) : (
              <div
                aria-busy={listed.busy}
                data-busy={listed.busy}
                className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
              >
                <TurnTable
                  agentId={agentId}
                  rows={listed.items}
                  people={
                    pages.data?.pages.flatMap((one) => one.people ?? []) ?? []
                  }
                />
                <CursorListFailure list={pages} />
                <ListPagination list={listed} />
              </div>
            )}
          </div>
        )}
      </Section>
    </>
  );
}

const short = (id: string) => id.slice(0, 8);

function TurnTable({
  agentId,
  rows,
  people,
}: {
  readonly agentId: string;
  readonly rows: readonly Turn[];
  readonly people: readonly NamedPerson[];
}) {
  const { t, locale } = useI18n();
  const opened = useOpened("turn");
  // The row's own button, which focus goes back to when the detail closes.
  const opener = useRef<HTMLElement | null>(null);
  const open = (turnId: string, from: HTMLElement | null) => {
    opener.current = from;
    opened.show(turnId);
  };
  const nameOf = usePeopleNames(people);
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const notesOf = (row: Turn) => outcomeNotes(t, row, usd);
  const column = {
    asked: t("agent.conversations.column.asked"),
    started: t("agent.conversations.column.started"),
    requester: t("agent.conversations.column.requester"),
    outcome: t("agent.conversations.column.outcome"),
    place: t("agent.conversations.column.place"),
  };
  return (
    <>
      <TableContainer label={t("agent.conversations.title")}>
        <Table aria-label={t("agent.conversations.title")} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={3}>
                {column.asked}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {column.requester}
              </TableHead>
              <TableHead scope="col" ratio={0}>
                {column.started}
              </TableHead>
              <TableHead scope="col" ratio={1.2}>
                {column.place}
              </TableHead>
              <TableHead scope="col" ratio={1.4}>
                {column.outcome}
              </TableHead>
              <TableHead scope="col" ratio={0}>
                <span className="sr-only">
                  {t("agent.conversations.details")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          {byDay(rows, locale).map((day) => (
            <TableBody key={day[0].id}>
              <TableDay value={day[0].started_at} locale={locale} columns={6} />
              {day.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.state}
                  className="cursor-pointer"
                  // A pointer's shortcut; the row's own button is the keyboard's way.
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("a, button"))
                      return;
                    open(
                      row.id,
                      event.currentTarget.querySelector<HTMLElement>(
                        "[data-turn-details]",
                      ),
                    );
                  }}
                >
                  {/* On a phone the opened record has the two links. */}
                  <TableCell
                    summary={
                      <>
                        <TableFacts
                          facts={[
                            <span
                              key="requester"
                              className="flex min-w-0 items-center gap-1.5"
                            >
                              <Requester
                                row={row}
                                people={people}
                                nameOf={nameOf}
                              />
                            </span>,
                            <TableTime
                              key="started"
                              value={row.started_at}
                              locale={locale}
                              clockAlone
                            />,
                            placeText(t, row),
                            outcomeText(t, row),
                          ]}
                        />
                        {notesOf(row).map((note) => (
                          <span
                            key={note}
                            className="mt-1 block whitespace-normal"
                          >
                            {note}
                          </span>
                        ))}
                      </>
                    }
                  >
                    <Asked turn={row} />
                  </TableCell>
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Requester row={row} people={people} nameOf={nameOf} />
                    </span>
                  </TableCell>
                  <TableCell>
                    <TableTime
                      value={row.started_at}
                      locale={locale}
                      clockAlone
                    />
                  </TableCell>
                  <TableCell className="whitespace-normal wrap-anywhere md:py-2">
                    <RowLines>
                      <span>{placeText(t, row)}</span>
                      {row.slack_thread ? (
                        <Link
                          href={row.slack_thread.url}
                          target="_blank"
                          rel="noreferrer"
                          variant="table"
                        >
                          {t("agent.conversations.slackThread")}
                        </Link>
                      ) : null}
                    </RowLines>
                  </TableCell>
                  <TableCell className="whitespace-normal wrap-anywhere md:py-2">
                    <RowLines>
                      {row.state === "decided" && row.decision ? (
                        <span>{outcomeText(t, row)}</span>
                      ) : (
                        <StatusText
                          status={STATE_DOT[row.state]}
                          className="whitespace-normal"
                        >
                          {outcomeText(t, row)}
                        </StatusText>
                      )}
                      {notesOf(row).map((note) => (
                        <Text
                          key={note}
                          variant="meta"
                          className="whitespace-normal"
                        >
                          {note}
                        </Text>
                      ))}
                      {row.thread_task_session_id ? (
                        <Link asChild variant="table">
                          <RouterLink
                            to="/sessions/$id"
                            params={{ id: row.thread_task_session_id }}
                            title={row.thread_task_session_id}
                          >
                            {t("agent.conversations.taskSession")}
                          </RouterLink>
                        </Link>
                      ) : null}
                    </RowLines>
                  </TableCell>
                  <TableCell keepOnPhone>
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto p-0"
                      data-turn-details=""
                      aria-label={t("agent.conversations.detailsOf", {
                        time: new Date(row.started_at).toLocaleString(locale),
                      })}
                      onClick={(event) => open(row.id, event.currentTarget)}
                    >
                      {t("agent.conversations.details")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      </TableContainer>
      {!opened.open || opened.id === undefined ? null : (
        // Mounted only while open: each opening reads the turn as it is now.
        <TurnDetailDialog
          agentId={agentId}
          turnId={opened.id}
          onClose={() => opened.setOpen(false)}
          onCloseAutoFocus={(event) => {
            const element = opener.current;
            if (!element) return;
            event.preventDefault();
            element.focus();
          }}
        />
      )}
    </>
  );
}

type Day = [Turn, ...Turn[]];

/** The rows, newest first, cut where the reader's day changes. */
function byDay(rows: readonly Turn[], locale: Locale): Day[] {
  const days: Day[] = [];
  for (const row of rows) {
    const day = days.at(-1);
    if (
      day &&
      formatDay(day[0].started_at, locale) === formatDay(row.started_at, locale)
    ) {
      day.push(row);
    } else {
      days.push([row]);
    }
  }
  return days;
}

const ASKED_MISSING = {
  loading: "agent.conversations.asked.loading",
  not_loaded: "agent.conversations.asked.not_loaded",
  unavailable: "agent.conversations.detail.body.unavailable",
  deleted: "agent.conversations.detail.body.deleted",
} as const satisfies Record<
  Exclude<ConversationTurnBodyState, "withheld">,
  MessageKey
>;

/** The first part of what the turn was asked, or why there is none. */
function Asked({ turn }: { readonly turn: Turn }) {
  const { t } = useI18n();
  const { asked } = turn;
  // An older server does not say.
  if (asked === undefined) return <>—</>;
  if (asked !== null && asked.body !== null) return <>{asked.body}</>;
  return (
    <span className="text-subtle-foreground">
      {t(
        asked === null
          ? "agent.conversations.asked.none"
          : asked.body_state === "withheld"
            ? withheldLabel(turn)
            : ASKED_MISSING[asked.body_state ?? "unavailable"],
      )}
    </span>
  );
}

/** How the turn ended: what it decided, or its state where it did not. */
const outcomeText = (t: Translate, row: Turn) =>
  t(row.decision ? DECISION_LABEL[row.decision] : STATE_LABEL[row.state]);

/** What more there is to say of how it ended, a line each. */
function outcomeNotes(
  t: Translate,
  row: Turn,
  usd: (amount: string) => string,
): string[] {
  const notes: string[] = [];
  if (row.waiting) notes.push(t(WAITING_LABEL[row.waiting]));
  if (row.limit) {
    notes.push(
      t("agent.conversations.limitReached", {
        limit: t(LIMIT_LABEL[row.limit.reached]),
        by: t(LIMIT_SIDE_LABEL[row.limit.by]),
      }),
    );
  }
  if (row.refusal) {
    notes.push(
      row.refusal !== "budget" || row.refusal_reserve_cost_usd == null
        ? t(REFUSAL_LABEL[row.refusal])
        : row.budget_held
          ? t("agent.conversations.refusal.budgetHeld")
          : row.budget_left_usd == null
            ? t("agent.conversations.refusal.budgetShort")
            : t("agent.conversations.refusal.budgetReserve", {
                cost: usd(row.refusal_reserve_cost_usd),
                left: usd(row.budget_left_usd),
              }),
    );
  }
  if (!row.limit && !row.refusal && row.decision && row.state !== "decided") {
    notes.push(t(STATE_LABEL[row.state]));
  }
  return notes;
}

/**
 * The channel by its name; that it is a private one to who is not in it; and
 * only that it was a channel where its name is not known or not to be told.
 */
export function placeText(
  t: Translate,
  row: Pick<Turn, "place" | "slack_channel">,
): string {
  const channel = row.slack_channel;
  if (row.place !== "channel" || !channel) return t(PLACE_LABEL[row.place]);
  return channel.name === null
    ? t("agent.conversations.place.private")
    : t("agent.conversations.place.named", { channel: channel.name });
}

export function Requester({
  row,
  people,
  nameOf,
}: {
  readonly row: Pick<Turn, "requester">;
  readonly people: readonly NamedPerson[];
  readonly nameOf: ReadonlyMap<string, string>;
}) {
  const { t } = useI18n();
  const { requester } = row;
  const person =
    "user_id" in requester
      ? people.find(({ user_id }) => user_id === requester.user_id)
      : undefined;
  return (
    <>
      {person?.display_name ? (
        <MemberPhoto name={person.display_name} photo={person.photo_url} />
      ) : null}
      <span className="truncate">{requesterLabel(t, row, nameOf)}</span>
    </>
  );
}

function requesterLabel(
  t: Translate,
  row: Pick<Turn, "requester">,
  nameOf: ReadonlyMap<string, string>,
): string {
  const { requester } = row;
  if (!("user_id" in requester)) {
    // A kind a later release added still lists, as unknown.
    return t(
      Object.hasOwn(REQUESTER_LABEL, requester.kind)
        ? REQUESTER_LABEL[requester.kind as keyof typeof REQUESTER_LABEL]
        : "agent.conversations.requester.unknown",
    );
  }
  return (
    nameOf.get(requester.user_id) ??
    t("agent.conversations.requester.user", { id: short(requester.user_id) })
  );
}
