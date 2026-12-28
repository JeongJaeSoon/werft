import { randomUUID } from "node:crypto";
import { sessionPushStateSchema } from "@werft-ai/contracts";
import type { SessionPushRecords } from "@werft-ai/platform";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes } from "../schema.ts";
import { pushUnconfirmed } from "./push-looks.ts";
import { insertPushReceipt } from "./push-receipt.ts";
import { heldPush, TAKEN_UNCONFIRMED } from "./push-state.ts";

const LISTED_AT_MOST = 200;
const laterAnswerSchema = sessionPushStateSchema.exclude(["sent"]);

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
        sendingAt: sql`now()`,
      });
      return id;
    },
    async sending(id) {
      await db
        .update(sessionPushes)
        .set({ sendingAt: sql`now()` })
        .where(eq(sessionPushes.id, id));
    },
    end: (push) =>
      db.transaction(async (tx) => {
        const row = push.id === null ? null : await heldPush(tx, push.id);
        if (row === null) return insertPushReceipt(tx, push);
        // Whoever learns its end writes the receipt.
        if (push.unknown) return;
        const state = push.outcome.state === "pushed" ? "pushed" : "refused";
        const its = eq(sessionPushes.id, row.id);
        if (row.state !== "sent") {
          if (row.state === state) return;
          await tx
            .update(sessionPushes)
            .set(
              state === "pushed"
                ? { laterAnswer: TAKEN_UNCONFIRMED, askedAt: null }
                : { laterAnswer: state },
            )
            .where(its);
          return;
        }
        await insertPushReceipt(tx, push);
        await tx
          .update(sessionPushes)
          .set({ state, reason: push.reason, endedAt: sql`now()` })
          .where(its);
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
        ...(row.laterAnswer === null || row.laterAnswer === TAKEN_UNCONFIRMED
          ? {}
          : { later_answer: laterAnswerSchema.parse(row.laterAnswer) }),
      }));
    },
  };
}
