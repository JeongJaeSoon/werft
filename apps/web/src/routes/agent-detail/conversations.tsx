import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  Agent,
  ConversationTurnItem,
  ConversationTurnRequesterKind,
  Initiator,
  ListConversationTurnsResponse,
} from "@werft-ai/contracts";
import { memberSummariesQuery, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  FilterMenu,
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
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { shownOnly } from "../../api/conversation-lists.ts";
import { scopedKey } from "../../api/queries.ts";
import { useMe } from "../../auth/guard.tsx";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../../components/stacked-cells.ts";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  TurnDetailDialog,
  toolLabel,
  WAITING_LABEL,
} from "./conversation-turn-detail.tsx";
import { DmSetting } from "./dm-setting.tsx";
import { FollowUpsSection } from "./follow-ups.tsx";

/** Rows on one page of the list. */
export const TURN_PAGE_SIZE = 50;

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
                limit: TURN_PAGE_SIZE,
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
 * The agent's one-to-one conversation setting, then its conversation turns,
 * newest first: when, for whom, how each ended, what it cost and why; a row
 * opens what was said. The server lists only what the reader may see.
 */
export function ConversationsTab({
  agent,
  manages,
  mounted,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agentId = agent.id;
  const [show, setShow] = useState<Show>("all");
  const [page, setPage] = useState(1);
  const pages = useInfiniteQuery(
    turnPagesQuery(client, agentId, show, mounted),
  );
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: TURN_PAGE_SIZE,
    onPageChange: setPage,
  });
  const forbidden = isApiError(pages.error, "FORBIDDEN");
  // The agent went away after the page read it: no rows of it stay.
  const gone = isApiError(pages.error, "NOT_FOUND");
  return (
    <>
      <DmSetting agent={agent} manages={manages} />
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
                label={t("agent.conversations.initiator.label")}
                options={SHOWS.map((value) => ({
                  value,
                  label: t(SHOW_LABEL[value]),
                }))}
                value={show}
                onValueChange={(value) => {
                  setShow(value as Show);
                  setPage(1);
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
                <TurnTable agentId={agentId} rows={listed.items} />
                <CursorListFailure list={pages} page={listed} />
                <ListPagination list={listed} />
              </div>
            )}
          </div>
        )}
      </Section>
    </>
  );
}

const WRAPPED = `${PHONE_LINE} whitespace-normal wrap-anywhere`;
const NUMBER = `${PHONE_LINE} max-md:text-left`;

const short = (id: string) => id.slice(0, 8);

