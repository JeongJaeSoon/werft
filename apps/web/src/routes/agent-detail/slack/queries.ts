import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { type ApiClient, type components, unwrap } from "@werft-ai/client";
import { queryKeysOf, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import type { JudgmentAnswer, JudgmentReason } from "./judgment-reasons.ts";
import { UNVERIFIED_POLL_MS } from "./shared.ts";

/**
 * The app ID of an app whose sent Request URL Slack has not checked; until a
 * Request URL has gone to Slack there is nothing to verify.
 */
export function unverifiedApp(
  read: components["schemas"]["GetSlackAppResponse"] | undefined,
): string | null {
  return read?.events.state === "pending" &&
    read.events.url !== null &&
    read.slack_app?.state === "created"
    ? read.slack_app.app_id
    : null;
}

/** Under the agent's key, so whatever refreshes the agent refreshes these. */
export const slackKey = (client: ApiClient, agentId: string) =>
  [...queryKeysOf(client).agent(agentId), "slack"] as const;

export const slackAppQuery = (client: ApiClient, agentId: string) =>
  queryOptions({
    queryKey: [...slackKey(client, agentId), "app"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/app", {
          params: { path: { id: agentId } },
        }),
      ),
    staleTime: 30_000,
    // Slack may check the URL from its own App Manifest page.
    refetchInterval: (query) =>
      unverifiedApp(query.state.data) ? UNVERIFIED_POLL_MS : false,
    retry: false,
  });

export function useSlackState(agentId: string) {
  const { client } = useWerft();
  const key = slackKey(client, agentId);
  const app = useQuery(slackAppQuery(client, agentId));
  const identities = useQuery(slackIdentitiesQuery(client, agentId));
  return { app, identities, key };
}

/** Its Slack bot is installed while one is `active`. */
export const slackIdentitiesQuery = (client: ApiClient, agentId: string) => ({
  queryKey: [...slackKey(client, agentId), "identities"],
  queryFn: () =>
    unwrap(
      client.GET("/v1/agents/{id}/identities", {
        params: { path: { id: agentId } },
      }),
    ),
  staleTime: 30_000,
  retry: false,
});

export function useSlackBindings(agentId: string, enabled = true) {
  const { client } = useWerft();
  return useQuery({
    enabled,
    queryKey: [...slackKey(client, agentId), "bindings"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack-bindings", {
          params: { path: { id: agentId } },
        }),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

/** Asked only of a viewer who may read it: anyone else gets 403. */
export function useSlackJudgments(
  agentId: string,
  enabled: boolean,
  filter: {
    readonly reason?: JudgmentReason | undefined;
    readonly answer?: JudgmentAnswer | undefined;
  } = {},
) {
  const { reason, answer } = filter;
  const { client } = useWerft();
  return useQuery({
    enabled,
    queryKey: [
      ...slackKey(client, agentId),
      "judgments",
      reason ?? null,
      answer ?? null,
    ],
    // Picking a filter keeps the tables on screen until its list arrives.
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/judgments", {
          params: {
            path: { id: agentId },
            ...(reason || answer
              ? {
                  query: {
                    ...(reason ? { reason } : {}),
                    ...(answer ? { answer } : {}),
                  },
                }
              : {}),
          },
        }),
      ),
    staleTime: 30_000,
    refetchInterval: readOnceMore(),
    retry: false,
  });
}

/**
 * GitHub's head of the active settings' repository branch, read when the
 * tab opens: never on a timer, a focus, a reconnect or a Slack refresh. Keyed
 * by the settings, so new ones never show the last ones' comparison.
 */
export function useSlackInstructionsHead(
  agentId: string,
  settingsId: string | null,
  enabled: boolean,
) {
  const { client } = useWerft();
  return useQuery({
    enabled: enabled && settingsId !== null,
    queryKey: [
      ...queryKeysOf(client).agent(agentId),
      "instructions-head",
      settingsId,
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/instructions-head", {
          params: { path: { id: agentId } },
        }),
      ),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

/**
 * Channel names for the IDs, at most 50 per read. Whoever does not manage the
 * agent is named only the channels it is connected to.
 */
export function useSlackChannelNames(
  agentId: string,
  ids: readonly string[],
  enabled = true,
) {
  const { client } = useWerft();
  const wanted = [...new Set(ids)].sort().slice(0, 50);
  return useQuery({
    enabled: enabled && wanted.length > 0,
    queryKey: [...slackKey(client, agentId), "channel-names", wanted],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack-channels", {
          params: { path: { id: agentId }, query: { ids: wanted.join(",") } },
        }),
      ),
    // One id fewer to ask for keeps the other names on screen.
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * What Slack says of the home channel: the picker's list leaves an archived
 * one out. Neither archived nor deleted while Slack's last answer is missing.
 */
export function useSlackHome(
  agentId: string,
  home: { readonly external_surface_id: string | null } | undefined,
  enabled: boolean,
) {
  const id = home?.external_surface_id;
  const read = useSlackChannelNames(agentId, id ? [id] : [], enabled);
  const said = read.data?.items.find((item) => item.id === id);
  return (
    said && {
      ...said,
      archived: !read.isError && said.archived === true,
      deleted: !read.isError && said.deleted === true,
    }
  );
}

export function useSlackProactive(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: [...slackKey(client, agentId), "proactive"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/proactive", {
          params: { path: { id: agentId } },
        }),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSlackConversation(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: [...slackKey(client, agentId), "conversation"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/conversation", {
          params: { path: { id: agentId } },
        }),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSlackBots(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: [...slackKey(client, agentId), "bots"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/app/bots", {
          params: { path: { id: agentId } },
        }),
      ),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSlackChannels(
  agentId: string,
  query: string,
  enabled = true,
) {
  const { client } = useWerft();
  return useInfiniteQuery({
    enabled,
    queryKey: [...slackKey(client, agentId), "channels", query],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/slack/channels", {
          params: {
            path: { id: agentId },
            query: {
              q: query,
              limit: 20,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
}
