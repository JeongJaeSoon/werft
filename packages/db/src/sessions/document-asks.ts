import type { DocumentAskStore } from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

const askedFor = (turn: SQL) =>
  sql`coalesce(${turn}.asked_sequence, ${turn}.sequence)`;

/** What the work in hand was asked of where its documents go. */
export const documentAsks = (db: Database): DocumentAskStore => ({
  async noteDocumentAsk({ sessionId, attemptId }, asked) {
    await db
      .update(turns)
      .set({ documentAsks: sql`array_append(${turns.documentAsks}, ${asked})` })
      .where(
        and(
          eq(turns.sessionId, sessionId),
          eq(turns.attemptId, attemptId),
          eq(turns.status, "running"),
          sql`${asked} <> ALL (coalesce(${turns.documentAsks}, '{}'))`,
        ),
      );
  },

  async documentAsks({ sessionId, attemptId }) {
    const rows = rowsOf<{ asked: string }>(
      await db.execute(sql`
        SELECT DISTINCT unnest(t.document_asks) AS asked
        FROM turns running
        JOIN turns t ON t.session_id = running.session_id
          AND ${askedFor(sql`t`)} = ${askedFor(sql`running`)}
        WHERE running.session_id = ${sessionId}::uuid
          AND running.attempt_id = ${attemptId}
          AND running.status = 'running'`),
    );
    return rows.map(({ asked }) => asked);
  },
});
