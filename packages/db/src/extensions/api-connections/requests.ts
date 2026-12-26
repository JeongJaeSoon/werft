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
import { ENTRY_METHODS, egressHostsOpening } from "@werft-ai/system";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  attemptReadsOnly,
  githubApiAt,
  githubApis,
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
  workspaces,
} from "../../schema.ts";
import {
  attemptRequestersOf,
  createPostgresEgressForwardRead,
  gateOpens,
  placedFor,
  type SessionPlaceParticipation,
} from "../../sessions/index.ts";
import {
  agentApiConnectionFields,
  agentApiConnectionFieldsOfEach,
  type FieldQuestion,
} from "./agent-fields.ts";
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

/**
 * Which addresses Werft carries a credential of its own to, for one
 * workspace, and which of them are a model connection's and nothing else's.
 */
export type CredentialRoutes = Parameters<typeof gateOpens>[1];

export const NO_CREDENTIAL_ROUTES: CredentialRoutes = {
  routed: () => false,
  modelEndpoint: () => false,
};

type Address = { host: string; port: number };
type Place = {
  /** Null for the workspace's agents that have nothing of their own. */
  agentId: string | null;
  address: Address;
};
type NamedAgent = { agent_id: string; name: string };
/** The path patterns a method's requests are held to; one of none is every path. */
type Carried = Map<string, (readonly string[])[]>;

/** Stands for every agent that has no row and no connection of its own. */
const ANY_AGENT = "00000000-0000-0000-0000-000000000000";

/**
 * What the egress proxy would be told of these addresses, by the rules its own
 * question is judged by. However many addresses, connections and agents there
 * are, it reads the database a fixed number of times: the settings once, and
 * the connections' fields once for all that is asked at the same time.
 */
