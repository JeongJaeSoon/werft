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
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { attemptReadsOnly } from "../../github/index.ts";
import type { Database } from "../../queries.ts";
import {
  egressBundleEntries,
  egressBundlePlaces,
  egressRequests,
  sessions,
  turns,
} from "../../schema.ts";
import {
  attemptRequestersOf,
  createPostgresEgressForwardRead,
  findForEntryRules,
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
      return (
        found.outcome === "listed" &&
        found.allowedBy !== ALLOWED_BY_PUBLIC_WEB_READ
      );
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
 * Whether the connection's key would be let out to the address for this
 * agent, by the reads the egress proxy's question makes: never without a key,
 * nor for public web read. `without` takes that other connection for deleted.
 */
export async function reaches(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    address: { host: string; port: number };
    without?: string;
  },
  connectionId: string,
): Promise<boolean> {
  const fields = await agentApiConnectionFields(db, of);
  const field = fields.find(
    (one) =>
      one.connectionId === connectionId && apiConnectionHeaderOf(one) !== null,
  );
  if (field === undefined) return false;
  const found = await findForEntryRules(db, {
    ...of,
    ...of.address,
    sessionId: null,
    apiConnections: field.opensAddress,
    publicWebRead: false,
  });
  return found.outcome === "listed";
}

/** Stands for every agent that has no row and no connection of its own. */
const ANY_AGENT = "00000000-0000-0000-0000-000000000000";

/**
 * Whether the egress proxy lets the agent's requests to the address through
 * now, and would let none through once the connection is deleted.
 */
export async function closesWithout(
  db: Database,
  of: {
    workspaceId: string;
    /** Null for the workspace's agents that have nothing of their own. */
    agentId: string | null;
    address: { host: string; port: number };
  },
  connectionId: string,
): Promise<boolean> {
  const publicWebRead = await publicWebReadFor(db, of);
  const open = async (without?: string) => {
    const found = await findForEntryRules(db, {
      ...of,
      ...of.address,
      agentId: of.agentId ?? ANY_AGENT,
      sessionId: null,
      apiConnections: true,
      publicWebRead,
      without,
    });
    return found.outcome === "listed";
  };
  return (await open()) && !(await open(connectionId));
}
