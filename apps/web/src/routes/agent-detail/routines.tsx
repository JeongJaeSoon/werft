import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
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
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  FieldError,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  KeyValueList,
  Link,
  RowLines,
  Section,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useRef, useState } from "react";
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
type RoutineDetail = components["schemas"]["RoutineDetail"];
type RoutineRun = RoutineDetail["runs"][number];
type Act = "pause" | "resume" | "delete";

export const RUN_PAGE_SIZE = 20;

export const routinesKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-routines", agentId);
const runsKey = (client: ApiClient, routineId: string) =>
  scopedKey(client, "routine-runs", routineId);

const PAUSED_REASON = {
  person: "agent.routines.paused.person",
  misses: "agent.routines.paused.misses",
} as const satisfies Record<NonNullable<Routine["paused_reason"]>, MessageKey>;

interface StateView {
  readonly label: MessageKey;
  readonly dot: StatusDotStatus;
}

const STATE = {
  on: { label: "agent.routines.state.on", dot: "done" },
  paused: { label: "agent.routines.state.paused", dot: "idle" },
} as const satisfies Record<Routine["state"], StateView>;
const STATE_UNKNOWN: StateView = {
  label: "agent.routines.state.unknown",
  dot: "idle",
};

const RUN_STATE = {
  open: { label: "agent.routines.run.state.open", dot: "run" },
  ended: { label: "agent.routines.run.state.ended", dot: "done" },
  skipped: { label: "agent.routines.run.state.skipped", dot: "idle" },
  failed: { label: "agent.routines.run.state.failed", dot: "failed" },
} as const satisfies Record<RoutineRun["state"], StateView>;
const RUN_STATE_UNKNOWN: StateView = {
  label: "agent.routines.run.state.unknown",
  dot: "idle",
};

const RUN_REASON = {
  previous_run_open: "agent.routines.run.reason.previous_run_open",
  server_down: "agent.routines.run.serverDown",
  failed: "agent.routines.run.reason.failed",
  agent_stopped: "agent.routines.run.reason.agent_stopped",
  no_agent_admin: "agent.routines.run.reason.no_agent_admin",
  place_unreachable: "agent.routines.run.reason.place_unreachable",
  thread_work_stopped: "agent.routines.run.reason.thread_work_stopped",
  budget_refused: "agent.routines.run.reason.budget_refused",
  membership_unconfirmed: "agent.routines.run.reason.membership_unconfirmed",
} as const satisfies Record<NonNullable<RoutineRun["reason"]>, MessageKey>;

/** The words for a `details.reason_code` the routine routes answer 400 with. */
const REFUSAL_REASON = {
  no_run_left: "agent.routines.refused.no_run_left",
  binding_not_channel: "agent.routines.refused.binding_not_channel",
  bad_time_zone: "agent.routines.refused.bad_time_zone",
  bad_date: "agent.routines.refused.bad_date",
  no_days: "agent.routines.refused.schedule",
  bad_day: "agent.routines.refused.schedule",
  bad_hours: "agent.routines.refused.schedule",
} as const satisfies Record<string, MessageKey>;

