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
  AgentAdditionalTeamsView,
  AgentDetail,
  AgentManagersView,
  AuthMeResponse,
  CountAgentsResponse,
  CountSessionsResponse,
  EffectivePermissions,
  GetAssistantResponse,
  ListAgentsResponse,
  ListAnswerablePendingRequestsResponse,
  ListApiKeysResponse,
  ListAssignedAgentsResponse,
  ListCarriedTurnsResponse,
  ListConnectionOptionsResponse,
  ListDepartedRequesterSessionsResponse,
  ListInvitesResponse,
  ListLaunchRecordsResponse,
  ListLinkedAccountsResponse,
  ListMemberCandidatesResponse,
  ListMembersResponse,
  ListMyTeamsResponse,
  ListPendingRequestsResponse,
  ListPersonRoutinesResponse,
  ListRepositoryDockerNoticesResponse,
  ListSessionCheckpointsResponse,
  ListSessionEgressDenialsResponse,
  ListSessionHandoffsResponse,
  ListSessionOutcomesResponse,
  ListSessionPushesResponse,
  ListSessionsResponse,
  ListTeamsResponse,
  ListTurnsResponse,
  LoginMethodsResponse,
  MemberDeparture,
  SessionDetail,
  SessionRelation,
  SessionShareAccess,
  SessionShareView,
  SessionUsageResponse,
  ShadowDayResults,
  TeamDetail,
  UsageAgentCostsResponse,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import type { ListSessionRestartsResponse } from "@werft-ai/contracts/watches-api";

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
  queryKey: K,
  queryFn: QueryFunction<T, K>,
  options?: Pick<Options<T, K>, "enabled" | "refetchInterval" | "staleTime">,
): Options<T, K> & { queryKey: DataTag<K, T, DefaultError> } {
  return {
    queryKey: queryKey as DataTag<K, T, DefaultError>,
    queryFn,
    retry: false,
    ...options,
  };
}

type Cursor = string | null;
type InfiniteOptions<T, K extends QueryKey> = InfiniteQueryObserverOptions<
  T,
  DefaultError,
  InfiniteData<T, Cursor>,
  K,
  Cursor
> & {
  queryKey: DataTag<K, InfiniteData<T, Cursor>, DefaultError>;
  queryFn: QueryFunction<T, K, Cursor>;
  initialPageParam: Cursor;
};

function infiniteQueryOptions<
  T extends { next_cursor: Cursor },
  K extends QueryKey,
>(
  queryKey: K,
  queryFn: QueryFunction<T, K, Cursor>,
  options?: Pick<InfiniteOptions<T, K>, "gcTime" | "refetchInterval">,
): InfiniteOptions<T, K> {
  return {
    queryKey: queryKey as InfiniteOptions<T, K>["queryKey"],
    queryFn,
    initialPageParam: null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false,
    ...options,
  };
}

// Detail, cost and pending requests change while a turn runs; the event
// stream is live, the rest is read again on this beat.
const LIVE_REFETCH_MS = 5_000;

/** How soon a list that has just opened is read again (`readOnceMore`). */
export const READ_ONCE_MORE_MS = 3_000;

/**
 * A refetchInterval that reads a list once more soon after it opens, then
 * keeps to `otherwise`. The server leaves out what it could not yet confirm
 * the reader may see and does not say so, while it asks Slack in the
 * background: so always, for everyone.
 */
