import {
  infiniteQueryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { DoneNotice } from "@werft-ai/react/components";
import {
  Badge,
  Button,
  EmptyState,
  PageHeadPart,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useState } from "react";
import { shownOnly } from "../../api/conversation-lists.ts";
import { scopedKey } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { lookedUpText } from "../../components/channel-text.ts";
import { proposalsKey } from "../../components/inbox-proposals.ts";
import { LIST_READ } from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonKey } from "../../components/refusal.ts";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { RoutineDigestSetting } from "./routine-digest.tsx";
import { RoutineFormDialog } from "./routine-form.tsx";
import { useSlackChannelNames } from "./slack/queries.ts";

type ListRoutines = components["schemas"]["ListRoutinesResponse"];
export type Routine = ListRoutines["items"][number];

export type RoutineDetail = components["schemas"]["RoutineDetail"];

const RUN_PAGE_SIZE = 20;
const OPEN_RUN_REFETCH_MS = 5_000;

export const routinesKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-routines", agentId);
export const runsKey = (client: ApiClient, routineId: string) =>
  scopedKey(client, "routine-runs", routineId);

/** A routine with its runs, newest first. */
export const routineRunsQuery = (client: ApiClient, routineId: string) =>
  infiniteQueryOptions({
    queryKey: runsKey(client, routineId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/routines/{id}", {
          params: {
            path: { id: routineId },
            query: {
              limit: RUN_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<RoutineDetail>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    // A run started here gets its session, and ends, while the page is open.
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.runs.some((run) => run.state === "open")
        ? OPEN_RUN_REFETCH_MS
        : false,
    retry: false,
  });

export interface StateView {
  readonly label: MessageKey;
  readonly dot: StatusDotStatus;
}

const STATE = {
  on: { label: "agent.routines.state.on", dot: "done" },
  paused: { label: "agent.routines.state.paused", dot: "idle" },
  ended: { label: "agent.routines.state.ended", dot: "idle" },
} as const satisfies Record<Routine["state"], StateView>;
const STATE_UNKNOWN: StateView = {
  label: "agent.routines.state.unknown",
  dot: "idle",
};

const STATE_BUDGET: StateView = {
  label: "agent.routines.state.budget",
  dot: "wait",
};

/** On, and no run goes through for the agent's budget. */
export const heldByBudget = ({ held_reason }: Routine) =>
  held_reason === "budget_refused" || held_reason === "budget_zero";

const KIND = {
  task: "agent.routines.kind.task",
  look_around: "agent.routines.kind.look_around",
} as const satisfies Record<Routine["kind"], MessageKey>;

/** The words for a `details.reason_code` the routine routes refuse with. */
const REFUSAL_REASON = {
  not_channel_member: "agent.routines.refused.not_channel_member",
  no_run_left: "agent.routines.refused.no_run_left",
  binding_not_channel: "agent.routines.refused.binding_not_channel",
  bad_time_zone: "agent.routines.refused.bad_time_zone",
  bad_date: "agent.routines.refused.bad_date",
  no_days: "agent.routines.refused.schedule",
  bad_day: "agent.routines.refused.schedule",
  bad_hours: "agent.routines.refused.schedule",
  sharing_unconfirmed: "agent.routines.refused.sharing_unconfirmed",
  channel_guests: "agent.routines.refused.channel_guests",
  routine_changed: "agent.routines.refused.routine_changed",
  name_too_long: "agent.routines.refused.name_too_long",
  hidden_part_missing: "agent.routines.refused.hidden_part_missing",
  hidden_part_unknown: "agent.routines.refused.hidden_part_unknown",
  hidden_part_uncovered: "agent.routines.refused.hidden_part_uncovered",
  agent_deleted: "agent.routines.refused.agent_deleted",
} as const satisfies Record<string, MessageKey>;

export const labelOf = (
  table: Readonly<Record<string, MessageKey>>,
  value: string | null,
): MessageKey | null =>
  value !== null && Object.hasOwn(table, value)
    ? (table[value] as MessageKey)
    : null;

export function routineRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): string {
  const key = reasonKey(error, REFUSAL_REASON);
  return key ? t(key) : agentRefusal(t, error, role);
}

/** 0 is Sunday, as the server counts. 2026-12-13 was a Sunday. */
export function weekdayName(
  locale: string,
  day: number,
  width: "short" | "long" = "short",
): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: width,
    timeZone: "UTC",
  }).format(Date.UTC(2026, 11, 13 + day));
}

