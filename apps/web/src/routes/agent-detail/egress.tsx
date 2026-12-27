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
  formatTimestamp,
  MoreLink,
  RowLines,
  RowList,
  RowListItem,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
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
import {
  AllowedBadge,
  AllowRefused,
  AskToAllow,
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
    return names.length === 0 ? null : (
      <Text as="span" variant="meta" className="wrap-anywhere">
        {t("secrets.attached", { names: names.join(", ") })}
      </Text>
    );
  };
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
          <MoreLink asChild size="control">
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
        <RowList variant="joined" aria-label={title}>
          {items.map((row) => (
            <RowListItem key={row.id}>
              <RowLines>
                <div className="flex flex-wrap items-center gap-2">
                  <Text as="span" weight="medium" className="wrap-anywhere">
                    <Code size="inherit">{addressOf(row.host, row.port)}</Code>
                  </Text>
                  <Badge>
                    {t(
                      row.agent_id === null
                        ? "agentEgress.scope.workspace"
                        : "agentEgress.scope.agent",
                    )}
                  </Badge>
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
                    <Badge variant="amber">{t("agentEgress.private")}</Badge>
                  ) : null}
                </div>
                <RulesLine
                  row={row}
                  unnarrowed={narrowsNothing(row, items, true)}
                />
                {attached((host) => covers(row, host))}
              </RowLines>
            </RowListItem>
          ))}
          {withSecret.map((host) => (
            <RowListItem key={addressOf(host.host, host.port)}>
              <RowLines>
                <div className="flex flex-wrap items-center gap-2">
                  <Text as="span" weight="medium" className="wrap-anywhere">
                    <Code size="inherit">
                      {addressOf(host.host, host.port)}
                    </Code>
                  </Text>
                  <Badge>{t("secrets.openedWith")}</Badge>
                </div>
                {attached((other) => sameAddress(other, host))}
              </RowLines>
            </RowListItem>
          ))}
          {cut.map((row) => (
            <RowListItem key={row.id}>
              <div className="flex flex-wrap items-center gap-2">
                <Text as="span" weight="medium" className="wrap-anywhere">
                  <Code size="inherit">{addressOf(row.host, row.port)}</Code>
                </Text>
                <Badge>{t("agentEgress.scope.agent")}</Badge>
                <CutBadge />
              </div>
            </RowListItem>
          ))}
        </RowList>
      )}
    </SettingsSection>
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
        <RowList variant="joined" aria-label={title}>
          {items.map((line) => {
            const fix = fixOf(line, secrets.data?.connections);
            return (
              <RowListItem key={`${line.host}:${line.port}`}>
                <RowLines>
                  <div className="flex flex-wrap items-center gap-2">
                    <Text as="span" weight="medium" className="wrap-anywhere">
                      <Code size="inherit">
                        {addressOf(line.host, line.port)}
                      </Code>
                    </Text>
                    {allowedSince(line, rows) ? (
                      <AllowedBadge />
                    ) : asked ? (
                      <RequestState
                        request={asked.get(addressOf(line.host, line.port))}
                      />
                    ) : null}
                  </div>
                  <Text as="span" variant="meta">
                    {t("agentEgress.denied.summary", {
                      count: String(line.denied_turns),
                      first: formatTimestamp(line.first_denied_at, locale),
                      last: formatTimestamp(line.last_denied_at, locale),
                    })}
                  </Text>
                  <DenialLines line={line} />
                  {fix === null ? null : (
                    <Text as="span" variant="sub" className="text-foreground">
                      {t(fix)}
                    </Text>
                  )}
                </RowLines>
                {action(line)}
              </RowListItem>
            );
          })}
        </RowList>
      )}
      <PagedListFooter list={lines} />
    </SettingsSection>
  );
}