export function readOnceMore(otherwise: number | false = false) {
  return (query: { state: { dataUpdateCount: number } }): number | false =>
    query.state.dataUpdateCount === 1 ? READ_ONCE_MORE_MS : otherwise;
}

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
    memberDeparture: (userId: string) =>
      [s, "member-departure", userId] as const,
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
      withoutManager?: boolean,
      teamId?: string,
      awaitingBudget?: boolean,
    ) =>
      [
        s,
        "agents",
        {
          pages: q ?? null,
          ...(limit ? { limit } : {}),
          ...(withoutManager ? { withoutManager } : {}),
          ...(teamId ? { teamId } : {}),
          ...(awaitingBudget ? { awaitingBudget } : {}),
        },
      ] as const,
    agentCounts: [s, "agents", { counts: true }] as const,
    agentSummaries: (ids: readonly string[]) =>
      [s, "agents", { ids: [...ids].sort() }] as const,
    agentSlackActions: [s, "agents", { slackActions: true }] as const,
    // Under "agents": its budget, stop and deletion are an agent's.
    assistant: [s, "agents", { assistant: true }] as const,
    personRoutines: [s, "person-routines"] as const,
    // Under "agents": saving an agent's docker policy reads it again.
    repositoryDockerNotices: [s, "agents", { dockerNotices: true }] as const,
    // Under "agents", so a change to an agent's speaking first refreshes it.
    shadowDayResults: [s, "agents", { shadowDayResults: true }] as const,
    agent: (id: string) => [s, "agents", id] as const,
    agentManagers: (id: string) => [s, "agents", id, "managers"] as const,
    agentAdditionalTeams: (id: string) =>
      [s, "agents", id, "additional-teams"] as const,
    assignedAgents: [s, "assigned-agents"] as const,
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
    // Under "sessions", so any session change refreshes them.
    departedRequesterSessions: (agentId: string) =>
      [s, "sessions", { list: "departed", agent_id: agentId }] as const,
    session: (id: string) => [s, "sessions", id] as const,
    sessionUsage: (id: string) => [s, "sessions", id, "usage"] as const,
    sessionOutcomes: (id: string) => [s, "sessions", id, "outcomes"] as const,
    sessionShare: (id: string) => [s, "sessions", id, "share"] as const,
    sessionShareAccess: (
      id: string,
      named: { userIds: readonly string[]; teamIds: readonly string[] },
    ) => [s, "sessions", id, "share", "access", named] as const,
    sessionCarriedTurns: (id: string) =>
      [s, "sessions", id, "carried-turns"] as const,
    sessionCarry: (id: string) => [s, "sessions", id, "carry"] as const,
    pendingRequests: (id: string) =>
      [s, "sessions", id, "pending-requests"] as const,
    answerablePendingRequests: [s, "pending-requests"] as const,
    sessionTurns: (id: string) => [s, "sessions", id, "turns"] as const,
    sessionRestarts: (id: string) => [s, "sessions", id, "restarts"] as const,
    sessionHandoffs: (id: string) => [s, "sessions", id, "handoffs"] as const,
    sessionCheckpoints: (id: string) =>
      [s, "sessions", id, "checkpoints"] as const,
    sessionEgressDenials: (id: string) =>
      [s, "sessions", id, "egress-denials"] as const,
    sessionLaunchRecords: (id: string) =>
      [s, "sessions", id, "launch-records"] as const,
    sessionPushes: (id: string) => [s, "sessions", id, "pushes"] as const,
    usageAgentCosts: (ids: readonly string[]) =>
      [s, "usage-agent-costs", [...ids].sort()] as const,
  };
}

export function meQuery(client: ApiClient) {
  return queryOptions(
    queryKeys.me,
    () => unwrap(client.GET("/v1/auth/me")) as Promise<AuthMeResponse>,
    {
      staleTime: 30_000,
    },
  );
}

/** The signed-in manager's policy editor. Invalidating it includes member explanations. */
export function workspacePermissionsQuery(client: ApiClient) {
  return queryOptions(
    scopedKey(client, "permissions"),
    () =>
      unwrap(
        client.GET("/v1/workspace/permissions"),
      ) as Promise<WorkspacePermissions>,
  );
}

/** Keep explanations with the revision that names their roles and groups. */
export function memberPermissionsQuery(
  client: ApiClient,
  revision: number,
  userId: string,
) {
  return queryOptions(
    scopedKey(client, "permissions", "effective", revision, userId),
    () =>
      unwrap(
        client.GET("/v1/members/{user_id}/permissions", {
          params: { path: { user_id: userId } },
        }),
      ) as Promise<EffectivePermissions>,
  );
}