/** The schedule's days and times, without the time zone they are of. */
export function scheduleWords(
  t: Translate,
  locale: string,
  schedule: Routine["schedule"],
): string {
  switch (schedule.kind) {
    case "once":
      return t("agent.routines.schedule.once", {
        date: schedule.date,
        time: schedule.time,
      });
    case "daily":
      return t("agent.routines.schedule.daily", { time: schedule.time });
    case "weekdays":
      return t("agent.routines.schedule.weekdays", { time: schedule.time });
    case "weekly":
      return t("agent.routines.schedule.weekly", {
        days: [...schedule.days]
          .sort((a, b) => a - b)
          .map((day) => weekdayName(locale, day))
          .join(", "),
        time: schedule.time,
      });
    case "monthly":
      return t("agent.routines.schedule.monthly", {
        day: schedule.day,
        time: schedule.time,
      });
    case "every_hours":
      return t("agent.routines.schedule.every_hours", {
        date: schedule.date,
        time: schedule.time,
        hours: schedule.hours,
      });
    default:
      return t("agent.routines.schedule.unknown");
  }
}

/** The schedule in the routine's own local time, with its time zone. */
export function scheduleText(
  t: Translate,
  locale: string,
  schedule: Routine["schedule"],
  zone: string,
): string {
  return t("agent.routines.schedule.zone", {
    schedule: scheduleWords(t, locale, schedule),
    zone,
  });
}

/**
 * The agent's routines: everyone who may read the agent sees them. Making
 * one needs the agent's channel list, which only its managers read. A row
 * opens the routine's own page, where it is stopped, turned on again or
 * deleted for whoever the server says may.
 */
