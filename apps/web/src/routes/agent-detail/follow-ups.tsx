import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { memberSummariesQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  EmptyState,
  FieldError,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Link,
  RowLines,
  Section,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useMe, useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";

type FollowUpPage = components["schemas"]["ListFollowUpsResponse"];
type FollowUp = FollowUpPage["items"][number];
type Show = "pending" | "ended";

export const FOLLOW_UP_PAGE_SIZE = 50;

// An open line's state; a value a later server adds still lists, as unknown.
const OPEN_STATE_LABEL = {
  pending: "agent.followUps.state.pending",
  held: "agent.followUps.state.held",
} as const satisfies Partial<Record<FollowUp["state"], MessageKey>>;

const ENDED_STATE_LABEL = {
  woken: "agent.followUps.state.woken",
  cancelled: "agent.followUps.state.cancelled",
  replaced: "agent.followUps.state.replaced",
  dropped: "agent.followUps.state.dropped",
} as const satisfies Partial<Record<FollowUp["state"], MessageKey>>;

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

const labelOf = (
  table: Readonly<Record<string, MessageKey>>,
  value: string | null,
): MessageKey | null =>
  value !== null && Object.hasOwn(table, value)
    ? (table[value] as MessageKey)
    : null;

const followUpsKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-follow-ups", agentId);

function followUpPagesQuery(
  client: ApiClient,
  agentId: string,
  show: Show,
  enabled: boolean,
) {
  return infiniteQueryOptions({
    queryKey: [...followUpsKey(client, agentId), show],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/follow-ups", {
          params: {
            path: { id: agentId },
            query: {
              state: show,
              limit: FOLLOW_UP_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<FollowUpPage>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled,
    retry: false,
  });
}

/**
 * What the agent's conversation turns said they would look at again, open
 * ones first. The server lists only the lines this reader may see and
 * withholds a private channel's note; the turn-off button shows only where
 * the server would take it: the agent's managers and the person who asked.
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
  const role = useRole();
  const [show, setShow] = useState<Show>("pending");
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const pages = useInfiniteQuery(
    followUpPagesQuery(client, agentId, show, mounted),
  );
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: FOLLOW_UP_PAGE_SIZE,
    onPageChange: setPage,
  });
  const cancel = useMutation<
    components["schemas"]["CancelFollowUpResponse"],
    ApiError,
    string
  >({
    onMutate: () => setNotice(""),
    mutationFn: (followUpId) =>
      unwrap(
        client.POST("/v1/agents/{id}/follow-ups/{follow_up_id}/cancel", {
          params: { path: { id: agentId, follow_up_id: followUpId } },
        }),
      ),
    onSuccess: async (result) => {
      setNotice(
        t(
          result.receipt_id === null
            ? "agent.followUps.alreadyEnded"
            : "agent.followUps.cancelled",
        ),
      );
      // The row and its button leave the list; focus waits on the heading.
      heading.current?.focus();
      await queryClient.invalidateQueries({
        queryKey: followUpsKey(client, agentId),
      });
    },
  });
  // The agent is gone or not this reader's: the turns below say so.
  if (
    isApiError(pages.error, "NOT_FOUND") ||
    isApiError(pages.error, "FORBIDDEN")
  ) {
    return null;
  }
  const mayCancel = (row: FollowUp) =>
    (row.state === "pending" || row.state === "held") &&
    (manages ||
      (me !== undefined &&
        row.asked_by.kind === "user" &&
        row.asked_by.user_id.toLowerCase() === me.toLowerCase()));
  return (
    <Section
      className="min-w-0"
      title={t("agent.followUps.title")}
      titleProps={{ ref: heading, tabIndex: -1, className: "outline-none" }}
      description={t("agent.followUps.hint")}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <SegmentedControl
          aria-label={t("agent.followUps.show.label")}
          value={show}
          onValueChange={(next) => {
            setShow(next as Show);
            setPage(1);
          }}
        >
          <SegmentedControlItem
            value="pending"
            count={pages.data?.pages[0]?.pending_count}
          >
            {t("agent.followUps.show.open")}
          </SegmentedControlItem>
          <SegmentedControlItem value="ended">
            {t("agent.followUps.show.ended")}
          </SegmentedControlItem>
        </SegmentedControl>
        {cancel.error ? (
          <FieldError>{agentRefusal(t, cancel.error, role)}</FieldError>
        ) : null}
        <output
          aria-live="polite"
          className={notice ? "text-control" : "sr-only"}
        >
          {notice}
        </output>
        {pages.isPending ? (
          <Skeleton lines={2} label={t("agent.followUps.loading")} />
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
            title={t(
              show === "pending"
                ? "agent.followUps.emptyOpen"
                : "agent.followUps.emptyEnded",
            )}
            description={
              show === "pending"
                ? t("agent.followUps.emptyOpenHint")
                : undefined
            }
          />
        ) : (
          <div
            aria-busy={listed.busy}
            data-busy={listed.busy}
            className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
          >
            <FollowUpTable
              show={show}
              rows={listed.items}
              mayCancel={mayCancel}
              cancelling={cancel.isPending ? cancel.variables : null}
              onCancel={(id) => {
                if (!cancel.isPending) cancel.mutate(id);
              }}
            />
            <CursorListFailure list={pages} page={listed} />
            <ListPagination list={listed} />
          </div>
        )}
      </div>
    </Section>
  );
}

// Note or outcome | next reminder or ended | asked by | thread | turn off;
// one card per row at 640px or less.
const COLUMNS =
  "minmax(0,2fr) max-content minmax(0,1fr) max-content max-content";

function FollowUpTable({
  show,
  rows,
  mayCancel,
  cancelling,
  onCancel,
}: {
  readonly show: Show;
  readonly rows: readonly FollowUp[];
  readonly mayCancel: (row: FollowUp) => boolean;
  readonly cancelling: string | null;
  readonly onCancel: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const nameOf = useAskerNames(rows);
  const open = show === "pending";
  const column = {
    first: t(
      open ? "agent.followUps.column.note" : "agent.followUps.column.outcome",
    ),
    time: t(
      open ? "agent.followUps.column.next" : "agent.followUps.column.endedAt",
    ),
    asker: t("agent.followUps.column.asker"),
    thread: t("agent.followUps.column.thread"),
    actions: t("agent.followUps.column.actions"),
  };
  return (
    <GridTable
      aria-label={t("agent.followUps.title")}
      columns={COLUMNS}
      align={["start", "start", "start", "start", "end"]}
      narrowAt={640}
      narrowCards={true}
    >
      <GridTableHeader>
        <GridTableColumnHeader>{column.first}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.time}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.asker}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.thread}</GridTableColumnHeader>
        <GridTableColumnHeader>
          <span className="sr-only">{column.actions}</span>
        </GridTableColumnHeader>
      </GridTableHeader>
      {rows.map((row) => {
        // A held one has no next reminder: it waits for a person.
        const time = row.state === "held" ? null : (row.ended_at ?? row.due_at);
        const reason = labelOf(REASON_LABEL, row.end_reason);
        return (
          <GridTableRow key={row.id} data-state={row.state}>
            <GridTableCell className="min-w-0">
              {open ? (
                <RowLines>
                  {row.withheld ? (
                    <Text variant="sub" className="whitespace-normal">
                      {t("agent.followUps.withheld")}
                    </Text>
                  ) : (
                    <Text
                      as="span"
                      className="line-clamp-2 whitespace-normal wrap-anywhere"
                      title={row.note ?? undefined}
                    >
                      {row.note}
                    </Text>
                  )}
                  <Text variant="meta" className="whitespace-normal">
                    {t(
                      labelOf(OPEN_STATE_LABEL, row.state) ??
                        "agent.followUps.state.unknown",
                    )}
                    {reason ? ` · ${t(reason)}` : null}
                  </Text>
                </RowLines>
              ) : (
                <RowLines>
                  <span>
                    {t(
                      labelOf(ENDED_STATE_LABEL, row.state) ??
                        "agent.followUps.state.unknown",
                    )}
                  </span>
                  {reason ? (
                    <Text variant="meta" className="whitespace-normal">
                      {t(reason)}
                    </Text>
                  ) : null}
                </RowLines>
              )}
            </GridTableCell>
            <GridTableCell cardLabel={time ? column.time : undefined}>
              {time ? <TableTime value={time} locale={locale} /> : null}
            </GridTableCell>
            <GridTableCell cardLabel={column.asker} className="min-w-0">
              <Text as="span" className="min-w-0 truncate">
                {row.asked_by.kind === "user"
                  ? (nameOf.get(row.asked_by.user_id) ??
                    t("agent.conversations.requester.user", {
                      id: row.asked_by.user_id.slice(0, 8),
                    }))
                  : t("agent.conversations.requester.slack_user")}
              </Text>
            </GridTableCell>
            {/* A card names only the values it has. */}
            <GridTableCell
              cardLabel={row.slack_thread ? column.thread : undefined}
            >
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
            </GridTableCell>
            <GridTableCell
              cardLabel={mayCancel(row) ? column.actions : undefined}
            >
              {mayCancel(row) ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={
                    row.state === "held"
                      ? t("agent.followUps.cancelHeldOf", {
                          time: new Date(row.created_at).toLocaleString(locale),
                        })
                      : t("agent.followUps.cancelOf", {
                          time: new Date(row.due_at).toLocaleString(locale),
                        })
                  }
                  aria-disabled={cancelling === row.id || undefined}
                  once={true}
                  onClick={() => onCancel(row.id)}
                >
                  {t("agent.followUps.cancel")}
                </Button>
              ) : null}
            </GridTableCell>
          </GridTableRow>
        );
      })}
    </GridTable>
  );
}

/** Werft people by name where the reader may read them; the rest by id. */
function useAskerNames(rows: readonly FollowUp[]) {
  const { client } = useWerft();
  const userIds = [
    ...new Set(
      rows.flatMap((row) =>
        row.asked_by.kind === "user" ? [row.asked_by.user_id] : [],
      ),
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