/**
 * Who is signed in on a page that works either way (the invite link): no
 * session is an answer here, not a reason to send the reader to /login.
 */
export function viewerQuery(client: ApiClient) {
  return queryOptions(
    queryKeys.viewer,
    async (): Promise<AuthMeResponse | null> => {
      try {
        return (await unwrap(client.GET("/v1/auth/me"))) as AuthMeResponse;
      } catch (error) {
        if (isApiError(error, "UNAUTHORIZED")) return null;
        throw error;
      }
    },
  );
}

export function loginMethodsQuery(client: ApiClient) {
  return queryOptions(
    queryKeys.loginMethods,
    () =>
      unwrap(
        client.GET("/v1/auth/login-methods"),
      ) as Promise<LoginMethodsResponse>,
    {
      staleTime: 5 * 60_000,
    },
  );
}

/** Connections change rarely, so the list seldom moves under a page. */
export function connectionsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).connections,
    () =>
      unwrap(
        client.GET("/v1/connections"),
      ) as Promise<ListConnectionOptionsResponse>,
    {
      staleTime: 5 * 60_000,
    },
  );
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

/** Every item of a paged list, in the same shape as a single page. */
async function readEveryPage<
  Page extends { items: unknown[]; next_cursor: string | null },
>(
  read: (query: { cursor?: string; limit: number }) => Promise<Page>,
): Promise<{ items: Page["items"]; next_cursor: null }> {
  const items: Page["items"] = [];
  let cursor: string | null = null;
  do {
    const page = await read(
      cursor
        ? { cursor, limit: READ_ALL_PAGE_LIMIT }
        : { limit: READ_ALL_PAGE_LIMIT },
    );
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return { items, next_cursor: null };
}

/**
 * The workspace's two oldest members, one small read: enough to tell whether
 * anyone joined after the first, and to learn whether the caller may list
 * members at all.
 */
export function firstMembersQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).firstMembers,
    () =>
      unwrap(
        client.GET("/v1/members", { params: { query: { limit: 2 } } }),
      ) as Promise<ListMembersResponse>,
  );
}

/**
 * The workspace's members a page at a time, oldest first: those whose name
 * or email contains `q` when one is given.
 */
export function memberPagesQuery(client: ApiClient, q?: string) {
  return infiniteQueryOptions(
    queryKeysOf(client).memberPages(q),
    ({ pageParam }) =>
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
    {
      // A list left behind (another search, another tab) is dropped, so coming
      // back reads its first page instead of every page it had.
      gcTime: 0,
    },
  );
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
  return queryOptions(
    queryKeysOf(client).memberSummaries(userIds),
    async (): Promise<ListMembersResponse> => {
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
  );
}

export function invitesQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).invites,
    () => unwrap(client.GET("/v1/invites")) as Promise<ListInvitesResponse>,
  );
}

/** What the member's leaving, or no longer being an owner, leaves to see to. */
export function memberDepartureQuery(client: ApiClient, userId: string) {
  return queryOptions(
    queryKeysOf(client).memberDeparture(userId),
    () =>
      unwrap(
        client.GET("/v1/members/{user_id}/departure", {
          params: { path: { user_id: userId } },
        }),
      ) as Promise<MemberDeparture>,
  );
}

/** An agent's open sessions whose requester left, those the caller may read. */
export function departedRequesterSessionsQuery(
  client: ApiClient,
  agentId: string,
) {
  return queryOptions(
    queryKeysOf(client).departedRequesterSessions(agentId),
    () =>
      unwrap(
        client.GET("/v1/agents/{id}/departed-requester-sessions", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<ListDepartedRequesterSessionsResponse>,
  );
}

/**
 * Every agent of the workspace, every page read, newest first, each with the
 * summary its card shows, so a list of cards does not read each agent.
 */
export function agentsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).agents,
    (): Promise<ListAgentsResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/agents", {
              params: { query: { include: "summary", ...query } },
            }),
          ) as Promise<ListAgentsResponse>,
      ),
    {
      refetchInterval: readOnceMore(),
    },
  );
}

