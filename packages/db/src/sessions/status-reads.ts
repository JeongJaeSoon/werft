import { agentErrorIdOf } from "@werft-ai/contracts/agent-error";
import {
  approverRule,
  type StatusApproval,
  type StatusSession,
} from "@werft-ai/platform";
import { and, asc, desc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { turnPlacesWithoutChannels } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  egressDenials,
  pendingRequests,
  sessions,
  toldErrors,
  turns,
} from "../schema.ts";
import { answerable } from "./pending-status.ts";

// What a session's agent reads of the session's own standing.

/** As many as one answer is made from. */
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

/** The latest things stopped in the session, the newest first. */
export const toldInSession = (db: Database, sessionId: string) =>
  toldWhere(db, sessionId);

/** The one of them the agent was given this `id` of. */
export async function toldById(db: Database, sessionId: string, id: string) {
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
export async function deniedPorts(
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

/** The requests of the session a person can answer now, the oldest first. */
export async function openApprovals(
  db: Database,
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
    .where(and(eq(pendingRequests.sessionId, sessionId), answerable(DB_NOW)))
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
        // The agent's admins, whom its words name with the workspace's.
        ...(rule?.agentAdmins ? (["agent_admin"] as const) : []),
        ...(rule?.managers && !rule.agentAdmins
          ? (["workspace_admin"] as const)
          : []),
      ],
    };
  });
}

export async function sessionStandingNow(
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
