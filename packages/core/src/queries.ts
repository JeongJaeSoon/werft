import type {
  DataTag,
  DefaultError,
  InfiniteData,
  InfiniteQueryObserverOptions,
  QueryFunction,
  QueryKey,
  QueryObserverOptions,
} from "@tanstack/query-core";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentAdminsView,
  AgentDetail,
  AuthMeResponse,
  CountAgentsResponse,
  CountSessionsResponse,
  ListAdministeredAgentsResponse,
  ListAgentsResponse,
  ListAnswerablePendingRequestsResponse,
  ListApiKeysResponse,
  ListConnectionOptionsResponse,
  ListInvitesResponse,
  ListLinkedAccountsResponse,
  ListMembersResponse,
  ListMyTeamsResponse,
  ListPendingRequestsResponse,
  ListPushRequestsResponse,
  ListSessionCheckpointsResponse,
  ListSessionEgressDenialsResponse,
  ListSessionOutcomesResponse,
  ListSessionsResponse,
  ListTakeoversResponse,
  ListTeamsResponse,
  ListTurnsResponse,
  LoginMethodsResponse,
  SessionDetail,
  SessionRelation,
  SessionShareView,
  SessionUsageResponse,
  TeamDetail,
  UsageAgentCostsResponse,
  UsageBreakdownBy,
  UsageBreakdownResponse,
  UsageOutcomesResponse,
  UsagePeopleResponse,
  UsageSeriesQuery,
  UsageSeriesResponse,
  UsageSummaryScope,
} from "@werft-ai/contracts";

type Options<T, K extends QueryKey> = QueryObserverOptions<
  T,
  DefaultError,
  T,
  T,
  K
> & { queryKey: K; queryFn: QueryFunction<T, K> };

/**
 * What react-query's `queryOptions` does, on query-core types: the key is
 * tagged with the data type, so `getQueryData(key)` and `setQueryData(key)`
 * know what the cache holds there.
 */
function queryOptions<T, K extends QueryKey>(
  options: Options<T, K>,
): Options<T, K> & { queryKey: DataTag<K, T, DefaultError> } {
  return options as Options<T, K> & { queryKey: DataTag<K, T, DefaultError> };
}

type InfiniteOptions<T, K extends QueryKey, P> = InfiniteQueryObserverOptions<
  T,
  DefaultError,
  InfiniteData<T, P>,
  K,
  P
> & { queryKey: K; queryFn: QueryFunction<T, K, P>; initialPageParam: P };

/** `queryOptions` for a paged list, as react-query's `infiniteQueryOptions`. */
function infiniteQueryOptions<T, K extends QueryKey, P>(
  options: InfiniteOptions<T, K, P>,
): InfiniteOptions<T, K, P> & {
  queryKey: DataTag<K, InfiniteData<T, P>, DefaultError>;
} {
  return options as InfiniteOptions<T, K, P> & {
    queryKey: DataTag<K, InfiniteData<T, P>, DefaultError>;
  };
}

// Detail, cost and pending requests change while a turn runs; the event
// stream is live, the rest is read again on this beat.
const LIVE_REFETCH_MS = 5_000;

/**
 * How soon a list answer that says `private_channels_pending` is read again:
 * the server confirms those channels' members in the background meanwhile.
 */
export const PRIVATE_CHANNELS_PENDING_REFETCH_MS = 3_000;

/** Whether an answer, or any page of a paged one, waits on private channels. */
export function privateChannelsPending(data: unknown): boolean {
  if (typeof data !== "object" || data === null) return false;
  if ("pages" in data && Array.isArray(data.pages)) {
    return data.pages.some(privateChannelsPending);
  }
  return (
    "private_channels_pending" in data && data.private_channels_pending === true
  );
}

/** A refetchInterval: the pending pace while pending, else `otherwise`. */
export function refetchWhilePending(otherwise: number | false = false) {
  return (query: { state: { data: unknown } }): number | false =>
    !privateChannelsPending(query.state.data)
      ? otherwise
      : otherwise === false
        ? PRIVATE_CHANNELS_PENDING_REFETCH_MS
        : Math.min(otherwise, PRIVATE_CHANNELS_PENDING_REFETCH_MS);
}

const pendingOf = (pages: readonly unknown[]) =>
  pages.some(privateChannelsPending)
    ? { private_channels_pending: true as const }
    : {};