/** The workspace's assistant, which no list of agents holds; null until it is turned on. */
export function assistantQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).assistant,
    () =>
      unwrap(client.GET("/v1/assistant")).catch((error: unknown) => {
        // An older api has no assistant.
        if (isApiError(error, "NOT_FOUND")) return { assistant: null };
        throw error;
      }) as Promise<GetAssistantResponse>,
  );
}

/** The caller's own routines with the assistant. */
export function personRoutinesQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).personRoutines,
    () =>
      unwrap(
        client.GET("/v1/assistant/routines"),
      ) as Promise<ListPersonRoutinesResponse>,
  );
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
  /** Only the agents no one manages now. */
  withoutManager?: boolean,
  /** Only the agents this team manages. */
  teamId?: string,
  /** Only the agents whose monthly budget is 0. */
  awaitingBudget?: boolean,
) {
  return infiniteQueryOptions(
    queryKeysOf(client).agentPages(
      q,
      limit,
      withoutManager,
      teamId,
      awaitingBudget,
    ),
    ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents", {
          params: {
            query: {
              include: "summary",
              ...(q ? { q } : {}),
              ...(limit ? { limit } : {}),
              ...(withoutManager ? { without_manager: "true" as const } : {}),
              ...(teamId ? { managing_team_id: teamId } : {}),
              ...(awaitingBudget ? { awaiting_budget: "true" as const } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListAgentsResponse>,
    {
      // As memberPagesQuery: coming back reads the first page, not every page.
      gcTime: 0,
      refetchInterval: readOnceMore(),
    },
  );
}

/** The repositories whose files turned docker on for the reader's agents. */
export function repositoryDockerNoticesQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).repositoryDockerNotices,
    () =>
      unwrap(
        client.GET("/v1/repository-docker-notices"),
      ) as Promise<ListRepositoryDockerNoticesResponse>,
  );
}

/**
 * The agents whose Slack page asks a person for something, has private
 * channels the caller may approve waiting, or has sessions parked waiting on
 * an approval the caller may give, from the first page of the list; `more`
 * says the list went on past it.
 */
export function agentSlackActionsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).agentSlackActions,
    async () => {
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
      };
    },
    {
      refetchInterval: readOnceMore(),
    },
  );
}

/** What the agents whose first day ended lately heard, for their managers. */
export function shadowDayResultsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).shadowDayResults,
    () =>
      unwrap(
        client.GET("/v1/agents/shadow-day-results"),
      ) as Promise<ShadowDayResults>,
  );
}

/** How many agents there are by state, without reading them. */
export function agentCountsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).agentCounts,
    () =>
      unwrap(client.GET("/v1/agents/counts")) as Promise<CountAgentsResponse>,
  );
}

/**
 * The named agents with their card summaries, one read for up to a page of
 * ids; an id of no agent in the workspace is left out.
 */
export function agentSummariesQuery(client: ApiClient, ids: readonly string[]) {
  return queryOptions(
    queryKeysOf(client).agentSummaries(ids),
    async (): Promise<ListAgentsResponse> => {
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
      };
    },
    {
      refetchInterval: readOnceMore(),
    },
  );
}

export function agentQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).agent(id),
    () =>
      unwrap(
        client.GET("/v1/agents/{id}", { params: { path: { id } } }),
      ) as Promise<AgentDetail>,
  );
}

/** One page of the workspace's teams, the search going with it. */
export function teamPagesQuery(client: ApiClient, q?: string) {
  return infiniteQueryOptions(
    queryKeysOf(client).teamPages(q),
    ({ pageParam }) =>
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
    {
      gcTime: 0,
    },
  );
}

export function teamsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).teams,
    (): Promise<ListTeamsResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/teams", { params: { query } }),
          ) as Promise<ListTeamsResponse>,
      ),
  );
}

