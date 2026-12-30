import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { EgressDestination } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  EmptyState,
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
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { AddressCode } from "../../components/address-code.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { addressOf } from "../egress-allow-requests-data.ts";
import {
  blockedOver,
  narrowsNothing,
  RulesLine,
} from "../network-access-rules.tsx";
import {
  covers,
  sameAddress,
  secretName,
  useAgentSecrets,
} from "../secrets-data.ts";
import { dayText } from "../secrets-table.tsx";
import { CutBadge, useTeamCut } from "./team-review.tsx";

export function useAgentDestinations(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: scopedKey(client, "agent-egress-destinations", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/egress-destinations", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
}

/**
 * What the agent may reach without a credential. Read only; the workspace's
 * owners change the list in settings.
 */
export function AllowedAddresses({ agentId }: { readonly agentId: string }) {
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
            <AddressCode address={address} />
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
