import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  AuditEventKind,
  AuditExportEnd,
  AuditExportWaiting,
  CountAuditEventsResponse,
  ListAuditEventsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  EmptyState,
  FilterBar,
  NativeSelect,
  NativeSelectOption,
  Page,
  SettingRow,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe, useWithheldReason } from "../auth/guard.tsx";
import {
  CursorListFailure,
  LIST_READ,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { failedRead, LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useSentPress } from "../components/sent-press.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { installationConfigQuery } from "./audit-export-status.tsx";
import { AuditTable } from "./audit-log-table.tsx";
import { AuditRetention } from "./audit-retention.tsx";
import { AuditTabs, CATEGORY } from "./audit-view.tsx";
import { LimitRow } from "./limit-row.tsx";
import { sectionTarget } from "./section-target.ts";

// The contract's; the web takes contracts as types only, so a test pins it.
export const AUDIT_EXPORT_MEDIA_TYPE = "application/x-ndjson";

const PERIODS = { all: 0, day: 1, week: 7, month: 30 } as const;
type Period = keyof typeof PERIODS;
const PERIOD_NAMES = Object.keys(PERIODS) as Period[];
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
  const period = PERIOD_NAMES.find((name) => name === search.period);
  const kind = AUDIT_KINDS.find((name) => name === search.kind);
  const id = (value: unknown) =>
    typeof value === "string" && API_UUID.test(value) ? value : undefined;
  const actor = id(search.actor_user_id);
  const agent = id(search.agent_id);
  // An older link's "every action", which the API would read as one.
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

/** One filter. `all`, when given, is the choice that filters nothing. */
function FilterSelect({
  label,
  all,
  value,
  choices,
  onPick,
}: {
  readonly label: string;
  readonly all?: string;
  readonly value: string | undefined;
  readonly choices: readonly { value: string; label: string }[];
  readonly onPick: (value: string | undefined) => void;
}) {
  return (
    <NativeSelect
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onPick(event.target.value || undefined)}
    >
      {all === undefined ? null : (
        <NativeSelectOption value="">{all}</NativeSelectOption>
      )}
      {choices.map((choice) => (
        <NativeSelectOption key={choice.value} value={choice.value}>
          {choice.label}
        </NativeSelectOption>
      ))}
      {/* What a link named, when the choices lack it. */}
      {value === undefined ||
      choices.some((one) => one.value === value) ? null : (
        <NativeSelectOption value={value}>{value}</NativeSelectOption>
      )}
    </NativeSelect>
  );
}