export function teamQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).team(id),
    () =>
      unwrap(
        client.GET("/v1/teams/{team_id}", {
          params: { path: { team_id: id } },
        }),
      ) as Promise<TeamDetail>,
  );
}

/**
 * One page of the people a team can take in or an agent can be given to, by
 * name: for those who may choose one without reading the member list.
 */
export function memberCandidatesQuery(
  client: ApiClient,
  to: { readonly teamId: string } | { readonly agentId: string },
  q?: string,
) {
  const keys = queryKeysOf(client);
  const search = q ?? null;
  return infiniteQueryOptions(
    "teamId" in to
      ? ([...keys.team(to.teamId), "candidates", search] as const)
      : ([...keys.agent(to.agentId), "manager-candidates", search] as const),
    ({ pageParam }) => {
      const query = {
        ...(q ? { q } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      return unwrap(
        "teamId" in to
          ? client.GET("/v1/teams/{team_id}/member-candidates", {
              params: { path: { team_id: to.teamId }, query },
            })
          : client.GET("/v1/agents/{id}/manager-candidates", {
              params: { path: { id: to.agentId }, query },
            }),
      ) as Promise<ListMemberCandidatesResponse>;
    },
    // As memberPagesQuery: a search left behind is dropped.
    { gcTime: 0 },
  );
}

/** The people named the agent's managers, and only they. */
export function agentManagersQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).agentManagers(id),
    () =>
      unwrap(
        client.GET("/v1/agents/{id}/managers", { params: { path: { id } } }),
      ) as Promise<AgentManagersView>,
  );
}

/** The agent's managing team and the teams added to it, whose team managers manage it. */
export function agentAdditionalTeamsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).agentAdditionalTeams(id),
    () =>
      unwrap(
        client.GET("/v1/agents/{id}/additional-teams", {
          params: { path: { id } },
        }),
      ) as Promise<AgentAdditionalTeamsView>,
  );
}

/** The agents the caller manages or whose managing team they are in. */
export function assignedAgentsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).assignedAgents,
    () =>
      unwrap(
        client.GET("/v1/assigned-agents"),
      ) as Promise<ListAssignedAgentsResponse>,
  );
}

/** Every team the caller belongs to, every page read, by name. */
export function myTeamsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).myTeams,
    async (): Promise<ListMyTeamsResponse> => {
      // Sent with every page, beside the items.
      let admins: ListMyTeamsResponse["owners"];
      const every = await readEveryPage(async (query) => {
        const page = (await unwrap(
          client.GET("/v1/my-teams", { params: { query } }),
        )) as ListMyTeamsResponse;
        admins = page.owners;
        return page;
      });
      return { ...every, ...(admins && { owners: admins }) };
    },
  );
}

export function linkedAccountsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).linkedAccounts,
    () =>
      unwrap(
        client.GET("/v1/linked-accounts"),
      ) as Promise<ListLinkedAccountsResponse>,
  );
}

/**
 * The caller's personal keys and the agent keys they may revoke, every page
 * read, newest first.
 */
export function apiKeysQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).apiKeys,
    (): Promise<ListApiKeysResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/api-keys", { params: { query } }),
          ) as Promise<ListApiKeysResponse>,
      ),
    {
      // The key tabs share this list; issuing and revoking invalidate it.
      staleTime: 30_000,
    },
  );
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
  return infiniteQueryOptions(
    queryKeysOf(client).sessions,
    ({ pageParam }) =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: pageParam ? { cursor: pageParam } : {} },
        }),
      ) as Promise<ListSessionsResponse>,
    {
      refetchInterval: readOnceMore(),
    },
  );
}

/** The first page of sessions waiting on an answer, for the sidebar's badge. */
export function waitingSessionsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).waitingSessions,
    () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { status: "needs_input" } },
        }),
      ) as Promise<ListSessionsResponse>,
    {
      refetchInterval: readOnceMore(30_000),
    },
  );
}