const labelOf = (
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
 * The agent's routines: everyone who may read the agent sees them, their
 * instructions and runs. Making one needs the agent's channel list, which
 * only its managers read; pausing, turning on again and deleting show for
 * its managers and the person who made it, and the server judges each.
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
  const me = useMe()?.user?.id;
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = useRef(false);
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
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
  const act = useMutation<
    MessageKey,
    ApiError,
    { readonly kind: Act; readonly routine: Routine }
  >({
    onMutate: () => setNotice(""),
    mutationFn: async ({ kind, routine }) => {
      const path = { params: { path: { id: routine.id } } };
      if (kind === "delete") {
        await unwrap(client.DELETE("/v1/routines/{id}", path));
        return "agent.routines.deleted";
      }
      const moved = await unwrap(
        kind === "pause"
          ? client.POST("/v1/routines/{id}/pause", path)
          : client.POST("/v1/routines/{id}/resume", path),
      );
      if (kind === "pause")
        return moved.receipt_id === null
          ? "agent.routines.alreadyPaused"
          : "agent.routines.paused";
      return moved.receipt_id === null
        ? "agent.routines.alreadyOn"
        : "agent.routines.resumed";
    },
    onSuccess: async (said, { kind, routine }) => {
      setNotice(t(said));
      if (kind === "delete") {
        // The row that opened the dialog goes; the dialog sends focus here.
        toHeading.current = true;
        setOpenId(null);
      } else if (openId === null) {
        // The button pressed may be gone or changed; the keyboard waits here.
        heading.current?.focus();
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: routinesKey(client, agentId),
        }),
        queryClient.invalidateQueries({
          queryKey: runsKey(client, routine.id),
        }),
      ]);
    },
  });
  const rows = list.data?.items ?? [];
  const names = usePeopleNames(rows);
  const channels = useSlackChannelNames(
    agentId,
    manages ? rows.map((row) => row.channel_id) : [],
  );
  const channelOf = (id: string) => {
    const found = channels.data?.items.find((one) => one.id === id);
    return found?.state === "known" ? `#${found.name}` : id;
  };
  const mayAct = (row: Routine) =>
    manages ||
    (me !== undefined &&
      row.created_by_user_id !== null &&
      row.created_by_user_id.toLowerCase() === me.toLowerCase());
  const makerOf = (row: Routine) =>
    row.created_by_user_id === null
      ? t("agent.routines.maker.unknown")
      : (names.get(row.created_by_user_id) ??
        t("agent.conversations.requester.user", {
          id: row.created_by_user_id.slice(0, 8),
        }));
  const opened = rows.find((row) => row.id === openId) ?? null;
  // A modal dialog hides the page from sight and from screen readers, so
  // what an action says goes inside the dialog while one is open.
  const status = (
    <>
      {act.error ? (
        <FieldError>{routineRefusal(t, act.error, role)}</FieldError>
      ) : null}
      <output
        aria-live="polite"
        className={notice ? "text-control" : "sr-only"}
      >
        {notice}
      </output>
    </>
  );
  const shared: RowView = {
    channelOf,
    makerOf,
    mayAct,
    busy: act.isPending ? (act.variables?.routine.id ?? null) : null,
    onAct: (kind, routine) => {
      if (!act.isPending) act.mutate({ kind, routine });
    },
  };

  if (isApiError(list.error, "FORBIDDEN")) {
    return (
      <Section className="min-w-0" title={t("agent.routines.title")}>
        <Text variant="sub">{agentRefusal(t, list.error, role)}</Text>
      </Section>
    );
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
    <Section
      className="min-w-0"
      title={t("agent.routines.title")}
      titleProps={{ ref: heading, tabIndex: -1, className: "outline-none" }}
      description={t("agent.routines.hint")}
      actions={
        manages ? (
          <Button type="button" onClick={() => setCreating(true)}>
            {t("agent.routines.create")}
          </Button>
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        {list.data ? (
          <Text variant="sub" data-slot="routine-counts">
            {t("agent.routines.counts", {
              on: list.data.on_count,
              runs: list.data.runs_within_day,
            })}
          </Text>
        ) : null}
        {opened ? null : status}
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
          <RoutineTable rows={rows} view={shared} onOpen={setOpenId} />
        )}
      </div>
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
      {opened ? (
        <RoutineDetailDialog
          routine={opened}
          view={shared}
          status={status}
          onClose={() => setOpenId(null)}
          onCloseAutoFocus={(event) => {
            if (!toHeading.current) return;
            toHeading.current = false;
            event.preventDefault();
            heading.current?.focus();
          }}
        />
      ) : null}
    </Section>
  );
}