/**
 * Who a cached answer belongs to: the principal that read it, in its
 * workspace. Every key but the ones that find out who is signed in starts
 * with it, so one cache can hold several principals' data without mixing
 * them, and one principal's entries can be dropped by prefix.
 */
export interface QueryScope {
  /** `<principal kind>:<principal id>`. */
  readonly actor: string;
  readonly workspace: string;
}

/** The scope `/v1/auth/me` describes; null outside any workspace. */
export function queryScopeOf(me: AuthMeResponse): QueryScope | null {
  const workspace = me.principal.workspace_id ?? me.workspace?.id ?? null;
  if (workspace === null) return null;
  return { actor: `${me.principal.kind}:${me.principal.id}`, workspace };
}

const clientScopes = new WeakMap<ApiClient, QueryScope>();

/** The same client, whose queries are cached under `scope`. */
export function withQueryScope(
  client: ApiClient,
  scope: QueryScope,
): ApiClient {
  const scoped = Object.create(client) as ApiClient;
  clientScopes.set(scoped, scope);
  return scoped;
}

function scopeOf(client: ApiClient): QueryScope {
  const scope = clientScopes.get(client);
  if (!scope) {
    throw new Error("This query needs a client from withQueryScope");
  }
  return scope;
}

/** A key of the client's scope, for a query no factory here covers. */
export function scopedKey<const K extends readonly unknown[]>(
  client: ApiClient,
  ...key: K
) {
  const scope = scopeOf(client);
  return [{ actor: scope.actor, workspace: scope.workspace }, ...key] as const;
}

/** Matches every entry of `scope`, to drop them all at once. */
export function queryScopeFilter(scope: QueryScope) {
  return {
    queryKey: [{ actor: scope.actor, workspace: scope.workspace }],
  } as const;
}

/**
 * The keys that find out who is signed in, and so cannot depend on it. A
 * change of who is signed in clears the whole cache.
 */
export const queryKeys = {
  me: ["me"] as const,
  viewer: ["me", "optional"] as const,
  loginMethods: ["login-methods"] as const,
};

