import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  EgressLogDenied,
  EgressLogLine,
  EgressLogReached,
  EgressLogRoute,
  ListEgressLogResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace, shortSessionId } from "@werft-ai/react/components";
import {
  APP_NAV_ROOMY,
  EmptyState,
  formatTableDateTime,
  Link,
  NativeSelect,
  NativeSelectOption,
  PHONE_QUERY,
  RowLines,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useId, useState } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import {
  CursorListFailure,
  LIST_READ,
  ListFrame,
  ListPagination,
  useCursorPage,
  useLocalFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useSearchTerm } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  AllowRefused,
  AskToAllow,
  REQUEST_STATES,
} from "./agent-detail/egress-request.tsx";
import { addressOf } from "./egress-allow-requests-data.ts";
import {
  DenialHints,
  denialFix,
  denialReasons,
} from "./network-access-rules.tsx";
import { dayText } from "./secrets-table.tsx";
import { formatBytes } from "./session-outputs.tsx";

const RESULTS = {
  all: "accessLog.show.all",
  reached: "accessLog.reached",
  denied: "accessLog.denied",
} as const satisfies Record<string, MessageKey>;
type Result = keyof typeof RESULTS;

const SPANS = {
  "7": "accessLog.span.week",
  "30": "accessLog.span.month",
  all: "accessLog.span.all",
} as const satisfies Record<string, MessageKey>;
type Span = keyof typeof SPANS;

/** The first of the last `span` UTC days, today included. */
const fromDay = (span: Span) =>
  span === "all"
    ? undefined
    : new Date(Date.now() - (Number(span) - 1) * 86_400_000)
        .toISOString()
        .slice(0, 10);

/**
 * Every address agents reached or were stopped at, in one table: a line per
 * address, way out and result, the latest first. The server decides which
 * sessions a line names and what the reader may do about it. Without an agent
 * it is the workspace's, for its admins: each line says whose it is.
 */