/** Where a period's window starts, counted back from `now`. */
function periodFrom(period: Period, now: number): string | undefined {
  const days = PERIODS[period];
  return days === 0
    ? undefined
    : new Date(now - days * 86_400_000).toISOString();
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
              limit: LIST_READ,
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

/** How many records the filters match; the API stops counting at 1,000. */
function auditCountQuery(client: ApiClient, filter: Filter) {
  const query = queryOf(filter);
  return {
    queryKey: scopedKey(client, "audit-events", "count", query),
    queryFn: async () =>
      (
        (await unwrap(
          client.GET("/v1/audit/events/counts", { params: { query } }),
        )) as CountAuditEventsResponse
      ).total,
    gcTime: 0,
    retry: false,
  };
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
 * The audit log and how long it shows. A workspace owner denied the log
 * still has the retention setting here, and no records.
 */
export function AuditLogScreen() {
  const { t } = useI18n();
  const search = auditLogSearch(useSearch({ strict: false }));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const reads = useHasPermission("audit_log.read");
  const manages = useHasPermission("workspace.manage");
  const { client } = useWerft();
  const days = useMe()?.workspace?.settings.audit_retention_days;
  const withheld = useWithheldReason("installation.settings.manage");
  const settings = useQuery({
    ...installationConfigQuery(client),
    enabled: withheld === undefined,
  });
  const config = settings.data;
  const exporting = config?.audit_export;
  if (!reads && !manages) return <StatusScreen kind="not-found" />;
  return (
    <Page
      title={t("menu.auditLog")}
      description={t(reads ? "auditLog.description" : "auditLog.denied")}
    >
      <AuditTabs view={false} />
      <div className="flex flex-col gap-3">
        {days === undefined ? null : (
          <Text variant="meta">
            {t("auditLog.retention", { days: String(days) })}
          </Text>
        )}
        {/* Another link opens the list afresh with its own filters. */}
        {reads ? (
          <AuditLog key={JSON.stringify(search)} search={search} />
        ) : null}
      </div>
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <LandOnHash />
        <SettingsSection
          {...sectionTarget("keeping")}
          title={t("auditLog.keeping")}
          rows={
            <>
              <AuditRetention
                copied={
                  exporting?.state === "running" &&
                  exporting.last_uploaded_at !== null &&
                  !exporting.reading_earlier_rows
                }
                onOutcome={setOutcome}
              />
              {withheld ? (
                // Its value is only for who may change it.
                <SettingRow
                  id="audit_export_enabled"
                  title={t("setting.audit_export_enabled.name")}
                  description={t("setting.audit_export_enabled.hint")}
                  locked={withheld}
                />
              ) : config && exporting ? (
                <LimitRow id="audit_export_enabled" config={config} />
              ) : failedRead(settings) ? (
                <SettingRow
                  id="audit_export_enabled"
                  title={t("setting.audit_export_enabled.name")}
                  result={
                    <LoadFailure
                      error={settings.error}
                      onRetry={() => void settings.refetch()}
                    />
                  }
                />
              ) : null}
            </>
          }
          result={<OutcomeLine outcome={outcome} />}
        />
      </ToastProvider>
    </Page>
  );
}

function AuditLog({ search }: { search: AuditLogSearch }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [filter, setFilter] = useState<Filter>(() =>
    filterOf(search, Date.now()),
  );
  const [from, goTo] = useListFrom();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const pages = useInfiniteQuery(auditPagesQuery(client, filter));
  // Failed or not answered yet, the list only does not say how many.
  const count = useQuery(auditCountQuery(client, filter)).data;
  const listed = useCursorPage({
    list: pages,
    from,
    ...(count?.more ? { over: count.count } : { total: count?.count }),
    goTo,
  });
  // A person no longer in the workspace is shown by id.
  const people = useQuery(auditActorsQuery(client));
  const personOf = new Map(
    (people.data ?? []).map((member) => [member.user_id, member]),
  );
  // A deleted agent is shown by id, as a person who left is.
  const agents = useQuery(agentsQuery(client));
  const agentNameOf = new Map(
    (agents.data?.items ?? []).map((agent) => [agent.id, agent.name]),
  );
  const pick = (next: Partial<Filter>) => {
    setFilter((current) => ({ ...current, ...next }));
    if (from > 1) goTo(1, { replace: true });
    setOutcome(null);
  };
  const filters = useRef<HTMLDivElement>(null);
  return (
    <div className="flex flex-col gap-4">
      <FilterBar ref={filters}>
        <FilterSelect
          label={t("auditLog.period.label")}
          value={filter.period}
          choices={PERIOD_NAMES.map((value) => ({
            value,
            label: t(PERIOD_LABEL[value]),
          }))}
          onPick={(value) => {
            const period = PERIOD_NAMES.find((name) => name === value) ?? "all";
            pick({ period, from: periodFrom(period, Date.now()) });
          }}
        />
        <FilterSelect
          label={t("auditLog.kind.label")}
          all={t("auditLog.kind.all")}
          value={filter.kind}
          choices={[
            { value: "decision", label: t("auditLog.kind.decision") },
            { value: "receipt", label: t("auditLog.kind.receipt") },
          ]}
          onPick={(value) =>
            pick({ kind: AUDIT_KINDS.find((kind) => kind === value) })
          }
        />
        <FilterSelect
          label={t("auditLog.actor.label")}
          all={t("auditLog.actor.all")}
          value={filter.actor}
          choices={(people.data ?? []).map((member) => ({
            value: member.user_id,
            label: member.display_name,
          }))}
          onPick={(actor) => pick({ actor })}
        />
        <FilterSelect
          label={t("auditLog.agent.label")}
          all={t("auditLog.agent.all")}
          value={filter.agent}
          choices={(agents.data?.items ?? []).map((agent) => ({
            value: agent.id,
            label: agent.name,
          }))}
          onPick={(agent) => pick({ agent })}
        />
        <FilterSelect
          label={t("auditLog.reason.label")}
          all={t("auditLog.reason.all")}
          value={filter.reason}
          choices={Object.entries(CATEGORY).map(([value, label]) => ({
            value,
            label: t(label),
          }))}
          onPick={(reason) => pick({ reason })}
        />
        {filter.action ? (
          <FilterSelect
            label={t("auditLog.action.label")}
            all={t("auditLog.action.all")}
            value={filter.action}
            choices={[]}
            onPick={(action) => pick({ action })}
          />
        ) : null}
        <div className="ml-auto">
          <ExportButton
            key={JSON.stringify(queryOf(filter))}
            query={queryOf(filter)}
            onOutcome={setOutcome}
          />
        </div>
      </FilterBar>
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
          action={
            Object.keys(queryOf(filter)).length > 0 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  pick(ALL);
                  // The button goes away with the empty list.
                  filters.current?.querySelector("select")?.focus();
                }}
              >
                {t("auditLog.clear")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div
          aria-busy={listed.busy}
          data-busy={listed.busy}
          className="flex flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
        >
          <AuditTable
            rows={listed.items}
            people={personOf}
            agents={agentNameOf}
            foot={
              <>
                <CursorListFailure list={pages} />
                <ListPagination list={listed} />
              </>
            }
          />
        </div>
      )}
    </div>
  );
}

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
  const sent = useSentPress();
  const run = async () => {
    const refused = sent();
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
        const text = t("auditLog.exportCut");
        if (refused(text)) onOutcome({ kind: "error", text });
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
      // An API from before exports waited their turn refuses the second.
      const text = isApiError(error, "RATE_LIMITED")
        ? t("auditLog.exportBusy")
        : t(isApiError(error) ? errorKey(error.code) : "error.UNKNOWN");
      if (refused(text)) onOutcome({ kind: "error", text });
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
      busy={busy && t("auditLog.exporting")}
      onClick={() => {
        if (!busy) void run();
      }}
    >
      {t("auditLog.export")}
    </Button>
  );
}