/** Every other query key: the cache's public names, in the client's scope. */
export function queryKeysOf(client: ApiClient) {
  const s = scopedKey(client)[0];
  return {
    members: [s, "members"] as const,
    // Under "members", so every member change refreshes the loaded pages too.
    memberPages: (q: string | undefined) =>
      [s, "members", "pages", { q: q ?? null }] as const,
    firstMembers: [s, "members", "first"] as const,
    memberSummaries: (userIds: readonly string[]) =>
      [s, "members", { ids: [...userIds].sort() }] as const,
    invites: [s, "invites"] as const,
    agents: [s, "agents"] as const,
    // Object segments under "agents", so they never read as an agent id and
    // every agent change refreshes them too.
    agentPages: (
      q: string | undefined,
      limit?: number,
      ownerless?: boolean,
      teamId?: string,
    ) =>
      [
        s,
        "agents",
        {
          pages: q ?? null,
          ...(limit ? { limit } : {}),
          ...(ownerless ? { ownerless } : {}),
          ...(teamId ? { teamId } : {}),
        },
      ] as const,
    agentsOnConnection: (connectionId: string) =>
      [s, "agents", { connection: connectionId }] as const,
    agentCounts: [s, "agents", { counts: true }] as const,
    agentSummaries: (ids: readonly string[]) =>
      [s, "agents", { ids: [...ids].sort() }] as const,
    agentSlackActions: [s, "agents", { slackActions: true }] as const,
    agent: (id: string) => [s, "agents", id] as const,
    agentAdmins: (id: string) => [s, "agents", id, "admins"] as const,
    administeredAgents: [s, "administered-agents"] as const,
    teams: [s, "teams"] as const,
    // Under "teams", so every team change refreshes it too.
    myTeams: [s, "teams", "mine"] as const,
    teamPages: (q: string | undefined) =>
      [s, "teams", { pages: q ?? null }] as const,
    linkedAccounts: [s, "linked-accounts"] as const,
    apiKeys: [s, "api-keys"] as const,
    connections: [s, "connections"] as const,
    team: (id: string) => [s, "teams", id] as const,
    sessions: [s, "sessions"] as const,
    // The last console frame about each session; no read fills them. Not
    // under "sessions", so no session list filter or read reaches them.
    consoleFrames: [s, "console-frames"] as const,
    consoleFrame: (sessionId: string) =>
      [s, "console-frames", sessionId] as const,
    // An object segment, so it never reads as a session id.
    waitingSessions: [s, "sessions", { status: "needs_input" }] as const,
    waitingSessionsBy: (relation: SessionRelation) =>
      [s, "sessions", { status: "needs_input", relation }] as const,
    startedSessions: (status: StartedSessionStatus | null) =>
      [s, "sessions", { list: "started", status }] as const,
    startedSessionCounts: [s, "sessions", { counts: "started" }] as const,
    // Every agent's list matches agentSessionLists, so a session change
    // refreshes them all without knowing which agent it belongs to.
    agentSessionLists: [s, "sessions", { list: "agent" }] as const,
    agentSessions: (agentId: string) =>
      [s, "sessions", { list: "agent", agent_id: agentId }] as const,
    // Under "sessions", so a takeover or any session change refreshes it.
    takeovers: (filter: TakeoverFilter) =>
      [
        s,
        "sessions",
        {
          takeovers: {
            agent_id: filter.agentId ?? null,
            session_id: filter.sessionId ?? null,
          },
        },
      ] as const,
    session: (id: string) => [s, "sessions", id] as const,
    sessionUsage: (id: string) => [s, "sessions", id, "usage"] as const,
    sessionOutcomes: (id: string) => [s, "sessions", id, "outcomes"] as const,
    sessionShare: (id: string) => [s, "sessions", id, "share"] as const,
    pendingRequests: (id: string) =>
      [s, "sessions", id, "pending-requests"] as const,
    answerablePendingRequests: [s, "pending-requests"] as const,
    sessionTurns: (id: string) => [s, "sessions", id, "turns"] as const,
    sessionCheckpoints: (id: string) =>
      [s, "sessions", id, "checkpoints"] as const,
    sessionEgressDenials: (id: string) =>
      [s, "sessions", id, "egress-denials"] as const,
    /** A session's push requests and intents, as the web's GitHub work list. */
    sessionGithubWork: (id: string) =>
      [s, "sessions", id, "github-work"] as const,
    usageSeries: (
      scope: UsageSummaryScope,
      since: string,
      until: string | null,
      bucket?: UsageSeriesQuery["bucket"],
    ) =>
      bucket === undefined
        ? ([s, "usage-series", scope, since, until] as const)
        : ([s, "usage-series", scope, since, until, bucket] as const),
    usageBreakdown: (
      scope: UsageSummaryScope,
      since: string,
      until: string | null,
      by: UsageBreakdownBy,
    ) => [s, "usage-breakdown", scope, since, until, by] as const,
    usageOutcomes: (
      scope: UsageSummaryScope,
      since: string,
      until: string | null,
    ) => [s, "usage-outcomes", scope, since, until] as const,
    usagePeople: (
      since: string,
      until: string | null,
      agentId: string | null,
    ) => [s, "usage-people", since, until, agentId] as const,
    usageAgentCosts: (ids: readonly string[]) =>
      [s, "usage-agent-costs", [...ids].sort()] as const,
  };
}

export function meQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.me,
    queryFn: () => unwrap(client.GET("/v1/auth/me")) as Promise<AuthMeResponse>,
    retry: false,
    staleTime: 30_000,
  });
}

/**
 * Who is signed in on a page that works either way (the invite link): no
 * session is an answer here, not a reason to send the reader to /login.
 */
export function viewerQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.viewer,
    queryFn: async (): Promise<AuthMeResponse | null> => {
      try {
        return (await unwrap(client.GET("/v1/auth/me"))) as AuthMeResponse;
      } catch (error) {
        if (isApiError(error, "UNAUTHORIZED")) return null;
        throw error;
      }
    },
    retry: false,
  });
}

export function loginMethodsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.loginMethods,
    queryFn: () =>
      unwrap(
        client.GET("/v1/auth/login-methods"),
      ) as Promise<LoginMethodsResponse>,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** Connections change rarely, so the list seldom moves under a page. */
export function connectionsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).connections,
    queryFn: () =>
      unwrap(
        client.GET("/v1/connections"),
      ) as Promise<ListConnectionOptionsResponse>,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

// PAGE_LIMIT_MAX, for the lists read to the end; this entry point imports no
// contracts values.
const READ_ALL_PAGE_LIMIT = 100;

/** Distinct ids, sorted, in requests of at most a page's worth each. */
function idChunks(ids: readonly string[]): string[][] {
  const sorted = [...new Set(ids)].sort();
  const chunks: string[][] = [];
  for (let at = 0; at < sorted.length; at += READ_ALL_PAGE_LIMIT) {
    chunks.push(sorted.slice(at, at + READ_ALL_PAGE_LIMIT));
  }
  return chunks;
}

