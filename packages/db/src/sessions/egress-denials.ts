import { randomUUID } from "node:crypto";
import type { EgressDenialReadStore } from "@werft-ai/platform";
import { and, asc, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pastAuditRetention } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import {
  attempts,
  egressDenials,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { attemptHoldsConditions } from "./fence.ts";

/**
 * The most refusals one attempt records. The token rides in the engine's
 * environment, where its tools can read it, so a tool that loops over hosts
 * stops adding rows here rather than filling the table.
 */
export const EGRESS_DENIALS_PER_ATTEMPT = 50;

export type EgressDenialReport = {
  /** sha256 of the `egress_report` token the proxy read off the request. */
  tokenHash: Uint8Array;
  host: string;
  port: number;
};

export type EgressDenialOutcome =
  | { outcome: "recorded"; sessionId: string; turnId: number | null }
  | { outcome: "duplicate" }
  | { outcome: "over_limit" }
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "invalid_token" }
  /** The attempt ended, lost its lease, or no longer owns its session. */
  | { outcome: "stale" };

/**
 * Records one refusal the forward proxy reported, against the turn the
 * attempt is running now. The session and attempt rows are locked in the
 * order every gateway path takes them (lease-reconcile.ts), and everything is
 * judged again after the locks: a release, a revocation or a claim replay
 * that committed while this waited is seen. The attempt lock also orders
 * reports of one attempt, so the count and the insert see each other.
 */
export function recordEgressDenial(
  db: Database,
  report: EgressDenialReport,
): Promise<EgressDenialOutcome> {
  return db.transaction(async (tx) => {
    // A report waits on the rows a heartbeat or a release holds; it is not
    // worth a proxy's slot for longer than one heartbeat waits.
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    const byToken = and(
      eq(workerCredentials.tokenHash, report.tokenHash),
      eq(workerCredentials.purpose, "egress_report"),
    );
    const [token] = await tx
      .select({
        attemptId: workerCredentials.attemptId,
        sessionId: attempts.sessionId,
      })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .where(and(byToken, isNull(workerCredentials.revokedAt)))
      .limit(1);
    if (!token) return { outcome: "invalid_token" };
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, token.sessionId))
      .for("update");
    await tx
      .select({ id: attempts.id })
      .from(attempts)
      .where(eq(attempts.id, token.attemptId))
      .for("update");
    // One statement after the locks, so its clock is read after any wait.
    const [judged] = await tx
      .select({
        live: sql<boolean>`${isNull(workerCredentials.revokedAt)} AND ${gt(workerCredentials.expiresAt, DB_NOW)}`,
        owns: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))}`,
      })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
      .where(byToken)
      .limit(1);
    if (!judged?.live) return { outcome: "invalid_token" };
    if (!judged.owns) return { outcome: "stale" };
    const [turn] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, token.sessionId),
          eq(turns.attemptId, token.attemptId),
          eq(turns.status, "running"),
        ),
      )
      .orderBy(desc(turns.id))
      .limit(1);
    const turnId = turn?.id ?? null;
    const [held] = await tx
      .select({ n: count() })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, token.attemptId));
    if ((held?.n ?? 0) >= EGRESS_DENIALS_PER_ATTEMPT) {
      return { outcome: "over_limit" };
    }
    const inserted = await tx
      .insert(egressDenials)
      .values({
        id: randomUUID(),
        sessionId: token.sessionId,
        attemptId: token.attemptId,
        turnId,
        host: report.host,
        port: report.port,
      })
      .onConflictDoNothing()
      .returning({ id: egressDenials.id });
    return inserted.length === 0
      ? { outcome: "duplicate" }
      : { outcome: "recorded", sessionId: token.sessionId, turnId };
  });
}

/**
 * Refusals past their workspace's audit retention, by the rule the tool call
 * audits follow (expireByAuditRetention): a refusal is a record of what the
 * session tried, kept as long as the record of what it was allowed to do.
 * Unlike those tables the apps' role may delete these rows itself, so no
 * migration function stands in between.
 */
export async function expireEgressDenials(
  db: Database,
  input: { limit: number; dryRun: boolean },
): Promise<number> {
  const expired = sql`
    SELECT d.id FROM ${egressDenials} d
    JOIN ${sessions} s ON s.id = d.session_id
    WHERE ${pastAuditRetention(sql`d.created_at`, sql`s.workspace_id`)}
    ORDER BY d.created_at
    LIMIT ${input.limit}`;
  const result = await db.execute<{ id: string }>(
    input.dryRun
      ? expired
      : sql`DELETE FROM ${egressDenials} WHERE id IN (${expired} FOR UPDATE OF d SKIP LOCKED) RETURNING id`,
  );
  return rowsOf<{ id: string }>(result).length;
}

export function createPostgresEgressDenialRead(
  db: Database,
): EgressDenialReadStore {
  return {
    async sessionAgent(sessionId) {
      const [row] = await db
        .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);
      return row?.agentId ?? null;
    },

    async listOfSession({ sessionId, cursor: after, limit }) {
      const cursor = after ? decodeCreatedAtCursor(after) : null;
      const rows = await db
        .select({
          id: egressDenials.id,
          sequence: turns.sequence,
          host: egressDenials.host,
          port: egressDenials.port,
          createdAt: egressDenials.createdAt,
          cursorAt: sql<string>`${egressDenials.createdAt}::text`,
        })
        .from(egressDenials)
        .leftJoin(turns, eq(turns.id, egressDenials.turnId))
        .where(
          and(
            eq(egressDenials.sessionId, sessionId),
            cursor
              ? sql`(${egressDenials.createdAt}, ${egressDenials.id}) > (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(egressDenials.createdAt), asc(egressDenials.id))
        .limit(limit + 1)
        .catch(rethrowCursorCastError);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          turn_id: row.sequence === null ? null : String(row.sequence),
          host: row.host,
          port: row.port,
          created_at: row.createdAt.toISOString(),
        })),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedAtCursor({ created_at: last.cursorAt, id: last.id })
            : null,
      };
    },
  };
}

// Read by tests only.
export const egressDenialsOf = (db: Database, attemptId: string) =>
  db
    .select({
      turnId: egressDenials.turnId,
      host: egressDenials.host,
      port: egressDenials.port,
    })
    .from(egressDenials)
    .where(eq(egressDenials.attemptId, attemptId))
    .orderBy(sql`${egressDenials.createdAt}`);