export function RoutinesTab({
  agentId,
  manages,
}: {
  readonly agentId: string;
  /** Workspace owner, the agent's manager or its managing team. */
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: routinesKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/routines", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<ListRoutines>,
    retry: false,
  });
  const rows = list.data?.items ?? [];
  const channelOf = useChannelNames(
    agentId,
    manages,
    rows.map((row) => row.channel_id),
  );
  const openOf = useOpenProposals(
    agentId,
    rows.some((row) => row.kind === "look_around"),
  );

  if (isApiError(list.error, "FORBIDDEN")) {
    return <Text variant="sub">{agentRefusal(t, list.error, role)}</Text>;
  }
  if (isApiError(list.error, "NOT_FOUND")) {
    return (
      <EmptyState
        framed
        size="sm"
        title={t("agent.notFound.title")}
        description={t("agent.notFound.body")}
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Text variant="sub">{t("agent.routines.intro")}</Text>
      {manages ? (
        <PageHeadPart at="actions">
          <Button type="button" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            {t("agent.routines.create")}
          </Button>
        </PageHeadPart>
      ) : null}
      <DoneNotice>{notice}</DoneNotice>
      {list.isPending ? (
        <Skeleton lines={2} label={t("agent.routines.loading")} />
      ) : list.error ? (
        <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          framed
          size="sm"
          title={t("agent.routines.empty")}
          description={t(
            manages
              ? "agent.routines.emptyManager"
              : "agent.routines.emptyReader",
          )}
        />
      ) : (
        <RoutineTable rows={rows} channelOf={channelOf} openOf={openOf} />
      )}
      {manages && list.data ? (
        <RoutineDigestSetting
          agentId={agentId}
          zones={rows.map((row) => row.time_zone)}
        />
      ) : null}
      {creating ? (
        <RoutineFormDialog
          agentId={agentId}
          onClose={() => setCreating(false)}
          onCreated={async () => {
            setCreating(false);
            setNotice(t("agent.routines.created"));
            await queryClient.invalidateQueries({
              queryKey: routinesKey(client, agentId),
            });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * How many proposals of each routine are open, of those the reader may see:
 * the same ones its own page lists.
 */
function useOpenProposals(agentId: string, enabled: boolean) {
  const { client } = useWerft();
  const open = useQuery({
    // Under the agent's, so a [Start] anywhere on it reads these again.
    queryKey: [...proposalsKey(client, agentId), "by-routine"],
    queryFn: async () => {
      const counts = new Map<string, number>();
      let cursor: string | null = null;
      do {
        const page: components["schemas"]["ListTaskProposalsResponse"] =
          shownOnly(
            await unwrap(
              client.GET("/v1/task-proposals", {
                params: {
                  query: {
                    agent_id: agentId,
                    limit: LIST_READ,
                    ...(cursor === null ? {} : { cursor }),
                  },
                },
              }),
            ),
          );
        for (const { routine } of page.items) {
          if (routine !== null)
            counts.set(routine.id, (counts.get(routine.id) ?? 0) + 1);
        }
        cursor = page.next_cursor;
      } while (cursor !== null);
      return counts;
    },
    enabled,
    retry: false,
  });
  return (routineId: string) => open.data?.get(routineId) ?? 0;
}

/** The channel as the reader is told it; its id until then, null withheld. */
export function useChannelNames(
  agentId: string,
  manages: boolean,
  ids: readonly (string | null)[],
) {
  const { t } = useI18n();
  const channels = useSlackChannelNames(
    agentId,
    ids.filter((id) => id !== null),
    manages,
  );
  return (id: string | null) =>
    id === null
      ? t("slack.privateChannel")
      : (lookedUpText(t, channels.data?.items, id) ?? id);
}

export function placeText(t: Translate, channel: string, row: Routine) {
  if (row.kind === "look_around") {
    return t("agent.routines.place.lookAround", {
      // Its own id is all there is for a reader not told the channel's name.
      channel:
        channel === row.channel_id
          ? t("agent.conversations.place.channel")
          : channel,
    });
  }
  return row.thread_ts === null
    ? t("agent.routines.place.channel", { channel })
    : t("agent.routines.place.thread", { channel });
}

export function makerName(
  t: Translate,
  names: ReadonlyMap<string, string>,
  row: Routine,
) {
  return row.created_by_user_id === null
    ? t("agent.routines.maker.unknown")
    : (names.get(row.created_by_user_id) ??
        t("agent.conversations.requester.user", {
          id: row.created_by_user_id.slice(0, 8),
        }));
}

export function StateText({ row }: { readonly row: Routine }) {
  const { t } = useI18n();
  const state = heldByBudget(row)
    ? STATE_BUDGET
    : Object.hasOwn(STATE, row.state)
      ? STATE[row.state]
      : STATE_UNKNOWN;
  return (
    <StatusText status={state.dot} data-state={row.state}>
      {t(state.label)}
    </StatusText>
  );
}

/** What a routine is: one on a schedule, or one that looks around. */
const kindText = (t: Translate, kind: Routine["kind"]) =>
  t(Object.hasOwn(KIND, kind) ? KIND[kind] : "agent.routines.state.unknown");

export function KindBadge({ kind }: { readonly kind: Routine["kind"] }) {
  const { t } = useI18n();
  return <Badge>{kindText(t, kind)}</Badge>;
}

// Routine | state | kind | schedule | reports to | next run, in the widths the
// prototype gives them at 1440px.
const RATIOS = {
  name: 3.4,
  state: 1.04,
  kind: 1.27,
  schedule: 1.4,
  place: 1.6,
  next: 1.42,
} as const;

function RoutineTable({
  rows,
  channelOf,
  openOf,
}: {
  readonly rows: readonly Routine[];
  readonly channelOf: (channelId: string | null) => string;
  readonly openOf: (routineId: string) => number;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const column = {
    name: t("agent.routines.column.name"),
    state: t("agent.routines.column.state"),
    kind: t("agent.routines.column.kind"),
    schedule: t("agent.routines.column.schedule"),
    place: t("agent.routines.column.place"),
    next: t("agent.routines.column.next"),
  };
  return (
    <TableContainer label={t("menu.routines")}>
      <Table aria-label={t("menu.routines")} stackOnPhone>
        <TableHeader>
          <TableRow>
            {(Object.keys(RATIOS) as (keyof typeof RATIOS)[]).map((key) => (
              <TableHead key={key} scope="col" ratio={RATIOS[key]}>
                {column[key]}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const schedule = scheduleText(
              t,
              locale,
              row.schedule,
              row.time_zone,
            );
            const place = placeText(t, channelOf(row.channel_id), row);
            const next =
              row.next_run_at === null ? null : (
                <TableTime value={row.next_run_at} locale={locale} />
              );
            const params = { id: row.agent_id, routineId: row.id };
            return (
              <TableRow
                key={row.id}
                data-state={row.state}
                className="cursor-pointer"
                onClick={(event) => {
                  // The link goes there itself. A modified click asks for a
                  // new tab, which only the link can give.
                  if ((event.target as HTMLElement).closest("a")) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                  void navigate({
                    to: "/agents/$id/routines/$routineId",
                    params,
                  });
                }}
              >
                <TableCell
                  summary={
                    <>
                      <TableFacts
                        facts={[
                          <StateText key="state" row={row} />,
                          kindText(t, row.kind),
                          schedule,
                          place,
                        ]}
                      />
                      {next ? (
                        <>
                          {column.next} {next}
                        </>
                      ) : null}
                    </>
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <RouterLink
                      to="/agents/$id/routines/$routineId"
                      params={params}
                      aria-label={t("agent.routines.open", { name: row.name })}
                      className="truncate"
                    >
                      {row.name}
                    </RouterLink>
                    {openOf(row.id) > 0 ? (
                      <Badge variant="amber" className="shrink-0">
                        {t("agent.routines.openProposals", {
                          count: openOf(row.id).toLocaleString(locale),
                        })}
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>
                  <StateText row={row} />
                </TableCell>
                <TableCell>{kindText(t, row.kind)}</TableCell>
                <TableCell className="whitespace-normal">{schedule}</TableCell>
                <TableCell className="whitespace-normal wrap-anywhere">
                  {place}
                </TableCell>
                <TableCell>
                  {next ?? (
                    <Text variant="meta">{t("agent.routines.next.none")}</Text>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