/** Every item of a paged list, and its last page for any page-level fields. */
async function readEveryPage<
  Page extends { items: unknown[]; next_cursor: string | null },
>(
  read: (query: { cursor?: string; limit: number }) => Promise<Page>,
): Promise<{ items: Page["items"]; last: Page }> {
  const items: Page["items"] = [];
  let cursor: string | null = null;
  let last: Page;
  do {
    last = await read(
      cursor
        ? { cursor, limit: READ_ALL_PAGE_LIMIT }
        : { limit: READ_ALL_PAGE_LIMIT },
    );
    items.push(...last.items);
    cursor = last.next_cursor;
  } while (cursor);
  return { items, last };
}

/**
 * The workspace's two oldest members, one small read: enough to tell whether
 * anyone joined after the first, and to learn whether the caller may list
 * members at all.
 */
export function firstMembersQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).firstMembers,
    queryFn: () =>
      unwrap(
        client.GET("/v1/members", { params: { query: { limit: 2 } } }),
      ) as Promise<ListMembersResponse>,
    retry: false,
  });
}

/**
 * The workspace's members a page at a time, oldest first: those whose name
 * or email contains `q` when one is given.
 */
export function memberPagesQuery(client: ApiClient, q?: string) {
  return infiniteQueryOptions({
    queryKey: queryKeysOf(client).memberPages(q),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/members", {
          params: {
            query: {
              ...(q ? { q } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListMembersResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    // A list left behind (another search, another tab) is dropped, so coming
    // back reads its first page instead of every page it had.
    gcTime: 0,
    retry: false,
  });
}

/**
 * The members among these users, read 100 at a time: for a screen that
 * already holds the ids (a team's people, a release's authors) and needs
 * their names or roles.
 */
export function memberSummariesQuery(
  client: ApiClient,
  userIds: readonly string[],
) {
  return queryOptions({
    queryKey: queryKeysOf(client).memberSummaries(userIds),
    queryFn: async (): Promise<ListMembersResponse> => {
      const pages = (await Promise.all(
        idChunks(userIds).map((chunk) =>
          unwrap(
            client.GET("/v1/members", {
              params: {
                query: {
                  user_ids: chunk.join(","),
                  limit: READ_ALL_PAGE_LIMIT,
                },
              },
            }),
          ),
        ),
      )) as ListMembersResponse[];
      return {
        items: pages.flatMap((page) => page.items),
        next_cursor: null,
        assignable_roles: pages.at(-1)?.assignable_roles ?? [],
      };
    },
    retry: false,
  });
}

export function invitesQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).invites,
    queryFn: () =>
      unwrap(client.GET("/v1/invites")) as Promise<ListInvitesResponse>,
    retry: false,
  });
}

export type TakeoverFilter = {
  readonly agentId?: string | undefined;
  readonly sessionId?: string | undefined;
};

/** Sessions awaiting a takeover: one agent's, or one session, when given. */
export function takeoversQuery(client: ApiClient, filter: TakeoverFilter = {}) {
  return queryOptions({
    queryKey: queryKeysOf(client).takeovers(filter),
    queryFn: () =>
      unwrap(
        client.GET("/v1/takeovers", {
          params: {
            query: {
              ...(filter.agentId === undefined
                ? {}
                : { agent_id: filter.agentId }),
              ...(filter.sessionId === undefined
                ? {}
                : { session_id: filter.sessionId }),
            },
          },
        }),
      ) as Promise<ListTakeoversResponse>,
    retry: false,
  });
}

/**
 * Every agent of the workspace, every page read, newest first, each with the
 * summary its card shows, so a list of cards does not read each agent.
 */
export function agentsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).agents,
    queryFn: async (): Promise<ListAgentsResponse> => {
      const pages: ListAgentsResponse[] = [];
      const { items } = await readEveryPage(async (query) => {
        const page = (await unwrap(
          client.GET("/v1/agents", {
            params: { query: { include: "summary", ...query } },
          }),
        )) as ListAgentsResponse;
        pages.push(page);
        return page;
      });
      return { items, next_cursor: null, ...pendingOf(pages) };
    },
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/**
 * The workspace's agents a page at a time, newest first, with their card
 * summaries: those whose name or slug contains `q` when one is given.
 * `limit` rows a page, the API's default when left out.
 */
