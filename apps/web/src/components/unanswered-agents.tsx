import { useQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationRuntimeTokens,
  UnansweredAgents,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { useMinute } from "@werft-ai/react/components";
import { Alert, AlertDescription, AlertTitle } from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

export const responseServersKey = (client: ApiClient) =>
  scopedKey(client, "conversation-runtime-tokens");

export const responseServersQuery = (client: ApiClient) => ({
  queryKey: responseServersKey(client),
  queryFn: () =>
    unwrap(
      client.GET("/v1/conversation-runtime-tokens"),
    ) as Promise<ConversationRuntimeTokens>,
  // A server leaves and comes back without anyone on the page doing anything.
  refetchInterval: 30_000,
});

export function UnansweredAlert({
  unanswered,
}: {
  unanswered: UnansweredAgents;
}) {
  const { t, locale } = useI18n();
  const { since, agents } = unanswered;
  const now = useMinute(since !== null);
  return (
    <Alert variant="red">
      <AlertTitle>{t("conversationRuntimes.unanswered.title")}</AlertTitle>
      <AlertDescription>
        <p>
          {since === null
            ? t("conversationRuntimes.unanswered.never")
            : t("conversationRuntimes.unanswered.since", {
                minutes: new Intl.NumberFormat(locale).format(
                  // The browser's clock may be behind the server's.
                  Math.max(0, Math.floor((now - Date.parse(since)) / 60_000)),
                ),
              })}
        </p>
        <ul
          aria-label={t("conversationRuntimes.unanswered.agents")}
          className="flex flex-wrap gap-x-3 [overflow-wrap:anywhere]"
        >
          {agents.map((agent) => (
            <li key={agent.id}>
              <bdi>{agent.name}</bdi>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function Unanswered({ agentId }: { agentId: string | undefined }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery({ ...responseServersQuery(client), retry: false });
  // An api from before the route answers 404: there is nothing to tell.
  if (servers.error) {
    return isApiError(servers.error, "NOT_FOUND") ? null : (
      <Alert variant="amber">
        <AlertDescription>
          {t("conversationRuntimes.unanswered.unreadable")}
        </AlertDescription>
      </Alert>
    );
  }
  const unanswered = servers.data?.unanswered;
  if (!unanswered) return null;
  if (agentId && !unanswered.agents.some((agent) => agent.id === agentId))
    return null;
  return <UnansweredAlert unanswered={unanswered} />;
}

/**
 * The response servers screen's line, for the management overview and, with
 * `agentId`, for that agent's own switch.
 */
export function UnansweredAgentsNotice({ agentId }: { agentId?: string }) {
  return useHasPermission("installation.settings.manage") ? (
    <Unanswered agentId={agentId} />
  ) : null;
}
