import { randomUUID } from "node:crypto";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  type EgressAccessRoute,
} from "@werft-ai/contracts";
import { type AnyColumn, and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  egressAccesses,
  egressAccessReporters,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { storedEgressHost } from "./egress-denials.ts";

export type EgressAccessAddress = {
  route: EgressAccessRoute;
  /** The repository's catalog id or the registry's name; null for forward. */
  routeRef: string | null;
  host: string;
  port: number;
  network: "public" | "private";
  /** The wildcard row's host that opened a forward address; none else. */
  allowedBy?: string;
};

/** What one row is of: a turn's route and address. */
const TURN_ADDRESS = [
  egressAccesses.attemptId,
  egressAccesses.turnId,
  egressAccesses.route,
  egressAccesses.routeRef,
  egressAccesses.host,
  egressAccesses.port,
];

/** The turn the attempt has open now, the one the forward mark picks. */
const openTurnOf = (attemptId: AnyColumn | SQL, sessionId: AnyColumn | SQL) =>
  sql<number | null>`(SELECT t.id FROM ${turns} t
    WHERE t.session_id = ${sessionId} AND t.attempt_id = ${attemptId}
      AND t.status IN (${sqlLiterals(OPEN_TURN_STATUSES)})
    ORDER BY t.sequence DESC LIMIT 1)`.mapWith(Number);

/**
 * The first row of what the attempt's open turn (none outside one) reached
 * by this route and address, written before the way out opens. A row there
 * already is answered from the one read, so every connection or request may
 * ask; one public web read opened is written again once something wider
 * opens the address. Anything that fails throws: the caller opens nothing
 * then.
 */
export async function recordEgressAccess(
  db: Database,
  input: EgressAccessAddress & { attemptId: string },
): Promise<{ turnId: number | null; recorded: boolean }> {
  const stored = storedEgressHost(input.host);
  const turnId = openTurnOf(attempts.id, attempts.sessionId);
  const readsWeb = input.allowedBy === ALLOWED_BY_PUBLIC_WEB_READ;
  const [found] = await db
    .select({
      sessionId: attempts.sessionId,
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      turnId,
      present: sql<boolean>`EXISTS (SELECT 1 FROM ${egressAccesses} e
        WHERE e.attempt_id = ${attempts.id}
          AND e.turn_id IS NOT DISTINCT FROM ${turnId}
          AND e.route = ${input.route}
          AND e.route_ref IS NOT DISTINCT FROM ${input.routeRef}::text
          AND e.host = ${stored.host} AND e.port = ${input.port}
          AND (${readsWeb}::boolean
            OR e.allowed_by IS DISTINCT FROM ${ALLOWED_BY_PUBLIC_WEB_READ}))`,
    })
    .from(attempts)
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(eq(attempts.id, input.attemptId))
    .limit(1);
  if (!found) throw new Error(`no attempt ${input.attemptId}`);
  if (found.present) return { turnId: found.turnId, recorded: false };
  const inserted = await db
    .insert(egressAccesses)
    .values({
      id: randomUUID(),
      workspaceId: found.workspaceId,
      agentId: found.agentId,
      // Held before the row's foreign keys hold the attempt: a lease's end
      // takes the session first too, and the other order deadlocks with it.
      sessionId: sql`(SELECT s.id FROM ${sessions} s
        WHERE s.id = ${found.sessionId}::uuid FOR KEY SHARE)`,
      attemptId: input.attemptId,
      turnId: found.turnId,
      route: input.route,
      routeRef: input.routeRef,
      host: stored.host,
      hostTruncated: stored.truncated,
      port: input.port,
      network: input.network,
      allowedBy: input.allowedBy ?? null,
    })
    .onConflictDoUpdate({
      target: TURN_ADDRESS,
      set: { allowedBy: sql`excluded.allowed_by` },
      setWhere: sql`${egressAccesses.allowedBy} = ${ALLOWED_BY_PUBLIC_WEB_READ}
        AND excluded.allowed_by IS DISTINCT FROM ${ALLOWED_BY_PUBLIC_WEB_READ}`,
    })
    .returning({ id: egressAccesses.id });
  return { turnId: found.turnId, recorded: inserted.length > 0 };
}

/**
 * Whether public web read, which lets no writing method out, opened every
 * allowed address the turn reached. False when nothing says what opened one:
 * each allow is recorded before it goes out.
 */
export async function onlyReadTheWeb(
  db: Database,
  turn: { sessionId: string; id: number },
): Promise<boolean> {
  const [row] = await db
    .select({
      only: sql<
        boolean | null
      >`bool_and(${egressAccesses.allowedBy} IS NOT DISTINCT FROM ${ALLOWED_BY_PUBLIC_WEB_READ})`,
    })
    .from(egressAccesses)
    .where(
      and(
        eq(egressAccesses.sessionId, turn.sessionId),
        eq(egressAccesses.turnId, turn.id),
        eq(egressAccesses.route, "forward"),
      ),
    );
  return row?.only === true;
}

/** One route and address the proxy counted for a token since its last batch. */
export type EgressAccessTally = EgressAccessAddress & {
  /** sha256 of the token the proxy read off the request. */
  tokenHash: Uint8Array;
  connections: number;
  bytesSent: number;
  bytesReceived: number;
};

export type EgressAccessBatch = {
  /** The proxy process that sent it. */
  instanceId: string;
  /** Rises by one each batch the process sends; a resend keeps its number. */
  sequence: number;
  tallies: readonly EgressAccessTally[];
};

export type EgressAccessBatchOutcome =
  | { outcome: "added"; rows: number; skipped: number }
  /** A batch numbered no higher than the last one added for the process. */
  | { outcome: "already_added" };

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/**
 * Adds a batch of the proxy's counts to the rows of the turn each token's
 * attempt has open now (none once it ended), making a row a first write never
 * made (an address a redirect led to). The batch is added once: its number is
 * taken in the same transaction. A token found nowhere, or a repository tally
 * with no catalog id even from its session, is skipped; the rest are added.
 * A revoked token still names its attempt: the last counts come after it.
 */
export function addEgressAccessBatch(
  db: Database,
  batch: EgressAccessBatch,
): Promise<EgressAccessBatchOutcome> {
  return db.transaction(async (tx) => {
    const taken = await tx
      .insert(egressAccessReporters)
      .values({ instanceId: batch.instanceId, lastSequence: batch.sequence })
      .onConflictDoUpdate({
        target: egressAccessReporters.instanceId,
        set: {
          lastSequence: sql`excluded.last_sequence`,
          reportedAt: DB_NOW,
        },
        setWhere: sql`${egressAccessReporters.lastSequence} < excluded.last_sequence`,
      })
      .returning({ instanceId: egressAccessReporters.instanceId });
    if (taken.length === 0) return { outcome: "already_added" };
    if (batch.tallies.length === 0) {
      return { outcome: "added", rows: 0, skipped: 0 };
    }
    const tokens = await tx
      .select({
        tokenHash: workerCredentials.tokenHash,
        attemptId: attempts.id,
        sessionId: attempts.sessionId,
        workspaceId: sessions.workspaceId,
        agentId: agentIdOfRelease(sessions.agentReleaseId),
        repositoryId: sessions.repositoryId,
        turnId: openTurnOf(attempts.id, attempts.sessionId),
      })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
      .where(
        inArray(
          workerCredentials.tokenHash,
          batch.tallies.map((tally) => tally.tokenHash),
        ),
      )
      // As in recordEgressAccess, and in the order an emergency stop takes
      // several sessions.
      .orderBy(sessions.id)
      .for("key share", { of: sessions });
    const byHash = new Map(
      tokens.map((token) => [hex(token.tokenHash), token]),
    );
    // One value per row: an insert may not touch the same row twice.
    const rows = new Map<
      string,
      Omit<typeof egressAccesses.$inferInsert, "allowedBy"> & { allowedBy: SQL }
    >();
    let skipped = 0;
    for (const tally of batch.tallies) {
      const token = byHash.get(hex(tally.tokenHash));
      const routeRef =
        tally.route === "repository"
          ? (tally.routeRef ?? token?.repositoryId ?? null)
          : tally.routeRef;
      if (!token || (tally.route === "forward") !== (routeRef === null)) {
        skipped += 1;
        continue;
      }
      const stored = storedEgressHost(tally.host);
      const key = JSON.stringify([
        token.attemptId,
        token.turnId,
        tally.route,
        routeRef,
        stored.host,
        tally.port,
      ]);
      const row = rows.get(key);
      if (row) {
        row.connections = (row.connections ?? 0) + tally.connections;
        row.bytesSent = (row.bytesSent ?? 0) + tally.bytesSent;
        row.bytesReceived = (row.bytesReceived ?? 0) + tally.bytesReceived;
        continue;
      }
      rows.set(key, {
        id: randomUUID(),
        workspaceId: token.workspaceId,
        agentId: token.agentId,
        sessionId: token.sessionId,
        attemptId: token.attemptId,
        turnId: token.turnId,
        route: tally.route,
        routeRef,
        host: stored.host,
        hostTruncated: stored.truncated,
        port: tally.port,
        network: tally.network,
        // The turn that opened it may have ended before its last bytes came.
        allowedBy: sql`(SELECT e.allowed_by FROM ${egressAccesses} e
          WHERE e.attempt_id = ${token.attemptId} AND e.route = ${tally.route}
            AND e.host = ${stored.host} AND e.port = ${tally.port}
          ORDER BY e.last_at DESC LIMIT 1)`,
        connections: tally.connections,
        bytesSent: tally.bytesSent,
        bytesReceived: tally.bytesReceived,
      });
    }
    if (rows.size > 0) {
      await tx
        .insert(egressAccesses)
        // In one order whatever the batch's: two proxies adding to the same
        // rows then wait for each other instead of deadlocking.
        .values(
          [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row),
        )
        .onConflictDoUpdate({
          target: TURN_ADDRESS,
          set: {
            connections: sql`${egressAccesses.connections} + excluded.connections`,
            bytesSent: sql`${egressAccesses.bytesSent} + excluded.bytes_sent`,
            bytesReceived: sql`${egressAccesses.bytesReceived} + excluded.bytes_received`,
            lastAt: DB_NOW,
          },
        });
    }
    return { outcome: "added", rows: rows.size, skipped };
  });
}
