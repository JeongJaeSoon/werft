import {
  effectiveToolsSchema,
  sessionExtensionSchema,
  type UserId,
  workspaceMcpStartSchema,
} from "@werft-ai/contracts";
import {
  type AddressReader,
  type AddressRequest,
  namedAddressOf,
  ownToolsOff,
  type StatusAddress,
  type StatusApproval,
  type StatusAsk,
  type StatusConnections,
  type StatusSession,
  type StatusStopped,
  type StatusSwitch,
  type WerftStatusStore,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { readAgentBudget } from "../../agents/index.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  sessionNeverMerges,
  sessionUnasked,
  workspaceFeatureCeiling,
} from "../../github/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { listAgentApiConnections } from "../api-connections/list.ts";
import {
  type CredentialRoutes,
  judgeAddresses,
} from "../api-connections/requests.ts";
import { createPostgresExtensionBundleStore } from "../bundles/extension-bundles.ts";
import { takesOwnAccount } from "../mcp/account-asks.ts";
import { createPostgresAgentWorkspaceMcpStore } from "../mcp/agent-workspace-mcp.ts";
import { heldToolListOf } from "../mcp/tool-rules.ts";
import {
  agentSlackApp,
  agentSlackIdentity,
  githubAppInstalled,
  listeningChannels,
} from "./connected-apps.ts";

export type WerftStatusReads = {
  /** The addresses Werft carries its own credentials to for a workspace. */
  routesOf(workspaceId: string): Promise<CredentialRoutes>;
  minReleaseAgeDays(): Promise<number>;
  waits: WerftStatusStore["waits"];
  session: {
    told(sessionId: string): Promise<Told[]>;
    toldById(sessionId: string, id: string): Promise<Told | null>;
    /** The port each host was last refused at. */
    deniedPorts(
      sessionId: string,
      hosts: readonly string[],
    ): Promise<ReadonlyMap<string, number>>;
    /** What became of the agent's requests for the addresses refused there. */
    addressRequests(
      sessionId: string,
      agent: { workspaceId: string; agentId: string },
    ): Promise<AddressRequest[]>;
    addressesTold(
      session: { workspaceId: string; sessionId: string },
      reader: AddressReader | null,
    ): Promise<ReadonlyMap<string, unknown>>;
    openApprovals(sessionId: string): Promise<StatusApproval[]>;
    standing(sessionId: string): Promise<StatusSession | null>;
    addresses(agent: {
      workspaceId: string;
      agentId: string;
    }): Promise<StatusAddress[]>;
    /**
     * Whether its turn was asked for with a key somebody from outside made,
     * who is not told what the agent would need to be connected to.
     */
    outsidersKey(
      agent: { workspaceId: string },
      sessionId: string,
    ): Promise<boolean>;
  };
};

/** Something stopped in a session, with the names it was stopped for. */
type Told = Pick<StatusStopped, "error" | "at"> & { names: string[] };

/**
 * WerftStatusStore over the rows of the agent and of the session or thread it
 * is asked in. Only names, states and switches are selected: no key value, no
 * Slack token and no repository auth is read, so none can reach an answer.
 */