export async function judgeAddresses(
  db: Database,
  routes: CredentialRoutes,
  {
    workspaceId,
    agentId = null,
    addresses,
  }: {
    workspaceId: string;
    /** The one agent that is asked about; every agent when left out. */
    agentId?: string | null;
    addresses: readonly Address[];
  },
) {
  const apiAt = await githubApis(db);
  const notArchived = ne(agents.status, "archived");
  const [workspace] = await db
    .select({
      publicWebRead: sql<boolean>`${workspaces.settings} -> 'public_web_read' = 'true'::jsonb`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const everyone = await db
    .select({
      id: agents.id,
      name: agents.name,
      publicWebRead: agents.publicWebRead,
      // An archived one starts no session, but its own list is still read.
      githubEnabled: sql<boolean>`${agents.githubEnabled} AND ${notArchived}`,
    })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        isNull(agents.deletedAt),
        agentId === null ? notArchived : eq(agents.id, agentId),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
  const hosts = [...new Set(addresses.map(({ host }) => host))];
  const rows = await db
    .select({
      id: egressBundleEntries.id,
      host: egressBundleEntries.host,
      port: egressBundleEntries.port,
      kind: egressBundleEntries.kind,
      methods: egressBundleEntries.methods,
      pathPatterns: egressBundleEntries.pathPatterns,
      network: egressBundleEntries.network,
      agentId: egressBundlePlaces.agentId,
    })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(
      and(
        eq(egressBundleEntries.workspaceId, workspaceId),
        inArray(egressBundleEntries.host, [
          ...new Set(hosts.flatMap(egressHostsOpening)),
        ]),
      ),
    )
    .orderBy(egressBundleEntries.id);
  const own = await db
    .select({
      agentId: apiConnections.agentId,
      host: apiConnectionHosts.host,
      port: apiConnectionHosts.port,
    })
    .from(apiConnections)
    .innerJoin(
      apiConnectionHosts,
      eq(apiConnectionHosts.connectionId, apiConnections.id),
    )
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        isNotNull(apiConnections.agentId),
        inArray(apiConnectionHosts.host, hosts),
      ),
    );

  const agentsById = new Map(everyone.map((agent) => [agent.id, agent]));
  const rowsAt = new Map<string, typeof rows>();
  for (const row of rows) {
    const at = `${row.host} ${row.port}`;
    rowsAt.set(at, [...(rowsAt.get(at) ?? []), row]);
  }
  const ownAt = new Set(
    own.map(({ agentId, host, port }) => `${agentId} ${host} ${port}`),
  );
  const named = ({ id, name }: (typeof everyone)[number]): NamedAgent => ({
    agent_id: id,
    name,
  });

  const entriesFor = ({ agentId, address: { host, port } }: Place) => {
    // The exact host's entries come first, a wildcard's after them.
    const placed = egressHostsOpening(host).flatMap(
      (opening) => rowsAt.get(`${opening} ${port}`) ?? [],
    );
    return [
      ...placed.filter(
        (row) => row.agentId !== null && row.agentId === agentId,
      ),
      ...placed.filter((row) => row.agentId === null),
    ];
  };

  const githubOf = ({ agentId, address }: Place) =>
    agentId !== null && agentsById.get(agentId)?.githubEnabled
      ? apiAt(address)
      : null;

  const fieldsAt = askedTogether((questions: FieldQuestion[]) =>
    agentApiConnectionFieldsOfEach(db, workspaceId, questions),
  );

  /** Null for the fields leaves out connections altogether, GitHub's too. */
  const opensWith = (
    place: Place,
    fields: Parameters<typeof gateOpens>[0]["fields"] | null,
    publicWebRead: boolean,
  ): boolean =>
    gateOpens(
      {
        entries: entriesFor(place),
        github: fields === null ? null : githubOf(place),
        fields: fields ?? [],
      },
      routes,
      { workspaceId, publicWebRead, ...place.address },
    );

  /** Whether the egress proxy is told to open the address, as it would ask. */
  async function opened(
    place: Place,
    publicWebRead: boolean,
    without?: string,
  ): Promise<boolean> {
    // A key opens an address and never shuts one, so one open by itself
    // needs no question about keys.
    if (opensWith(place, [], publicWebRead)) return true;
    const fields = await fieldsAt({
      agentId: place.agentId ?? ANY_AGENT,
      address: place.address,
      without,
    });
    return opensWith(place, fields, publicWebRead);
  }

  /**
   * Whether Werft's own credentials take the address, so that no connection's
   * key goes there whatever is allowed. An Enterprise Server's API is such to
   * an agent with GitHub on; a model connection's endpoint is not, as an
   * allowed address of its own opens it.
   */
  function neverAttached(place: Place): boolean {
    const { host, port } = place.address;
    return (
      (routes.routed(host, port) && !routes.modelEndpoint(host, port)) ||
      githubOf(place)?.enterpriseRoot != null
    );
  }

  return {
    /** Whether an allowed address opens it, whatever else would. */
    allowed: (place: Place) => opensWith(place, null, false),

    neverAttached,

    /**
     * The agents a workspace connection's key is never attached for at the
     * address; "all" when it is attached for none.
     */
    neverAttachedFor(address: Address): NamedAgent[] | "all" {
      if (neverAttached({ agentId: null, address })) return "all";
      const never = everyone.filter(({ id }) =>
        neverAttached({ agentId: id, address }),
      );
      return never.length > 0 && never.length === everyone.length
        ? "all"
        : never.map(named);
    },

    /**
     * The requests that would take the connection's key out to the address for
     * this agent, as `createApiConnectionRequestService` judges each: those
     * the key is to go with that the connection, one it replaces or an allowed
     * address opens. None without a key, nor for public web read, nor where
     * Werft's own credentials go. `without` takes that other connection for
     * deleted.
     */
    async carries(
      place: Place & { agentId: string },
      connectionId: string,
      without?: string,
    ): Promise<Carried> {
      const carried: Carried = new Map();
      if (neverAttached(place)) return carried;
      const fields = await fieldsAt({ ...place, without });
      const field = fields.find(
        (one) =>
          one.connectionId === connectionId &&
          apiConnectionHeaderOf(one) !== null,
      );
      if (field === undefined) return carried;
      const { host, port } = place.address;
      const openers = [
        ...(field.opensAddress && opensWith(place, fields, false)
          ? field.openedBy.length > 0
            ? field.openedBy
            : [field]
          : []),
        ...(opensWith(place, null, false)
          ? entriesFor(place).filter(
              // A model's endpoint is held to the entries that name it.
              (entry) =>
                entry.kind === "allow" &&
                (entry.host === host || !routes.routed(host, port)),
            )
          : []),
      ];
      const own = field.followsAllowed
        ? { methods: null, pathPatterns: [] }
        : field;
      for (const method of ENTRY_METHODS) {
        const takes = ({ methods }: { methods: readonly string[] | null }) =>
          methods === null || methods.includes(method);
        const opened = openers.filter(takes);
        if (!takes(own) || opened.length === 0) continue;
        carried.set(
          method,
          opened.map(({ pathPatterns }) =>
            pathPatterns.length === 0 ? own.pathPatterns : pathPatterns,
          ),
        );
      }
      return carried;
    },

    /**
     * Whether the egress proxy lets the agent's requests to the address
     * through now, and would let none through once the connection is deleted.
     */
    async closesWithout(place: Place, connectionId: string): Promise<boolean> {
      const publicWebRead =
        workspace?.publicWebRead === true ||
        (place.agentId !== null &&
          agentsById.get(place.agentId)?.publicWebRead === true);
      const [now, after] = await Promise.all([
        opened(place, publicWebRead),
        opened(place, publicWebRead, connectionId),
      ]);
      return now && !after;
    },

    /**
     * The agents the address stays open to once the workspace's connection is
     * deleted, by what each has of its own: GitHub, public web read, an
     * allowed address or another connection; "all" when that is every agent
     * there is.
     */
    async staysOpenTo(
      address: Address,
      connectionId: string,
    ): Promise<NamedAgent[] | "all"> {
      const { host, port } = address;
      const open = await Promise.all(
        everyone.map(async (agent) => {
          const place = { agentId: agent.id, address };
          const hasItsOwn =
            githubOf(place) !== null ||
            agent.publicWebRead ||
            ownAt.has(`${agent.id} ${host} ${port}`) ||
            entriesFor(place).some(
              (entry) => entry.agentId !== null && entry.kind === "allow",
            );
          return hasItsOwn && opened(place, agent.publicWebRead, connectionId);
        }),
      );
      const kept = everyone.filter((_, at) => open[at]);
      return kept.length > 0 && kept.length === everyone.length
        ? "all"
        : kept.map(named);
    },
  };
}

