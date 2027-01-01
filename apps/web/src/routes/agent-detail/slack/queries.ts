import {
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { queryKeysOf, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { retryWaitMs } from "../../dm-state.ts";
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

/** The ids one lookup takes. */
const LOOKUP_IDS = 50;

/**
 * The last lookup sent for each cache. Slack is asked once per channel, so a
 * lookup waits for the one before: never more than one's channels at once.
 */
const lastLookup = new WeakMap<QueryClient, Promise<unknown>>();

const channelNamesKey = (client: ApiClient, agentId: string) =>
  [...slackKey(client, agentId), "channel-names"] as const;

const channelNamesQuery = (
  client: ApiClient,
  agentId: string,
  wanted: readonly string[],
) =>
  queryOptions({
    queryKey: [...channelNamesKey(client, agentId), wanted],
    queryFn: ({ client: cache, signal }) => {
      const before = lastLookup.get(cache);
      const read = (async () => {
        await before;
        // Whoever asked may have left while it waited.
        if (signal.aborted) throw signal.reason;
        return unwrap(
          client.GET("/v1/agents/{id}/slack-channels", {
            params: { path: { id: agentId }, query: { ids: wanted.join(",") } },
            signal,
          }),
        );
      })();
      lastLookup.set(
        cache,
        read.catch(() => {}),
      );
      return read;
    },
    staleTime: 60_000,
    retry: false,
  });

/** An answer from before Slack stopped answering says nothing of now. */
const saidNow = <T extends { archived?: boolean; deleted?: boolean }>(
  said: T,
  isError: boolean,
) => ({
  ...said,
  archived: !isError && said.archived === true,
  deleted: !isError && said.deleted === true,
});

/**
 * What Slack says of every one of the IDs, by ID, however many: a part of
 * them at a time, each told as it comes. A part Slack did not answer for is
 * asked about again once its wait is over.
 */
export function useSlackChannelsSaid(
  agentId: string,
  ids: readonly string[],
  enabled: boolean,
) {
  const { client } = useWerft();
  const cache = useQueryClient();
  const wanted = [...new Set(ids)].sort();
  const parts = Array.from(
    { length: Math.ceil(wanted.length / LOOKUP_IDS) },
    (_, at) => wanted.slice(at * LOOKUP_IDS, (at + 1) * LOOKUP_IDS),
  );
  const reads = useQueries({
    queries: parts.map((part) => {
      const query = channelNamesQuery(client, agentId, part);
      return {
        ...query,
        enabled,
        refetchInterval: ({ state }: { state: { error: unknown } }) =>
          isApiError(state.error, "BACKEND_UNAVAILABLE")
            ? retryWaitMs(state.error)
            : false,
        // One id more or fewer moves the others between parts: until a new
        // part is answered, what the last ones said of its ids stands.
        placeholderData: () => {
          const last = new Map(
            cache
              .getQueryCache()
              .findAll({
                queryKey: channelNamesKey(client, agentId),
                predicate: ({ state }) => state.status === "success",
              })
              .sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt)
              .flatMap(
                ({ state }) =>
                  (
                    state.data as components["schemas"]["LookupSlackChannelsResponse"]
                  ).items,
              )
              .map((item) => [item.id, item] as const),
          );
          return { items: part.flatMap((id) => last.get(id) ?? []) };
        },
      };
    }),
  });
  return new Map(
    reads.flatMap(({ data, isError }) =>
      (data?.items ?? []).map(
        (item) => [item.id, saidNow(item, isError)] as const,
      ),
    ),
  );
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
  const wanted = [...new Set(ids)].sort().slice(0, LOOKUP_IDS);
  return useQuery({
    ...channelNamesQuery(client, agentId, wanted),
    enabled: enabled && wanted.length > 0,
    // One id fewer to ask for keeps the other names on screen.
    placeholderData: keepPreviousData,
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
  return said && saidNow(said, read.isError);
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