export function createPostgresWerftStatusStore(
  db: Database,
  { routesOf, minReleaseAgeDays, waits, session }: WerftStatusReads,
): WerftStatusStore {
  const agentRow = async ({ workspaceId, agentId }: StatusAsk) => {
    const [row] = await db
      .select({
        packages: agents.packagesEnabled,
        publicWebRead: sql<boolean>`(${agents.publicWebRead} OR coalesce(${workspaces.settings} -> 'public_web_read' = 'true'::jsonb, false))`,
      })
      .from(agents)
      .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
      .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)));
    return row;
  };

  /**
   * Whether the agent's requests to each host refused in the session go
   * through now, and what became of one to allow it.
   */
  async function hostsNow(
    { workspaceId, agentId }: StatusAsk,
    sessionId: string,
    hosts: readonly string[],
  ): Promise<
    ReadonlyMap<string, { opened: boolean; request?: AddressRequest }>
  > {
    if (hosts.length === 0) return new Map();
    const [ports, requests, routes] = await Promise.all([
      session.deniedPorts(sessionId, hosts),
      session.addressRequests(sessionId, { workspaceId, agentId }),
      routesOf(workspaceId),
    ]);
    const places = [...new Set(hosts)].map((host) => ({
      host,
      port: ports.get(host) ?? 443,
    }));
    const judge = await judgeAddresses(db, routes, {
      workspaceId,
      agentId,
      addresses: places,
    });
    return new Map(
      await Promise.all(
        places.map(async (address) => {
          const { host, port } = address;
          const request = requests.find(
            (one) => one.address === `${host}:${port}`,
          );
          return [
            host,
            {
              opened: await judge.opened({ agentId, address }),
              ...(request && { request }),
            },
          ] as const;
        }),
      ),
    );
  }

  async function judged(
    ask: StatusAsk,
    sessionId: string,
    told: readonly Told[],
  ): Promise<StatusStopped[]> {
    const hostOf = ({ error, names }: Told) =>
      error.code === "address_not_allowed" ? names[0] : undefined;
    const now = await hostsNow(
      ask,
      sessionId,
      told.flatMap((one) => hostOf(one) ?? []),
    );
    const packages = told.some(({ error }) => error.code === "packages_off")
      ? (await agentRow(ask))?.packages
      : undefined;
    const unless = (open: boolean | undefined) =>
      open === undefined ? ("unknown" as const) : !open;
    const stillOf = ({ error, names }: Told): StatusStopped["still"] => {
      switch (error.code) {
        case "address_not_allowed":
          return unless(now.get(names[0] ?? "")?.opened);
        case "address_reserved":
          return true;
        case "packages_off":
          return unless(packages);
        case "release_too_new": {
          const from = Date.parse(String(error.retry_after));
          return Number.isNaN(from) ? "unknown" : from > Date.now();
        }
        default:
          return "unknown";
      }
    };
    return told.map((one) => {
      const request = now.get(hostOf(one) ?? "")?.request;
      const names = namedAddressOf(one.error, one.names);
      return {
        error: one.error,
        at: one.at,
        still: stillOf(one),
        ...(names && { names }),
        ...(request && { request }),
      };
    });
  }

  return {
    connections: async (ask) => {
      const [told, outsiders] = await Promise.all([
        connectionsOf(db, ask),
        ask.sessionId !== null && session.outsidersKey(ask, ask.sessionId),
      ]);
      return told === null || !outsiders
        ? told
        : {
            ...told,
            mcpServers: told.mcpServers.filter(
              ({ state }) => state === "connected",
            ),
          };
    },

    async stopped(ask) {
      const { sessionId } = ask;
      return sessionId === null
        ? []
        : judged(ask, sessionId, await session.told(sessionId));
    },

    async stoppedOf(ask, id) {
      const { sessionId } = ask;
      if (sessionId === null) return null;
      const told = await session.toldById(sessionId, id);
      if (told === null) return null;
      const [stopped] = await judged(ask, sessionId, [told]);
      return stopped ?? null;
    },

    addressesTold: async ({ workspaceId, sessionId }, reader) =>
      sessionId === null
        ? new Map()
        : session.addressesTold({ workspaceId, sessionId }, reader),

    async packages(ask) {
      const [agent, days] = await Promise.all([
        agentRow(ask),
        minReleaseAgeDays(),
      ]);
      return { enabled: agent?.packages === true, minReleaseAgeDays: days };
    },

    async addresses(ask) {
      const [agent, entries] = await Promise.all([
        agentRow(ask),
        session.addresses(ask),
      ]);
      return { entries, publicWebRead: agent?.publicWebRead === true };
    },

    async secrets({ workspaceId, agentId }) {
      const listed = await listAgentApiConnections(
        db,
        { workspaceId, agentId },
        await routesOf(workspaceId),
      );
      return (listed?.connections ?? []).map((one) => ({
        name: one.name,
        variables: one.fields.map(({ env_name }) => env_name),
        addresses: one.hosts.map(({ host, port }) => `${host}:${port}`),
        set: one.has_key,
      }));
    },

    budget: ({ workspaceId, agentId }) =>
      readAgentBudget(db, workspaceId, agentId),

    approvals: async ({ sessionId }) =>
      sessionId === null ? [] : session.openApprovals(sessionId),

    waits,

    session: async ({ sessionId }) =>
      sessionId === null ? null : session.standing(sessionId),
  };
}

