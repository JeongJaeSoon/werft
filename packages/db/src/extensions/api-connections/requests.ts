import { randomUUID } from "node:crypto";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  brandedAgentIdSchema,
  brandedWorkspaceIdSchema,
} from "@werft-ai/contracts";
import {
  type ApiConnectionRequestStore,
  apiConnectionHeaderOf,
  type SecretKey,
} from "@werft-ai/platform";
import { egressHostsOpening } from "@werft-ai/system";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  agentGitHubApi,
  attemptReadsOnly,
  githubApiAt,
} from "../../github/index.ts";
import type { Database } from "../../queries.ts";
import {
  agents,
  apiConnectionHosts,
  apiConnections,
  egressBundleEntries,
  egressBundlePlaces,
  egressRequests,
  sessions,
  turns,
} from "../../schema.ts";
import {
  attemptRequestersOf,
  createPostgresEgressForwardRead,
  gateOpens,
  placedFor,
  publicWebReadFor,
  type SessionPlaceParticipation,
} from "../../sessions/index.ts";
import { agentApiConnectionFields } from "./agent-fields.ts";
import { readApiConnectionKey } from "./api-connections.ts";

const PATH_MAX_BYTES = 2048;

/** The whole characters of `path` that fit the column. */
function pathKept(path: string): { path: string; pathTruncated: boolean } {
  const bytes = Buffer.from(path);
  if (bytes.length <= PATH_MAX_BYTES) return { path, pathTruncated: false };
  let end = PATH_MAX_BYTES;
  while (((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { path: bytes.toString("utf8", 0, end), pathTruncated: true };
}

export function createPostgresApiConnectionRequestStore(
  db: Database,
  deps: {
    secretKey: () => SecretKey;
    participation: Pick<SessionPlaceParticipation, "place">;
  },
): Omit<ApiConnectionRequestStore, "refused"> {
  const read = createPostgresEgressForwardRead(db);
  return {
    async caller(tokenHash) {
      const identity = await read.identity({ tokenHash });
      if (identity === null || identity.stopped) return null;
      const { workspaceId, agentId, sessionId, attemptId } = identity;
      if (workspaceId === null || agentId === null) return null;
      const [session] = await db
        .select({ parentConversationId: sessions.parentConversationId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const [turn] = await db
        .select({
          id: turns.id,
          requesterKind: turns.requesterKind,
          requesterId: turns.requesterId,
        })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, sessionId),
            eq(turns.attemptId, attemptId),
            eq(turns.status, "running"),
          ),
        )
        .limit(1);
      const { requesterSlackKind, attemptRequesters } =
        await attemptRequestersOf(db, { sessionId, attemptId });
      return {
        workspaceId,
        agentId,
        sessionId,
        attemptId,
        turnId: turn?.id ?? null,
        requesterKind: turn?.requesterKind ?? null,
        requesterId: turn?.requesterId ?? null,
        requesterSlackKind,
        attemptRequesters,
        place: await deps.participation.place(db, {
          sessionId,
          agentId,
          parentConversationId: session?.parentConversationId ?? null,
        }),
        readOnly: await attemptReadsOnly(db, { sessionId, attemptId, agentId }),
      };
    },

    fields: (of) => agentApiConnectionFields(db, { ...of, address: of }),

    async allowedApart(of) {
      const found = await read.find({
        ...of,
        entryRules: true,
        // Whether the address is listed is one answer for every attempt; the
        // proxy holds one that only reads to that.
        readsOnly: true,
        apiConnections: false,
      });
      // Public web read names no destination, so it sends no key.
      return found.outcome === "listed" &&
        found.allowedBy !== ALLOWED_BY_PUBLIC_WEB_READ
        ? (found.rules ?? [{ kind: "allow", methods: null, pathPatterns: [] }])
        : null;
    },

    async blocked({ workspaceId, agentId, host, port }) {
      const found = await db
        .select({ id: egressBundleEntries.id })
        .from(egressBundleEntries)
        .innerJoin(
          egressBundlePlaces,
          eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
        )
        .where(
          and(
            eq(egressBundleEntries.workspaceId, workspaceId),
            eq(egressBundleEntries.kind, "block"),
            inArray(egressBundleEntries.host, egressHostsOpening(host)),
            eq(egressBundleEntries.port, port),
            placedFor(agentId),
          ),
        )
        .limit(1);
      return found.length > 0;
    },

    async key({ workspaceId, agentId, connectionId, level }) {
      return readApiConnectionKey(
        db,
        deps.secretKey(),
        brandedWorkspaceIdSchema.parse(workspaceId),
        connectionId,
        level === "workspace"
          ? { kind: "workspace" }
          : { kind: "agent", agentId: brandedAgentIdSchema.parse(agentId) },
      );
    },

    async record(row) {
      const id = randomUUID();
      await db.insert(egressRequests).values({
        id,
        workspaceId: row.workspaceId,
        agentId: row.agentId,
        sessionId: row.sessionId,
        attemptId: row.attemptId,
        turnId: row.turnId,
        requesterKind: row.requesterKind,
        requesterId: row.requesterId,
        connectionId: row.connectionId,
        identity: row.identity,
        keySubject:
          row.key === null
            ? null
            : row.key.level === "workspace"
              ? "workspace"
              : `agent:${row.agentId.toLowerCase()}`,
        keyVersion: row.key?.version ?? null,
        method: row.method,
        host: row.host,
        port: row.port,
        ...pathKept(row.path),
      });
      return id;
    },
  };
}

/** How one recorded request ended, as the egress proxy told it. */
export type EgressRequestEnd = {
  id: string;
  /** Null when no answer head came through. */
  status: number | null;
  bytesSent: number;
  bytesReceived: number;
  endReason: "done" | "echo_cut" | "upstream_failed" | "client_closed";
  /** How long before this call the request ended. */
  ageMs: number;
};

/** Fills the rows' end columns; a row already filled keeps what it has. */
export async function endEgressRequests(
  db: Database,
  ends: readonly EgressRequestEnd[],
): Promise<void> {
  for (const { id, ageMs, ...end } of ends) {
    await db
      .update(egressRequests)
      .set({
        ...end,
        endedAt: sql`now() - make_interval(secs => ${ageMs / 1000})`,
      })
      .where(and(eq(egressRequests.id, id), isNull(egressRequests.endedAt)));
  }
}

/**
 * Which addresses Werft carries a credential of its own to, for one
 * workspace, and which of them are a model connection's and nothing else's.
 */
export type CredentialRoutes = Parameters<typeof gateOpens>[1];

export const NO_CREDENTIAL_ROUTES: CredentialRoutes = {
  routed: () => false,
  modelEndpoint: () => false,
};

type Place = {
  workspaceId: string;
  /** Null for the workspace's agents that have nothing of their own. */
  agentId: string | null;
  address: { host: string; port: number };
};

/** Stands for every agent that has no row and no connection of its own. */
const ANY_AGENT = "00000000-0000-0000-0000-000000000000";

/** Whether the egress proxy is told to open the address, as it would ask. */
const opened = (
  db: Database,
  routes: CredentialRoutes,
  { workspaceId, agentId, address }: Place,
  by: { apiConnections: boolean; publicWebRead: boolean; without?: string },
): Promise<boolean> =>
  gateOpens(db, routes, {
    workspaceId,
    sessionId: null,
    agentId: agentId ?? ANY_AGENT,
    host: address.host,
    port: address.port,
    ...by,
  });

/**
 * Whether Werft's own credentials take the address, so that no connection's
 * key goes there whatever is allowed. An Enterprise Server's API is such to
 * an agent with GitHub on; a model connection's endpoint is not, as an
 * allowed address of its own opens it.
 */
export async function neverAttached(
  db: Database,
  routes: CredentialRoutes,
  { agentId, address }: Place,
): Promise<boolean> {
  const { host, port } = address;
  if (routes.routed(host, port) && !routes.modelEndpoint(host, port)) {
    return true;
  }
  const github =
    agentId === null ? null : await agentGitHubApi(db, agentId, address);
  return github !== null && github.enterpriseRoot !== null;
}

/**
 * Whether a key registered for the address would have Werft's own credentials
 * in its way: on their routes, but for a model connection's endpoint that is
 * allowed already, and on a GitHub Enterprise Server's API.
 */
export async function takenByCredential(
  db: Database,
  routes: CredentialRoutes,
  of: Place,
): Promise<boolean> {
  const { host, port } = of.address;
  if (routes.routed(host, port)) {
    return !(await opened(db, routes, of, {
      apiConnections: false,
      publicWebRead: false,
    }));
  }
  const github = await githubApiAt(db, of.address);
  return github !== null && github.enterpriseRoot !== null;
}

/**
 * Whether the connection's key would be let out to the address for this
 * agent, by the reads the egress proxy's question makes: never without a key,
 * nor for public web read, nor where Werft's own credentials go. `without`
 * takes that other connection for deleted.
 */
export async function reaches(
  db: Database,
  routes: CredentialRoutes,
  of: Place & { agentId: string; without?: string },
  connectionId: string,
): Promise<boolean> {
  const fields = await agentApiConnectionFields(db, of);
  const field = fields.find(
    (one) =>
      one.connectionId === connectionId && apiConnectionHeaderOf(one) !== null,
  );
  return (
    field !== undefined &&
    !(await neverAttached(db, routes, of)) &&
    opened(db, routes, of, {
      apiConnections: field.opensAddress,
      publicWebRead: false,
    })
  );
}

/**
 * Whether the egress proxy lets the agent's requests to the address through
 * now, and would let none through once the connection is deleted.
 */
export async function closesWithout(
  db: Database,
  routes: CredentialRoutes,
  of: Place,
  connectionId: string,
): Promise<boolean> {
  const by = {
    apiConnections: true,
    publicWebRead: await publicWebReadFor(db, of),
  };
  return (
    (await opened(db, routes, of, by)) &&
    !(await opened(db, routes, of, { ...by, without: connectionId }))
  );
}

/**
 * The agents the address stays open to once the workspace's connection is
 * deleted, by what each has of its own: GitHub, public web read, an allowed
 * address or another connection; null when that is every agent there is.
 */
export async function staysOpenTo(
  db: Database,
  routes: CredentialRoutes,
  { workspaceId, address }: Omit<Place, "agentId">,
  connectionId: string,
): Promise<{ agent_id: string; name: string }[] | null> {
  const github = await githubApiAt(db, address);
  const hasItsOwn = or(
    github === null ? undefined : eq(agents.githubEnabled, true),
    eq(agents.publicWebRead, true),
    exists(
      db
        .select({ one: sql`1` })
        .from(apiConnections)
        .innerJoin(
          apiConnectionHosts,
          eq(apiConnectionHosts.connectionId, apiConnections.id),
        )
        .where(
          and(
            eq(apiConnections.agentId, agents.id),
            eq(apiConnectionHosts.host, address.host),
            eq(apiConnectionHosts.port, address.port),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(egressBundlePlaces)
        .innerJoin(
          egressBundleEntries,
          eq(egressBundleEntries.bundleId, egressBundlePlaces.bundleId),
        )
        .where(
          and(
            eq(egressBundlePlaces.agentId, agents.id),
            eq(egressBundleEntries.kind, "allow"),
            inArray(egressBundleEntries.host, egressHostsOpening(address.host)),
            eq(egressBundleEntries.port, address.port),
          ),
        ),
    ),
  );
  const found = await db
    .select({
      agent_id: agents.id,
      name: agents.name,
      publicWebRead: agents.publicWebRead,
      hasItsOwn: sql<boolean>`${hasItsOwn}`,
    })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        isNull(agents.deletedAt),
        ne(agents.status, "archived"),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
  const kept = [];
  for (const { publicWebRead, hasItsOwn, ...agent } of found) {
    const open =
      hasItsOwn &&
      (await opened(
        db,
        routes,
        { workspaceId, agentId: agent.agent_id, address },
        { apiConnections: true, publicWebRead, without: connectionId },
      ));
    if (open) kept.push(agent);
  }
  return kept.length > 0 && kept.length === found.length ? null : kept;
}