/** Whether requests of `now` are not among those of `after`. */
export function losesRequests(now: Carried, after: Carried): boolean {
  return [...now].some(([method, paths]) => {
    const left = after.get(method) ?? [];
    return paths.some(
      (patterns) =>
        !left.some(
          (kept) =>
            kept.length === 0 ||
            (patterns.length > 0 &&
              patterns.every((pattern) => kept.includes(pattern))),
        ),
    );
  });
}

/**
 * Answers each question with its place in one `answer` of all that were asked
 * before the event loop came round.
 */
function askedTogether<Question, Answer>(
  answer: (questions: Question[]) => Promise<Answer[]>,
): (question: Question) => Promise<Answer> {
  let waiting: { questions: Question[]; answers: Promise<Answer[]> } | null =
    null;
  return async (question) => {
    if (waiting === null) {
      const questions: Question[] = [];
      const answers = new Promise<void>((resolve) => {
        setImmediate(resolve);
      }).then(() => {
        waiting = null;
        return answer(questions);
      });
      waiting = { questions, answers };
    }
    const at = waiting.questions.push(question) - 1;
    return (await waiting.answers)[at] as Answer;
  };
}

/**
 * Whether a key registered for the address would have Werft's own credentials
 * in its way: on their routes, but for a model connection's endpoint that is
 * allowed already, and on a GitHub Enterprise Server's API.
 */
export async function takenByCredential(
  db: Database,
  routes: CredentialRoutes,
  { workspaceId, agentId, address }: Place & { workspaceId: string },
): Promise<boolean> {
  if (routes.routed(address.host, address.port)) {
    // As the database spells it, for the rows it is looked up among.
    const whose = agentId?.toLowerCase() ?? null;
    const { allowed } = await judgeAddresses(db, routes, {
      workspaceId,
      agentId: whose,
      addresses: [address],
    });
    return !allowed({ agentId: whose, address });
  }
  const github = await githubApiAt(db, address);
  return github !== null && github.enterpriseRoot !== null;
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
