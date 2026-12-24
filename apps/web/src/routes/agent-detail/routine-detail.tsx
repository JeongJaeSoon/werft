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
import type { Agent } from "@werft-ai/contracts";
import { agentQuery, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Badge,
  Button,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  EmptyState,
  FieldError,
  ItemCount,
  KeyValueList,
  Link,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowLines,
  RowList,
  RowListItem,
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
import { useState } from "react";
import { shownOnly } from "../../api/conversation-lists.ts";
import { useRole } from "../../auth/guard.tsx";
import { useAgentAccess } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { PagedListFooter } from "../../components/paged-list-footer.tsx";
import { PHONE_LINE, PHONE_ROW } from "../../components/stacked-cells.ts";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";
import { AgentNotFound } from "./agent-not-found.tsx";
import { ProposalStart, proposalsKey } from "./conversation-turn-detail.tsx";
import { RoutineHeld } from "./routine-held.tsx";
import {
  KindBadge,
  labelOf,
  makerName,
  placeText,
  type Routine,
  RUN_PAGE_SIZE,
  routineRefusal,
  routinesKey,
  runsKey,
  StateText,
  type StateView,
  scheduleText,
  useChannelNames,
  usePeopleNames,
} from "./routines.tsx";
import { agentWorkspaceMcpQuery } from "./workspace-mcp.tsx";

type RoutineDetail = components["schemas"]["RoutineDetail"];
type RoutineRun = RoutineDetail["runs"][number];
type Act = "pause" | "resume" | "delete";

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
  misses: "agent.routines.paused.misses",
  ignored: "agent.routines.paused.ignored",
} as const satisfies Record<NonNullable<Routine["paused_reason"]>, MessageKey>;

const RUN_REASON = {
  previous_run_open: "agent.routines.run.reason.previous_run_open",
  server_down: "agent.routines.run.serverDown",
  failed: "agent.routines.run.reason.failed",
  agent_stopped: "agent.routines.run.reason.agent_stopped",
  no_agent_admin: "agent.routines.run.reason.no_agent_admin",
  place_unreachable: "agent.routines.run.reason.place_unreachable",
  thread_work_stopped: "agent.routines.run.reason.thread_work_stopped",
  budget_refused: "agent.routines.run.reason.budget_refused",
  budget_zero: "agent.routines.run.reason.budget_zero",
  provider_refused: "agent.routines.run.reason.provider_refused",
  membership_unconfirmed: "agent.routines.run.reason.membership_unconfirmed",
  guest_instructions: "agent.routines.run.reason.guest_instructions",
  writer_unconfirmed: "agent.routines.run.reason.writer_unconfirmed",
  channel_shared: "agent.routines.run.reason.channel_shared",
  sharing_unconfirmed: "agent.routines.run.reason.sharing_unconfirmed",
  unchanged: "agent.routines.run.reason.unchanged",
  source_unreadable: "agent.routines.run.reason.source_unreadable",
  awaited_input: "agent.routines.run.reason.awaited_input",
} as const satisfies Record<NonNullable<RoutineRun["reason"]>, MessageKey>;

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
  const pages = useInfiniteQuery({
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
    retry: false,
  });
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
      month={pages.data?.pages[0]?.this_month}
      runs={pages.data?.pages.flatMap((page) => page.runs) ?? []}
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

