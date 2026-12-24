import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  AuditEvent,
  AuditEventKind,
  AuditExportEnd,
  AuditExportWaiting,
  CountAuditEventsResponse,
  ListAuditEventsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { ListToolbar } from "@werft-ai/react/components";
import {
  AppliedFilters,
  Button,
  Code,
  cn,
  EmptyState,
  formatTableDateTime,
  type ListFilterChoice,
  type ListFilterFacet,
  ListFilters,
  Page,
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
import { useEffect, useRef, useState } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { AuditTabs, CATEGORY } from "./audit-view.tsx";
import { AuditRetention } from "./workspace-settings.tsx";

/** Rows on one page of the list. */
export const AUDIT_PAGE_SIZE = 50;
// The contract's; the web takes contracts as types only, so a test pins it.
export const AUDIT_EXPORT_MEDIA_TYPE = "application/x-ndjson";

const PERIODS = { all: 0, day: 1, week: 7, month: 30 } as const;
type Period = keyof typeof PERIODS;
const SHORTEST_FIRST: readonly Period[] = ["day", "week", "month", "all"];
const PERIOD_LABEL: Record<Period, MessageKey> = {
  all: "auditLog.period.all",
  day: "auditLog.period.day",
  week: "auditLog.period.week",
  month: "auditLog.period.month",
};

export type Filter = {
  readonly period: Period;
  /** Fixed when the period is picked, so every page reads the same window. */
  readonly from: string | undefined;
  readonly kind: AuditEventKind | undefined;
  readonly actor: string | undefined;
  readonly agent: string | undefined;
  /** Only from a link: there is no list of actions to pick one from. */
  readonly action: string | undefined;
  /** The kind of reason an audit read gave. */
  readonly reason: string | undefined;
};

const ALL: Filter = {
  period: "all",
  from: undefined,
  kind: undefined,
  actor: undefined,
  agent: undefined,
  action: undefined,
  reason: undefined,
};

/** The filters the screen sends; the rest of the query is the server's. */
type AuditQuery = {
  from?: string;
  kind?: AuditEventKind;
  actor_user_id?: string;
  agent_id?: string;
  action?: string;
  justification_category?: string;
};

export function queryOf(filter: Filter): AuditQuery {
  return {
    ...(filter.from ? { from: filter.from } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.actor ? { actor_user_id: filter.actor } : {}),
    ...(filter.agent ? { agent_id: filter.agent } : {}),
    ...(filter.action ? { action: filter.action } : {}),
    ...(filter.reason ? { justification_category: filter.reason } : {}),
  };
}

const AUDIT_KINDS: readonly AuditEventKind[] = ["decision", "receipt"];
// As the API's z.uuid(): a version and a variant digit, or the nil and max ids.
const API_UUID =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i;

/** The filters a link opens the screen with, named as the API's. */
export type AuditLogSearch = {
  readonly period?: Period;
  readonly kind?: AuditEventKind;
  readonly actor_user_id?: string;
  readonly agent_id?: string;
  readonly action?: string;
  readonly justification_category?: string;
};

/** A value the API would refuse is dropped, so a stale link still opens the list. */
export function auditLogSearch(
  search: Record<string, unknown>,
): AuditLogSearch {
  const period = SHORTEST_FIRST.find((name) => name === search.period);
  const kind = AUDIT_KINDS.find((name) => name === search.kind);
  const id = (value: unknown) =>
    typeof value === "string" && API_UUID.test(value) ? value : undefined;
  const actor = id(search.actor_user_id);
  const agent = id(search.agent_id);
  // "all" is the chip's own "every action", which the API would read as one.
  const action =
    typeof search.action === "string" &&
    search.action !== "all" &&
    search.action.length > 0 &&
    search.action.length <= 128
      ? search.action
      : undefined;
  const reason =
    typeof search.justification_category === "string" &&
    Object.hasOwn(CATEGORY, search.justification_category)
      ? search.justification_category
      : undefined;
  return {
    ...(period ? { period } : {}),
    ...(reason ? { justification_category: reason } : {}),
    ...(kind ? { kind } : {}),
    ...(actor ? { actor_user_id: actor } : {}),
    ...(agent ? { agent_id: agent } : {}),
    ...(action ? { action } : {}),
  };
}

export function filterOf(search: AuditLogSearch, now: number): Filter {
  const period = search.period ?? "all";
  return {
    period,
    from: periodFrom(period, now),
    kind: search.kind,
    actor: search.actor_user_id,
    agent: search.agent_id,
    action: search.action,
    reason: search.justification_category,
  };
}

/** The choices, and the picked one a link named when they lack it. */
function withPicked(
  choices: ListFilterChoice[],
  picked: string | undefined,
): ListFilterChoice[] {
  return picked === undefined || choices.some((one) => one.value === picked)
    ? choices
    : [...choices, { value: picked, label: picked }];
}

/** Where a period's window starts, counted back from `now`. */
function periodFrom(period: Period, now: number): string | undefined {
  const days = PERIODS[period];
  return days === 0
    ? undefined
    : new Date(now - days * 86_400_000).toISOString();
}

/**
 * Every count is itself recorded, so counts read at once would each miss the
 * others' rows and a longer period could show fewer. One query reads them one
 * after another, in the order given, so a refetch keeps that order too.
 */
function auditCountsQuery(
  client: ApiClient,
  queries: readonly AuditQuery[],
  enabled: boolean,
) {
  return {
    queryKey: scopedKey(client, "audit-counts", queries),
    // Changed filters, or a reopen that moves the window's start, leave the
    // old pass unused; its signal stops it so it does not overlap the new one.
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const counts: CountAuditEventsResponse[] = [];
      for (const query of queries) {
        counts.push(
          (await unwrap(
            client.GET("/v1/audit/events/counts", {
              params: { query },
              signal,
            }),
          )) as CountAuditEventsResponse,
        );
      }
      return counts;
    },
    enabled,
    // Every count is recorded as a read, as the list is.
    gcTime: 0,
    retry: false,
  };
}

