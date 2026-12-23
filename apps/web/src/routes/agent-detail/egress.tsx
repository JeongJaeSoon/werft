import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { ListEgressDenialSummariesResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  formatTimestamp,
  RowLines,
  RowList,
  RowListItem,
  Section,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { PagedListFooter } from "../../components/paged-list-footer.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { addressOf } from "../egress-allow-requests-data.ts";
import {
  blockedOver,
  DenialLines,
  narrowsNothing,
  RulesLine,
} from "../network-access-rules.tsx";
import { AgentPublicWebRead } from "../public-web-read.tsx";
import {
  AskToAllow,
  RequestState,
  useAgentRequests,
} from "./egress-request.tsx";

/**
 * What the agent may reach without a credential and what it was refused,
 * for whoever manages it: the workspace's admins and the agent's own. Both
 * read only; the workspace's admins change the list in settings.
 */
export function AgentEgress({ agentId }: { readonly agentId: string }) {
  if (!useManagesAgent()) return null;
  return (
    <>
      <AllowedAddresses agentId={agentId} />
      <AgentPublicWebRead agentId={agentId} />
      <RefusedAddresses agentId={agentId} />
    </>
  );
}

function Body({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}) {
  return (
    <Section title={title} {...(description ? { description } : {})}>
      <div className={SECTION_BODY}>{children}</div>
    </Section>
  );
}

function useAgentDestinations(agentId: string) {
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
  const listed = useAgentDestinations(agentId);
  const title = t("agentEgress.allowed.title");
  if (listed.isPending)
    return (
      <Body title={title}>
        <StatusScreen kind="loading" />
      </Body>
    );
  if (listed.isError)
    return (
      <Body title={title}>
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      </Body>
    );
  const { items } = listed.data;
  return (
    <Body title={title} description={t("agentEgress.allowed.description")}>
      {items.length === 0 ? (
        <Text variant="sub">{t("agentEgress.allowed.empty")}</Text>
      ) : (
        <RowList aria-label={title}>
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
              </RowLines>
            </RowListItem>
          ))}
        </RowList>
      )}
    </Body>
  );
}

const onlyWebSearch = (reasons: readonly string[] | undefined) =>
  reasons !== undefined &&
  reasons.length > 0 &&
  reasons.every((reason) => reason === "web_search_off");

function RefusedAddresses({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const asked = useAgentRequests(agentId);
  // A line's reasons cover all its history: only the rows say what is
  // blocked now.
  const destinations = useAgentDestinations(agentId);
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
      <Body title={title}>
        <StatusScreen kind="loading" />
      </Body>
    );
  if (lines.isError && lines.data === undefined)
    return (
      <Body title={title}>
        <LoadFailure error={lines.error} onRetry={() => void lines.refetch()} />
      </Body>
    );
  const items = lines.data.pages.flatMap((page) => page.items);
  return (
    <Body title={title} description={t("agentEgress.denied.description")}>
      <OutcomeLine outcome={outcome} live />
      {items.length === 0 ? (
        <Text variant="sub">{t("agentEgress.denied.empty")}</Text>
      ) : (
        <RowList aria-label={title}>
          {items.map((line) => (
            <RowListItem key={`${line.host}:${line.port}`}>
              <RowLines>
                <div className="flex flex-wrap items-center gap-2">
                  <Text as="span" weight="medium" className="wrap-anywhere">
                    <Code size="inherit">
                      {addressOf(line.host, line.port)}
                    </Code>
                  </Text>
                  <RequestState
                    request={asked.get(addressOf(line.host, line.port))}
                  />
                </div>
                <Text as="span" variant="meta">
                  {t("agentEgress.denied.summary", {
                    count: String(line.denied_turns),
                    first: formatTimestamp(line.first_denied_at, locale),
                    last: formatTimestamp(line.last_denied_at, locale),
                  })}
                </Text>
                <DenialLines line={line} />
              </RowLines>
              {/* Allowing the model's host opens no web search. */}
              {onlyWebSearch(line.reasons) ||
              destinations.isPending ? null : blockedOver(
                  { agent_id: agentId, host: line.host, port: line.port },
                  destinations.data?.items ?? [],
                ) ? (
                <Text as="span" variant="meta">
                  {t("networkAccess.block.noRequest")}
                </Text>
              ) : (
                <AskToAllow
                  agentId={agentId}
                  host={line.host}
                  port={line.port}
                  request={asked.get(addressOf(line.host, line.port))}
                  onOutcome={setOutcome}
                />
              )}
            </RowListItem>
          ))}
        </RowList>
      )}
      <PagedListFooter list={lines} />
    </Body>
  );
}
