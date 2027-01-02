import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import {
  type ApiError,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  Agent,
  LookAroundChannelSkip,
  LookAroundUnpostedReason,
  LookAroundUnread,
} from "@werft-ai/contracts";
import { agentQuery, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { DoneNotice, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  ConfirmDialog,
  cn,
  DangerZone,
  DangerZoneRow,
  EmptyState,
  formatTimestamp,
  ItemCount,
  KeyValueList,
  Link,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RowLines,
  RowList,
  RowListItem,
  RowMenu,
  RowMenuItem,
  Section,
  Skeleton,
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
import { useId, useState } from "react";
import { useRole } from "../../auth/guard.tsx";
import { useAgentAccess } from "../../components/agent-access.tsx";
import { channelText } from "../../components/channel-text.ts";
import { useFoundChannels } from "../../components/found-channels.ts";
import {
  goalPastTitle,
  proposalsKey,
} from "../../components/inbox-proposals.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { PagedListFooter } from "../../components/paged-list-footer.tsx";
import { usePeopleNames } from "../../components/people-names.ts";
import { ProposalAnswers } from "../../components/proposal-answers.tsx";
import { OPENS_ROW, TABLE_ROW_LINK } from "../../components/row-link.ts";
import { PHONE_LINE, PHONE_ROW } from "../../components/stacked-cells.ts";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { OutsideLink } from "../package-security-windows.tsx";
import { AgentNotFound } from "./agent-not-found.tsx";
import { PickChannels, watchedChannels } from "./routine-channels.tsx";
import { RoutineEditDialog } from "./routine-form.tsx";
import { RoutineHeld } from "./routine-held.tsx";
import {
  runBlocked,
  runReasons,
  underWayReason,
} from "./routine-run-reasons.ts";
import {
  KindBadge,
  labelOf,
  makerName,
  placeText,
  type Routine,
  type RoutineDetail,
  routineRefusal,
  routineRunsQuery,
  routinesKey,
  runsKey,
  StateText,
  type StateView,
  scheduleText,
  useChannelNames,
} from "./routines.tsx";
import { useSlackBindings } from "./slack/queries.ts";
import { SECTION } from "./slack/shared.ts";
import { agentWorkspaceMcpQuery } from "./workspace-mcp-data.ts";

type RoutineRun = RoutineDetail["runs"][number];
type Act = "pause" | "resume" | "delete" | "run";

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

const PAUSED_REASON = {
  person: "agent.routines.paused.person",
  managing_team_changed: "agent.routines.paused.managing_team_changed",
  channel_shared: "agent.routines.paused.channel_shared",
  misses: "agent.routines.paused.misses",
  ignored: "agent.routines.paused.ignored",
} as const satisfies Record<NonNullable<Routine["paused_reason"]>, MessageKey>;

export function RoutineDetailScreen() {
  const { id, routineId } = useParams({
    from: "/authed/agents/$id/routines/$routineId",
  });
  // Keyed, so a refusal said for one routine is gone from the next one's page.
  return <RoutinePage key={routineId} agentId={id} routineId={routineId} />;
}

function RoutinePage({
  agentId,
  routineId,
}: {
  readonly agentId: string;
  readonly routineId: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const agent = useQuery(agentQuery(client, agentId));
  const pages = useInfiniteQuery(routineRunsQuery(client, routineId));
  const first = pages.data?.pages[0]?.routine;
  const gone = (error: unknown) =>
    isApiError(error, "NOT_FOUND") || isApiError(error, "FORBIDDEN");
  if (gone(agent.error) || gone(pages.error)) return <AgentNotFound />;
  if (first && first.agent_id.toLowerCase() !== agentId.toLowerCase())
    return <AgentNotFound />;
  const failed = agent.error ?? (first ? null : pages.error);
  if (failed) {
    return (
      <LoadFailure
        error={failed}
        onRetry={() => {
          void agent.refetch();
          void pages.refetch();
        }}
      />
    );
  }
  if (!agent.data || !first) {
    return <Skeleton lines={3} label={t("agent.routines.detail.loading")} />;
  }
  return (
    <RoutineView
      agent={agent.data.agent}
      routine={first}
      people={pages.data?.pages[0]?.people}
      month={pages.data?.pages[0]?.this_month}
      runs={pages.data?.pages.flatMap((page) => page.runs) ?? []}
      runsTotal={pages.data?.pages[0]?.runs_total}
      runsState={pages}
    />
  );
}

type Source = NonNullable<Routine["sources"]>[number];

const SOURCE_LINE = {
  code: "agent.routines.source.code",
  issues: "agent.routines.source.issues",
  ci: "agent.routines.source.ci",
} as const satisfies Record<"code" | "issues" | "ci", MessageKey>;

/** Why a run did not read a channel. */
const RUN_CHANNEL_REASON = {
  private_channel: "agent.routines.run.channel.private_channel",
  external_shared: "agent.routines.run.channel.external_shared",
  sharing_unconfirmed: "agent.routines.run.channel.sharing_unconfirmed",
  channel_off: "agent.routines.run.channel.channel_off",
  not_in_channel: "agent.routines.run.channel.not_in_channel",
  outsiders_here: "agent.routines.run.channel.outsiders_here",
  unavailable: "agent.routines.run.channel.unavailable",
} as const satisfies Record<LookAroundChannelSkip, MessageKey>;

/** Why a run did not read a place; a channel's reason is with its channel. */
const UNREAD_REASON = {
  refused: "agent.routines.run.unreadPlace.refused",
  failed: "agent.routines.run.unreadPlace.failed",
  not_read: "agent.routines.run.unreadPlace.not_read",
  turned_off: "agent.routines.run.unreadPlace.turned_off",
  not_yet: "agent.routines.run.unreadPlace.not_yet",
} as const satisfies Record<
  Exclude<LookAroundUnread, LookAroundChannelSkip>,
  MessageKey
>;

// A workspace MCP server is named from the agent's list, which only its
// managers and managing team read; anyone else sees the server's id.
function useSourceLine(agentId: string, sources: readonly Source[]) {
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery({
    ...agentWorkspaceMcpQuery(client, agentId),
    enabled: sources.some((source) => source.kind === "connector"),
  });
  const serverName = (id: string) =>
    servers.data?.items.find((server) => server.server_id === id)?.name ?? id;
  return (source: Exclude<Source, { kind: "channel" }>) => {
    switch (source.kind) {
      case "code":
      case "issues":
      case "ci":
        return t(SOURCE_LINE[source.kind], {
          repository: source.repository_id,
        });
      case "connector":
        return t("agent.routines.source.connector", {
          server: serverName(source.server_id),
        });
      case "past_tasks":
        return t("agent.routines.source.past_tasks");
    }
  };
}

function SourceList({
  agentId,
  sources,
  channelOf,
}: {
  readonly agentId: string;
  readonly sources: readonly Source[];
  readonly channelOf: (id: string | null) => string;
}) {
  const { t } = useI18n();
  const line = useSourceLine(agentId, sources);
  const channels = sources.filter((source) => source.kind === "channel");
  if (sources.length === 0) return t("agent.routines.sources.none");
  return (
    <ul className="m-0 flex min-w-0 flex-col gap-1 p-0">
      {sources.map((source) =>
        source.kind === "channel" ? null : (
          <li key={source.id} className="wrap-anywhere">
            {line(source)}
          </li>
        ),
      )}
      {channels.length > 0 ? (
        <li className="wrap-anywhere">
          {t("agent.routines.source.channels", {
            channels: channels
              .map((source) => channelOf(source.channel_id))
              .join(", "),
          })}
        </li>
      ) : null}
    </ul>
  );
}

function RoutineView({
  agent,
  routine,
  people,
  month,
  runs,
  runsTotal,
  runsState,
}: {
  readonly agent: Agent;
  readonly routine: Routine;
  readonly people: RoutineDetail["people"];
  /** None for a `task` routine. */
  readonly month: RoutineDetail["this_month"];
  readonly runs: readonly RoutineRun[];
  readonly runsTotal: number | undefined;
  readonly runsState: {
    readonly error: Error | null;
    readonly hasNextPage: boolean;
    readonly isFetchingNextPage: boolean;
    readonly fetchNextPage: () => unknown;
    readonly refetch: () => unknown;
  };
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const role = useRole();
  const manages = useAgentAccess(agent) === "manage";
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const names = usePeopleNames(people);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState(false);
  const allowed = routine.allowed;
  const watched = watchedChannels(routine);
  const watchesOthers = (routine.sources ?? []).some(
    (source) =>
      source.kind === "channel" &&
      (source.channel_id === null || source.channel_id !== routine.channel_id),
  );
  const bindings = useSlackBindings(
    agent.id,
    watchesOthers || allowed?.set_channels === true,
  );
  const home =
    bindings.data?.items.find((one) => one.home)?.external_surface_id ?? null;
  const channelOf = useChannelNames(agent.id, [
    routine.channel_id,
    ...watched,
    ...(home === null ? [] : [home]),
  ]);
  const act = useMutation<MessageKey, ApiError, Act>({
    onMutate: () => setNotice(""),
    mutationFn: async (kind) => {
      const path = { params: { path: { id: routine.id } } };
      if (kind === "delete") {
        await unwrap(client.DELETE("/v1/routines/{id}", path));
        return "agent.routines.deleted";
      }
      if (kind === "run") {
        await unwrap(client.POST("/v1/routines/{id}/run", path));
        return "agent.routines.runNow.opened";
      }
      if (kind === "pause") {
        const paused = await unwrap(
          client.POST("/v1/routines/{id}/pause", path),
        );
        return paused.receipt_id === null
          ? "agent.routines.alreadyPaused"
          : "agent.routines.paused";
      }
      const on = await unwrap(client.POST("/v1/routines/{id}/resume", path));
      if (on.receipt_id === null) return "agent.routines.alreadyOn";
      return on.unposted
        ? "agent.routines.resumedUnposted"
        : "agent.routines.resumed";
    },
    onSuccess: async (said, kind) => {
      if (kind === "delete") {
        queryClient.removeQueries({ queryKey: runsKey(client, routine.id) });
        await queryClient.invalidateQueries({
          queryKey: routinesKey(client, agent.id),
        });
        await navigate({
          to: "/agents/$id",
          params: { id: agent.id },
          search: { tab: "routines" },
        });
        return;
      }
      setNotice(t(said));
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: routinesKey(client, agent.id),
        }),
        queryClient.invalidateQueries({
          queryKey: runsKey(client, routine.id),
        }),
      ]);
    },
  });
  // A window opens on a page that says nothing of what was pressed before.
  const clearSaid = () => {
    setNotice("");
    if (act.isError) act.reset();
  };
  // What is shown but off, for one not known to be in its private channel.
  const outside = allowed?.outside_channel ?? [];
  const outsideId = useId();
  const offFor = (act: (typeof outside)[number]) =>
    outside.includes(act)
      ? ({ "aria-disabled": true, "aria-describedby": outsideId } as const)
      : undefined;
  const editOff = offFor("edit");
  // What the page already shows keeps a run from opening; the server knows
  // more, and says so once asked.
  const runOff: MessageKey | undefined = runs.some(
    (run) => run.state === "open",
  )
    ? "agent.routines.runNow.off.open"
    : agent.emergency_stop || agent.status !== "active"
      ? "agent.routines.runNow.off.stopped"
      : agent.awaiting_budget
        ? "agent.routines.runNow.off.budget"
        : undefined;
  const pickOff = offFor("set_channels");
  const resumeOff = offFor("resume");
  const toggle =
    routine.state === "on" && allowed?.pause
      ? ("pause" as const)
      : routine.state === "paused" && (allowed?.resume || resumeOff)
        ? ("resume" as const)
        : null;
  const toggleOff = toggle === "resume" ? resumeOff : undefined;
  const editable =
    routine.state !== "ended" && (allowed?.edit === true || !!editOff);
  const pickable = allowed?.set_channels === true || !!pickOff;
  // A look-around that watches other channels proposes in the home channel.
  const place = !watchesOthers ? (
    placeText(t, channelOf(routine.channel_id), routine)
  ) : bindings.isSuccess &&
    home === null &&
    !bindings.data.hidden_private_channels ? (
    <StatusText status="wait">{t("agent.routines.place.noHome")}</StatusText>
  ) : (
    <RowLines>
      <span>
        {home === null
          ? t("slack.home")
          : t("agent.routines.place.home", { channel: channelOf(home) })}
      </span>
      <span>{t("agent.routines.place.inbox")}</span>
      <Text variant="meta" className="whitespace-normal">
        {t("agent.routines.place.homeWhy")}
      </Text>
    </RowLines>
  );
  const pausedWhy = labelOf(PAUSED_REASON, routine.paused_reason);
  const { found } = useFoundChannels();
  const madeFrom = routine.found_by_search && found(routine.found_by_search);

  return (
    <Page
      title={routine.name}
      titleAside={
        <>
          <StateText row={routine} />
          <KindBadge kind={routine.kind} />
        </>
      }
      description={
        <>
          {!routine.updates_repository_id &&
            `${t("agent.routines.detail.readOnly")} · `}
          {t("agent.routines.detail.nextRun")}{" "}
          {routine.next_run_at === null ? (
            t("agent.routines.next.none")
          ) : (
            <TableTime value={routine.next_run_at} locale={locale} />
          )}
        </>
      }
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <RouterLink to="/agents/$id" params={{ id: agent.id }}>
              {agent.name}
            </RouterLink>
          </PageBreadcrumbLink>
          <PageBreadcrumbLink asChild>
            <RouterLink
              to="/agents/$id"
              params={{ id: agent.id }}
              search={{ tab: "routines" }}
            >
              {t("menu.routines")}
            </RouterLink>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
      actions={
        toggle || editable || pickable ? (
          <>
            {editable ? (
              <Button
                type="button"
                variant="outline"
                {...editOff}
                onClick={() => {
                  if (editOff) return;
                  clearSaid();
                  setEditing(true);
                }}
              >
                {t("agent.routines.edit")}
              </Button>
            ) : null}
            {pickable ? (
              <Button
                type="button"
                variant="outline"
                {...pickOff}
                onClick={() => {
                  if (pickOff) return;
                  clearSaid();
                  setPicking(true);
                }}
              >
                {t("agent.routines.pick.title")}
              </Button>
            ) : null}
            {toggle ? (
              <Button
                type="button"
                variant="outline"
                aria-disabled={act.isPending || undefined}
                {...toggleOff}
                once={true}
                onClick={() => {
                  if (!act.isPending && !toggleOff) act.mutate(toggle);
                }}
              >
                {t(
                  toggle === "pause"
                    ? "agent.routines.pause"
                    : "agent.routines.resume",
                )}
              </Button>
            ) : null}
            {editable ? (
              <RowMenu
                label={t("agent.routines.menu", { name: routine.name })}
                disabled={act.isPending}
              >
                {(close) => (
                  <RowMenuItem
                    reason={
                      editOff
                        ? t("agent.routines.outsideChannel")
                        : runOff && t(runOff)
                    }
                    onSelect={() => {
                      close();
                      act.mutate("run");
                    }}
                  >
                    {t("agent.routines.runNow")}
                  </RowMenuItem>
                )}
              </RowMenu>
            ) : null}
          </>
        ) : undefined
      }
      phoneActions={
        toggle || editable || pickable ? (
          <RowMenu
            label={t("agent.routines.menu", { name: routine.name })}
            disabled={act.isPending}
          >
            {(close) => {
              const withheld = (off: object | undefined) =>
                off && t("agent.routines.outsideChannel");
              return (
                <>
                  {editable ? (
                    <RowMenuItem
                      reason={withheld(editOff)}
                      onSelect={() => {
                        close();
                        clearSaid();
                        setEditing(true);
                      }}
                    >
                      {t("agent.routines.edit")}
                    </RowMenuItem>
                  ) : null}
                  {pickable ? (
                    <RowMenuItem
                      reason={withheld(pickOff)}
                      onSelect={() => {
                        close();
                        clearSaid();
                        setPicking(true);
                      }}
                    >
                      {t("agent.routines.pick.title")}
                    </RowMenuItem>
                  ) : null}
                  {toggle ? (
                    <RowMenuItem
                      reason={withheld(toggleOff)}
                      onSelect={() => {
                        close();
                        act.mutate(toggle);
                      }}
                    >
                      {t(
                        toggle === "pause"
                          ? "agent.routines.pause"
                          : "agent.routines.resume",
                      )}
                    </RowMenuItem>
                  ) : null}
                  {editable ? (
                    <RowMenuItem
                      reason={withheld(editOff) ?? (runOff && t(runOff))}
                      onSelect={() => {
                        close();
                        act.mutate("run");
                      }}
                    >
                      {t("agent.routines.runNow")}
                    </RowMenuItem>
                  ) : null}
                </>
              );
            }}
          </RowMenu>
        ) : null
      }
      stackBelow="wrap"
    >
      {outside.length > 0 ? (
        <Text id={outsideId} variant="sub">
          {t("agent.routines.outsideChannel")}
        </Text>
      ) : null}
      {editing ? (
        <RoutineEditDialog
          routine={routine}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setNotice(t("agent.routines.edited"));
          }}
        />
      ) : null}
      {picking ? (
        <PickChannels
          agentId={agent.id}
          routine={routine}
          channelOf={channelOf}
          home={home === null ? null : channelOf(home)}
          onClose={() => setPicking(false)}
          onSaved={() => {
            setPicking(false);
            setNotice(t("agent.routines.pick.saved"));
          }}
        />
      ) : null}
      {act.error ? (
        <RefusalNote>
          {(act.variables === "run" &&
            runBlocked(t, routine.kind, act.error)) ||
            routineRefusal(t, act.error, role)}
        </RefusalNote>
      ) : null}
      <DoneNotice>{notice}</DoneNotice>
      {routine.state === "ended" ? (
        <Text variant="sub">{t("agent.routines.detail.ended")}</Text>
      ) : null}
      <RoutineHeld routine={routine} />
      <section>
        {/* The label column is as wide as its longest label, each on one line. */}
        <KeyValueList
          variant="grid"
          className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
          items={[
            {
              label: t("agent.routines.detail.instructions"),
              value:
                routine.instructions === null ? (
                  t("agent.routines.detail.instructionsHidden")
                ) : (
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="min-w-0 whitespace-pre-wrap text-start wrap-anywhere">
                      {routine.instructions}
                    </span>
                    {madeFrom ? (
                      <Text variant="meta" className="wrap-anywhere">
                        {t(
                          routine.found_by_search?.in_conversation
                            ? "dm.answer.foundEarlier"
                            : "agent.routines.detail.madeFromSearch",
                          madeFrom,
                        )}
                      </Text>
                    ) : null}
                  </div>
                ),
            },
            {
              label: t("agent.routines.column.schedule"),
              value: scheduleText(
                t,
                locale,
                routine.schedule,
                routine.time_zone,
              ),
            },
            { label: t("agent.routines.column.place"), value: place },
            {
              label: t("agent.routines.column.maker"),
              value: makerName(t, names, routine),
            },
            ...(routine.sources === null
              ? []
              : [
                  {
                    label: t("agent.routines.detail.sources"),
                    value: (
                      <SourceList
                        agentId={agent.id}
                        sources={routine.sources}
                        channelOf={channelOf}
                      />
                    ),
                  },
                ]),
            ...(month
              ? [
                  {
                    label: t("agent.routines.month"),
                    value: [
                      t("agent.routines.month.counts", {
                        runs: month.runs.toLocaleString(locale),
                        proposals: month.proposals.toLocaleString(locale),
                        started: month.started.toLocaleString(locale),
                      }),
                      ...(month.cost_usd === null
                        ? []
                        : [
                            t("agent.routines.month.cost", {
                              cost: OPERATIONS_MESSAGES[locale].format.usd(
                                month.cost_usd,
                              ),
                            }),
                          ]),
                      ...(month.team_since
                        ? [
                            t("agent.routines.month.teamSince", {
                              at: formatTimestamp(month.team_since, locale),
                            }),
                          ]
                        : []),
                    ].join(" · "),
                  },
                ]
              : []),
            ...(routine.state === "paused" && pausedWhy
              ? [
                  {
                    label: t("agent.routines.detail.pausedWhy"),
                    value: t(pausedWhy),
                  },
                ]
              : []),
            {
              label: t("agent.routines.form.tokenMax"),
              value:
                routine.run_token_max === null
                  ? t("agent.routines.detail.tokenMaxNone")
                  : routine.run_token_max.toLocaleString(locale),
            },
          ]}
        />
      </section>
      {routine.kind === "look_around" ? (
        <>
          <OpenProposals agentId={agent.id} routineId={routine.id} />
          <UnpostedProposals
            agentId={agent.id}
            routineId={routine.id}
            manages={manages}
          />
        </>
      ) : null}
      <Section
        title={t("agent.routines.runs")}
        badge={
          // An older server does not count them.
          runsTotal === undefined ? undefined : (
            <ItemCount
              count={runsTotal.toLocaleString(locale)}
              countLabel={undefined}
            />
          )
        }
        description={t(
          routine.kind === "look_around"
            ? "agent.routines.detail.runsAbout.look_around"
            : "agent.routines.detail.runsAbout.task",
        )}
      >
        <div className="flex min-w-0 flex-col gap-4">
          {runs.length === 0 && runsState.error ? (
            <LoadFailure
              error={runsState.error}
              onRetry={() => void runsState.refetch()}
            />
          ) : runs.length === 0 ? (
            <EmptyState
              framed
              size="sm"
              title={t("agent.routines.detail.empty")}
            />
          ) : (
            <RunTable
              runs={runs}
              kind={routine.kind}
              agentId={agent.id}
              sources={routine.sources ?? []}
            />
          )}
          {runsState.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              aria-disabled={runsState.isFetchingNextPage || undefined}
              onClick={() => {
                if (!runsState.isFetchingNextPage)
                  void runsState.fetchNextPage();
              }}
            >
              {t("agent.routines.detail.more")}
            </Button>
          ) : null}
        </div>
      </Section>
      {allowed?.delete ? (
        <DangerZone title={t("workspace.danger")}>
          <DangerZoneRow
            title={t("agent.routines.deleteRow")}
            description={t("agent.routines.deleteConsequence")}
            actionLabel={t("agent.routines.delete")}
            disabled={act.isPending}
            onAction={() => setDeleting(true)}
          />
        </DangerZone>
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("agent.routines.deleteTitle", { name: routine.name })}
        consequence={t("agent.routines.deleteConsequence")}
        confirmLabel={t("agent.routines.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        role="alertdialog"
        busy={act.isPending}
        onConfirm={() => {
          setDeleting(false);
          act.mutate("delete");
        }}
      />
    </Page>
  );
}

type OpenProposal =
  components["schemas"]["ListTaskProposalsResponse"]["items"][number];

/**
 * What the routine's runs proposed that is still open, to start or skip as
 * from its Slack card. One pressed here stays once it leaves the list, so
 * what the press came to stays shown.
 */
function OpenProposals({
  agentId,
  routineId,
}: {
  readonly agentId: string;
  readonly routineId: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const pages = useInfiniteQuery({
    // Under the agent's, so a [Start] anywhere on it reads these again.
    queryKey: [...proposalsKey(client, agentId), routineId],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/task-proposals", {
          params: {
            query: {
              routine_id: routineId,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
  });
  const [pressed, setPressed] = useState<readonly OpenProposal[]>([]);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const isOpen = (id: string) => items.some((item) => item.id === id);
  const rows = [...pressed.filter((item) => !isOpen(item.id)), ...items].sort(
    (a, b) => a.opened_at.localeCompare(b.opened_at),
  );
  if (rows.length === 0 && !pages.error) return null;
  return (
    <Section
      title={t("agent.routines.proposals.title")}
      badge={
        items.length > 0 ? (
          <ItemCount
            count={pages.hasNextPage ? `${items.length}+` : items.length}
            countLabel={undefined}
            tone="attention"
          />
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        {rows.length > 0 ? (
          <RowList variant="joined" framed={false} className="border-y">
            {rows.map((item) => (
              <ProposalRow
                key={item.id}
                agentId={agentId}
                proposal={item}
                open={isOpen(item.id)}
                onPressed={() => {
                  setPressed((kept) => [
                    ...kept.filter((other) => other.id !== item.id),
                    item,
                  ]);
                  // The run and the month count it as started from now on.
                  void queryClient.invalidateQueries({
                    queryKey: runsKey(client, routineId),
                  });
                }}
              />
            ))}
          </RowList>
        ) : null}
        <PagedListFooter list={pages} />
      </div>
    </Section>
  );
}

/** What a proposal says, when it was made and where its run looked. */
// A column that may wrap is as wide as its longest line, not as the row.
const PROPOSAL_ROW =
  "flex-col flex-nowrap items-stretch px-0 text-control" as const;

function ProposalWords({ proposal }: { readonly proposal: OpenProposal }) {
  const { t, locale } = useI18n();
  const goal = goalPastTitle(proposal);
  const lookedAt = proposal.looked_at ?? [];
  return (
    <>
      <RowLines>
        <span
          className={cn(
            "min-w-0 max-w-full font-medium",
            // With no task under it, this line is all there is to read.
            goal === proposal.title
              ? "whitespace-pre-wrap wrap-anywhere"
              : "truncate",
          )}
        >
          {proposal.title}
        </span>
        <Text variant="meta" className="whitespace-normal wrap-anywhere">
          <TableTime value={proposal.opened_at} locale={locale} />
          {proposal.unposted_reason ? null : (
            <>
              {" "}
              · {t("agent.routines.proposals.expires")}{" "}
              <TableTime value={proposal.expires_at} locale={locale} />
            </>
          )}
          {lookedAt.length > 0 ? (
            <>
              {" "}
              ·{" "}
              {t("agent.routines.proposals.lookedAt", {
                channels: lookedAt
                  .map((channel) => watchedName(t, channel))
                  .join(", "),
              })}
            </>
          ) : null}
        </Text>
      </RowLines>
      {goal === proposal.title ? null : (
        <p className="m-0 whitespace-pre-wrap wrap-anywhere">{goal}</p>
      )}
      {proposal.done_when ? (
        <p className="m-0 whitespace-pre-wrap wrap-anywhere">
          {t("agent.routines.proposals.doneWhen")} {proposal.done_when}
        </p>
      ) : null}
    </>
  );
}

const watchedName = (
  t: Translate,
  {
    channel_id: id,
    ...told
  }: {
    readonly channel_id: string | null;
    readonly name: string | null;
    readonly is_private?: boolean | undefined;
  },
) => channelText(t, { id, ...told });

const UNPOSTED_REASON = {
  unposted: "agent.routines.unposted.unposted",
  no_home: "agent.routines.unposted.no_home",
  home_off: "agent.routines.unposted.home_off",
  home_archived: "agent.routines.unposted.home_archived",
  home_outsiders: "agent.routines.unposted.home_outsiders",
  home_unconfirmed: "agent.routines.unposted.home_unconfirmed",
} as const satisfies Record<LookAroundUnpostedReason, MessageKey>;

/** What the routine's runs proposed that never went up in Slack, and why. */
function UnpostedProposals({
  agentId,
  routineId,
  manages,
}: {
  readonly agentId: string;
  readonly routineId: string;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const pages = useInfiniteQuery({
    queryKey: [...proposalsKey(client, agentId), routineId, "unposted"],
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/task-proposals", {
          params: {
            query: {
              routine_id: routineId,
              unposted: "true",
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
  });
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  if (items.length === 0 && !pages.error) return null;
  return (
    <Section
      title={t("agent.routines.unposted.title")}
      badge={
        items.length > 0 ? (
          <ItemCount
            count={pages.hasNextPage ? `${items.length}+` : items.length}
            countLabel={undefined}
            tone="attention"
          />
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        {items.length > 0 ? (
          <RowList variant="joined" framed={false} className="border-y">
            {items.map((item) => {
              const reason = item.unposted_reason ?? null;
              const why = labelOf(UNPOSTED_REASON, reason);
              return (
                <RowListItem key={item.id} className={PROPOSAL_ROW}>
                  <ProposalWords proposal={item} />
                  <Alert>
                    <AlertDescription>
                      {t(why ?? "agent.routines.unposted.unposted")}
                    </AlertDescription>
                    {manages && reason !== "unposted" ? (
                      <AlertActions>
                        <Button asChild size="sm" variant="outline">
                          <RouterLink
                            to="/agents/$id"
                            params={{ id: agentId }}
                            search={{ tab: "slack" }}
                            hash={SECTION.channels}
                          >
                            {t("agent.routines.unposted.setHome")}
                          </RouterLink>
                        </Button>
                      </AlertActions>
                    ) : null}
                  </Alert>
                </RowListItem>
              );
            })}
          </RowList>
        ) : null}
        <PagedListFooter list={pages} />
      </div>
    </Section>
  );
}

function ProposalRow({
  agentId,
  proposal,
  open,
  onPressed,
}: {
  readonly agentId: string;
  readonly proposal: OpenProposal;
  /** Still on the list: open and not past its time. */
  readonly open: boolean;
  readonly onPressed: () => void;
}) {
  const { t } = useI18n();
  return (
    <RowListItem className={PROPOSAL_ROW}>
      <ProposalWords proposal={proposal} />
      <ProposalAnswers
        agentId={agentId}
        proposalId={proposal.id}
        teamId={proposal.slack_thread?.team_id}
        open={open}
        skippable
        beside={
          open ? (
            <Link asChild className="text-caption">
              <RouterLink
                to="/inbox"
                search={{ request: `proposal:${proposal.id}` } as never}
              >
                {t("agent.routines.proposals.inInbox")}
              </RouterLink>
            </Link>
          ) : null
        }
        onPressed={onPressed}
      />
    </RowListItem>
  );
}

/** Every one was taken back as it never went up in Slack. */
const noneUp = ({
  open,
  started,
  expired,
  withdrawn,
  unposted,
}: NonNullable<RoutineRun["proposals"]>) =>
  open + started + expired === 0 && withdrawn === unposted;

/** What a look-around run's proposals came to, as its result. */
function proposalsMade(
  t: Translate,
  made: NonNullable<RoutineRun["proposals"]>,
): { count: number; text: string; dot: StateView["dot"] } {
  const { open, started, expired, withdrawn } = made;
  const count = open + started + expired + withdrawn;
  const dot = open > 0 ? "wait" : started > 0 ? "done" : "idle";
  if (count === 0)
    return { count, dot, text: t("agent.routines.run.foundNothing") };
  if (noneUp(made))
    return {
      count,
      dot: "wait",
      text: t("agent.routines.run.proposals.noneUp", { count }),
    };
  if (open === count)
    return {
      count,
      dot,
      text: t("agent.routines.run.proposals.untouched", { count }),
    };
  return {
    count,
    dot,
    text: countWithParts(t, [
      ["agent.routines.run.proposals.count", count],
      ["agent.routines.run.proposals.open", open],
      ["agent.routines.run.proposals.started", started],
      ["agent.routines.run.proposals.expired", expired],
      ["agent.routines.run.proposals.withdrawn", withdrawn],
    ]),
  };
}

/** A count and what it is made of, leaving out what there is none of. */
const countWithParts = (
  t: Translate,
  counts: readonly (readonly [MessageKey, number])[],
) =>
  counts
    .filter(([, count]) => count > 0)
    .map(([key, count]) => t(key, { count }))
    .join(" · ");

/** Those that never went up, counted only where the result does not say it. */
const unpostedText = (
  t: Translate,
  made: NonNullable<RoutineRun["proposals"]>,
) =>
  countWithParts(t, [
    ["agent.routines.run.unposted", noneUp(made) ? 0 : made.unposted],
    ["agent.routines.run.unposted.channelShared", made.unposted_channel_shared],
    [
      "agent.routines.run.unposted.sharingUnconfirmed",
      made.unposted_sharing_unconfirmed,
    ],
    ["agent.routines.run.unposted.refused", made.unposted_refused ?? 0],
    ["agent.routines.run.unread", made.unread ?? 0],
  ]);

// On a phone the result, the cost and the session share the line under the time.
const RUN_FACT = `${PHONE_LINE} as-rows:basis-auto as-rows:max-w-full as-rows:self-start as-rows:py-0.5`;

function RunTable({
  runs,
  kind,
  agentId,
  sources,
}: {
  readonly runs: readonly RoutineRun[];
  readonly kind: Routine["kind"];
  readonly agentId: string;
  readonly sources: readonly Source[];
}) {
  const { t, locale } = useI18n();
  const line = useSourceLine(agentId, sources);
  const column = {
    scheduled: t("agent.routines.run.column.scheduled"),
    result: t("agent.routines.run.column.result"),
    session: t("agent.routines.run.column.session"),
    cost: t("agent.routines.run.column.cost"),
  };
  return (
    <TableContainer label={t("agent.routines.runs")} framed>
      <Table aria-label={t("agent.routines.runs")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={0}>
              {column.scheduled}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {column.result}
            </TableHead>
            <TableHead scope="col" ratio={0}>
              {column.session}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="numeric">
              {column.cost}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const underWay = run.update_under_way;
            const reason =
              underWayReason(underWay?.by) ??
              labelOf(runReasons(kind), run.reason);
            const state = Object.hasOwn(RUN_STATE, run.state)
              ? RUN_STATE[run.state]
              : RUN_STATE_UNKNOWN;
            // A skip said whole in one line: the server's one row for the times it
            // was down, and one with nothing new to look at or to update.
            const whole =
              run.state === "skipped" &&
              (run.reason === "server_down" ||
                run.reason === "unchanged" ||
                run.reason === "no_sources");
            // None on a `task` routine's run.
            const made = run.proposals
              ? proposalsMade(t, run.proposals)
              : undefined;
            const ended = run.state === "ended" ? made : undefined;
            const unposted = run.proposals && unpostedText(t, run.proposals);
            return (
              <TableRow
                key={run.id}
                data-state={run.state}
                className={cn(PHONE_ROW, run.session_id && OPENS_ROW)}
              >
                <TableCell className={PHONE_LINE}>
                  <TableTime value={run.scheduled_at} locale={locale} />
                  {run.manual ? (
                    <Text variant="meta">{t("agent.routines.run.manual")}</Text>
                  ) : null}
                </TableCell>
                <TableCell keepOnPhone className={RUN_FACT}>
                  <RowLines>
                    <StatusText
                      status={ended?.dot ?? state.dot}
                      className="whitespace-normal"
                    >
                      {ended
                        ? ended.text
                        : whole && reason
                          ? t(reason, { count: run.missed_count })
                          : t(state.label)}
                    </StatusText>
                    {reason && !whole ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t(reason)}
                      </Text>
                    ) : null}
                    {underWay?.pull_request ? (
                      <span className="relative z-1 self-start">
                        <OutsideLink href={underWay.pull_request.url}>
                          PR #{underWay.pull_request.number}
                        </OutsideLink>
                      </span>
                    ) : null}
                    {run.state === "failed" && made && made.count > 0 ? (
                      <Text variant="meta" className="whitespace-normal">
                        {made.text}
                      </Text>
                    ) : null}
                    {unposted ? (
                      <Text variant="meta" className="whitespace-normal">
                        {unposted}
                      </Text>
                    ) : null}
                    {run.channels?.map((channel, index) => {
                      const why = labelOf(RUN_CHANNEL_REASON, channel.reason);
                      return why ? (
                        <Text
                          key={channel.channel_id ?? index}
                          variant="meta"
                          className="whitespace-normal wrap-anywhere"
                        >
                          {t("agent.routines.run.channelSkipped", {
                            channel: watchedName(t, channel),
                          })}{" "}
                          {t(why)}
                        </Text>
                      ) : null;
                    })}
                    {run.unread_places?.map(({ source_id, reason }) => {
                      const why =
                        reason === undefined
                          ? null
                          : labelOf(UNREAD_REASON, reason);
                      const place = sources.find(({ id }) => id === source_id);
                      if (!place || place.kind === "channel") return null;
                      // A reason a later release added is not said.
                      if (reason !== undefined && !why) return null;
                      return (
                        <Text
                          key={source_id}
                          variant="meta"
                          className="whitespace-normal wrap-anywhere"
                        >
                          {why
                            ? `${t("agent.routines.run.unreadPlace", { place: line(place) })} ${t(why)}`
                            : t("agent.routines.run.unreadPlace.only", {
                                place: line(place),
                              })}
                        </Text>
                      );
                    })}
                    {run.paused_for_input === true ? (
                      <Text variant="meta" className="whitespace-normal">
                        {run.state === "open"
                          ? t("agent.routines.run.pausedForInput")
                          : t("agent.routines.run.skippedBehindInput")}
                      </Text>
                    ) : null}
                    {run.refused_unanswered ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t("agent.routines.run.refusedUnanswered", {
                          count: run.refused_unanswered,
                        })}
                      </Text>
                    ) : null}
                    {run.answer_not_saved === true ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t("agent.routines.run.answerNotSaved")}
                      </Text>
                    ) : null}
                    {run.paused_for_tokens === true ? (
                      <Text variant="meta" className="whitespace-normal">
                        {t("agent.routines.run.pausedForTokens")}
                      </Text>
                    ) : null}
                  </RowLines>
                </TableCell>
                <TableCell
                  keepOnPhone
                  // A cell cuts what reaches past it, a thumb's room too.
                  className={`${RUN_FACT} as-rows:order-last as-rows:overflow-visible`}
                >
                  {run.session_id ? (
                    <Link asChild variant="table" className={TABLE_ROW_LINK}>
                      <RouterLink
                        to="/sessions/$id"
                        params={{ id: run.session_id }}
                      >
                        {t("agent.routines.run.openSession")}
                      </RouterLink>
                    </Link>
                  ) : null}
                </TableCell>
                {/* None for a reader without the agent's usage and for work
                    shared with other runs. */}
                <TableCell
                  keepOnPhone={run.cost_usd != null}
                  variant="numeric"
                  className={RUN_FACT}
                >
                  {run.cost_usd == null
                    ? "—"
                    : OPERATIONS_MESSAGES[locale].format.usd(run.cost_usd)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