/** The release and settings `ask` runs on: its session's, or the agent's now. */
async function runsOn(db: Database, ask: StatusAsk) {
  const columns = {
    enabled: agents.githubEnabled,
    effectiveTools: agentReleases.effectiveTools,
    ...githubPolicyColumns,
  };
  const agent = and(
    eq(agents.workspaceId, ask.workspaceId),
    eq(agents.id, ask.agentId),
  );
  if (ask.topicId === null) {
    if (ask.sessionId === null) return null;
    const [row] = await db
      .select({
        ...columns,
        extensions: sessions.extensions,
        mcpStart: sessions.workspaceMcpStart,
      })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .leftJoin(agentGitHubSettings, eq(agentGitHubSettings.agentId, agents.id))
      .where(and(eq(sessions.id, ask.sessionId), agent));
    return row === undefined ? null : { ...row, inSession: true };
  }
  const [row] = await db
    .select({
      ...columns,
      // As newSessionGitHubPolicy reads a session that starts now.
      githubPolicySource: sql<string>`CASE WHEN ${agentGitHubSettings.agentId} IS NULL THEN 'release' ELSE 'agent' END`,
      githubPolicyStart: sql<unknown>`NULL::jsonb`,
      attachedRepositoryIds: sql<string[] | null>`NULL::text[]`,
    })
    .from(agents)
    .innerJoin(agentReleases, eq(agentReleases.id, agents.activeReleaseId))
    .leftJoin(agentGitHubSettings, eq(agentGitHubSettings.agentId, agents.id))
    .where(agent);
  return row === undefined
    ? null
    : { ...row, extensions: null, mcpStart: null, inSession: false };
}

async function connectionsOf(
  db: Database,
  ask: StatusAsk,
): Promise<StatusConnections | null> {
  const { workspaceId, agentId } = ask;
  const row = await runsOn(db, ask);
  if (row === null) return null;
  const policy = githubPolicyOfRow(row);
  const settings = policy.settings === "invalid" ? null : policy.settings;
  const [
    app,
    ceiling,
    slackApp,
    identity,
    channels,
    servers,
    repositories,
    skills,
    neverMerges,
    unasked,
    signedIn,
  ] = await Promise.all([
    githubAppInstalled(db, workspaceId),
    workspaceFeatureCeiling(db, workspaceId),
    agentSlackApp(db, workspaceId, agentId),
    agentSlackIdentity(db, workspaceId, agentId),
    listeningChannels(db, workspaceId, agentId),
    createPostgresAgentWorkspaceMcpStore(db).list(workspaceId, agentId),
    repositoriesNamed(db, settings?.repositories ?? []),
    row.inSession
      ? skillsOf(row.extensions)
      : skillsNow(db, workspaceId, agentId),
    row.inSession &&
      ask.sessionId !== null &&
      sessionNeverMerges(db, ask.sessionId),
    row.inSession &&
      ask.sessionId !== null &&
      sessionUnasked(db, ask.sessionId),
    ask.assistantOf === undefined
      ? undefined
      : signedInTo(db, workspaceId, ask.assistantOf),
  ]);
  // Off now, or off as the session started: both close it.
  const agentEnabled =
    settings !== null && row.enabled && policy.enabledAtStart;
  const switchOf = (feature: "review" | "actions" | "merge"): StatusSwitch =>
    !ceiling[feature]
      ? "off_for_workspace"
      : agentEnabled && settings.features[feature] === true
        ? "on"
        : "off_for_agent";
  const tools = effectiveToolsSchema.safeParse(row.effectiveTools);
  return {
    github: {
      app,
      agentEnabled,
      repositories,
      approveReviews: switchOf("review"),
      runWorkflows: switchOf("actions"),
      mergePullRequests: neverMerges
        ? "never_here"
        : unasked
          ? "not_asked"
          : switchOf("merge"),
    },
    slack: { app: slackApp || identity, identity, channels },
    mcpServers: mcpServersOf(
      servers ?? [],
      row.inSession ? row.mcpStart : undefined,
      signedIn,
    ),
    skills,
    tools: tools.success ? tools.data.tools : [],
  };
}

async function repositoriesNamed(db: Database, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return db
    .select({
      owner: catalogRepositories.owner,
      name: catalogRepositories.name,
    })
    .from(catalogRepositories)
    .where(
      and(
        inArray(catalogRepositories.id, [...ids]),
        isNull(catalogRepositories.removedAt),
      ),
    )
    .orderBy(catalogRepositories.owner, catalogRepositories.name);
}

type AgentServer = NonNullable<
  Awaited<
    ReturnType<ReturnType<typeof createPostgresAgentWorkspaceMcpStore>["list"]>
  >
>[number];

