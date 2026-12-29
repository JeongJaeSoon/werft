import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  Agent,
  ListAgentsWithoutManagerResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import {
  agentCountsQuery,
  departedRequesterSessionsQuery,
  scopedKey,
} from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { Attention } from "./skill-pending-marker.tsx";

export const ownerlessAgentsQuery = (client: ApiClient) => ({
  queryKey: scopedKey(client, "ownerless-agents"),
  queryFn: () =>
    unwrap(
      client.GET("/v1/agents-without-manager"),
    ) as Promise<ListAgentsWithoutManagerResponse>,
  retry: false as const,
});

/** For those who may name a manager only: the agents without one. */
export function useOwnerlessAttention(): Attention {
  const { t } = useI18n();
  const { client } = useWerft();
  const names = useHasPermission("agent.without_manager.assign");
  const counts = useQuery({ ...agentCountsQuery(client), enabled: names });
  // A failed refetch keeps the old count, which may no longer hold.
  const count =
    names && !counts.isError ? (counts.data?.counts.without_manager ?? 0) : 0;
  return { count, label: t("agents.ownerless.alert", { count }) };
}

/** The row's "관리자 없음" mark; nothing while someone administers it. */
export function OwnerlessBadge({
  agent,
}: {
  readonly agent: Pick<Agent, "without_manager">;
}) {
  const { t } = useI18n();
  if (!agent.without_manager) return null;
  return <Badge variant="amber">{t("agent.ownerless.badge")}</Badge>;
}

/**
 * The detail page's warning on an agent no one administers, which keeps
 * running: the way to the owners tab where someone is named.
 */
export function OwnerlessAlert({
  agent,
  onAdmins,
}: {
  readonly agent: Pick<Agent, "without_manager">;
  readonly onAdmins: () => void;
}) {
  const { t } = useI18n();
  if (!agent.without_manager) return null;
  return (
    <Alert variant="amber" className="border-0">
      <AlertTitle>{t("agent.ownerless.title")}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <Text as="span" variant="sub">
          {t("agent.ownerless.keepsRunning")}
        </Text>
        <AlertActions>
          <Button size="sm" variant="outline" onClick={onAdmins}>
            {t("agent.ownerless.toAdmins")}
          </Button>
        </AlertActions>
      </AlertDescription>
    </Alert>
  );
}

/**
 * For the agent's managers: how many of its open sessions have a requester who
 * left, linking to the session list filtered to them.
 */
export function DepartedRequesterSessions({
  agentId,
}: {
  readonly agentId: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const departed = useQuery(departedRequesterSessionsQuery(client, agentId));
  if (departed.isError) {
    return (
      <Text variant="sub" role="alert">
        {t("agent.departed.failed")}{" "}
        <Button
          size="sm"
          variant="link"
          onClick={() => void departed.refetch()}
        >
          {t("common.retry")}
        </Button>
      </Text>
    );
  }
  if (!departed.data?.total) return null;
  return (
    <Text variant="sub">
      <TextLink asChild>
        <Link to="/sessions" search={{ agent_id: agentId, left: 1 }}>
          {t("agent.departed.count", { count: departed.data.total })}
        </Link>
      </TextLink>
    </Text>
  );
}