export function AccessLog({ agentId }: { readonly agentId?: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [result, setResult] = useState<Result>("all");
  const [span, setSpan] = useState<Span>("30");
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [from, goTo] = useLocalFrom();
  const phone = useMediaQuery(PHONE_QUERY, false);
  // Between a phone and a wide window the address needs the room more.
  const amounts = useMediaQuery(APP_NAV_ROOMY, true);
  const everyones = agentId === undefined;
  const agents = useQuery({ ...agentsQuery(client), enabled: everyones });
  const q = useSearchTerm(find);
  const first = fromDay(span);
  const filter = {
    limit: LIST_READ,
    ...(result === "all" ? {} : { result }),
    ...(first ? { from: first } : {}),
    ...(q ? { q } : {}),
  };
  const lines = useInfiniteQuery({
    queryKey: scopedKey(
      client,
      "egress-log",
      agentId ?? "workspace",
      picked,
      filter,
    ),
    queryFn: ({ pageParam }) => {
      const query = { ...filter, ...(pageParam ? { cursor: pageParam } : {}) };
      return unwrap(
        agentId === undefined
          ? client.GET("/v1/workspace/egress-log", {
              params: {
                query: { ...query, ...(picked ? { agent_id: picked } : {}) },
              },
            })
          : client.GET("/v1/agents/{id}/egress-log", {
              params: { path: { id: agentId }, query },
            }),
      ) as Promise<ListEgressLogResponse>;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
  const listed = useCursorPage({
    list: lines,
    from,
    goTo,
    perPage: phone ? 8 : 10,
  });
  const narrow = (change: () => void) => {
    change();
    setOpen(null);
    goTo(1);
  };
  const title = t("accessLog.title");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Text variant="sub">
        {t(everyones ? "accessLog.introAll" : "accessLog.intro")}
      </Text>
      <OutcomeLine outcome={outcome} live />
      <div
        className={
          everyones
            ? "flex flex-wrap items-center gap-2 max-md:[&>[data-slot=native-select-wrapper]]:flex-auto"
            : "flex flex-wrap items-center gap-2"
        }
      >
        <SegmentedControl
          className={
            everyones
              ? "max-md:w-full max-md:[&>button]:flex-1 max-md:[&>button]:justify-center"
              : undefined
          }
          aria-label={t("accessLog.column.result")}
          value={result}
          onValueChange={(value) => narrow(() => setResult(value as Result))}
        >
          {(Object.keys(RESULTS) as Result[]).map((value) => (
            <SegmentedControlItem key={value} value={value}>
              {t(RESULTS[value])}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {everyones ? (
          <NativeSelect
            aria-label={t("networkAccess.table.agent")}
            className="max-w-full"
            value={picked}
            onChange={(event) => {
              const { value } = event.target;
              narrow(() => setPicked(value));
            }}
          >
            <NativeSelectOption value="">
              {t("accessLog.everyAgent")}
            </NativeSelectOption>
            {(agents.data?.items ?? []).map((agent) => (
              <NativeSelectOption key={agent.id} value={agent.id}>
                {agent.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        <NativeSelect
          aria-label={t("accessLog.span")}
          value={span}
          onChange={(event) => {
            const value = event.target.value as Span;
            narrow(() => setSpan(value));
          }}
        >
          {/* A plain object puts the numbers first: the order wanted. */}
          {(Object.keys(SPANS) as Span[]).map((value) => (
            <NativeSelectOption key={value} value={value}>
              {t(SPANS[value])}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <SearchInput
          type="search"
          wrapperClassName="flex-1 max-md:max-w-none max-md:basis-full md:ml-auto md:max-w-60"
          aria-label={t("accessLog.find")}
          placeholder={t("accessLog.find")}
          // The API's own bound.
          maxLength={260}
          value={find}
          onChange={(event) => {
            const { value } = event.currentTarget;
            narrow(() => setFind(value));
          }}
        />
      </div>
      {lines.isPending ? (
        <StatusScreen kind="loading" />
      ) : lines.data === undefined ? (
        <LoadFailure error={lines.error} onRetry={() => void lines.refetch()} />
      ) : listed.items.length === 0 && !listed.busy ? (
        <EmptyState framed size="sm" title={t("accessLog.empty")} />
      ) : (
        <ListFrame list={listed}>
          <TableContainer label={title} framed>
            <Table aria-label={title} stackOnPhone>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">
                    {t("agentEgress.column.address")}
                  </TableHead>
                  {everyones ? (
                    <TableHead scope="col">
                      {t("networkAccess.table.agent")}
                    </TableHead>
                  ) : null}
                  <TableHead scope="col">
                    {t("accessLog.column.result")}
                  </TableHead>
                  {amounts ? (
                    <TableHead scope="col" variant="numeric">
                      {t("accessLog.sent")}
                    </TableHead>
                  ) : null}
                  <TableHead scope="col" variant="nowrap">
                    {t("accessLog.column.last")}
                  </TableHead>
                  <TableHead scope="col" variant="actions">
                    <span className="sr-only">
                      {t("accessLog.column.todo")}
                    </span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listed.items.map((line) => {
                  const key = keyOf(line);
                  return (
                    <LogRow
                      key={key}
                      line={line}
                      everyones={everyones}
                      amounts={amounts}
                      open={open === key}
                      onToggle={() => setOpen(open === key ? null : key)}
                      onOutcome={setOutcome}
                    />
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
          <ListPagination list={listed} />
          <CursorListFailure list={lines} />
        </ListFrame>
      )}
      <Elsewhere agentId={agentId ?? (picked || undefined)} />
    </div>
  );
}

const keyOf = (line: EgressLogLine) =>
  [
    line.agent_id,
    addressOf(line.host, line.port),
    ...(line.result === "reached" ? [line.route, line.route_ref] : []),
  ].join(" ");

/** The port only where it is not the usual one. */
const shortAddress = ({ host, port }: EgressLogLine) =>
  port === 443 ? host : addressOf(host, port);

const ROUTES = {
  forward: "accessLog.route.forward",
  repository: "accessLog.route.repository",
  packages: "accessLog.route.packages",
  public_web_read: "publicWebRead.title",
} as const satisfies Record<EgressLogRoute, MessageKey>;

/** How it was let through, or why it was stopped and what came of asking. */
function howOf(t: Translate, line: EgressLogLine): string {
  if (line.result === "reached") {
    // A way out from a newer server shows as sent.
    const route = Object.hasOwn(ROUTES, line.route)
      ? t(ROUTES[line.route])
      : line.route;
    return line.route_ref === null ? route : `${route} · ${line.route_ref}`;
  }
  const why =
    line.last_reason === null ? line.reasons : ([line.last_reason] as const);
  // An allow that opens nothing is not said to have.
  const given = line.allowed ? "allowed" : line.request?.state;
  const state = given === "allowed" && line.notice !== null ? undefined : given;
  return [
    denialReasons(t, why),
    state && Object.hasOwn(REQUEST_STATES, state)
      ? t(REQUEST_STATES[state])
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function LogRow({
  line,
  everyones,
  amounts,
  open,
  onToggle,
  onOutcome,
}: {
  readonly line: EgressLogLine;
  /** Of every agent's: the line says whose it is. */
  readonly everyones: boolean;
  /** The table has the column of what was sent. */
  readonly amounts: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const detailId = useId();
  const reached = line.result === "reached";
  const status = (
    <StatusText status={reached ? "idle" : "failed"}>
      {t(RESULTS[line.result])}
    </StatusText>
  );
  const how = howOf(t, line);
  const last = dayText(line.last_on, locale);
  const agent =
    line.agent_id === null
      ? t("networkAccess.denied.noAgent")
      : (line.agent_name ?? line.agent_id);
  const action = line.result === "denied" && (
    <LineAction line={line} onOutcome={onOutcome} />
  );
  const Mark = open ? ChevronDown : ChevronRight;
  return (
    <Fragment>
      <TableRow
        data-result={line.result}
        className={open ? "[&>td]:border-b-0" : undefined}
      >
        <TableCell
          summary={
            <span className="block pl-5.5">
              {everyones ? (
                <>
                  <TableFacts facts={[status, how]} />
                  <span className="block">
                    <TableFacts facts={[agent, last]} />
                  </span>
                </>
              ) : (
                <TableFacts facts={[status, how, last]} />
              )}
            </span>
          }
        >
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            onClick={onToggle}
            className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent p-0 text-left text-control text-foreground"
          >
            <Mark
              aria-hidden="true"
              className="size-4 flex-none text-muted-foreground"
            />
            <span className="truncate font-mono">{shortAddress(line)}</span>
          </button>
        </TableCell>
        {everyones ? (
          <TableCell>
            <span className="flex min-w-0 items-center gap-2">
              {amounts && line.agent_name !== null ? (
                <AgentFace
                  agent={{ id: line.agent_id, name: line.agent_name }}
                />
              ) : null}
              <span className="truncate">{agent}</span>
            </span>
          </TableCell>
        ) : null}
        <TableCell>
          <span className="flex min-w-0 items-center gap-x-2">
            {status}
            <Text as="span" variant="meta" className="truncate">
              {how}
            </Text>
          </span>
        </TableCell>
        {amounts ? (
          <TableCell variant="numeric">
            {reached ? <Bytes count={line.bytes_sent} /> : "—"}
          </TableCell>
        ) : null}
        <TableCell variant="nowrap">{last}</TableCell>
        <TableCell
          variant="actions"
          keepOnPhone={!reached && line.action !== null}
        >
          {action}
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailId}>
          <TableCell
            colSpan={4 + Number(everyones) + Number(amounts)}
            className="whitespace-normal"
          >
            <dl className="m-0 grid grid-cols-[minmax(calc(var(--spacing)*22),max-content)_minmax(0,1fr)] gap-x-4 gap-y-1.5 py-2 pl-5.5 text-control [&>dd]:m-0 [&>dd]:wrap-anywhere [&>dt]:text-muted-foreground">
              {line.result === "reached" ? (
                <ReachedFacts line={line} />
              ) : (
                <DeniedFacts line={line} />
              )}
              <Fact name={t("accessLog.first")}>
                {dayText(line.first_on, locale)}
              </Fact>
              {/* Left out with none in view, and why is not said. */}
              {line.sessions ? (
                <Fact name={t("accessLog.sessions")}>
                  {line.sessions.map((session) => (
                    <span key={session.id} className="block">
                      <Link asChild>
                        <RouterLink
                          to="/sessions/$id"
                          params={{ id: session.id }}
                        >
                          {session.title ?? shortSessionId(session.id)}
                        </RouterLink>
                      </Link>{" "}
                      <Text as="span" variant="meta">
                        {formatTableDateTime(session.last_at, locale)}
                      </Text>
                    </span>
                  ))}
                </Fact>
              ) : null}
            </dl>
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}

function Fact({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** What was not counted is said so, never shown as 0. */
function Bytes({ count }: { readonly count: number | null }) {
  const { t, locale } = useI18n();
  return count === null ? t("accessLog.unknown") : formatBytes(count, locale);
}

function ReachedFacts({ line }: { readonly line: EgressLogReached }) {
  const { t, locale } = useI18n();
  const count = new Intl.NumberFormat(locale);
  const requests = line.requests === null ? null : count.format(line.requests);
  const turns = line.turns === undefined ? null : count.format(line.turns);
  return (
    <>
      <Fact name={t("accessLog.requests")}>
        {requests === null
          ? turns === null
            ? t("accessLog.unknown")
            : t("accessLog.requests.unknown", { turns })
          : turns === null
            ? t("accessLog.requests.all", { count: requests })
            : t("accessLog.requests.count", { count: requests, turns })}
      </Fact>
      <Fact name={t("accessLog.sent")}>
        <Bytes count={line.bytes_sent} />
      </Fact>
      <Fact name={t("accessLog.received")}>
        <Bytes count={line.bytes_received} />
      </Fact>
      {line.allowed_by.length > 0 ? (
        <Fact name={t("accessLog.allowedBy")}>
          <span className="font-mono">{line.allowed_by.join(", ")}</span>
        </Fact>
      ) : null}
    </>
  );
}

const KEY_RULES_FIX = {
  workspace: "networkAccess.denied.fix.key_rules.workspace",
  agent: "networkAccess.denied.fix.key_rules.agent",
} as const;

/** Of a secret's own limits, by where the ones that hold it off are kept. */
function fixOf(line: EgressLogDenied): MessageKey | null {
  const fix = denialFix(line);
  if (fix !== "networkAccess.denied.fix.key_rules.unknown") return fix;
  const [level, ...others] = line.secret_levels;
  if (level === undefined) return null;
  return others.length > 0 ? fix : KEY_RULES_FIX[level];
}

/** Where an address is opened that allowing does not open. */
function noticeOf(line: EgressLogDenied): MessageKey | null {
  if (line.notice === null) return null;
  if (line.notice === "credential_route") return "accessLog.notice.credential";
  return line.agent_id === null
    ? "accessLog.notice.packagesNoAgent"
    : "accessLog.notice.packages";
}

function DeniedFacts({ line }: { readonly line: EgressLogDenied }) {
  const { t, locale } = useI18n();
  const notice = noticeOf(line);
  const held =
    notice ?? (line.blocked ? "networkAccess.block.noRequest" : null);
  const fix = held ?? fixOf(line);
  return (
    <>
      <Fact name={t("networkAccess.table.why")}>
        <RowLines>
          <span>{denialReasons(t, line.reasons)}</span>
          {fix ? (
            <Text as="span" variant="sub">
              {t(fix)}
            </Text>
          ) : null}
          {notice === null ? <DenialHints line={line} /> : null}
        </RowLines>
      </Fact>
      {line.methods.length > 0 ? (
        <Fact name={t("accessLog.methods")}>
          <span className="font-mono">{line.methods.join(", ")}</span>
        </Fact>
      ) : null}
      {line.request?.state === "returned" && line.request.reason !== null ? (
        <Fact name={t("accessLog.returned")}>{line.request.reason}</Fact>
      ) : null}
      {line.turns === undefined ? null : (
        <Fact name={t("networkAccess.table.turns")}>
          {new Intl.NumberFormat(locale).format(line.turns)}
        </Fact>
      )}
    </>
  );
}

/** What the server says this reader may do that would open the address. */
function LineAction({
  line,
  onOutcome,
}: {
  readonly line: EgressLogDenied;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { host, port } = line;
  if (line.action === "allow")
    return (
      <AllowRefused
        agentId={line.agent_id}
        line={line}
        request={line.request ?? undefined}
        onOutcome={onOutcome}
      />
    );
  return line.action === "request" && line.agent_id !== null ? (
    <AskToAllow
      agentId={line.agent_id}
      host={host}
      port={port}
      onOutcome={onOutcome}
    />
  ) : null;
}

/** Calls that go out another way are not in the table: where they are. */
function Elsewhere({ agentId }: { readonly agentId: string | undefined }) {
  const { t } = useI18n();
  const audits = useHasPermission("audit_log.read");
  const places: Readonly<Record<string, ReactNode>> = {
    "{usage}": (
      <Link asChild>
        <RouterLink
          to="/operations/usage"
          search={agentId ? { agent_id: agentId } : {}}
        >
          {t("nav.operations")}
        </RouterLink>
      </Link>
    ),
    "{audit}": (
      <Link asChild>
        <RouterLink to="/audit-log">{t("auditLog.nav")}</RouterLink>
      </Link>
    ),
  };
  return (
    <Text variant="meta">
      {t(audits ? "accessLog.elsewhere" : "accessLog.elsewhere.usageOnly")
        .split(/(\{\w+\})/)
        .map((part) => (
          <Fragment key={part}>{places[part] ?? part}</Fragment>
        ))}
    </Text>
  );
}