function TurnTable({
  agentId,
  rows,
}: {
  readonly agentId: string;
  readonly rows: readonly Turn[];
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [opened, setOpened] = useState<string | null>(null);
  // The row's own button, which focus goes back to when the detail closes.
  const opener = useRef<HTMLElement | null>(null);
  const open = (turnId: string, from: HTMLElement | null) => {
    opener.current = from;
    setOpened(turnId);
  };
  const userIds = [
    ...new Set(
      rows.flatMap((row) =>
        "user_id" in row.requester ? [row.requester.user_id] : [],
      ),
    ),
  ].sort();
  // A person no longer in the workspace, or a read refused, shows by id.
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
  // A member may not read the member list but knows their own name; nobody
  // else's name comes from here.
  const self = useMe()?.user;
  if (self && !nameOf.has(self.id)) nameOf.set(self.id, self.display_name);
  const format = OPERATIONS_MESSAGES[locale].format;
  const column = {
    started: t("agent.conversations.column.started"),
    requester: t("agent.conversations.column.requester"),
    outcome: t("agent.conversations.column.outcome"),
    model: t("agent.conversations.column.model"),
    tokens: t("agent.conversations.column.tokens"),
    cost: t("agent.conversations.column.cost"),
    links: t("agent.conversations.column.links"),
  };
  return (
    <>
      <TableContainer label={t("agent.conversations.title")} framed>
        <Table aria-label={t("agent.conversations.title")} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={0}>
                {column.started}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {column.requester}
              </TableHead>
              <TableHead scope="col" ratio={3}>
                {column.outcome}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {column.model}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="numeric">
                {column.tokens}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="numeric">
                {column.cost}
              </TableHead>
              <TableHead scope="col" ratio={0}>
                <span className="sr-only">{column.links}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.id}
                data-state={row.state}
                className={`cursor-pointer ${PHONE_ROW}`}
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
                <TableCell className={PHONE_LINE}>
                  <RowLines>
                    <TableTime value={row.started_at} locale={locale} />
                    <Text variant="meta">
                      {row.ended_at ? (
                        <>
                          {t("agent.conversations.endedAt")}{" "}
                          <TableTime value={row.ended_at} locale={locale} />
                        </>
                      ) : (
                        t("agent.conversations.notEnded")
                      )}
                    </Text>
                  </RowLines>
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={WRAPPED}
                  data-label={column.requester}
                >
                  {requesterLabel(t, row, nameOf)}
                </TableCell>
                <TableCell keepOnPhone className={WRAPPED}>
                  <RowLines>
                    <StatusText
                      status={STATE_DOT[row.state]}
                      className="whitespace-normal"
                    >
                      {row.decision
                        ? t(DECISION_LABEL[row.decision])
                        : t(STATE_LABEL[row.state])}
                    </StatusText>
                    {row.waiting ? (
                      <Text variant="meta">
                        {t(WAITING_LABEL[row.waiting])}
                      </Text>
                    ) : null}
                    {row.limit ? (
                      <Text variant="meta">
                        {t("agent.conversations.limitReached", {
                          limit: t(LIMIT_LABEL[row.limit.reached]),
                          by: t(LIMIT_SIDE_LABEL[row.limit.by]),
                        })}
                      </Text>
                    ) : null}
                    {row.refusal ? (
                      <Text variant="meta" className="whitespace-normal">
                        {row.refusal === "budget" &&
                        row.refusal_reserve_cost_usd != null
                          ? row.budget_left_usd == null
                            ? t("agent.conversations.refusal.budgetShort")
                            : t("agent.conversations.refusal.budgetReserve", {
                                cost: format.usd(row.refusal_reserve_cost_usd),
                                left: format.usd(row.budget_left_usd),
                              })
                          : t(REFUSAL_LABEL[row.refusal])}
                      </Text>
                    ) : null}
                    {!row.limit &&
                    !row.refusal &&
                    row.decision &&
                    row.state !== "decided" ? (
                      <Text variant="meta">{t(STATE_LABEL[row.state])}</Text>
                    ) : null}
                    {row.decision_reason ? (
                      <Text
                        variant="meta"
                        className="line-clamp-2 whitespace-normal wrap-anywhere"
                        title={row.decision_reason}
                      >
                        {row.decision_reason}
                      </Text>
                    ) : null}
                    {row.read_tools && row.read_tools.length > 0 ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t("agent.conversations.readTools", {
                          tools: row.read_tools
                            .map((tool) => toolLabel(t, tool))
                            .join(", "),
                        })}
                      </Text>
                    ) : null}
                  </RowLines>
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={WRAPPED}
                  data-label={column.model}
                >
                  <Text
                    as="span"
                    className="wrap-anywhere"
                    title={row.models.join(", ") || undefined}
                  >
                    {row.models.length > 0
                      ? row.models.join(", ")
                      : t("agent.conversations.noModel")}
                  </Text>
                </TableCell>
                <TableCell
                  keepOnPhone
                  variant="numeric"
                  className={NUMBER}
                  data-label={column.tokens}
                >
                  <RowLines>
                    <span>
                      {t("agent.conversations.tokensIn", {
                        count: format.tokens(row.input_tokens),
                      })}
                    </span>
                    <Text variant="meta" className="whitespace-normal">
                      {t("agent.conversations.tokensOut", {
                        count: format.tokens(row.output_tokens),
                      })}
                    </Text>
                  </RowLines>
                </TableCell>
                <TableCell
                  keepOnPhone
                  variant="numeric"
                  className={NUMBER}
                  data-label={column.cost}
                >
                  <RowLines>
                    <span>{format.usd(row.cost_usd)}</span>
                    {/* The sums can still grow while a call has no usage report. */}
                    {row.unpriced_calls > 0 ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t("agent.conversations.unpriced", {
                          count: row.unpriced_calls,
                        })}
                      </Text>
                    ) : null}
                  </RowLines>
                </TableCell>
                <TableCell keepOnPhone className={PHONE_LINE}>
                  <span className="flex flex-col items-start gap-1">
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
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {opened === null ? null : (
        // Mounted only while open: each opening reads the turn as it is now.
        <TurnDetailDialog
          agentId={agentId}
          turnId={opened}
          onClose={() => setOpened(null)}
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

function requesterLabel(
  t: Translate,
  row: Turn,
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
