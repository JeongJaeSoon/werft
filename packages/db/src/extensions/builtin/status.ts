import {
  effectiveToolsSchema,
  sessionExtensionSchema,
  workspaceMcpStartSchema,
} from "@werft-ai/contracts";
import type {
  StatusAsk,
  StatusConnections,
  StatusStopped,
  StatusSwitch,
  WerftStatusStore,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { readAgentBudget } from "../../agents/index.ts";
import {
  githubPolicyColumns,
  githubPolicyOfRow,
  workspaceFeatureCeiling,
} from "../../github/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  egressBundleEntries,
  egressBundlePlaces,
  sessions,
  workspaces,
} from "../../schema.ts";
import {
  deniedPorts,
  openApprovals,
  placedFor,
  sessionStandingNow,
  toldById,
  toldInSession,
} from "../../sessions/index.ts";
import { listAgentApiConnections } from "../api-connections/list.ts";
import {
  type CredentialRoutes,
  judgeAddresses,
} from "../api-connections/requests.ts";
import { createPostgresExtensionBundleStore } from "../bundles/extension-bundles.ts";
import { createPostgresAgentWorkspaceMcpStore } from "../mcp/agent-workspace-mcp.ts";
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
};

type Told = Awaited<ReturnType<typeof toldInSession>>[number];

/**
 * WerftStatusStore over the rows of the agent and of the session or thread it
 * is asked in. Only names, states and switches are selected: no key value, no
 * Slack token and no repository auth is read, so none can reach an answer.
 */
export function createPostgresWerftStatusStore(
  db: Database,
  { routesOf, minReleaseAgeDays, waits }: WerftStatusReads,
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

  /** Whether the agent's requests to each host refused in the session go through now. */
  async function hostsOpened(
    { workspaceId, agentId }: StatusAsk,
    sessionId: string,
    hosts: readonly string[],
  ): Promise<ReadonlyMap<string, boolean>> {
    if (hosts.length === 0) return new Map();
    const [ports, routes] = await Promise.all([
      deniedPorts(db, sessionId, hosts),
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
        places.map(
          async (address) =>
            [address.host, await judge.opened({ agentId, address })] as const,
        ),
      ),
    );
  }

  async function judged(
    ask: StatusAsk,
    sessionId: string,
    told: readonly Told[],
  ): Promise<StatusStopped[]> {
    const opened = await hostsOpened(
      ask,
      sessionId,
      told.flatMap(({ error, names }) =>
        error.code === "address_not_allowed" ? names.slice(0, 1) : [],
      ),
    );
    const packages = told.some(({ error }) => error.code === "packages_off")
      ? (await agentRow(ask))?.packages
      : undefined;
    const unless = (now: boolean | undefined) =>
      now === undefined ? ("unknown" as const) : !now;
    const stillOf = ({ error, names }: Told): StatusStopped["still"] => {
      switch (error.code) {
        case "address_not_allowed":
          return unless(opened.get(names[0] ?? ""));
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
    return told.map((one) => ({
      error: one.error,
      at: one.at,
      still: stillOf(one),
    }));
  }

  return {
    connections: (ask) => connectionsOf(db, ask),

    async stopped(ask) {
      const { sessionId } = ask;
      return sessionId === null
        ? []
        : judged(ask, sessionId, await toldInSession(db, sessionId));
    },

    async stoppedOf(ask, id) {
      const { sessionId } = ask;
      if (sessionId === null) return null;
      const told = await toldById(db, sessionId, id);
      if (told === null) return null;
      const [stopped] = await judged(ask, sessionId, [told]);
      return stopped ?? null;
    },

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
        db
          .select({
            host: egressBundleEntries.host,
            port: egressBundleEntries.port,
            kind: egressBundleEntries.kind,
            methods: egressBundleEntries.methods,
            pathPatterns: egressBundleEntries.pathPatterns,
            forWorkspace: sql<boolean>`${egressBundlePlaces.agentId} IS NULL`,
          })
          .from(egressBundleEntries)
          .innerJoin(
            egressBundlePlaces,
            eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
          )
          .where(
            and(
              eq(egressBundleEntries.workspaceId, ask.workspaceId),
              placedFor(ask.agentId),
            ),
          )
          .orderBy(egressBundleEntries.host, egressBundleEntries.port),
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
      sessionId === null ? [] : openApprovals(db, sessionId),

    waits,

    session: async ({ sessionId }) =>
      sessionId === null ? null : sessionStandingNow(db, sessionId),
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
      mergePullRequests: switchOf("merge"),
    },
    slack: { app: slackApp || identity, identity, channels },
    mcpServers: mcpServersOf(
      servers ?? [],
      row.inSession ? row.mcpStart : undefined,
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

/**
 * The servers on for the agent. In a session (`started`, its snapshot) one is
 * there only if the session began with it; elsewhere, if one started now
 * would.
 */
function mcpServersOf(
  servers: readonly AgentServer[],
  started: unknown,
): StatusConnections["mcpServers"] {
  const start = workspaceMcpStartSchema.safeParse(started).data;
  const inSession = new Set(start?.servers.map(({ id }) => id));
  const signIn = new Set(start?.sign_in_again?.map(({ id }) => id));
  return servers
    .filter(({ on, unchecked }) => on && !unchecked)
    .map(({ serverId, name, state, sessionLeftOut }) => {
      const carried =
        started === undefined
          ? sessionLeftOut === undefined
          : inSession.has(serverId);
      // One the session carries with no account of the workspace's is called
      // on a person's own.
      const signedOut =
        signIn.has(serverId) ||
        state === "needs_reauth" ||
        (state === "none" && !inSession.has(serverId));
      return {
        name,
        state: signedOut
          ? "sign_in_needed"
          : carried
            ? "connected"
            : "left_out",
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