interface RowView {
  readonly channelOf: (channelId: string) => string;
  readonly makerOf: (row: Routine) => string;
  readonly mayAct: (row: Routine) => boolean;
  /** The routine a pause, turn-on or delete is under way for. */
  readonly busy: string | null;
  readonly onAct: (kind: Act, routine: Routine) => void;
}

function placeText(t: Translate, view: RowView, row: Routine) {
  const channel = view.channelOf(row.channel_id);
  return row.thread_ts === null
    ? t("agent.routines.place.channel", { channel })
    : t("agent.routines.place.thread", { channel });
}

function StateCell({ row }: { readonly row: Routine }) {
  const { t } = useI18n();
  const state = Object.hasOwn(STATE, row.state)
    ? STATE[row.state]
    : STATE_UNKNOWN;
  const reason = labelOf(PAUSED_REASON, row.paused_reason);
  return (
    <RowLines>
      <StatusText status={state.dot} data-state={row.state}>
        {t(state.label)}
      </StatusText>
      {row.state === "paused" && reason ? (
        <Text variant="meta" className="whitespace-normal">
          {t(reason)}
        </Text>
      ) : null}
    </RowLines>
  );
}

/** The one switch a row offers: pause while on, turn on again while paused. */
function ToggleButton({
  row,
  view,
  size = "sm",
}: {
  readonly row: Routine;
  readonly view: RowView;
  readonly size?: "sm" | "default";
}) {
  const { t } = useI18n();
  if (!view.mayAct(row)) return null;
  const kind = row.state === "paused" ? "resume" : "pause";
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      aria-label={t(
        kind === "pause" ? "agent.routines.pauseOf" : "agent.routines.resumeOf",
        { name: row.name },
      )}
      aria-disabled={view.busy === row.id || undefined}
      onClick={() => view.onAct(kind, row)}
    >
      {t(kind === "pause" ? "agent.routines.pause" : "agent.routines.resume")}
    </Button>
  );
}

// The table, its column heads and rows answer to the prototype's slot names,
// the ones scripts/verify/design-compare.mjs reads.
const HEAD_SLOT = { "data-slot": "table-head" } as const;

// Name and maker | schedule | posts to | next run | state | actions.
const COLUMNS =
  "minmax(0,1.2fr) minmax(0,1.4fr) minmax(0,1fr) max-content minmax(0,1fr) max-content";