/** A count as a filter choice shows it; nothing while it is unknown. */
function counted(
  count: CountAuditEventsResponse["total"] | undefined,
): Pick<ListFilterChoice, "count" | "countCapped"> {
  return count ? { count: count.count, countCapped: count.more } : {};
}

function auditPagesQuery(client: ApiClient, filter: Filter) {
  const query = queryOf(filter);
  return infiniteQueryOptions({
    queryKey: scopedKey(client, "audit-events", query),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/audit/events", {
          params: {
            query: {
              ...query,
              limit: AUDIT_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListAuditEventsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    // Every read is itself recorded; a list left behind is read afresh.
    gcTime: 0,
    retry: false,
  });
}

/** Every member a person can be picked from. */
function auditActorsQuery(client: ApiClient) {
  return {
    queryKey: scopedKey(client, "audit-actors"),
    queryFn: async () => (await unwrap(client.GET("/v1/audit/actors"))).items,
    retry: false,
  };
}

/**
 * The audit log and how long it shows. A workspace manager denied the log
 * still has the retention setting here, and no records.
 */
export function AuditLogScreen() {
  const { t } = useI18n();
  const search = auditLogSearch(useSearch({ strict: false }));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const reads = useHasPermission("audit_log.read");
  const manages = useHasPermission("workspace.manage");
  if (!reads && !manages) return <StatusScreen kind="not-found" />;
  return (
    <Page
      title={t("auditLog.title")}
      description={t(reads ? "auditLog.description" : "auditLog.denied")}
    >
      <AuditTabs view={false} />
      {/* Another link opens the list afresh with its own filters. */}
      {reads ? <AuditLog key={JSON.stringify(search)} search={search} /> : null}
      <OutcomeLine outcome={outcome} />
      <AuditRetention onOutcome={setOutcome} />
    </Page>
  );
}

function AuditLog({ search }: { search: AuditLogSearch }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [filter, setFilter] = useState<Filter>(() =>
    filterOf(search, Date.now()),
  );
  const [page, setPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const pages = useInfiniteQuery(auditPagesQuery(client, filter));
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: AUDIT_PAGE_SIZE,
    onPageChange: setPage,
  });
  // A person no longer in the workspace is shown by id.
  const people = useQuery(auditActorsQuery(client));
  const nameOf = new Map(
    (people.data ?? []).map((member) => [member.user_id, member.display_name]),
  );
  // A deleted agent is shown by id, as a person who left is.
  const agents = useQuery(agentsQuery(client));
  const agentNameOf = new Map(
    (agents.data?.items ?? []).map((agent) => [agent.id, agent.name]),
  );
  const pick = (next: Partial<Filter>) => {
    setFilter((current) => ({ ...current, ...next }));
    setPage(1);
    setOutcome(null);
  };
  // Counts are read only while the filters are open, each period's window
  // counted back from when they opened; the picked period keeps the list's own.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [anchor, setAnchor] = useState(() => Date.now());
  const filterButton = useRef<HTMLButtonElement>(null);
  const periods = Object.keys(PERIODS) as Period[];
  const periodQuery = (period: Period) =>
    queryOf({
      ...filter,
      period,
      from: period === filter.period ? filter.from : periodFrom(period, anchor),
    });
  const kindQuery = queryOf({ ...filter, kind: undefined });
  // Shortest window first: each later count includes every earlier read, so
  // a longer window never shows less.
  const countQueries = [
    ...new Map(
      [...SHORTEST_FIRST.map(periodQuery), kindQuery].map((query) => [
        JSON.stringify(query),
        query,
      ]),
    ).values(),
  ];
  const countsQuery = auditCountsQuery(client, countQueries, filtersOpen);
  const counts = useQuery(countsQuery);
  const queryClient = useQueryClient();
  // A failed reread leaves the old numbers in the cache; they are not shown.
  const countsFor = (query: AuditQuery) =>
    (counts.isError ? undefined : counts.data)?.[
      countQueries.findIndex(
        (one) => JSON.stringify(one) === JSON.stringify(query),
      )
    ];
  const kinds = countsFor(kindQuery);
  const facets: ListFilterFacet[] = [
    {
      id: "period",
      label: t("auditLog.period.label"),
      value: filter.period,
      choices: periods.map((value) => ({
        value,
        label: t(PERIOD_LABEL[value]),
        ...counted(countsFor(periodQuery(value))?.total),
      })),
    },
    {
      id: "kind",
      label: t("auditLog.kind.label"),
      value: filter.kind ?? "all",
      choices: [
        {
          value: "all",
          label: t("auditLog.kind.all"),
          ...counted(kinds?.total),
        },
        {
          value: "decision",
          label: t("auditLog.kind.decision"),
          ...counted(kinds?.counts.decision),
        },
        {
          value: "receipt",
          label: t("auditLog.kind.receipt"),
          ...counted(kinds?.counts.receipt),
        },
      ],
    },
    {
      // No count per person: one read per member would grow with the team.
      id: "actor",
      label: t("auditLog.actor.label"),
      value: filter.actor ?? "all",
      choices: withPicked(
        [
          { value: "all", label: t("auditLog.actor.all") },
          ...(people.data ?? []).map((member) => ({
            value: member.user_id,
            label: member.display_name,
          })),
        ],
        filter.actor,
      ),
    },
    {
      // No count per agent, as per person.
      id: "agent",
      label: t("auditLog.agent.label"),
      value: filter.agent ?? "all",
      choices: withPicked(
        [
          { value: "all", label: t("auditLog.agent.all") },
          ...(agents.data?.items ?? []).map((agent) => ({
            value: agent.id,
            label: agent.name,
          })),
        ],
        filter.agent,
      ),
    },
    {
      id: "reason",
      label: t("auditLog.reason.label"),
      value: filter.reason ?? "all",
      choices: [
        { value: "all", label: t("auditLog.reason.all") },
        ...Object.entries(CATEGORY).map(([value, label]) => ({
          value,
          label: t(label),
        })),
      ],
    },
    ...(filter.action
      ? [
          {
            id: "action",
            label: t("auditLog.action.label"),
            value: filter.action,
            choices: [
              { value: "all", label: t("auditLog.action.all") },
              { value: filter.action, label: filter.action },
            ],
          },
        ]
      : []),
  ];
  const pickFacet = (facet: string, value: string) => {
    if (facet === "period") {
      const period = periods.find((name) => name === value) ?? "all";
      pick({ period, from: periodFrom(period, anchor) });
    } else if (facet === "kind") {
      pick({
        kind: value === "decision" || value === "receipt" ? value : undefined,
      });
    } else if (facet === "agent") {
      pick({ agent: value === "all" ? undefined : value });
    } else if (facet === "reason") {
      pick({ reason: value === "all" ? undefined : value });
    } else if (facet === "action") {
      pick({ action: value === "all" ? undefined : value });
    } else {
      pick({ actor: value === "all" ? undefined : value });
    }
  };
  const retentionStart = pages.data?.pages[0]?.retention_start;
  const retentionDays = useMe()?.workspace?.settings.audit_retention_days;

  return (
    <div className="flex flex-col gap-4">
      {retentionStart ? (
        <Text variant="meta">
          {t("auditLog.retention", { days: String(retentionDays ?? "") })}
        </Text>
      ) : null}
      <ListToolbar
        filter={
          <ListFilters
            facets={facets}
            onValueChange={pickFacet}
            onOpenChange={(open) => {
              if (open) setAnchor(Date.now());
              // Closing stops the pass: nobody sees the rest, yet each is recorded.
              else {
                void queryClient.cancelQueries({
                  queryKey: countsQuery.queryKey,
                  exact: true,
                });
              }
              setFiltersOpen(open);
            }}
            triggerRef={filterButton}
            messages={{
              trigger: t("filters.trigger"),
              count: (count) => t("filters.count", { count }),
              applied: (count) => t("filters.applied", { count }),
            }}
          />
        }
        view={
          <ExportButton
            key={JSON.stringify(queryOf(filter))}
            query={queryOf(filter)}
            onOutcome={setOutcome}
          />
        }
      />
      <AppliedFilters
        facets={facets}
        onValueChange={pickFacet}
        onClearAll={() => pick(ALL)}
        returnFocus={filterButton}
        messages={{
          label: t("filters.chips"),
          remove: (facet, choice) => t("filters.remove", { facet, choice }),
          clearAll: t("filters.clearAll"),
        }}
      />
      <OutcomeLine outcome={outcome} live />
      {pages.isPending ? (
        <StatusScreen kind="loading" />
      ) : pages.error &&
        !pages.data?.pages.some((one) => one.items.length > 0) ? (
        <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
      ) : listed.items.length === 0 ? (
        <EmptyState
          title={t("auditLog.empty")}
          description={t("auditLog.emptyHint")}
        />
      ) : (
        <div
          aria-busy={listed.busy}
          data-busy={listed.busy}
          className="flex flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
        >
          <AuditTable
            rows={listed.items}
            nameOf={nameOf}
            agentNameOf={agentNameOf}
          />
          <CursorListFailure list={pages} page={listed} />
          <ListPagination list={listed} />
        </div>
      )}
    </div>
  );
}

const OUTCOME_DOT: Record<string, StatusDotStatus> = {
  allow: "done",
  succeeded: "done",
  deny: "failed",
  failed: "failed",
  require_approval: "wait",
  accepted: "wait",
  redact: "idle",
};

const OUTCOME_LABEL: Readonly<Record<string, MessageKey>> = {
  allow: "auditLog.outcome.allow",
  succeeded: "auditLog.outcome.succeeded",
  deny: "auditLog.outcome.deny",
  failed: "auditLog.outcome.failed",
  require_approval: "auditLog.outcome.require_approval",
  accepted: "auditLog.outcome.accepted",
  redact: "auditLog.outcome.redact",
};

/** An outcome's name; one this build has no words for reads as sent. */
function outcomeLabel(t: Translate, outcome: string): string {
  return Object.hasOwn(OUTCOME_LABEL, outcome)
    ? t(OUTCOME_LABEL[outcome] as MessageKey)
    : outcome;
}

function outcomeDot(outcome: string): StatusDotStatus {
  return Object.hasOwn(OUTCOME_DOT, outcome)
    ? (OUTCOME_DOT[outcome] as StatusDotStatus)
    : "idle";
}

const short = (id: string) => id.slice(0, 8);

function actorLabel(
  t: Translate,
  row: AuditEvent,
  nameOf: ReadonlyMap<string, string>,
  agentNameOf: ReadonlyMap<string, string>,
): string {
  const { actor } = row;
  const agent = actor.agent_id
    ? (agentNameOf.get(actor.agent_id) ??
      t("auditLog.actor.agent", { id: short(actor.agent_id) }))
    : null;
  // A routine's work reads as the routine's whoever the row's actor is: the
  // row names a routine only for the turn the routine's run asked for.
  if (row.routine) {
    const routine =
      row.routine.name ??
      t("auditLog.actor.routine", { id: short(row.routine.id) });
    return agent === null ? routine : `${routine}, ${agent}`;
  }
  if (actor.user_id) return nameOf.get(actor.user_id) ?? actor.user_id;
  if (actor.principal_kind === "api_key" && actor.principal_id) {
    return t("auditLog.actor.apiKey", { id: short(actor.principal_id) });
  }
  return agent ?? t("auditLog.actor.unknown");
}

/** One line of a cell: cut with "…" at the column's edge, whole on hover. */
function Line({
  text,
  code = false,
}: {
  readonly text: string;
  readonly code?: boolean;
}) {
  return code ? (
    <Code className={LINE} title={text}>
      {text}
    </Code>
  ) : (
    <Text as="span" className={LINE} title={text}>
      {text}
    </Text>
  );
}

/** Whether a row belongs to the same request as the row above it. */
export function continuesRequest(
  rows: readonly AuditEvent[],
  index: number,
): boolean {
  const id = rows[index]?.request_id;
  return index > 0 && id != null && rows[index - 1]?.request_id === id;
}

/**
 * What the person gave for the act, whole and as typed. A row from before the
 * kind and number were asked has the text alone.
 */
function Reason({ row }: { readonly row: AuditEvent }) {
  const { t } = useI18n();
  if (!row.justification) return null;
  const category = row.justification_category;
  const head = [
    category && Object.hasOwn(CATEGORY, category)
      ? t(CATEGORY[category as keyof typeof CATEGORY])
      : category,
    row.justification_reference,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Text
      variant="meta"
      className="whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {head ? `${head}\n${row.justification}` : row.justification}
    </Text>
  );
}

function AuditTable({
  rows,
  nameOf,
  agentNameOf,
}: {
  readonly rows: readonly AuditEvent[];
  readonly nameOf: ReadonlyMap<string, string>;
  readonly agentNameOf: ReadonlyMap<string, string>;
}) {
  const { t, locale } = useI18n();
  const column = {
    actor: t("auditLog.column.actor"),
    action: t("auditLog.column.action"),
    target: t("auditLog.column.target"),
    server: t("auditLog.column.server"),
    tool: t("auditLog.column.tool"),
    outcome: t("auditLog.column.outcome"),
    request: t("auditLog.column.request"),
  };
  return (
    <TableContainer label={t("auditLog.title")} framed>
      <Table aria-label={t("auditLog.title")} stackOnPhone>
        <TableHeader>
          <TableRow>
            {[
              t("auditLog.column.at"),
              column.actor,
              column.action,
              column.target,
              column.server,
              column.tool,
              column.outcome,
              column.request,
            ].map((name, i) => (
              <TableHead key={name} scope="col" ratio={SHARES[i]}>
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const grouped = continuesRequest(rows, index);
            const actor = actorLabel(t, row, nameOf, agentNameOf);
            // An allow's reason is always "ok"; only a refusal's says why, and
            // the one summary of a turn's refusals past the cap says so in words.
            const reason =
              row.reason_code === "more_refusals"
                ? t("auditLog.moreRefusals")
                : row.reason_code && row.outcome !== "allow"
                  ? row.reason_code
                  : null;
            return (
              <TableRow
                key={`${row.kind}:${row.id}`}
                data-same-request={grouped || undefined}
                className={cn(PHONE_ROW, grouped && "border-t-0")}
              >
                <TableCell className={AUDIT_CELL}>
                  <TableTime
                    value={row.at}
                    locale={locale}
                    className="block min-w-0 truncate"
                    title={formatTableDateTime(row.at, locale)}
                  />
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={AUDIT_CELL}
                  data-label={column.actor}
                >
                  <Line
                    text={row.surface ? `${actor} · ${row.surface}` : actor}
                  />
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={AUDIT_CELL}
                  data-label={column.action}
                >
                  {row.egress_block ? (
                    <Line
                      text={
                        row.action === "remove_egress_destination"
                          ? t("auditLog.action.removeBlock")
                          : t("auditLog.action.addBlock")
                      }
                    />
                  ) : (
                    <Line text={row.action} code={true} />
                  )}
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={AUDIT_CELL}
                  data-label={column.target}
                >
                  {row.key_revocation ? (
                    // The cell lays its children out in a row.
                    <div className="min-w-0">
                      <Line
                        text={row.key_revocation.name ?? t("apiKeys.unnamed")}
                      />
                      {/* The admin's own words, whole: cut text would hide why. */}
                      <Text
                        variant="meta"
                        className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                      >
                        {row.key_revocation.reason}
                      </Text>
                    </div>
                  ) : (
                    <div className="min-w-0">
                      <Line
                        text={
                          row.target.id
                            ? `${row.target.kind} ${short(row.target.id)}`
                            : row.target.kind
                        }
                      />
                      {row.turn_id === undefined ? null : (
                        <Text variant="meta">
                          {t("auditLog.turn", { turn: String(row.turn_id) })}
                        </Text>
                      )}
                      <Reason row={row} />
                    </div>
                  )}
                </TableCell>
                {/* A phone leaves out a cell with nothing to say. */}
                <TableCell
                  keepOnPhone={Boolean(row.mcp)}
                  className={AUDIT_CELL}
                  data-label={row.mcp ? column.server : undefined}
                >
                  {row.mcp ? <Line text={row.mcp.server} code={true} /> : null}
                </TableCell>
                <TableCell
                  keepOnPhone={Boolean(row.mcp?.tool)}
                  className={AUDIT_CELL}
                  data-label={row.mcp?.tool ? column.tool : undefined}
                >
                  {row.mcp?.tool ? (
                    <Line text={row.mcp.tool} code={true} />
                  ) : null}
                </TableCell>
                <TableCell
                  keepOnPhone
                  className={AUDIT_CELL}
                  data-label={column.outcome}
                >
                  <StatusText status={outcomeDot(row.outcome)}>
                    {outcomeLabel(t, row.outcome)}
                  </StatusText>
                  {reason ? (
                    <Text
                      variant="meta"
                      className="min-w-0 truncate"
                      title={reason}
                    >
                      {reason}
                    </Text>
                  ) : null}
                </TableCell>
                <TableCell
                  keepOnPhone={row.request_id !== null}
                  className={AUDIT_CELL}
                  data-label={column.request}
                >
                  {row.request_id === null ? null : grouped ? (
                    <Text
                      variant="meta"
                      className="min-w-0 truncate"
                      title={t("auditLog.sameRequest")}
                    >
                      {t("auditLog.sameRequest")}
                    </Text>
                  ) : (
                    <Code
                      className="block min-w-0 truncate"
                      title={row.request_id}
                    >
                      {short(row.request_id)}
                    </Code>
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

// Time | who | what | target | server | tool | outcome | request, each a
// share of the width, so the table fills it however short the rows are.
const SHARES = [1.9, 1.2, 1.3, 1.1, 0.9, 1.2, 1.1, 1];
// A flex item is as wide as its longest word unless told it may be narrower.
const AUDIT_CELL = `${PHONE_LINE} whitespace-normal max-md:min-w-0`;

// Cut to one line in a column; a phone card has the room to show all of it.
const LINE =
  "block min-w-0 truncate max-md:whitespace-normal max-md:[overflow-wrap:anywhere]";

/** The export's last line, or null when the stream stopped before it. */
export async function exportEnd(file: Blob): Promise<AuditExportEnd | null> {
  const tail = await file.slice(Math.max(0, file.size - 4096)).text();
  const last = tail.trimEnd().split("\n").at(-1) ?? "";
  try {
    const line = JSON.parse(last) as Partial<AuditExportEnd>;
    return line.kind === "end" && typeof line.rows === "number"
      ? (line as AuditExportEnd)
      : null;
  } catch {
    return null;
  }
}

function waitingAhead(line: string): number | null {
  try {
    const parsed = JSON.parse(line) as Partial<AuditExportWaiting>;
    return parsed.kind === "waiting" && typeof parsed.ahead === "number"
      ? parsed.ahead
      : null;
  } catch {
    return null;
  }
}

/**
 * Reads an export as it streams. The waiting lines before the first row say
 * how many exports go first, through `onWaiting`, and stay out of the file;
 * `onWaiting(null)` says the wait is over.
 */
export async function readExport(
  body: ReadableStream<Uint8Array>,
  onWaiting: (ahead: number | null) => void,
): Promise<Blob> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let head = "";
  let waited = false;
  let leading = true;
  for (;;) {
    const { done, value } = await reader.read();
    const text = done
      ? decoder.decode()
      : decoder.decode(value, { stream: true });
    if (!leading) {
      parts.push(text);
    } else {
      head += text;
      for (let end = head.indexOf("\n"); end >= 0; end = head.indexOf("\n")) {
        const ahead = waitingAhead(head.slice(0, end));
        if (ahead === null) {
          leading = false;
          break;
        }
        waited = true;
        onWaiting(ahead);
        head = head.slice(end + 1);
      }
      if (!leading || done) {
        parts.push(head);
        leading = false;
        if (waited) onWaiting(null);
      }
    }
    if (done) return new Blob(parts);
  }
}

function save(file: Blob) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `audit-log-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}.ndjson`;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Downloads what the filters keep, as NDJSON, every row however many. A file
 * is saved only once its end line has come. While other exports of the
 * workspace go first, says how many.
 */
function ExportButton({
  query,
  onOutcome,
}: {
  readonly query: AuditQuery;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [busy, setBusy] = useState(false);
  // Other filters mount a new button: the export of the old ones is
  // cancelled, so it neither saves a file nor speaks for the new ones.
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const run = async () => {
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    onOutcome(null);
    try {
      const body = (await unwrap(
        client.GET("/v1/audit/events", {
          params: { query },
          headers: { Accept: AUDIT_EXPORT_MEDIA_TYPE },
          parseAs: "stream",
          signal: controller.signal,
        }),
      )) as unknown as ReadableStream<Uint8Array>;
      const file = await readExport(body, (ahead) => {
        if (controller.signal.aborted) return;
        onOutcome(
          ahead === null
            ? null
            : {
                kind: "notice",
                text: t("auditLog.exportWaiting", {
                  count: new Intl.NumberFormat(locale).format(ahead),
                }),
              },
        );
      });
      const end = await exportEnd(file);
      if (controller.signal.aborted) return;
      if (end === null) {
        onOutcome({ kind: "error", text: t("auditLog.exportCut") });
        return;
      }
      save(file);
      onOutcome({
        kind: "notice",
        text: t("auditLog.exported", {
          count: new Intl.NumberFormat(locale).format(end.rows),
        }),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      onOutcome({
        kind: "error",
        // An API from before exports waited their turn refuses the second.
        text: isApiError(error, "RATE_LIMITED")
          ? t("auditLog.exportBusy")
          : t(isApiError(error) ? errorKey(error.code) : "error.UNKNOWN"),
      });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      variant="outline"
      title={t("auditLog.exportHint")}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) void run();
      }}
    >
      {busy ? t("auditLog.exporting") : t("auditLog.export")}
    </Button>
  );
}
