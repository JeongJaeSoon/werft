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
import type { ReactNode } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { PagedListFooter } from "../../components/paged-list-footer.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

/** An IPv6 address in brackets, so its port reads apart from it. */
const addressOf = (host: string, port: number) =>
  `${host.includes(":") ? `[${host}]` : host}:${port}`;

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

function AllowedAddresses({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const listed = useQuery({
    queryKey: scopedKey(client, "agent-egress-destinations", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/egress-destinations", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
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
                  {row.network === "private" ? (
                    <Badge variant="amber">{t("agentEgress.private")}</Badge>
                  ) : null}
                </div>
              </RowLines>
            </RowListItem>
          ))}
        </RowList>
      )}
    </Body>
  );
}

function RefusedAddresses({ agentId }: { readonly agentId: string }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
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
      {items.length === 0 ? (
        <Text variant="sub">{t("agentEgress.denied.empty")}</Text>
      ) : (
        <RowList aria-label={title}>
          {items.map((line) => (
            <RowListItem key={`${line.host}:${line.port}`}>
              <RowLines>
                <Text as="span" weight="medium" className="wrap-anywhere">
                  <Code size="inherit">{addressOf(line.host, line.port)}</Code>
                </Text>
                <Text as="span" variant="meta">
                  {t("agentEgress.denied.summary", {
                    count: String(line.denied_turns),
                    first: formatTimestamp(line.first_denied_at, locale),
                    last: formatTimestamp(line.last_denied_at, locale),
                  })}
                </Text>
              </RowLines>
            </RowListItem>
          ))}
        </RowList>
      )}
      <PagedListFooter list={lines} />
    </Body>
  );
}
