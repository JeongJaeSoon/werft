import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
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
  Badge,
  Button,
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableNarrowOnly,
  GridTableRow,
  GridTableRowOpener,
  RowLines,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useMe, useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonKey } from "../../components/refusal.ts";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { RoutineFormDialog } from "./routine-form.tsx";
import { useSlackChannelNames } from "./slack/queries.ts";

type ListRoutines = components["schemas"]["ListRoutinesResponse"];
export type Routine = ListRoutines["items"][number];

export const RUN_PAGE_SIZE = 20;

export const routinesKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-routines", agentId);
export const runsKey = (client: ApiClient, routineId: string) =>
  scopedKey(client, "routine-runs", routineId);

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

/** The schedule in the routine's own local time, with its time zone. */
export function scheduleText(
  t: Translate,
  locale: string,
  schedule: Routine["schedule"],
  zone: string,
): string {
  const text = (() => {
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
  })();
  return t("agent.routines.schedule.zone", { schedule: text, zone });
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
  mounted,
}: {
  readonly agentId: string;
  /** Workspace admin, the agent's admin or its managing team. */
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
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
    enabled: mounted,
    retry: false,
  });
  const rows = list.data?.items ?? [];
  const channelOf = useChannelNames(agentId, manages, rows);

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
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Text variant="sub" className="min-w-0">
          {t("agent.routines.hint")}
        </Text>
        {manages ? (
          <Button type="button" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            {t("agent.routines.create")}
          </Button>
        ) : null}
      </div>
      <output
        aria-live="polite"
        className={notice ? "text-control" : "sr-only"}
      >
        {notice}
      </output>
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
        <RoutineTable rows={rows} channelOf={channelOf} />
      )}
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

/** The channel's name where the reader may read it; its id otherwise. */
export function useChannelNames(
  agentId: string,
  manages: boolean,
  rows: readonly Routine[],
) {
  const channels = useSlackChannelNames(
    agentId,
    manages ? rows.map((row) => row.channel_id) : [],
  );
  return (id: string) => {
    const found = channels.data?.items.find((one) => one.id === id);
    return found?.state === "known" ? `#${found.name}` : id;
  };
}

export function placeText(t: Translate, channel: string, row: Routine) {
  if (row.kind === "look_around")
    return t("agent.routines.place.channelTop", { channel });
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
  const state = Object.hasOwn(STATE, row.state)
    ? STATE[row.state]
    : STATE_UNKNOWN;
  return (
    <StatusText status={state.dot} data-state={row.state}>
      {t(state.label)}
    </StatusText>
  );
}

/** What a routine is: one on a schedule, or one that looks around. */
export function KindBadge({ kind }: { readonly kind: Routine["kind"] }) {
  const { t } = useI18n();
  return (
    <Badge>
      {t(
        Object.hasOwn(KIND, kind) ? KIND[kind] : "agent.routines.state.unknown",
      )}
    </Badge>
  );
}

// The table, its column heads and rows answer to the prototype's slot names,
// the ones scripts/verify/design-compare.mjs reads.
const HEAD_SLOT = { "data-slot": "table-head" } as const;

// Routine | state | kind | schedule | reports to | next run, in the widths the
// prototype gives them at 1440px.
const COLUMNS =
  "minmax(0,3.4fr) minmax(0,1.04fr) minmax(0,1.27fr) minmax(0,1.4fr) minmax(0,1.6fr) minmax(0,1.42fr)";
// A phone keeps the name, and the state and schedule under it.
const NARROW_COLUMNS = "minmax(0,1fr)";

function RoutineTable({
  rows,
  channelOf,
}: {
  readonly rows: readonly Routine[];
  readonly channelOf: (channelId: string) => string;
}) {
  const { t, locale } = useI18n();
  const column = {
    name: t("agent.routines.column.name"),
    state: t("agent.routines.column.state"),
    kind: t("agent.routines.column.kind"),
    schedule: t("agent.routines.column.schedule"),
    place: t("agent.routines.column.place"),
    next: t("agent.routines.column.next"),
  };
  return (
    <GridTable
      aria-label={t("agent.routines.title")}
      columns={COLUMNS}
      align={["start", "start", "start", "start", "start", "start"]}
      narrowAt={640}
      narrowColumns={NARROW_COLUMNS}
      data-slot="table"
    >
      <GridTableHeader>
        {Object.entries(column).map(([key, name]) => (
          <GridTableColumnHeader
            key={key}
            hideNarrow={key !== "name"}
            {...HEAD_SLOT}
          >
            {name}
          </GridTableColumnHeader>
        ))}
      </GridTableHeader>
      {rows.map((row) => {
        const schedule = scheduleText(t, locale, row.schedule, row.time_zone);
        return (
          <GridTableRow
            key={row.id}
            data-slot="table-row"
            data-state={row.state}
          >
            <GridTableCell className="min-w-0">
              <GridTableRowOpener
                asChild
                aria-label={t("agent.routines.open", { name: row.name })}
              >
                <RouterLink
                  to="/agents/$id/routines/$routineId"
                  params={{ id: row.agent_id, routineId: row.id }}
                />
              </GridTableRowOpener>
              <RowLines>
                <Text as="span" className="min-w-0 truncate" title={row.name}>
                  {row.name}
                </Text>
                <GridTableNarrowOnly>
                  <StateText row={row} />
                  <Text as="span" variant="meta" className="min-w-0 truncate">
                    · {schedule}
                  </Text>
                </GridTableNarrowOnly>
              </RowLines>
            </GridTableCell>
            <GridTableCell hideNarrow>
              <StateText row={row} />
            </GridTableCell>
            <GridTableCell hideNarrow>
              <KindBadge kind={row.kind} />
            </GridTableCell>
            <GridTableCell hideNarrow className="min-w-0">
              <Text as="span" className="whitespace-normal">
                {schedule}
              </Text>
            </GridTableCell>
            <GridTableCell hideNarrow className="min-w-0">
              <Text as="span" className="whitespace-normal wrap-anywhere">
                {placeText(t, channelOf(row.channel_id), row)}
              </Text>
            </GridTableCell>
            <GridTableCell hideNarrow>
              {row.next_run_at === null ? (
                <Text variant="meta">{t("agent.routines.next.none")}</Text>
              ) : (
                <TableTime value={row.next_run_at} locale={locale} />
              )}
            </GridTableCell>
          </GridTableRow>
        );
      })}
    </GridTable>
  );
}

/** Werft people by name where the reader may read them; the rest by id. */
export function usePeopleNames(rows: readonly Routine[]) {
  const { client } = useWerft();
  const userIds = [
    ...new Set(
      rows.flatMap((row) =>
        row.created_by_user_id === null ? [] : [row.created_by_user_id],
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