/** The first page of waiting sessions that came to the caller by `relation`. */
export function waitingSessionsByQuery(
  client: ApiClient,
  relation: SessionRelation,
) {
  return queryOptions(
    queryKeysOf(client).waitingSessionsBy(relation),
    () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { status: "needs_input", relation } },
        }),
      ) as Promise<ListSessionsResponse>,
    {
      refetchInterval: readOnceMore(),
    },
  );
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
  return queryOptions(
    queryKeysOf(client).startedSessions(status),
    () =>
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
    {
      refetchInterval: readOnceMore(30_000),
    },
  );
}

/** How many sessions the caller started, by status and in all. */
export function startedSessionCountsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).startedSessionCounts,
    () =>
      unwrap(
        client.GET("/v1/sessions/counts", {
          params: { query: { relation: "started" } },
        }),
      ) as Promise<CountSessionsResponse>,
    {
      refetchInterval: readOnceMore(30_000),
    },
  );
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
  return queryOptions(
    queryKeysOf(client).agentSessions(agentId),
    () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: { query: { agent_id: agentId, limit: 5 } },
        }),
      ) as Promise<ListSessionsResponse>,
    {
      refetchInterval: readOnceMore(),
    },
  );
}

export function sessionQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).session(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}", { params: { path: { id } } }),
      ) as Promise<SessionDetail>,
    {
      // One read before keeps the beat over a 404: a private channel's
      // answers it too while Slack cannot say who is in the channel.
      refetchInterval: ({ state: { data, error } }) =>
        data === undefined && isApiError(error, "NOT_FOUND")
          ? false
          : LIVE_REFETCH_MS,
    },
  );
}

/** Every turn of a session, oldest first: what each one was asked. */
export function sessionTurnsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionTurns(id),
    (): Promise<ListTurnsResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/sessions/{id}/turns", {
              params: { path: { id }, query },
            }),
          ) as Promise<ListTurnsResponse>,
      ),
  );
}

/** The checkpoints one page at a time, newest first. */
export const CHECKPOINTS_PAGE_SIZE = 10;

export function sessionCheckpointsQuery(client: ApiClient, id: string) {
  return infiniteQueryOptions(
    queryKeysOf(client).sessionCheckpoints(id),
    ({ pageParam }) =>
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
  );
}

/** Where the session was started over, newest first. An API key gets 403. */
export function sessionRestartsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionRestarts(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/restarts", { params: { path: { id } } }),
      ) as Promise<ListSessionRestartsResponse>,
  );
}

/**
 * The work the session was handed and handed on, read again while any of it
 * goes on: the other session's events are not this one's. An API key gets 403.
 */
export function sessionHandoffsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionHandoffs(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/handoffs", { params: { path: { id } } }),
      ) as Promise<ListSessionHandoffsResponse>,
    {
      refetchInterval: ({ state: { data } }) =>
        [data?.received, ...(data?.given ?? [])].some(
          (one) => one && one.state !== "ended",
        )
          ? LIVE_REFETCH_MS
          : false,
    },
  );
}

/**
 * The destinations the egress proxy refused the session, oldest first. Only
 * the agent's and the workspace's owners may read them; anyone else gets 403.
 */
export function sessionEgressDenialsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionEgressDenials(id),
    (): Promise<ListSessionEgressDenialsResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/sessions/{id}/egress-denials", {
              params: { path: { id }, query },
            }),
          ) as Promise<ListSessionEgressDenialsResponse>,
      ),
  );
}

/** How the session's workers were launched, newest first. */
export function sessionLaunchRecordsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionLaunchRecords(id),
    (): Promise<ListLaunchRecordsResponse> =>
      readEveryPage(
        (query) =>
          unwrap(
            client.GET("/v1/sessions/{id}/launch-records", {
              params: { path: { id }, query },
            }),
          ) as Promise<ListLaunchRecordsResponse>,
      ),
  );
}

// A turn pushes while it runs, with no session event to say so.
const PUSHES_REFETCH_MS = 15_000;

