import {
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  EgressDestination,
  EgressEntryMethod,
  ListEgressDenialSummariesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  formatTableDateTime,
  Input,
  Link,
  NativeSelect,
  NativeSelectOption,
  Page,
  RadioGroup,
  RadioGroupItem,
  RowAction,
  SearchInput,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { Fragment, useId, useRef, useState } from "react";
import { agentsQuery, scopedKey } from "../api/queries.ts";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { PagedListFooter } from "../components/paged-list-footer.tsx";
import { reasonCode, reasonRefusal } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { TAB_ROW, useActiveTabInView } from "../components/tab-row.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useOpenEgressRequestCount } from "./egress-allow-requests-data.ts";
import { InspectedHttps } from "./network-access-ca.tsx";
import {
  ImportPresets,
  type PendingRow,
  PendingRows,
} from "./network-access-presets.tsx";
import { AddressRequests } from "./network-access-requests.tsx";
import {
  allowedText,
  blockedOver,
  DenialHints,
  denialText,
  IpNarrowedWarning,
  NEW_ENTRY_RULES,
  narrowedRow,
  narrowsNothing,
  patternRefusal,
  RulesFields,
  rulesBody,
} from "./network-access-rules.tsx";
import { NewAgentPackages } from "./new-agent-packages.tsx";
import { WorkspacePublicWebRead } from "./public-web-read.tsx";
import { secretAddress } from "./secrets-data.ts";
import { dayText } from "./secrets-table.tsx";
import { FormDialog } from "./settings-entries.tsx";
import { WebFetchPreflight } from "./workspace-settings.tsx";
import { WebSearchSetting } from "./workspace-web-search.tsx";

const LIST = "/v1/workspace/egress-destinations";

/** The port the API takes when none is sent; the form always sends one. */
const DEFAULT_PORT = 443;

/** Ports whose usual protocol sends in the clear: the form warns, nothing more. */
const PLAINTEXT_PORTS: ReadonlySet<number> = new Set([
  21, 23, 25, 80, 110, 143, 8080,
]);

/** One sentence for each reason the server refuses an address. */
const REFUSALS = {
  host_invalid: "networkAccess.error.host_invalid",
  credential_route_host: "networkAccess.error.credential_route_host",
  packages_redirect_host: "networkAccess.error.packages_redirect_host",
  resolves_to_private: "networkAccess.error.resolves_to_private",
  address_not_allowed: "networkAccess.error.address_not_allowed",
  unreachable: "networkAccess.error.unreachable",
  installation_hosts_pending: "networkAccess.error.installation_hosts_pending",
  installation_hosts_unavailable:
    "networkAccess.error.installation_hosts_unavailable",
  agent_not_found: "networkAccess.error.agent_not_found",
  web_session_required: "networkAccess.error.web_session_required",
} as const satisfies Record<string, MessageKey>;

/** What the form sends: the port always, the agent only when one is picked. */
type AddBody = {
  readonly host: string;
  readonly port: number;
  readonly agent_id?: string;
  readonly kind?: "block";
  readonly acknowledge_private?: true;
  readonly methods?: EgressEntryMethod[];
  readonly path_patterns?: string[];
};

const networkAccessKey = (client: ApiClient) =>
  scopedKey(client, "egress-destinations");

export function networkAccessQuery(client: ApiClient) {
  return queryOptions({
    queryKey: networkAccessKey(client),
    queryFn: () => unwrap(client.GET(LIST)),
    retry: false,
  });
}

const addressOf = (destination: { host: string; port: number }) =>
  `${destination.host.includes(":") ? `[${destination.host}]` : destination.host}:${destination.port}`;

function useDestinationWrite<V, R>(
  write: (client: ApiClient, variables: V) => Promise<R>,
  handlers: Parameters<typeof useScreenWrite<V, R>>[2],
) {
  return useScreenWrite(
    write,
    {
      refusal: (t: Translate, error, role) =>
        reasonRefusal(t, error, REFUSALS, "workspace.manage", role),
      reread: (client) => [networkAccessKey(client)],
      after: "done",
    },
    handlers,
  );
}

type NetworkAccessSearch = {
  tab?: "requests" | "blocked" | "web" | undefined;
};

/** The open tab; the allowed addresses, the first one, go without. */
export const networkAccessSearch = ({
  tab,
}: Record<string, unknown>): NetworkAccessSearch => ({
  tab:
    tab === "requests" || tab === "blocked" || tab === "web" ? tab : undefined,
});

/** Settings > System > Website access: the workspace managers'. */
export function NetworkAccessScreen() {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return (
      <Page title={t("networkAccess.title")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return <NetworkAccess />;
}

function NetworkAccess() {
  const { t } = useI18n();
  const { client } = useWerft();
  const destinations = useQuery(networkAccessQuery(client));
  const agents = useQuery(agentsQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { tab = "allowed" } = useSearch({
    from: "/authed/settings/workspace/network-access",
  });
  const navigate = useNavigate();
  const openTab = (next: string) =>
    void navigate({
      to: "/settings/workspace/network-access",
      search: networkAccessSearch({ tab: next }),
    });
  const openRequests = useOpenEgressRequestCount();
  const tabRow = useActiveTabInView(tab, String(openRequests));
  const [adding, setAdding] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [filter, setFilter] = useState("");
  const [importing, setImporting] = useState(false);
  const [pending, setPending] = useState<PendingRow[]>([]);
  const role = useRole();
  const names = new Map(
    (agents.data?.items ?? []).map((agent) => [agent.id, agent.name]),
  );
  const items = destinations.data?.items ?? [];
  const wanted = filter.trim().toLowerCase();
  const shown = items.filter((item) =>
    addressOf(item).toLowerCase().includes(wanted),
  );

  return (
    <Page
      title={t("networkAccess.title")}
      description={t("networkAccess.description")}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={(event) => {
              setOutcome(null);
              setOpener(event.currentTarget);
              setImporting(true);
            }}
          >
            {t("networkAccess.preset.open")}
          </Button>
          <Button
            type="button"
            onClick={(event) => {
              setOutcome(null);
              setOpener(event.currentTarget);
              setAdding(true);
            }}
          >
            <Plus aria-hidden="true" />
            {t("networkAccess.add")}
          </Button>
        </>
      }
    >
      <OutcomeLine outcome={outcome} live />
      <Tabs
        value={tab}
        onValueChange={openTab}
        className="gap-[var(--werft-space-section)]"
      >
        <TabsList
          ref={tabRow}
          variant="line"
          aria-label={t("networkAccess.title")}
          className={TAB_ROW}
        >
          <TabsTrigger value="allowed">
            {t("networkAccess.tab.allowed")}
          </TabsTrigger>
          <TabsTrigger
            value="requests"
            count={openRequests === 0 ? undefined : openRequests}
          >
            {t("networkAccess.tab.requests")}
          </TabsTrigger>
          <TabsTrigger value="blocked">
            {t("networkAccess.tab.denied")}
          </TabsTrigger>
          <TabsTrigger value="web">{t("networkAccess.tab.web")}</TabsTrigger>
        </TabsList>
        <TabsContent value="blocked">
          <RefusedAddresses names={names} />
        </TabsContent>
        <TabsContent value="web" className="flex flex-col gap-[inherit]">
          <WebSearchSetting onOutcome={setOutcome} />
          <SettingsSection
            title={t("networkAccess.web.read")}
            description={t("networkAccess.web.readDescription")}
            rows={
              <>
                <WorkspacePublicWebRead onOutcome={setOutcome} />
                <WebFetchPreflight onOutcome={setOutcome} />
              </>
            }
          />
        </TabsContent>
        <TabsContent value="allowed" className="flex flex-col gap-[inherit]">
          <PendingRows
            rows={pending}
            onRows={setPending}
            saved={items}
            agents={agents.data?.items ?? []}
            refusalOf={(error) =>
              reasonRefusal(t, error, REFUSALS, "workspace.manage", role)
            }
            onOutcome={setOutcome}
            queryKey={networkAccessKey(client)}
          />
          {/* No heading: the tab above says the same words. */}
          <div className="flex min-w-0 flex-col gap-(--werft-space-heading) [--werft-row-padding-x:var(--werft-space-4)]">
            <Text variant="sub">
              {t("networkAccess.otherPaths")}{" "}
              <Link asChild>
                <RouterLink
                  to="/settings/workspace/network-access"
                  search={{ tab: "web" }}
                >
                  {t("networkAccess.tab.web")}
                </RouterLink>
              </Link>
            </Text>
            {destinations.isPending ? (
              <Skeleton width="60%" label={t("status.loading.title")} />
            ) : destinations.isError ? (
              <LoadFailure
                error={destinations.error}
                onRetry={() => void destinations.refetch()}
              />
            ) : items.length === 0 ? (
              <EmptyState framed title={t("networkAccess.empty")} />
            ) : (
              <>
                <SearchInput
                  type="search"
                  // Sized for a row: in this column its basis would be a height.
                  wrapperClassName="flex-none max-w-none sm:max-w-60"
                  aria-label={t("networkAccess.filter")}
                  placeholder={t("networkAccess.filter")}
                  value={filter}
                  onChange={(event) => setFilter(event.currentTarget.value)}
                />
                {shown.length === 0 ? (
                  <Text variant="sub">{t("networkAccess.noMatch")}</Text>
                ) : (
                  <TableContainer label={t("networkAccess.tab.allowed")} framed>
                    <Table
                      aria-label={t("networkAccess.tab.allowed")}
                      stackOnPhone
                    >
                      <TableHeader>
                        <TableRow>
                          <TableHead scope="col" ratio={3}>
                            {t("networkAccess.form.host")}
                          </TableHead>
                          <TableHead scope="col" ratio={1}>
                            {t("networkAccess.table.for")}
                          </TableHead>
                          <TableHead scope="col" ratio={1}>
                            {t("networkAccess.table.allows")}
                          </TableHead>
                          <TableHead scope="col" ratio={2}>
                            {t("networkAccess.table.addedBy")}
                          </TableHead>
                          <TableHead scope="col" ratio={0} variant="actions">
                            <span className="sr-only">
                              {t("settings.column.actions")}
                            </span>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {shown.map((destination) => (
                          <DestinationRow
                            key={destination.id}
                            destination={destination}
                            agentName={
                              destination.agent_id === null
                                ? null
                                : (names.get(destination.agent_id) ??
                                  destination.agent_id)
                            }
                            unnarrowed={narrowsNothing(
                              destination,
                              items,
                              false,
                            )}
                            overridden={
                              destination.kind !== "block" &&
                              blockedOver(destination, items)
                            }
                            onOutcome={setOutcome}
                          />
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                )}
                <TableNotes items={items} />
              </>
            )}
          </div>
          <SettingsSection
            title={t("agent.packages.title")}
            description={t("newAgentPackages.description")}
            rows={<NewAgentPackages onOutcome={setOutcome} />}
          />
          <InspectedHttps />
        </TabsContent>
        <TabsContent value="requests">
          <AddressRequests names={names} />
        </TabsContent>
      </Tabs>
      <AddDestination
        open={adding}
        onOpenChange={setAdding}
        opener={opener}
        agents={agents.data?.items ?? []}
        onOutcome={setOutcome}
      />
      <ImportPresets
        open={importing}
        onOpenChange={setImporting}
        opener={opener}
        agents={agents.data?.items ?? []}
        onImport={(rows) => {
          setPending((now) => [...now, ...rows]);
          openTab("allowed");
        }}
      />
    </Page>
  );
}

/** What the table's words mean, each only while a row uses it. */
function TableNotes({
  items,
}: {
  readonly items: readonly EgressDestination[];
}) {
  const { t } = useI18n();
  const allowed = items.filter((item) => item.kind !== "block");
  return (
    <div className="flex flex-col gap-1">
      {allowed.length === items.length ? null : (
        <Text variant="meta">{t("networkAccess.block.scope")}</Text>
      )}
      {allowed.some(narrowedRow) ? (
        <>
          <Text variant="meta">{t("networkAccess.table.readOnlyNote")}</Text>
          <Text variant="meta">{t("networkAccess.table.inspected")}</Text>
        </>
      ) : null}
      {allowed.some(handledByWerft) ? (
        <Text variant="meta">{t("networkAccess.notice.credentialRoute")}</Text>
      ) : null}
    </div>
  );
}

/** A row that opens nothing of its own: Werft calls the address with its key. */
const handledByWerft = (row: EgressDestination) =>
  row.kind !== "block" &&
  row.notice === "credential_route" &&
  row.direct_calls !== true;

/** What a block does not stop, on an address Werft reaches by itself. */
const blockNote = (t: Translate, { notice }: EgressDestination) =>
  notice === "packages_route"
    ? t("networkAccess.block.packagesRoute")
    : notice === "credential_route"
      ? t("networkAccess.block.credentialRoute")
      : null;

function DestinationRow({
  destination,
  agentName,
  unnarrowed,
  overridden,
  onOutcome,
}: {
  readonly destination: EgressDestination;
  /** Null: the whole workspace. */
  readonly agentName: string | null;
  readonly unnarrowed: boolean;
  /** An allow row a block shuts. */
  readonly overridden: boolean;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const address = addressOf(destination);
  const remove = useDestinationWrite(
    (client) =>
      unwrap(
        client.DELETE(`${LIST}/{id}`, {
          params: { path: { id: destination.id } },
        }),
      ),
    {
      onDone: () => {
        setConfirming(false);
        onOutcome({
          kind: "notice",
          text:
            destination.kind === "block"
              ? t("networkAccess.block.removed", { address })
              : t("networkAccess.removed", { address }),
        });
      },
      onRefused: (text) => {
        setConfirming(false);
        onOutcome({ kind: "error", text });
      },
    },
  );
  const scope = agentName ?? t("networkAccess.scope.workspace");
  const allows =
    destination.kind === "block" ? (
      <Badge variant="red">{allowedText(t, destination)}</Badge>
    ) : (
      allowedText(t, destination)
    );
  const added = `${
    destination.created_by?.display_name ?? t("networkAccess.createdByUnknown")
  } · ${formatTableDateTime(destination.created_at, locale, {
    now: Date.now(),
    dateAlone: true,
  })}`;
  // A row a block covers opens nothing, so it says nothing of calls.
  const note =
    destination.kind === "block"
      ? blockNote(t, destination)
      : destination.notice === "packages_route"
        ? t("networkAccess.notice.packagesRoute")
        : unnarrowed
          ? t("networkAccess.rules.line.unnarrowed")
          : destination.direct_calls === true && !overridden
            ? t("networkAccess.notice.directCalls")
            : null;
  return (
    <TableRow>
      <TableCell
        className="whitespace-normal"
        summary={
          <TableFacts
            facts={[scope, <Fragment key="allows">{allows}</Fragment>, added]}
          />
        }
      >
        <span className="flex flex-wrap items-center gap-2">
          <Code className="wrap-anywhere">{secretAddress(destination)}</Code>
          {overridden ? (
            <Badge variant="amber">{t("networkAccess.block.overrides")}</Badge>
          ) : null}
          {destination.network === "private" ? (
            <Badge variant="amber">{t("networkAccess.private")}</Badge>
          ) : null}
          {destination.host.startsWith("*.") ? (
            <Badge>{t("networkAccess.wildcard")}</Badge>
          ) : null}
          {handledByWerft(destination) ? (
            <Badge>{t("networkAccess.alreadyOpen")}</Badge>
          ) : null}
        </span>
        {note === null ? null : (
          <Text as="span" variant="meta" className="block">
            {note}
          </Text>
        )}
      </TableCell>
      <TableCell>{scope}</TableCell>
      <TableCell className="wrap-anywhere whitespace-normal">
        {allows}
      </TableCell>
      <TableCell>{added}</TableCell>
      <TableCell variant="actions" keepOnPhone>
        <RowAction
          variant="danger"
          disabled={remove.isPending}
          aria-label={t("networkAccess.removeFor", { address })}
          onClick={() => {
            onOutcome(null);
            setConfirming(true);
          }}
        >
          {t("networkAccess.remove")}
        </RowAction>
        <ConfirmDialog
          open={confirming}
          onOpenChange={(open) => (open ? null : setConfirming(false))}
          title={t("networkAccess.removeTitle")}
          consequence={
            destination.kind === "block"
              ? t("networkAccess.block.removeConsequence")
              : t("networkAccess.removeConsequence")
          }
          target={<Code>{address}</Code>}
          tone="danger"
          busy={remove.isPending}
          confirmLabel={t("networkAccess.remove")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => remove.mutate(undefined)}
        />
      </TableCell>
    </TableRow>
  );
}

/**
 * What the egress proxy refused the workspace's sessions, one line per agent,
 * host and port, the latest refused first. Read only.
 */
function RefusedAddresses({
  names,
}: {
  readonly names: ReadonlyMap<string, string>;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const lines = useInfiniteQuery({
    queryKey: scopedKey(client, "egress-denials"),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/egress-denials", {
          params: { query: pageParam ? { cursor: pageParam } : {} },
        }),
      ) as Promise<ListEgressDenialSummariesResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
  if (lines.isPending)
    return <Skeleton width="60%" label={t("status.loading.title")} />;
  if (lines.isError && lines.data === undefined)
    return (
      <LoadFailure error={lines.error} onRetry={() => void lines.refetch()} />
    );
  const items = lines.data.pages.flatMap((page) => page.items);
  const title = t("networkAccess.tab.denied");
  return (
    <SettingsSection
      title={title}
      description={t("networkAccess.denied.description")}
    >
      {items.length === 0 ? (
        <EmptyState framed title={t("networkAccess.denied.empty")} />
      ) : (
        <TableContainer label={title} framed>
          <Table aria-label={title} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={3}>
                  {t("networkAccess.form.host")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("networkAccess.table.agent")}
                </TableHead>
                <TableHead scope="col" ratio={2}>
                  {t("networkAccess.table.why")}
                </TableHead>
                <TableHead scope="col" ratio={2}>
                  {t("networkAccess.table.span")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="numeric">
                  {t("networkAccess.table.turns")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((line) => {
                const agent =
                  line.agent_id === null
                    ? t("networkAccess.denied.noAgent")
                    : (names.get(line.agent_id) ?? line.agent_id);
                const why = denialText(t, line);
                const span = `${dayText(line.first_denied_on, locale)} – ${dayText(line.last_denied_on, locale)}`;
                return (
                  <TableRow key={`${line.agent_id}:${line.host}:${line.port}`}>
                    <TableCell
                      className="whitespace-normal"
                      summary={
                        <span className="whitespace-normal">
                          <TableFacts facts={[agent, why, span]} />
                        </span>
                      }
                    >
                      <Code className="wrap-anywhere">{addressOf(line)}</Code>
                      <span className="flex flex-col">
                        <DenialHints line={line} />
                      </span>
                    </TableCell>
                    <TableCell>{agent}</TableCell>
                    <TableCell className="whitespace-normal">{why}</TableCell>
                    <TableCell>{span}</TableCell>
                    <TableCell variant="numeric" keepOnPhone>
                      {line.denied_turns}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <PagedListFooter list={lines} />
    </SettingsSection>
  );
}

function AddDestination({
  open,
  onOpenChange,
  opener,
  agents,
  onOutcome,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
  readonly agents: readonly { readonly id: string; readonly name: string }[];
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [block, setBlock] = useState(false);
  const [scope, setScope] = useState("");
  const { client } = useWerft();
  const scopeRead = useQuery({
    queryKey: scopedKey(client, "agent-public-web-read", scope),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/public-web-read", {
          params: { path: { id: scope } },
        }),
      ),
    enabled: open && block && scope !== "",
    retry: false,
  });
  // A workspace block reaches agents whose own switch this screen cannot
  // list, so only one agent's answer can say public web reading is off.
  const publicReadOff =
    scope !== "" &&
    scopeRead.data !== undefined &&
    !scopeRead.data.public_web_read &&
    !scopeRead.data.workspace_public_web_read;
  const kindId = useId();
  const [rules, setRules] = useState(NEW_ENTRY_RULES);
  const [noMethod, setNoMethod] = useState(false);
  // The body the server last answered as private; sent again only once the
  // person confirms, never on the screen's own guess.
  const [privateAsk, setPrivateAsk] = useState<AddBody | null>(null);
  const sent = useRef<AddBody | null>(null);
  const add = useDestinationWrite(
    (client, body: AddBody) => {
      sent.current = body;
      return unwrap(client.POST(LIST, { body }));
    },
    {
      onDone: (answer) => {
        setPrivateAsk(null);
        onOpenChange(false);
        const address = addressOf(answer);
        const text =
          answer.kind === "block"
            ? [
                t("networkAccess.block.added", { address }),
                blockNote(t, answer),
              ]
            : answer.notice === "packages_route"
              ? [
                  t("networkAccess.saved", { address }),
                  t("networkAccess.notice.packagesRoute"),
                ]
              : [t("networkAccess.added", { address })];
        onOutcome({
          kind: "notice",
          text: text.filter((part) => part !== null).join(" "),
        });
      },
      onRefused: (text, refusal) => {
        const body = sent.current;
        if (
          body !== null &&
          body.acknowledge_private !== true &&
          reasonCode(refusal) === "private_address_unacknowledged"
        ) {
          setPrivateAsk(body);
          return;
        }
        setPrivateAsk(null);
        setError(patternRefusal(t, refusal, body?.path_patterns ?? []) ?? text);
      },
    },
  );
  const portNumber = Number(port.trim() === "" ? DEFAULT_PORT : port);

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setError(null);
        setPrivateAsk(null);
        setNoMethod(false);
        if (!next) {
          setHost("");
          setPort(String(DEFAULT_PORT));
          setRules(NEW_ENTRY_RULES);
          setBlock(false);
          setScope("");
        }
        onOpenChange(next);
      }}
      pending={add.isPending}
      opener={opener}
      title={t("networkAccess.form.title")}
      description={t("networkAccess.form.body")}
      error={error}
      submitLabel={t("networkAccess.form.submit")}
      pendingLabel={t("networkAccess.form.pending")}
      onSubmit={(form) => {
        setError(null);
        const narrowed = block ? {} : rulesBody(rules);
        setNoMethod(narrowed === null);
        if (narrowed === null) return;
        const agentId = String(form.get("agent_id") ?? "");
        add.mutate({
          host: String(form.get("host") ?? "").trim(),
          port: portNumber,
          ...(agentId === "" ? {} : { agent_id: agentId }),
          ...(block ? { kind: "block" as const } : {}),
          ...narrowed,
        });
      }}
    >
      <FieldSet>
        <FieldLegend id={kindId} variant="label">
          {t("networkAccess.block.kind")}
        </FieldLegend>
        <RadioGroup
          aria-labelledby={kindId}
          value={block ? "block" : "allow"}
          onValueChange={(value) => setBlock(value === "block")}
        >
          {(
            [
              ["allow", "networkAccess.block.kind.allow"],
              ["block", "networkAccess.block.kind.block"],
            ] as const
          ).map(([kind, label]) => (
            <Field key={kind} orientation="horizontal">
              <RadioGroupItem value={kind} />
              <FieldLabel className="font-normal">{t(label)}</FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      <Field>
        <FieldLabel>{t("networkAccess.form.host")}</FieldLabel>
        <Input
          name="host"
          value={host}
          onChange={(event) => setHost(event.currentTarget.value)}
          required
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>{t("networkAccess.form.hostHint")}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t("networkAccess.form.port")}</FieldLabel>
        <Input
          name="port"
          type="number"
          inputMode="numeric"
          min={1}
          max={65535}
          step={1}
          value={port}
          onChange={(event) => setPort(event.currentTarget.value)}
        />
        <FieldDescription>{t("networkAccess.form.portHint")}</FieldDescription>
        {block ? (
          <FieldDescription>
            {t("networkAccess.block.portOnly")}
            {publicReadOff
              ? null
              : ` ${t("networkAccess.block.portOnlyPublic")}`}
          </FieldDescription>
        ) : null}
      </Field>
      {!block && PLAINTEXT_PORTS.has(portNumber) ? (
        <Alert variant="amber">
          <AlertDescription>{t("networkAccess.plaintext")}</AlertDescription>
        </Alert>
      ) : null}
      <Field>
        <FieldLabel>{t("networkAccess.form.scope")}</FieldLabel>
        <NativeSelect
          name="agent_id"
          defaultValue=""
          onChange={(event) => setScope(event.currentTarget.value)}
        >
          <NativeSelectOption value="">
            {t("networkAccess.scope.workspace")}
          </NativeSelectOption>
          {agents.map((agent) => (
            <NativeSelectOption key={agent.id} value={agent.id}>
              {agent.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      {block ? null : (
        <>
          <RulesFields
            draft={rules}
            onChange={(draft) => {
              setNoMethod(false);
              setRules(draft);
            }}
            paths
            invalid={noMethod}
          />
          <IpNarrowedWarning host={host} draft={rules} />
        </>
      )}
      <ConfirmDialog
        open={privateAsk !== null}
        onOpenChange={(next) => (next ? null : setPrivateAsk(null))}
        title={t("networkAccess.private.title")}
        consequence={t("networkAccess.private.body")}
        target={
          privateAsk === null ? null : <Code>{addressOf(privateAsk)}</Code>
        }
        busy={add.isPending}
        confirmLabel={t("networkAccess.private.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (privateAsk === null) return;
          setError(null);
          add.mutate({ ...privateAsk, acknowledge_private: true });
        }}
      />
    </FormDialog>
  );
}