export function agentPagesQuery(
  client: ApiClient,
  q?: string,
  limit?: number,
  /** Only the agents no one administers now. */
  ownerless?: boolean,
  /** Only the agents this team manages. */
  teamId?: string,
) {
  return infiniteQueryOptions({
    queryKey: queryKeysOf(client).agentPages(q, limit, ownerless, teamId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents", {
          params: {
            query: {
              include: "summary",
              ...(q ? { q } : {}),
              ...(limit ? { limit } : {}),
              ...(ownerless ? { ownerless: "true" as const } : {}),
              ...(teamId ? { managing_team_id: teamId } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListAgentsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    // As memberPagesQuery: coming back reads the first page, not every page.
    gcTime: 0,
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/**
 * The agents whose Slack tab asks a person for something, has private
 * channels the caller may approve waiting, or has sessions parked waiting on
 * an approval the caller may give, from the first page of the list; `more`
 * says the list went on past it.
 */
export function agentSlackActionsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).agentSlackActions,
    queryFn: async () => {
      const page = (await unwrap(
        client.GET("/v1/agents", {
          params: {
            query: { include: "summary", limit: READ_ALL_PAGE_LIMIT },
          },
        }),
      )) as ListAgentsResponse;
      return {
        items: page.items.filter(
          (agent) =>
            agent.summary?.slack_action ||
            (agent.summary?.pending_channel_count ?? 0) > 0 ||
            (agent.summary?.parked_wait_count ?? 0) > 0,
        ),
        more: page.next_cursor !== null,
        ...pendingOf([page]),
      };
    },
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/** How many agents there are by state, without reading them. */
export function agentCountsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).agentCounts,
    queryFn: () =>
      unwrap(client.GET("/v1/agents/counts")) as Promise<CountAgentsResponse>,
    retry: false,
  });
}

/**
 * The named agents with their card summaries, one read for up to a page of
 * ids; an id of no agent in the workspace is left out.
 */
export function agentSummariesQuery(client: ApiClient, ids: readonly string[]) {
  return queryOptions({
    queryKey: queryKeysOf(client).agentSummaries(ids),
    queryFn: async (): Promise<ListAgentsResponse> => {
      const pages = (await Promise.all(
        idChunks(ids).map((chunk) =>
          unwrap(
            client.GET("/v1/agents", {
              params: {
                query: {
                  include: "summary",
                  ids: chunk.join(","),
                  limit: READ_ALL_PAGE_LIMIT,
                },
              },
            }),
          ),
        ),
      )) as ListAgentsResponse[];
      return {
        items: pages.flatMap((page) => page.items),
        next_cursor: null,
        ...pendingOf(pages),
      };
    },
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

export function agentQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).agent(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}", { params: { path: { id } } }),
      ) as Promise<AgentDetail>,
    retry: false,
  });
}

/** Every team of the workspace, every page read, by name. */
/** One page of the workspace's teams, the search going with it. */
export function teamPagesQuery(client: ApiClient, q?: string) {
  return infiniteQueryOptions({
    queryKey: queryKeysOf(client).teamPages(q),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/teams", {
          params: {
            query: {
              ...(q ? { q } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListTeamsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    gcTime: 0,
    retry: false,
  });
}

export function teamsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).teams,
    queryFn: async (): Promise<ListTeamsResponse> => {
      const { items } = await readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/teams", { params: { query } }),
          ) as Promise<ListTeamsResponse>,
      );
      return { items, next_cursor: null };
    },
    retry: false,
  });
}

export function teamQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).team(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/teams/{team_id}", {
          params: { path: { team_id: id } },
        }),
      ) as Promise<TeamDetail>,
    retry: false,
  });
}

export function agentAdminsQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).agentAdmins(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/admins", { params: { path: { id } } }),
      ) as Promise<AgentAdminsView>,
    retry: false,
  });
}

/** The agents the caller administers now, directly or through a team. */
export function administeredAgentsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).administeredAgents,
    queryFn: () =>
      unwrap(
        client.GET("/v1/administered-agents"),
      ) as Promise<ListAdministeredAgentsResponse>,
    retry: false,
  });
}

/** The teams the caller is in now, names only. */
/** Every team the caller belongs to, every page read, by name. */
export function myTeamsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).myTeams,
    queryFn: async (): Promise<ListMyTeamsResponse> => {
      const { items } = await readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/my-teams", { params: { query } }),
          ) as Promise<ListMyTeamsResponse>,
      );
      return { items, next_cursor: null };
    },
    retry: false,
  });
}

