import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  EgressDenialSummary,
  EgressDestination,
  ListEgressDenialSummariesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  EmptyState,
  formatTableDateTime,
  MoreLink,
  RowLines,
  SettingsSection,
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
import { type ReactNode, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { PagedListFooter } from "../../components/paged-list-footer.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { addressOf } from "../egress-allow-requests-data.ts";
import {
  blockedOver,
  DenialLines,
  denialFix,
  narrowedRow,
  narrowsNothing,
  RulesLine,
} from "../network-access-rules.tsx";
import {
  type AgentSecret,
  covers,
  sameAddress,
  secretName,
  useAgentSecrets,
} from "../secrets-data.ts";
import { dayText } from "../secrets-table.tsx";
import {
  AllowedBadge,
  AllowRefused,
  AskToAllow,
  agentDestinationsKey,
  RequestState,
  useAgentRequests,
} from "./egress-request.tsx";
import { CutBadge, useTeamCut } from "./team-review.tsx";

/**
 * What the agent may reach without a credential and what it was refused.
 * Both read only; the workspace's admins change the list in settings.
 */
export function AgentAddresses({ agentId }: { readonly agentId: string }) {
  return (
    <>
      <AllowedAddresses agentId={agentId} />
      <RefusedAddresses agentId={agentId} />
    </>
  );
}

export function useAgentDestinations(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: agentDestinationsKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/egress-destinations", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
}

function AllowedAddresses({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const listed = useAgentDestinations(agentId);
  const secrets = useAgentSecrets(agentId);
  const cuts = useTeamCut(agentId);
  const title = t("agentEgress.allowed.title");
  if (listed.isPending)
    return (
      <SettingsSection title={title}>
        <StatusScreen kind="loading" />
      </SettingsSection>
    );
  if (listed.isError)
    return (
      <SettingsSection title={title}>
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      </SettingsSection>
    );
  const { items } = listed.data;
  const used = (secrets.data?.connections ?? []).filter(
    ({ overridden }) => !overridden,
  );
  // Open only to requests that carry a secret: no row of the list is for it.
  const withSecret = used
    .flatMap(({ hosts }) => hosts)
    .filter(
      (host, at, all) =>
        host.open &&
        !items.some((row) => covers(row, host)) &&
        all.findIndex((other) => sameAddress(other, host)) === at,
    );
  const attached = (at: (host: { host: string; port: number }) => boolean) => {
    const names = used
      .filter(({ hosts }) => hosts.some((host) => host.open && at(host)))
      .map(secretName);
    return names.length === 0 ? null : names.join(", ");
  };
  // A secret's last use names no address, so only one that goes to this
  // address alone tells its date.
  const lastCarried = (host: { host: string; port: number }) =>
    (secrets.data?.connections ?? [])
      .filter(
        ({ overridden, hosts: [only, ...others] }) =>
          !overridden &&
          only !== undefined &&
          others.length === 0 &&
          sameAddress(only, host),
      )
      .flatMap((secret) => secret.last_used_on ?? [])
      .sort()
      .at(-1) ?? null;
  // The access log keeps the address, not which of its rows let a request out.
  const sharesAddress = (row: EgressDestination) =>
    items.some(
      (other) =>
        other.id !== row.id &&
        other.kind !== "block" &&
        (covers(other, row) || covers(row, other)),
    );
  const scopeOf = (agentId: string | null) =>
    t(
      agentId === null
        ? "agentEgress.scope.workspace"
        : "agentEgress.scope.agent",
    );
  const cut = (cuts?.addresses ?? []).filter(
    (row) =>
      !items.some(
        (item) =>
          item.agent_id !== null &&
          item.kind !== "block" &&
          item.host === row.host &&
          item.port === row.port,
      ),
  );
  return (
    <SettingsSection
      title={title}
      description={t("agentEgress.allowed.description")}
      actions={
        managesWorkspace ? (
          <MoreLink asChild size="control" arrow>
            <Link to="/settings/workspace/network-access">
              {t("agentEgress.settings")}
            </Link>
          </MoreLink>
        ) : null
      }
    >
      {items.length + withSecret.length + cut.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentEgress.allowed.empty")} />
      ) : (
        <TableContainer label={title} framed>
          <Table aria-label={title} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t("agentEgress.column.address")}
                </TableHead>
                <TableHead scope="col">
                  {t("agentEgress.column.scope")}
                </TableHead>
                <TableHead scope="col">
                  {t("agentEgress.column.secret")}
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  {t("agentEgress.column.lastUsed")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <AddressRow
                  key={row.id}
                  address={addressOf(row.host, row.port)}
                  scope={scopeOf(row.agent_id)}
                  secret={attached((host) => covers(row, host))}
                  lastUsedOn={row.last_used_on ?? null}
                  badges={
                    <>
                      {row.kind === "block" ? (
                        <Badge variant="red">
                          {t("networkAccess.block.badge")}
                        </Badge>
                      ) : blockedOver(row, items) ? (
                        <Badge variant="amber">
                          {t("networkAccess.block.overrides")}
                        </Badge>
                      ) : null}
                      {row.network === "private" ? (
                        <Badge variant="amber">
                          {t("agentEgress.private")}
                        </Badge>
                      ) : null}
                    </>
                  }
                >
                  <RulesLine
                    row={row}
                    unnarrowed={narrowsNothing(row, items, true)}
                  />
                  {row.last_used_on && sharesAddress(row) ? (
                    <Text as="span" variant="meta">
                      {t("agentEgress.lastUsed.shared")}
                    </Text>
                  ) : null}
                </AddressRow>
              ))}
              {withSecret.map((host) => (
                <AddressRow
                  key={addressOf(host.host, host.port)}
                  address={addressOf(host.host, host.port)}
                  scope={t("secrets.openedWith")}
                  secret={attached((other) => sameAddress(other, host))}
                  lastUsedOn={lastCarried(host)}
                />
              ))}
              {cut.map((row) => (
                <AddressRow
                  key={row.id}
                  address={addressOf(row.host, row.port)}
                  scope={t("agentEgress.scope.agent")}
                  secret={null}
                  lastUsedOn={null}
                  badges={<CutBadge />}
                />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </SettingsSection>
  );
}

function AddressRow({
  address,
  scope,
  secret,
  lastUsedOn,
  badges,
  children,
}: {
  readonly address: string;
  readonly scope: string;
  /** The date alone; null when no use is recorded. */
  readonly lastUsedOn: string | null;
  /** The secrets that go with its requests. */
  readonly secret: string | null;
  readonly badges?: ReactNode;
  readonly children?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const lastUsed = lastUsedOn === null ? null : dayText(lastUsedOn, locale);
  return (
    <TableRow>
      <TableCell
        className="py-2 whitespace-normal"
        summary={
          <TableFacts
            facts={[
              scope,
              secret === null ? null : t("secrets.attached", { names: secret }),
              lastUsed && t("agentEgress.lastUsed", { last: lastUsed }),
            ]}
          />
        }
      >
        <RowLines>
          <span className="flex flex-wrap items-center gap-2">
            <Code className="wrap-anywhere">{address}</Code>
            {badges}
          </span>
          {children}
        </RowLines>
      </TableCell>
      <TableCell>{scope}</TableCell>
      <TableCell className="wrap-anywhere whitespace-normal">
        {secret === null ? "—" : <Code>{secret}</Code>}
      </TableCell>
      <TableCell variant="nowrap">{lastUsed ?? "—"}</TableCell>
    </TableRow>
  );
}

/**
 * What to do about a line in place of its button, null where allowing its
 * address helps. Of a secret that is not to go with the request, by where the
 * ones so limited are kept; once none is, an allow helps again.
 */
function fixOf(
  line: EgressDenialSummary,
  secrets: readonly AgentSecret[] | undefined,
): MessageKey | null {
  const fix = denialFix(line);
  if (
    fix !== "networkAccess.denied.fix.key_rules.unknown" ||
    secrets === undefined
  )
    return fix;
  const levels = new Set(
    secrets
      .filter(
        (secret) =>
          !secret.overridden &&
          secret.follows_allowed === false &&
          narrowedRow(secret) &&
          secret.hosts.some((host) => sameAddress(host, line)),
      )
      .map(({ level }) => level),
  );
  const [level] = levels;
  if (level === undefined) return null;
  if (levels.size > 1) return fix;
  return level === "agent"
    ? "networkAccess.denied.fix.key_rules.agent"
    : "networkAccess.denied.fix.key_rules.workspace";
}

/** An allow for the very address was added after its last refusal. */
const allowedSince = (
  line: EgressDenialSummary,
  rows: readonly EgressDestination[],
) =>
  rows.some(
    (row) =>
      row.kind !== "block" &&
      row.host === line.host &&
      row.port === line.port &&
      Date.parse(row.created_at) > Date.parse(line.last_denied_at),
  );

function RefusedAddresses({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const { client } = useWerft();
  const asked = useAgentRequests(agentId);
  // A line's reasons cover all its history: only the rows say what is
  // blocked now.
  const destinations = useAgentDestinations(agentId);
  const secrets = useAgentSecrets(agentId);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const lines = useInfiniteQuery({
    queryKey: scopedKey(client, "agent-egress-denials", agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/egress-denials", {
          params: {
            path: { id: agentId },
            query: pageParam ? { cursor: pageParam } : {},
          },
        }),
      ) as Promise<ListEgressDenialSummariesResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
  const title = t("agentEgress.denied.title");
  if (lines.isPending)
    return (
      <SettingsSection title={title}>
        <StatusScreen kind="loading" />
      </SettingsSection>
    );
  if (lines.isError && lines.data === undefined)
    return (
      <SettingsSection title={title}>
        <LoadFailure error={lines.error} onRetry={() => void lines.refetch()} />
      </SettingsSection>
    );
  const items = lines.data.pages.flatMap((page) => page.items);
  const rows = destinations.data?.items ?? [];
  /** Allowed once and refused again since, it may be asked for once more. */
  const askedFor = (line: EgressDenialSummary) => {
    const request = asked?.get(addressOf(line.host, line.port));
    return request?.state === "allowed" &&
      Date.parse(line.last_denied_at) > Date.parse(request.decided_at ?? "")
      ? undefined
      : request;
  };
  const action = (line: EgressDenialSummary) => {
    if (destinations.isPending) return null;
    const { host, port } = line;
    if (blockedOver({ agent_id: agentId, host, port }, rows))
      return (
        <Text as="span" variant="meta">
          {t("networkAccess.block.noRequest")}
        </Text>
      );
    if (fixOf(line, secrets.data?.connections) || allowedSince(line, rows))
      return null;
    const request = askedFor(line);
    return managesWorkspace ? (
      <AllowRefused
        agentId={agentId}
        line={line}
        request={request}
        onOutcome={setOutcome}
      />
    ) : (
      <AskToAllow
        agentId={agentId}
        host={host}
        port={port}
        request={request}
        onOutcome={setOutcome}
      />
    );
  };
  return (
    <SettingsSection
      title={title}
      description={t("agentEgress.denied.description")}
    >
      <OutcomeLine outcome={outcome} live />
      {items.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentEgress.denied.empty")} />
      ) : (
        <TableContainer label={title} framed>
          <Table aria-label={title} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t("agentEgress.column.address")}
                </TableHead>
                <TableHead scope="col" variant="numeric">
                  {t("agentEgress.column.turns")}
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  {t("agentEgress.column.last")}
                </TableHead>
                <TableHead scope="col">
                  {t("agentEgress.column.request")}
                </TableHead>
                <TableHead scope="col" variant="actions">
                  <span className="sr-only">
                    {t("settings.column.actions")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((line) => {
                const fix = fixOf(line, secrets.data?.connections);
                const address = addressOf(line.host, line.port);
                const state = allowedSince(line, rows) ? (
                  <AllowedBadge />
                ) : asked ? (
                  <RequestState request={asked.get(address)} />
                ) : null;
                return (
                  <TableRow key={address}>
                    <TableCell
                      className="py-2 whitespace-normal"
                      summary={
                        <TableFacts
                          facts={[
                            t("agentEgress.denied.turns", {
                              count: line.denied_turns,
                            }),
                            t("agentEgress.denied.last", {
                              last: formatTableDateTime(
                                line.last_denied_at,
                                locale,
                              ),
                            }),
                            state,
                          ]}
                        />
                      }
                    >
                      <RowLines>
                        <Code className="wrap-anywhere">{address}</Code>
                        <Text as="span" variant="meta">
                          {t("agentEgress.denied.first", {
                            first: formatTableDateTime(
                              line.first_denied_at,
                              locale,
                            ),
                          })}
                        </Text>
                        <DenialLines line={line} />
                        {fix === null ? null : (
                          <Text
                            as="span"
                            variant="sub"
                            className="text-foreground"
                          >
                            {t(fix)}
                          </Text>
                        )}
                      </RowLines>
                    </TableCell>
                    <TableCell variant="numeric">{line.denied_turns}</TableCell>
                    <TableCell variant="nowrap">
                      <TableTime value={line.last_denied_at} locale={locale} />
                    </TableCell>
                    <TableCell className="whitespace-normal">{state}</TableCell>
                    <TableCell
                      variant="actions"
                      keepOnPhone
                      className="whitespace-normal"
                    >
                      {action(line)}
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