// A workspace MCP server is named from the agent's list, which only its
// managers and managing team read; anyone else sees the server's id.
function SourceList({
  agentId,
  sources,
}: {
  readonly agentId: string;
  readonly sources: readonly Source[];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery({
    ...agentWorkspaceMcpQuery(client, agentId),
    enabled: sources.some((source) => source.kind === "connector"),
  });
  const serverName = (id: string) =>
    servers.data?.items.find((server) => server.server_id === id)?.name ?? id;
  const line = (source: Source) => {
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
  return (
    <ul className="m-0 flex min-w-0 flex-col gap-1 p-0">
      {sources.map((source) => (
        <li key={source.id} className="wrap-anywhere">
          {line(source)}
        </li>
      ))}
    </ul>
  );
}

function RoutineView({
  agent,
  routine,
  month,
  runs,
  runsState,
}: {
  readonly agent: Agent;
  readonly routine: Routine;
  /** None for a `task` routine, nor from an older server. */
  readonly month: RoutineDetail["this_month"];
  readonly runs: readonly RoutineRun[];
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
  const names = usePeopleNames([routine]);
  const channelOf = useChannelNames(agent.id, manages, [routine]);
  const allowed = routine.allowed;
  const act = useMutation<MessageKey, ApiError, Act>({
    onMutate: () => setNotice(""),
    mutationFn: async (kind) => {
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
  const toggle =
    routine.state === "on" && allowed?.pause
      ? ("pause" as const)
      : routine.state === "paused" && allowed?.resume
        ? ("resume" as const)
        : null;
  const place = placeText(t, channelOf(routine.channel_id), routine);
  const pausedWhy = labelOf(PAUSED_REASON, routine.paused_reason);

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
          {t("agent.routines.detail.readOnly")} ·{" "}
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
              {t("agent.routines.title")}
            </RouterLink>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
      actions={
        toggle ? (
          <Button
            type="button"
            variant="outline"
            aria-disabled={act.isPending || undefined}
            once={true}
            onClick={() => {
              if (!act.isPending) act.mutate(toggle);
            }}
          >
            {t(
              toggle === "pause"
                ? "agent.routines.pause"
                : "agent.routines.resume",
            )}
          </Button>
        ) : undefined
      }
    >
      {act.error ? (
        <FieldError>{routineRefusal(t, act.error, role)}</FieldError>
      ) : null}
      <output
        aria-live="polite"
        className={notice ? "text-control" : "sr-only"}
      >
        {notice}
      </output>
      {routine.state === "ended" ? (
        <Text variant="sub">{t("agent.routines.detail.ended")}</Text>
      ) : null}
      <RoutineHeld routine={routine} />
      <section>
        {/* The label column is as wide as its longest label, as in the prototype, also on a phone. */}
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
                  <span className="min-w-0 whitespace-pre-wrap text-start wrap-anywhere">
                    {routine.instructions}
                  </span>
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
        <OpenProposals agentId={agent.id} routineId={routine.id} />
      ) : null}
      <Section
        title={t("agent.routines.runs")}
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
            <RunTable runs={runs} />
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
    queryFn: async ({ pageParam }) =>
      shownOnly(
        await unwrap(
          client.GET("/v1/task-proposals", {
            params: {
              query: {
                routine_id: routineId,
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
          }),
        ),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
    retry: false,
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
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const skip = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/task-proposals/{proposal_id}/skip", {
          params: { path: { proposal_id: proposal.id } },
        }),
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: proposalsKey(client, agentId),
      }),
  });
  // Its first line is the title.
  const more = proposal.goal?.split("\n").slice(1).join("\n").trim();
  return (
    <RowListItem className="flex-col items-stretch px-0 text-control">
      <RowLines>
        <span className="flex min-w-0 items-start gap-2 font-medium">
          <Badge>{t("agent.routines.proposals.kind")}</Badge>
          <span className="min-w-0 wrap-anywhere">{proposal.title}</span>
        </span>
        <Text variant="meta">
          <TableTime value={proposal.opened_at} locale={locale} /> ·{" "}
          {t("agent.routines.proposals.expires")}{" "}
          <TableTime value={proposal.expires_at} locale={locale} />
        </Text>
      </RowLines>
      {more ? (
        <p className="m-0 whitespace-pre-wrap wrap-anywhere">{more}</p>
      ) : null}
      {proposal.done_when ? (
        <p className="m-0 whitespace-pre-wrap wrap-anywhere">
          {t("agent.routines.proposals.doneWhen")} {proposal.done_when}
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        <ProposalStart
          agentId={agentId}
          proposalId={proposal.id}
          open={open}
          onPressed={onPressed}
        />
        {open ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-disabled={skip.isPending || undefined}
            once={true}
            onClick={() => {
              if (!skip.isPending) skip.mutate();
            }}
          >
            {t("agent.routines.proposals.skip")}
          </Button>
        ) : null}
      </div>
      {skip.error ? (
        <FieldError>{t(errorKey(skip.error.code))}</FieldError>
      ) : null}
    </RowListItem>
  );
}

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

function RunTable({ runs }: { readonly runs: readonly RoutineRun[] }) {
  const { t, locale } = useI18n();
  const column = {
    scheduled: t("agent.routines.run.column.scheduled"),
    result: t("agent.routines.run.column.result"),
    session: t("agent.routines.run.column.session"),
    cost: t("agent.routines.run.column.cost"),
  };
  return (
    <TableContainer label={t("agent.routines.runs")}>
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
            const reason = labelOf(RUN_REASON, run.reason);
            const state = Object.hasOwn(RUN_STATE, run.state)
              ? RUN_STATE[run.state]
              : RUN_STATE_UNKNOWN;
            // A skip said whole in one line: the server's one row for the times it
            // was down, and a look-around with nothing new to look at.
            const whole =
              run.state === "skipped" &&
              (run.reason === "server_down" || run.reason === "unchanged");
            // None on a `task` routine's run, nor from an older server.
            const made = run.proposals
              ? proposalsMade(t, run.proposals)
              : undefined;
            const ended = run.state === "ended" ? made : undefined;
            return (
              <TableRow
                key={run.id}
                data-state={run.state}
                className={PHONE_ROW}
              >
                <TableCell className={PHONE_LINE}>
                  <TableTime value={run.scheduled_at} locale={locale} />
                </TableCell>
                <TableCell keepOnPhone className={PHONE_LINE}>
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
                    {run.state === "failed" && made && made.count > 0 ? (
                      <Text variant="meta" className="whitespace-normal">
                        {made.text}
                      </Text>
                    ) : null}
                    {run.proposals && run.proposals.unposted > 0 ? (
                      <Text variant="meta" className="whitespace-normal">
                        {countWithParts(t, [
                          [
                            "agent.routines.run.unposted",
                            run.proposals.unposted,
                          ],
                          [
                            "agent.routines.run.unposted.channelShared",
                            run.proposals.unposted_channel_shared,
                          ],
                          [
                            "agent.routines.run.unposted.sharingUnconfirmed",
                            run.proposals.unposted_sharing_unconfirmed,
                          ],
                          [
                            "agent.routines.run.unposted.refused",
                            run.proposals.unposted_refused ?? 0,
                          ],
                        ])}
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
                </TableCell>
                <TableCell keepOnPhone className={PHONE_LINE}>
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
                </TableCell>
                {/* None for a reader without the agent's usage, for work shared
                    with other runs, and from an API from before the field. */}
                <TableCell
                  keepOnPhone
                  variant="numeric"
                  className={`${PHONE_LINE} max-md:text-left`}
                  data-label={column.cost}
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