/** What the session's `git push` sent to GitHub, newest first. */
export function sessionPushesQuery(
  client: ApiClient,
  id: string,
  options: { enabled?: boolean } = {},
) {
  return queryOptions(
    queryKeysOf(client).sessionPushes(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/pushes", { params: { path: { id } } }),
      ) as Promise<ListSessionPushesResponse>,
    {
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
      refetchInterval: PUSHES_REFETCH_MS,
    },
  );
}

export function sessionUsageQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionUsage(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/usage", { params: { path: { id } } }),
      ) as Promise<SessionUsageResponse>,
    {
      refetchInterval: LIVE_REFETCH_MS,
    },
  );
}

// GitHub changes a pull request after the session has stopped, and the
// server's refresher reads it once a minute, so no session event says when.
const OUTCOMES_REFETCH_MS = 60_000;

/** The session's pull requests and reviews, as last read from GitHub. */
export function sessionOutcomesQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionOutcomes(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/outcomes", { params: { path: { id } } }),
      ) as Promise<ListSessionOutcomesResponse>,
    {
      refetchInterval: OUTCOMES_REFETCH_MS,
    },
  );
}

/**
 * Who sees the session. With no `staleTime` it reads again each time a
 * screen mounts it or the window regains focus, so a change made elsewhere
 * shows on the next visit.
 */
export function sessionShareQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionShare(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/share", { params: { path: { id } } }),
      ) as Promise<SessionShareView>,
  );
}

/**
 * Whether each named person and team could go on talking in the session, were
 * it shared with them, or only view it.
 */
export function sessionShareAccessQuery(
  client: ApiClient,
  id: string,
  named: { userIds: readonly string[]; teamIds: readonly string[] },
) {
  return queryOptions(
    queryKeysOf(client).sessionShareAccess(id, {
      userIds: [...named.userIds].sort(),
      teamIds: [...named.teamIds].sort(),
    }),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/share/access", {
          params: {
            path: { id },
            query: {
              ...(named.userIds.length > 0
                ? { user_ids: named.userIds.join(",") }
                : {}),
              ...(named.teamIds.length > 0
                ? { team_ids: named.teamIds.join(",") }
                : {}),
            },
          },
        }),
      ) as Promise<SessionShareAccess>,
  );
}

/** What the session carries on from another: a copy, so it never changes. */
export function sessionCarriedTurnsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionCarriedTurns(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/carried-turns", {
          params: { path: { id } },
        }),
      ) as Promise<ListCarriedTurnsResponse>,
  );
}

/** What carrying the session on would take along now. */
export function sessionCarryQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).sessionCarry(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/carry", { params: { path: { id } } }),
      ) as Promise<ListCarriedTurnsResponse>,
  );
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
  return queryOptions(
    queryKeysOf(client).usageAgentCosts(sorted),
    () =>
      unwrap(
        client.GET("/v1/usage/agent-costs", {
          params: { query: { ids: sorted.join(",") } },
        }),
      ) as Promise<UsageAgentCostsResponse>,
  );
}

/**
 * The open requests the caller may answer across the workspace, sessions
 * not shared with them included.
 */
export function answerablePendingRequestsQuery(client: ApiClient) {
  return queryOptions(
    queryKeysOf(client).answerablePendingRequests,
    () =>
      unwrap(
        client.GET("/v1/pending-requests"),
      ) as Promise<ListAnswerablePendingRequestsResponse>,
    {
      refetchInterval: LIVE_REFETCH_MS,
    },
  );
}

export function pendingRequestsQuery(client: ApiClient, id: string) {
  return queryOptions(
    queryKeysOf(client).pendingRequests(id),
    () =>
      unwrap(
        client.GET("/v1/sessions/{id}/pending-requests", {
          params: { path: { id } },
        }),
      ) as Promise<ListPendingRequestsResponse>,
    {
      refetchInterval: LIVE_REFETCH_MS,
    },
  );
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