export function linkedAccountsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).linkedAccounts,
    queryFn: () =>
      unwrap(
        client.GET("/v1/linked-accounts"),
      ) as Promise<ListLinkedAccountsResponse>,
    retry: false,
  });
}

/**
 * The caller's personal keys and the agent keys they may revoke, every page
 * read, newest first.
 */
export function apiKeysQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).apiKeys,
    queryFn: async (): Promise<ListApiKeysResponse> => {
      const { items } = await readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/api-keys", { params: { query } }),
          ) as Promise<ListApiKeysResponse>,
      );
      return { items, next_cursor: null };
    },
    retry: false,
    // The key tabs share this list; issuing and revoking invalidate it.
    staleTime: 30_000,
  });
}

/**
 * Matches every read under "sessions" (each list, tab and page chain, and
 * each session's detail), for a caller that picks the lists out by the data
 * they hold.
 */
export function sessionListsFilter(client: ApiClient) {
  return { queryKey: queryKeysOf(client).sessions } as const;
}

/**
 * The status a session list's key filters on (`waitingSessions`: needs_input;
 * the home screen's `[…, "sessions", "home", "running"]`: running).
 */
export function sessionListStatusOf(query: {
  queryKey: readonly unknown[];
}): string | undefined {
  const [, segment, home, homeStatus] = query.queryKey;
  if (
    segment === "sessions" &&
    home === "home" &&
    typeof homeStatus === "string"
  )
    return homeStatus;
  for (const part of query.queryKey) {
    const status = (part as { status?: unknown } | null)?.status;
    if (typeof status === "string") return status;
  }
  return undefined;
}

export function sessionsQuery(client: ApiClient) {
  return infiniteQueryOptions({
    queryKey: queryKeysOf(client).sessions,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: pageParam ? { cursor: pageParam } : {} },
        }),
      ) as Promise<ListSessionsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/** The first page of sessions waiting on an answer, for the sidebar's badge. */
export function waitingSessionsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).waitingSessions,
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { status: "needs_input" } },
        }),
      ) as Promise<ListSessionsResponse>,
    retry: false,
    refetchInterval: refetchWhilePending(30_000),
  });
}

/** The first page of waiting sessions that came to the caller by `relation`. */
export function waitingSessionsByQuery(
  client: ApiClient,
  relation: SessionRelation,
) {
  return queryOptions({
    queryKey: queryKeysOf(client).waitingSessionsBy(relation),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { status: "needs_input", relation } },
        }),
      ) as Promise<ListSessionsResponse>,
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

/** The statuses the sidebar reads the caller's own sessions by. */
export type StartedSessionStatus = "needs_input" | "running";

/** How many of the caller's sessions the sidebar lists at most. */
export const SIDEBAR_SESSION_ROWS = 6;

/**
 * The first few sessions the caller started, newest first: those of
 * `status`, or of any status. The sidebar puts the lists together.
 */
export function startedSessionsQuery(
  client: ApiClient,
  status: StartedSessionStatus | null,
) {
  return queryOptions({
    queryKey: queryKeysOf(client).startedSessions(status),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: {
            query: {
              relation: "started",
              limit: SIDEBAR_SESSION_ROWS,
              ...(status ? { status } : {}),
            },
          },
        }),
      ) as Promise<ListSessionsResponse>,
    retry: false,
    refetchInterval: refetchWhilePending(30_000),
  });
}

/** How many sessions the caller started, by status and in all. */
export function startedSessionCountsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).startedSessionCounts,
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/counts", {
          params: { query: { relation: "started" } },
        }),
      ) as Promise<CountSessionsResponse>,
    retry: false,
    refetchInterval: refetchWhilePending(30_000),
  });
}

/**
 * Matches the agent list reads (every list, page, count and summary under
 * "agents") but no single agent's detail, so a mutation that just wrote
 * that detail into the cache refreshes the lists without reading it again.
 */
export function agentListsFilter(client: ApiClient) {
  return {
    queryKey: queryKeysOf(client).agents,
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey.length === 2 ||
      (query.queryKey.length === 3 && typeof query.queryKey[2] === "object"),
  } as const;
}

/** Matches every agentSessionsQuery, whichever agent, to mark them stale. */
export function agentSessionListsFilter(client: ApiClient) {
  return { queryKey: queryKeysOf(client).agentSessionLists } as const;
}

