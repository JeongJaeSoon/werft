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
import { agentQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  EmptyState,
  FieldError,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  KeyValueList,
  Link,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowLines,
  Section,
  Skeleton,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useRole } from "../../auth/guard.tsx";
import { useAgentAccess } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { AgentNotFound } from "./agent-not-found.tsx";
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
  provider_refused: "agent.routines.run.reason.provider_refused",
  membership_unconfirmed: "agent.routines.run.reason.membership_unconfirmed",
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
  runs,
  runsState,
}: {
  readonly agent: Agent;
  readonly routine: Routine;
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
      <section>
        {/* The label column is as wide as its longest label, as in the prototype, also on a phone. */}
        <KeyValueList
          variant="grid"
          className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
          items={[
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
          ]}
        />
      </section>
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
