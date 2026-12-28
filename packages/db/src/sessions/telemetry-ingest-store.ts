import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  conversationCalls,
  modelCalls,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { attemptHolds } from "./fence.ts";

const ENDED = new Set(ENDED_ATTEMPT_STATES);

export interface TelemetryAttemptRecord {
  sessionId: string;
  attemptId: string;
  executionId: string;
  executionGeneration: number;
  workspaceId: string | null;
  agentId: string | null;
  /** True while the credential is live and the attempt still holds the session's fence. */
  held: boolean;
  /** How long ago the attempt stopped holding it, by the database clock; 0 while held. */
  lostForMs: number;
}

/**
 * Read-only lookups behind the telemetry ingest listener. A lost attempt's
 * credential is still resolved here so the listener can apply its grace; the
 * listener, not this store, decides how long that lasts.
 */
export function createPostgresTelemetryIngestStore(db: Database) {
  return {
    async attemptOfCredential(
      tokenHash: Uint8Array,
    ): Promise<TelemetryAttemptRecord | null> {
      const [row] = await db
        .select({
          sessionId: attempts.sessionId,
          attemptId: attempts.id,
          executionId: attempts.executionId,
          executionGeneration: attempts.executionGeneration,
          attemptState: attempts.state,
          endedAt: attempts.endedAt,
          leaseExpiresAt: attempts.leaseExpiresAt,
          lastHeartbeatAt: attempts.lastHeartbeatAt,
          startedAt: attempts.startedAt,
          leaseEpoch: attempts.leaseEpoch,
          authRevision: attempts.authRevision,
          revokedAt: workerCredentials.revokedAt,
          expiresAt: workerCredentials.expiresAt,
          workspaceId: sessions.workspaceId,
          agentId: agentIdOfRelease(sessions.agentReleaseId),
          sessionLeaseEpoch: sessions.leaseEpoch,
          sessionGeneration: sessions.executionGeneration,
          sessionAuthRevision: sessions.authRevision,
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            eq(workerCredentials.purpose, "gateway"),
          ),
        )
        .limit(1);
      if (row === undefined) return null;

      const now = (await dbNow(db)).getTime();
      const past = (at: Date | null) =>
        at !== null && at.getTime() <= now ? at.getTime() : undefined;
      const lostMarks = [
        row.endedAt?.getTime(),
        row.revokedAt?.getTime(),
        past(row.expiresAt),
        past(row.leaseExpiresAt),
      ].filter((mark): mark is number => mark !== undefined);
      const fenceMoved = !attemptHolds(
        "telemetry",
        {
          leaseEpoch: row.sessionLeaseEpoch,
          executionGeneration: row.sessionGeneration,
          authRevision: row.sessionAuthRevision,
        },
        row,
      );
      const held =
        lostMarks.length === 0 && !ENDED.has(row.attemptState) && !fenceMoved;
      // A moved fence leaves no timestamp of its own; the last sign of life
      // is the latest the attempt can have lost it, so the grace never
      // outlasts the real loss by more than that.
      const lostAt = held
        ? now
        : Math.min(
            ...(lostMarks.length > 0
              ? lostMarks
              : [(row.lastHeartbeatAt ?? row.startedAt).getTime()]),
          );
      return {
        sessionId: row.sessionId,
        attemptId: row.attemptId,
        executionId: row.executionId,
        executionGeneration: row.executionGeneration,
        workspaceId: row.workspaceId,
        agentId: row.agentId,
        held,
        lostForMs: Math.max(0, now - lostAt),
      };
    },

    /** Public turn ids (per-session sequence numbers) this attempt was handed. */
    async turnSequencesOf(attemptId: string): Promise<number[]> {
      const rows = await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(and(eq(turns.attemptId, attemptId), isNotNull(turns.sequence)));
      return rows.map((row) => row.sequence);
    },

    /**
     * The number of the model call each answer came by, in the order asked;
     * undefined while the call is not written yet, and for a number two calls
     * of the attempt or turn were given. The hour only keeps a long session's
     * older calls from being read: a span is sent seconds after its call.
     */
    async modelCallsOf(
      asked: readonly ModelCallAnswer[],
    ): Promise<(string | undefined)[]> {
      const column = (of: (answer: ModelCallAnswer) => string | undefined) =>
        sql.param(asked.map((answer) => of(answer) ?? null));
      const recent = sql`c.ended_at > now() - interval '1 hour'
        AND c.provider_message_id = a.message`;
      const rows = rowsOf<{ nth: string | number; id: string }>(
        await db.execute(sql`
          SELECT a.nth, min(c.id) AS id
          FROM unnest(${column((of) => of.sessionId)}::uuid[],
            ${column((of) => of.attemptId)}::text[],
            ${column((of) => of.conversationTurnId)}::uuid[],
            ${column((of) => of.messageId)}::text[])
            WITH ORDINALITY a(session, attempt, turn, message, nth)
          CROSS JOIN LATERAL (
            SELECT c.exchange_id AS id FROM ${modelCalls} c
            WHERE c.session_id = a.session AND c.attempt_id = a.attempt AND ${recent}
            UNION ALL
            SELECT c.exchange_id FROM ${conversationCalls} t
            JOIN ${modelCalls} c ON c.exchange_id = t.exchange_id
            WHERE t.conversation_turn_id = a.turn AND ${recent}
          ) c
          GROUP BY a.nth HAVING count(*) = 1`),
      );
      const found = new Map(rows.map(({ nth, id }) => [Number(nth), id]));
      return asked.map((_, index) => found.get(index + 1));
    },
  };
}

/** A model's answer: by whose call, a session's attempt or a turn's, and its number. */
export interface ModelCallAnswer {
  readonly sessionId?: string | undefined;
  readonly attemptId?: string | undefined;
  readonly conversationTurnId?: string | undefined;
  readonly messageId: string;
}

export type TelemetryIngestStore = ReturnType<
  typeof createPostgresTelemetryIngestStore
>;