/** The newest sessions of one agent the caller can read, for its overview. */
export function agentSessionsQuery(client: ApiClient, agentId: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).agentSessions(agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { agent_id: agentId, limit: 5 } },
        }),
      ) as Promise<ListSessionsResponse>,
    refetchInterval: refetchWhilePending(),
    retry: false,
  });
}

export function sessionQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).session(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}", { params: { path: { id } } }),
      ) as Promise<SessionDetail>,
    retry: false,
    refetchInterval: LIVE_REFETCH_MS,
  });
}

/** Every turn of a session, oldest first: what each one was asked. */
export function sessionTurnsQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionTurns(id),
    queryFn: async (): Promise<ListTurnsResponse> => {
      const { items } = await readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/sessions/{id}/turns", {
              params: { path: { id }, query },
            }),
          ) as Promise<ListTurnsResponse>,
      );
      return { items, next_cursor: null };
    },
    retry: false,
  });
}

/** The checkpoints one page at a time, newest first. */
export const CHECKPOINTS_PAGE_SIZE = 10;

export function sessionCheckpointsQuery(client: ApiClient, id: string) {
  return infiniteQueryOptions({
    queryKey: queryKeysOf(client).sessionCheckpoints(id),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/sessions/{id}/checkpoints", {
          params: {
            path: { id },
            query: {
              limit: CHECKPOINTS_PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListSessionCheckpointsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
  });
}

/**
 * The destinations the egress proxy refused the session, oldest first. Only
 * the agent's and the workspace's admins may read them; anyone else gets 403.
 */
export function sessionEgressDenialsQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionEgressDenials(id),
    queryFn: async (): Promise<ListSessionEgressDenialsResponse> => {
      const { items } = await readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/sessions/{id}/egress-denials", {
              params: { path: { id }, query },
            }),
          ) as Promise<ListSessionEgressDenialsResponse>,
      );
      return { items, next_cursor: null };
    },
    retry: false,
  });
}

// Something is moving (waiting for approval, a turn to end, a pull request to
// open): look often. A push is asked for after its turn ended, with no event
// to announce it, so even an idle list is read every 15 s: it is what shows a
// new approval request while the page is open.
const GITHUB_WORK_ACTIVE_MS = 10_000;
const GITHUB_WORK_IDLE_MS = 15_000;
const OPEN_PUSH_STATES = new Set(["requested", "approved", "pushing"]);
const OPEN_PR_STAGES = new Set(["due", "opening"]);
const WAITING_INTENTS = new Set(["deferred", "pinned"]);

/** A session's push requests and the pushes its turns asked for. */
export function sessionGithubWorkQuery(
  client: ApiClient,
  id: string,
  options: { enabled?: boolean } = {},
) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionGithubWork(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/push-requests", {
          params: { path: { id } },
        }),
      ) as Promise<ListPushRequestsResponse>,
    retry: false,
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    refetchInterval: (query) => {
      const data = query.state.data;
      const active =
        data !== undefined &&
        (data.items.some(
          (request) =>
            OPEN_PUSH_STATES.has(request.state) ||
            (request.pr_state !== null && OPEN_PR_STAGES.has(request.pr_state)),
        ) ||
          (data.intents ?? []).some((intent) =>
            WAITING_INTENTS.has(intent.status),
          ));
      return active ? GITHUB_WORK_ACTIVE_MS : GITHUB_WORK_IDLE_MS;
    },
  });
}

export function sessionUsageQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionUsage(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/usage", { params: { path: { id } } }),
      ) as Promise<SessionUsageResponse>,
    retry: false,
    refetchInterval: LIVE_REFETCH_MS,
  });
}

// GitHub changes a pull request after the session has stopped, and the
// server's refresher reads it once a minute, so no session event says when.
const OUTCOMES_REFETCH_MS = 60_000;

/** The session's pull requests and reviews, as last read from GitHub. */
export function sessionOutcomesQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionOutcomes(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/outcomes", { params: { path: { id } } }),
      ) as Promise<ListSessionOutcomesResponse>,
    retry: false,
    refetchInterval: OUTCOMES_REFETCH_MS,
  });
}

/**
 * Who sees the session. With no `staleTime` it reads again each time a
 * screen mounts it or the window regains focus, so a change made elsewhere
 * shows on the next visit.
 */