type OwnServer = {
  signedIn: boolean;
  toolsOff: ReturnType<typeof ownToolsOff>;
};

/**
 * The workspace's servers that take a sign-in, by how the person's own account
 * stands there: the one account the assistant uses for them. Null for a server
 * that takes no person's, which it cannot use.
 */
async function signedInTo(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<ReadonlyMap<string, OwnServer | null>> {
  const rows = await db
    .select({
      id: workspaceMcpServers.id,
      authKind: workspaceMcpServers.authKind,
      acceptedAuthKinds: workspaceMcpServers.acceptedAuthKinds,
      connectionLayers: workspaceMcpServers.connectionLayers,
      toolDefault: workspaceMcpServers.toolDefault,
      toolChoices: workspaceMcpServers.toolChoices,
      toolsOff: workspaceMcpServers.toolsOff,
      connection: {
        state: workspaceMcpConnections.state,
        generation: workspaceMcpConnections.generation,
        toolList: workspaceMcpConnections.toolList,
      },
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(
          workspaceMcpConnections.subject,
          workspaceMcpSubjectRef({ kind: "user", userId: userId as UserId }),
        ),
      ),
    )
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        ne(workspaceMcpServers.authKind, "none"),
      ),
    );
  return new Map(
    rows.map(({ id, connection, ...server }) => [
      id,
      takesOwnAccount(server)
        ? {
            signedIn: connection?.state === "active",
            toolsOff: ownToolsOff(
              server,
              connection && heldToolListOf(connection),
            ),
          }
        : null,
    ]),
  );
}

/**
 * The servers on for the agent. In a session (`started`, its snapshot) one is
 * there only if the session began with it; elsewhere, if one started now
 * would. `signedIn` says it for the assistant (`signedInTo`).
 */
function mcpServersOf(
  servers: readonly AgentServer[],
  started: unknown,
  signedIn?: ReadonlyMap<string, OwnServer | null>,
): StatusConnections["mcpServers"] {
  const start = workspaceMcpStartSchema.safeParse(started).data;
  const inSession = new Set(start?.servers.map(({ id }) => id));
  const signIn = new Set(start?.sign_in_again?.map(({ id }) => id));
  return servers
    .filter(
      ({ on, unchecked, serverId }) =>
        on && !unchecked && signedIn?.get(serverId) !== null,
    )
    .map((server) => {
      const { serverId, name, state, agentAccount, sessionLeftOut } = server;
      const { tools, unprepared } = server;
      const carried =
        started === undefined
          ? sessionLeftOut === undefined
          : inSession.has(serverId);
      // One the session carries with no account of the workspace's is called
      // on a person's own.
      const own = signedIn?.get(serverId);
      const signedOut =
        own === undefined
          ? signIn.has(serverId) ||
            state === "needs_reauth" ||
            (state === "none" && !agentAccount && !inSession.has(serverId))
          : !own?.signedIn;
      return {
        name,
        state: signedOut
          ? unprepared
            ? "not_prepared"
            : "sign_in_needed"
          : carried
            ? "connected"
            : "left_out",
        toolsOff: own
          ? own.toolsOff.map((tool) => ({
              name: tool.name,
              agentAccountOnly: false,
              personTurnsOn: tool.canTurnOn,
            }))
          : // One blocked for the agent stays so once it is turned on.
            tools
              .filter((tool) => tool.off !== undefined && !tool.blockedForAgent)
              .map(({ name, agentAccountOnly }) => ({
                name,
                agentAccountOnly,
              })),
      };
    });
}

const skillsOf = (stored: unknown): StatusConnections["skills"] =>
  (Array.isArray(stored) ? stored : []).flatMap((one) => {
    const { data } = sessionExtensionSchema.safeParse(one);
    return data === undefined ? [] : [{ name: data.name, scope: data.scope }];
  });

/** The skills a session started now would have: one forbidden anywhere is out. */
async function skillsNow(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<StatusConnections["skills"]> {
  const attached = await createPostgresExtensionBundleStore(db).listAttachments(
    { workspaceId, agentId },
  );
  const forbidden = new Set(
    attached.flatMap(({ mode, name }) => (mode === "forbidden" ? [name] : [])),
  );
  const skills = new Map(
    attached
      .filter(
        ({ name, availability }) =>
          availability === "ok" && !forbidden.has(name),
      )
      .map(({ name, scope }) => [name, { name, scope }]),
  );
  return [...skills.values()];
}
