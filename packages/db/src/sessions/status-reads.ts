import { agentErrorIdOf } from "@werft-ai/contracts/agent-error";
import {
  approverRule,
  type StatusAddress,
  type StatusApproval,
  type StatusSession,
  UNREACHED_CODES,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { turnPlacesWithoutChannels } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  egressBundleEntries,
  egressBundlePlaces,
  egressDenials,
  pendingRequests,
  sessions,
  toldErrors,
  turns,
} from "../schema.ts";
import { addressRequestsIn } from "./address-requests.ts";
import { onTurnOfOutsidersKey } from "./attempt-requesters.ts";
import { placedFor } from "./egress-bundle-match.ts";
import { sourceKept } from "./pending-requests.ts";
import { answerable, takesAnswers } from "./pending-status.ts";

// What a session's agent reads of the session's own standing.

/** As many of a kind as one answer is made from. */
const LATEST = 20;

async function toldWhere(db: Database, sessionId: string, which?: SQL) {
  const rows = await db
    .select()
    .from(toldErrors)
    .where(and(eq(toldErrors.sessionId, sessionId), which))
    .orderBy(desc(toldErrors.at))
    .limit(LATEST);
  return rows.map(({ id, error, names, at }) => ({
    error: { ...error, id: error.id ?? agentErrorIdOf(id) },
    names,
    at,
  }));
}

/**
 * The newest first. An address not reached is read apart from the rest, so
 * many of one leave none of the other out.
 */
async function toldLately(db: Database, sessionId: string) {
  const unreached = inArray(sql`${toldErrors.error} ->> 'code'`, [
    ...UNREACHED_CODES,
  ]);
  const read = await Promise.all([
    toldWhere(db, sessionId, not(unreached)),
    toldWhere(db, sessionId, unreached),
  ]);
  return read.flat().sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** The one of them the agent was given this `id` of. */
async function toldById(db: Database, sessionId: string, id: string) {
  const [found] = await toldWhere(
    db,
    sessionId,
    or(
      sql`${toldErrors.error} ->> 'id' = ${id}`,
      sql`replace(${toldErrors.id}::text, '-', '') LIKE ${`${id.slice(2)}%`}`,
    ),
  );
  return found ?? null;
}

/** The port each host was last refused at in the session. */
async function deniedPorts(
  db: Database,
  sessionId: string,
  hosts: readonly string[],
): Promise<Map<string, number>> {
  if (hosts.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([egressDenials.host], {
      host: egressDenials.host,
      port: egressDenials.port,
    })
    .from(egressDenials)
    .where(
      and(
        eq(egressDenials.sessionId, sessionId),
        inArray(egressDenials.host, [...hosts]),
      ),
    )
    .orderBy(egressDenials.host, desc(egressDenials.createdAt));
  return new Map(rows.map(({ host, port }) => [host, port]));
}

/** What a request asks, in the agent's own words where it is a question. */
function whatOf(payload: unknown): string {
  const { tool, questions } = (payload ?? {}) as {
    tool?: unknown;
    questions?: { question?: unknown }[];
  };
  const asked = questions?.[0]?.question;
  return String(tool ?? asked ?? "a request");
}

/**
 * The requests of the session a person can answer now, the oldest first: those
 * the people's own list has, and none of a turn whose message was deleted.
 */
export async function openApprovals(
  db: Database,
  sources: Parameters<typeof sourceKept>[0],
  sessionId: string,
): Promise<StatusApproval[]> {
  const rows = await db
    .select({
      turnRowId: pendingRequests.turnId,
      kind: pendingRequests.kind,
      payload: pendingRequests.payload,
      since: pendingRequests.createdAt,
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        answerable(DB_NOW),
        takesAnswers(),
        sourceKept(sources),
      ),
    )
    .orderBy(asc(pendingRequests.createdAt), asc(pendingRequests.requestId));
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.map(({ turnRowId }) => turnRowId))];
  const places = new Map(
    (
      await turnPlacesWithoutChannels(
        db,
        (id) => sql`${id} IN (${sql.join(ids, sql`, `)})`,
      )
    ).map((at) => [at.turnRowId, approverRule(at.place)]),
  );
  return rows.map(({ turnRowId, kind, payload, since }) => {
    const rule = places.get(turnRowId);
    return {
      what: whatOf(payload),
      kind: kind === "question" ? "question" : "permission",
      since,
      who: [
        ...(rule?.requester ? (["requester"] as const) : []),
        // The agent's people, whom its words name with the workspace's owners.
        ...(rule?.agent !== undefined ? (["agent_team"] as const) : []),
      ],
    };
  });
}

async function standingNow(
  db: Database,
  sessionId: string,
): Promise<StatusSession | null> {
  const [row] = await db
    .select({
      status: sessions.status,
      admission: sessions.admissionState,
      pauseReason: sessions.pauseReason,
      startedAt: sessions.createdAt,
      lastTurnAt: sessions.lastTurnAt,
      updatedAt: sessions.updatedAt,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (row === undefined) return null;
  const { lastTurnAt, updatedAt, ...standing } = row;
  return { ...standing, lastActiveAt: lastTurnAt ?? updatedAt };
}

const placedAddresses = (
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
): Promise<StatusAddress[]> =>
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
      and(eq(egressBundleEntries.workspaceId, workspaceId), placedFor(agentId)),
    )
    .orderBy(egressBundleEntries.host, egressBundleEntries.port);

export const sessionStatusReads = (
  db: Database,
  sources: Parameters<typeof sourceKept>[0],
) => ({
  /** The latest things stopped in the session, the newest first. */
  told: (sessionId: string) => toldLately(db, sessionId),
  toldById: (sessionId: string, id: string) => toldById(db, sessionId, id),
  deniedPorts: (sessionId: string, hosts: readonly string[]) =>
    deniedPorts(db, sessionId, hosts),
  addressRequests: (
    sessionId: string,
    agent: { workspaceId: string; agentId: string },
  ) => addressRequestsIn(db, sessionId, agent),
  openApprovals: (sessionId: string) => openApprovals(db, sources, sessionId),
  standing: (sessionId: string) => standingNow(db, sessionId),
  outsidersKey: (agent: { workspaceId: string }, sessionId: string) =>
    onTurnOfOutsidersKey(db, agent, sessionId),
  /** Every address placed for the agent, or for its whole workspace. */
  addresses: (agent: { workspaceId: string; agentId: string }) =>
    placedAddresses(db, agent),
});