export function sessionShareQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).sessionShare(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/share", { params: { path: { id } } }),
      ) as Promise<SessionShareView>,
    retry: false,
  });
}

/**
 * Day buckets of a period. A fixed `until` lets a screen read 90 days once
 * and cut the 7- and 30-day views from the same answer.
 */
export function usageSeriesQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  until: string | null = null,
  /** Left out, the API reads days. */
  bucket?: UsageSeriesQuery["bucket"],
) {
  return queryOptions({
    queryKey: queryKeysOf(client).usageSeries(scope, since, until, bucket),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/series", {
          params: {
            query: {
              scope,
              since,
              ...(until === null ? {} : { until }),
              ...(bucket === undefined ? {} : { bucket }),
            },
          },
        }),
      ) as Promise<UsageSeriesResponse>,
    retry: false,
  });
}

export function usageBreakdownQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  by: UsageBreakdownBy,
  until: string | null = null,
) {
  return queryOptions({
    queryKey: queryKeysOf(client).usageBreakdown(scope, since, until, by),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/breakdown", {
          params: {
            query: { scope, since, by, ...(until === null ? {} : { until }) },
          },
        }),
      ) as Promise<UsageBreakdownResponse>,
    retry: false,
  });
}

/** The period's session cost against the outcomes those sessions reached. */
export function usageOutcomesQuery(
  client: ApiClient,
  scope: UsageSummaryScope,
  since: string,
  until: string | null = null,
) {
  return queryOptions({
    queryKey: queryKeysOf(client).usageOutcomes(scope, since, until),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/outcomes", {
          params: {
            query: { scope, since, ...(until === null ? {} : { until }) },
          },
        }),
      ) as Promise<UsageOutcomesResponse>,
    retry: false,
  });
}

export function usagePeopleQuery(
  client: ApiClient,
  since: string,
  until: string | null = null,
  agentId: string | null = null,
) {
  return queryOptions({
    queryKey: queryKeysOf(client).usagePeople(since, until, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/people", {
          params: {
            query: {
              since,
              ...(until === null ? {} : { until }),
              ...(agentId === null ? {} : { agent_id: agentId }),
            },
          },
        }),
      ) as Promise<UsagePeopleResponse>,
    retry: false,
  });
}

/**
 * What each named agent cost over the last 30 days, up to a page of ids; an
 * agent the caller may not read the usage of is left out.
 */
export function usageAgentCostsQuery(
  client: ApiClient,
  ids: readonly string[],
) {
  const sorted = [...ids].sort();
  return queryOptions({
    queryKey: queryKeysOf(client).usageAgentCosts(sorted),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/agent-costs", {
          params: { query: { ids: sorted.join(",") } },
        }),
      ) as Promise<UsageAgentCostsResponse>,
    retry: false,
  });
}

/**
 * The open requests the caller may answer across the workspace, sessions
 * not shared with them included.
 */
export function answerablePendingRequestsQuery(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeysOf(client).answerablePendingRequests,
    queryFn: () =>
      unwrap(
        client.GET("/v1/pending-requests"),
      ) as Promise<ListAnswerablePendingRequestsResponse>,
    retry: false,
    refetchInterval: LIVE_REFETCH_MS,
  });
}

export function pendingRequestsQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeysOf(client).pendingRequests(id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/pending-requests", {
          params: { path: { id } },
        }),
      ) as Promise<ListPendingRequestsResponse>,
    retry: false,
    refetchInterval: LIVE_REFETCH_MS,
  });
}

/**
 * The lists an answer to one of the session's requests takes it out of: the
 * session's own, the workspace's answerable ones, and the waiting sessions
 * the badge counts.
 */
export function answerListKeys(client: ApiClient, sessionId: string) {
  const keys = queryKeysOf(client);
  return {
    pending: keys.pendingRequests(sessionId),
    answerable: keys.answerablePendingRequests,
    waiting: keys.waitingSessions,
  } as const;
}

/** Where the console keeps its last frame about each session. */
export function consoleFramesKey(client: ApiClient) {
  return queryKeysOf(client).consoleFrames;
}

/** Where the console keeps its last frame about a session. */
export function consoleFrameKey(client: ApiClient, sessionId: string) {
  return queryKeysOf(client).consoleFrame(sessionId);
}

/** Matches the console's last frame about a session, and nothing else. */
export function consoleFrameFilter(client: ApiClient, sessionId: string) {
  return { queryKey: consoleFrameKey(client, sessionId), exact: true } as const;
}