function RoutineTable({
  rows,
  view,
  onOpen,
}: {
  readonly rows: readonly Routine[];
  readonly view: RowView;
  readonly onOpen: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const column = {
    name: t("agent.routines.column.name"),
    schedule: t("agent.routines.column.schedule"),
    place: t("agent.routines.column.place"),
    next: t("agent.routines.column.next"),
    state: t("agent.routines.column.state"),
    actions: t("agent.routines.column.actions"),
  };
  return (
    <GridTable
      aria-label={t("agent.routines.title")}
      columns={COLUMNS}
      align={["start", "start", "start", "start", "start", "end"]}
      narrowAt={640}
      narrowCards={true}
      data-slot="table"
    >
      <GridTableHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          {column.name}
        </GridTableColumnHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          {column.schedule}
        </GridTableColumnHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          {column.place}
        </GridTableColumnHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          {column.next}
        </GridTableColumnHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          {column.state}
        </GridTableColumnHeader>
        <GridTableColumnHeader {...HEAD_SLOT}>
          <span className="sr-only">{column.actions}</span>
        </GridTableColumnHeader>
      </GridTableHeader>
      {rows.map((row) => (
        <GridTableRow key={row.id} data-slot="table-row" data-state={row.state}>
          <GridTableCell className="min-w-0">
            <RowLines>
              <Text as="span" className="min-w-0 truncate" title={row.name}>
                {row.name}
              </Text>
              <Text variant="meta" className="min-w-0 truncate">
                {t("agent.routines.madeBy", { name: view.makerOf(row) })}
              </Text>
            </RowLines>
          </GridTableCell>
          <GridTableCell cardLabel={column.schedule} className="min-w-0">
            <Text as="span" className="whitespace-normal">
              {scheduleText(t, locale, row.schedule, row.time_zone)}
            </Text>
          </GridTableCell>
          <GridTableCell cardLabel={column.place} className="min-w-0">
            <Text as="span" className="whitespace-normal wrap-anywhere">
              {placeText(t, view, row)}
            </Text>
          </GridTableCell>
          <GridTableCell cardLabel={column.next}>
            {row.next_run_at === null ? (
              <Text variant="meta">{t("agent.routines.next.none")}</Text>
            ) : (
              <TableTime value={row.next_run_at} locale={locale} />
            )}
          </GridTableCell>
          <GridTableCell cardLabel={column.state}>
            <StateCell row={row} />
          </GridTableCell>
          <GridTableCell cardLabel={column.actions}>
            <span className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={t("agent.routines.runsOf", { name: row.name })}
                onClick={() => onOpen(row.id)}
              >
                {t("agent.routines.runs")}
              </Button>
              <ToggleButton row={row} view={view} />
            </span>
          </GridTableCell>
        </GridTableRow>
      ))}
    </GridTable>
  );
}

/** One routine: what it does, where, and its runs, newest first. */
function RoutineDetailDialog({
  routine,
  view,
  status,
  onClose,
  onCloseAutoFocus,
}: {
  readonly routine: Routine;
  readonly view: RowView;
  readonly status: ReactNode;
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [deleting, setDeleting] = useState(false);
  const pages = useInfiniteQuery({
    queryKey: runsKey(client, routine.id),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/routines/{id}", {
          params: {
            path: { id: routine.id },
            query: {
              limit: RUN_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<RoutineDetail>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
  const runs = pages.data?.pages.flatMap((page) => page.runs) ?? [];
  const mayAct = view.mayAct(routine);
  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-[var(--werft-layout-reading-width)]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{routine.name}</DialogTitle>
          <DialogDescription>
            {scheduleText(t, locale, routine.schedule, routine.time_zone)}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <KeyValueList
            items={[
              {
                label: t("agent.routines.column.state"),
                value: <StateCell row={routine} />,
              },
              {
                label: t("agent.routines.column.next"),
                // Plain text: a time trigger would take the dialog's first
                // focus and open its tooltip over the rows below.
                value:
                  routine.next_run_at === null
                    ? t("agent.routines.next.none")
                    : new Date(routine.next_run_at).toLocaleString(locale, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }),
              },
              {
                label: t("agent.routines.column.place"),
                value: placeText(t, view, routine),
              },
              {
                label: t("agent.routines.column.maker"),
                value: view.makerOf(routine),
              },
              {
                label: t("agent.routines.form.tokenMax"),
                value:
                  routine.run_token_max === null
                    ? t("agent.routines.detail.tokenMaxNone")
                    : routine.run_token_max.toLocaleString(locale),
              },
              {
                label: t("agent.routines.detail.instructions"),
                value:
                  routine.instructions === null ? (
                    t("agent.routines.detail.instructionsHidden")
                  ) : (
                    <span className="whitespace-pre-wrap wrap-anywhere">
                      {routine.instructions}
                    </span>
                  ),
              },
            ]}
          />
          {pages.isPending ? (
            <Skeleton lines={2} label={t("agent.routines.detail.loading")} />
          ) : pages.error && runs.length === 0 ? (
            <LoadFailure
              error={pages.error}
              onRetry={() => void pages.refetch()}
            />
          ) : runs.length === 0 ? (
            <EmptyState
              framed
              size="sm"
              title={t("agent.routines.detail.empty")}
            />
          ) : (
            <RunTable runs={runs} />
          )}
          {pages.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              aria-disabled={pages.isFetchingNextPage || undefined}
              onClick={() => {
                if (!pages.isFetchingNextPage) void pages.fetchNextPage();
              }}
            >
              {t("agent.routines.detail.more")}
            </Button>
          ) : null}
          {status}
        </div>
        <DialogFooter>
          {mayAct ? (
            <>
              <Button
                type="button"
                variant="outline"
                aria-label={t("agent.routines.deleteOf", {
                  name: routine.name,
                })}
                onClick={() => setDeleting(true)}
              >
                {t("agent.routines.delete")}
              </Button>
              <ToggleButton row={routine} view={view} size="default" />
            </>
          ) : null}
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("agent.routines.detail.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title={t("agent.routines.deleteTitle", { name: routine.name })}
          consequence={t("agent.routines.deleteConsequence")}
          confirmLabel={t("agent.routines.delete")}
          cancelLabel={t("common.cancel")}
          tone="danger"
          role="alertdialog"
          busy={view.busy === routine.id}
          onConfirm={() => {
            setDeleting(false);
            view.onAct("delete", routine);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

// Scheduled for | result | tokens used | session.
const RUN_COLUMNS = "max-content minmax(0,1fr) max-content max-content";

function RunTable({ runs }: { readonly runs: readonly RoutineRun[] }) {
  const { t, locale } = useI18n();
  const column = {
    scheduled: t("agent.routines.run.column.scheduled"),
    result: t("agent.routines.run.column.result"),
    tokens: t("agent.routines.run.column.tokens"),
    session: t("agent.routines.run.column.session"),
  };
  return (
    <GridTable
      aria-label={t("agent.routines.runs")}
      columns={RUN_COLUMNS}
      align={["start", "start", "end", "start"]}
      narrowAt={640}
      narrowCards={true}
    >
      <GridTableHeader>
        <GridTableColumnHeader>{column.scheduled}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.result}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.tokens}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.session}</GridTableColumnHeader>
      </GridTableHeader>
      {runs.map((run) => {
        const reason = labelOf(RUN_REASON, run.reason);
        const state = Object.hasOwn(RUN_STATE, run.state)
          ? RUN_STATE[run.state]
          : RUN_STATE_UNKNOWN;
        // The server's one row for the times it was down.
        const serverDown =
          run.state === "skipped" && run.reason === "server_down";
        return (
          <GridTableRow key={run.id} data-state={run.state}>
            <GridTableCell>
              <TableTime value={run.scheduled_at} locale={locale} />
            </GridTableCell>
            <GridTableCell cardLabel={column.result} className="min-w-0">
              <RowLines>
                <StatusText status={state.dot}>
                  {serverDown
                    ? t("agent.routines.run.serverDown", {
                        count: run.missed_count,
                      })
                    : t(state.label)}
                </StatusText>
                {reason && !serverDown ? (
                  <Text variant="meta" className="whitespace-normal">
                    {t(reason)}
                  </Text>
                ) : null}
                {run.paused_for_input === true ? (
                  <Text variant="meta" className="whitespace-normal">
                    {run.state === "open"
                      ? t("agent.routines.run.pausedForInput")
                      : t("agent.routines.run.skippedBehindInput")}
                  </Text>
                ) : null}
                {run.paused_for_tokens === true ? (
                  <Text variant="meta" className="whitespace-normal">
                    {t("agent.routines.run.pausedForTokens")}
                  </Text>
                ) : null}
              </RowLines>
            </GridTableCell>
            <GridTableCell cardLabel={column.tokens}>
              {run.tokens_used === null
                ? "—"
                : run.tokens_used.toLocaleString(locale)}
            </GridTableCell>
            <GridTableCell
              cardLabel={run.session_id ? column.session : undefined}
            >
              {run.session_id ? (
                <Link asChild variant="table">
                  <RouterLink
                    to="/sessions/$id"
                    params={{ id: run.session_id }}
                  >
                    {t("agent.routines.run.openSession")}
                  </RouterLink>
                </Link>
              ) : null}
            </GridTableCell>
          </GridTableRow>
        );
      })}
    </GridTable>
  );
}

/** Werft people by name where the reader may read them; the rest by id. */
function usePeopleNames(rows: readonly Routine[]) {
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
