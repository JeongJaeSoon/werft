import { randomUUID } from "node:crypto";
import { sessionPushStateSchema } from "@werft-ai/contracts";
import type { SessionPushRecords } from "@werft-ai/platform";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes } from "../schema.ts";
import { pushUnconfirmed } from "./push-looks.ts";
import { insertPushReceipt } from "./push-receipt.ts";

const LISTED_AT_MOST = 200;

/** What a session's own `git push` leaves: a row a ref and its receipt. */
export function createPostgresSessionPushes(db: Database): SessionPushRecords {
  return {
    async begin({ command, ...push }) {
      const id = randomUUID();
      await db.insert(sessionPushes).values({
        id,
        ownerId: push.ownerId,
        sessionId: push.sessionId,
        turnSequence: Number(push.turnId),
        requestId: push.requestId,
        actor: push.actor,
        repositoryId: push.repositoryId,
        ref: command.ref,
        previousCommit: command.previous,
        commit: command.commit,
      });
      return id;
    },
    end: (push) =>
      db.transaction(async (tx) => {
        await insertPushReceipt(tx, push);
        if (push.id === null || push.unknown) return;
        await tx
          .update(sessionPushes)
          .set({
            state: push.outcome.state === "pushed" ? "pushed" : "refused",
            reason: push.reason,
            endedAt: sql`now()`,
          })
          .where(eq(sessionPushes.id, push.id));
      }),
    async list(ownerId, sessionId) {
      const rows = await db
        .select({ row: sessionPushes, unconfirmed: pushUnconfirmed })
        .from(sessionPushes)
        .where(
          and(
            eq(sessionPushes.ownerId, ownerId),
            eq(sessionPushes.sessionId, sessionId),
          ),
        )
        .orderBy(desc(sessionPushes.sentAt), desc(sessionPushes.id))
        .limit(LISTED_AT_MOST);
      return rows.map(({ row, unconfirmed }) => ({
        id: row.id,
        session_id: row.sessionId,
        turn_id: row.turnSequence === null ? null : String(row.turnSequence),
        repository_id: row.repositoryId,
        ref: row.ref,
        previous_commit: row.previousCommit,
        commit: row.commit,
        state: sessionPushStateSchema.parse(row.state),
        reason: row.reason,
        sent_at: row.sentAt.toISOString(),
        ...(unconfirmed ? { unconfirmed } : {}),
      }));
    },
  };
}
