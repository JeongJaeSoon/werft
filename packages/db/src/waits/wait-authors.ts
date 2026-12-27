import {
  WAIT_AUTHOR_CHECKS,
  type WaitAuthorCheck,
  type WaitAuthorStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { confirmTextAuthors, unconfirmedAuthors } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The waits kept by writers Slack said nothing of (`author_check_at`, set
 * when one is judged), for the role that may ask Slack.
 */
export function createPostgresWaitAuthorStore(
  db: Database,
  authorsToAsk: Parameters<typeof unconfirmedAuthors>[2],
): WaitAuthorStore {
  return {
    async claimNext() {
      const [row] = rowsOf<WaitAuthorCheck>(
        await db.execute(sql`
          UPDATE agent_waits SET author_checks = author_checks + 1,
            -- The next one's time, 30 s and then 2 min on.
            author_check_at = now()
              + interval '30 seconds' * power(4, author_checks)
          WHERE id = (
            SELECT id FROM agent_waits
            WHERE state = 'waiting' AND author_check_at <= now()
              AND author_checks < ${WAIT_AUTHOR_CHECKS}
              AND expires_at > now()
            ORDER BY author_check_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id AS "waitId", workspace_id AS "workspaceId",
            agent_id AS "agentId", session_id AS "sessionId",
            author_checks AS checks`),
      );
      return row ?? null;
    },

    authorsOf: ({ workspaceId, sessionId }) =>
      unconfirmedAuthors(db, { workspaceId, id: sessionId }, authorsToAsk),

    async settle(check, asked, standings) {
      const known = standings.filter(({ standing }) => standing !== "unknown");
      const over =
        known.length >= asked.length ||
        known.some(({ standing }) => standing !== "member") ||
        check.checks >= WAIT_AUTHOR_CHECKS;
      await db.transaction(async (tx) => {
        // The session before its turns and its wait, as a wait is judged.
        await tx.execute(sql`
          SELECT id FROM sessions WHERE id = ${check.sessionId}::uuid
          FOR UPDATE`);
        await confirmTextAuthors(tx, check.sessionId, known);
        if (!over) return;
        await tx.execute(sql`
          UPDATE agent_waits SET author_check_at = NULL
          WHERE id = ${check.waitId}::uuid AND state = 'waiting'
            AND author_checks = ${check.checks}`);
      });
    },

    async putOff(check, ms) {
      await db.execute(sql`
        UPDATE agent_waits SET author_check_at = greatest(author_check_at,
          now() + make_interval(secs => ${ms / 1000}))
        WHERE workspace_id = ${check.workspaceId}::uuid
          AND agent_id = ${check.agentId}::uuid
          AND state = 'waiting' AND author_check_at IS NOT NULL`);
    },
  };
}
