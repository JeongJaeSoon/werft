import {
  CODE_CHANNEL_REFUSAL_NOTICE,
  DEFAULT_USER_LOCALE,
  isChannelThread,
  ROOTED_REQUESTER_METHODS,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
} from "@werft-ai/contracts";
import type { CodeChannelAsker } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresCodeChannelStore } from "./code-channels.ts";
import { noticeLocale } from "./notice-locale.ts";

/** The ask a session's own tool makes, for the person its turn answers. */
export function createPostgresCodeChannelAsker(db: Database): CodeChannelAsker {
  const store = createPostgresCodeChannelStore(db);
  const said = SLACK_NOTICE_MESSAGES.en;
  return {
    async availableTo(sessionId) {
      const [link] = rowsOf<{ thread: string }>(
        await db.execute(sql`
          SELECT thread_id AS thread FROM session_links
          WHERE session_id = ${sessionId}::uuid AND thread_id <> ''
            AND closed_at IS NULL AND revoked_at IS NULL LIMIT 1`),
      );
      return link !== undefined && !isChannelThread(link.thread);
    },

    async ask({ sessionId, attemptId }) {
      const [turn] = rowsOf<{
        userId: string | null;
        slackUserId: string | null;
        locale: UserLocale | null;
        method: string | null;
      }>(
        await db.execute(sql`
          SELECT t.actor_id AS "userId",
            ${noticeLocale(sql`l.release_id`, sql`u.locale`)} AS locale,
            t.requester_auth->>'method' AS method,
            CASE t.requester_kind WHEN 'slack_user' THEN t.requester_id
              ELSE la.external_user_id END AS "slackUserId"
          ${fromTurns("t")}
          JOIN session_links l ON l.session_id = t.session_id
            AND l.closed_at IS NULL AND l.revoked_at IS NULL
          JOIN slack_installations si ON si.id = l.installation_id
          LEFT JOIN users u ON u.id = t.actor_id
          LEFT JOIN linked_accounts la ON la.workspace_id = l.workspace_id
            AND la.user_id = t.actor_id AND la.provider = 'slack'
            AND la.external_tenant = si.team_id AND la.status = 'active'
          WHERE t.session_id = ${sessionId}::uuid
            AND t.attempt_id = ${attemptId} AND t.status = 'running'
            AND t.requester_kind IN ('user', 'slack_user')
          LIMIT 1`),
      );
      // A turn that carries on another's request, such as one a wait woke, is
      // no person asking now.
      if (
        turn === undefined ||
        turn.slackUserId === null ||
        ROOTED_REQUESTER_METHODS.has(turn.method)
      ) {
        return null;
      }
      const asked = await store.ask({
        sessionId,
        requestedBy: turn.userId,
        slackUserId: turn.slackUserId,
        locale: turn.locale ?? DEFAULT_USER_LOCALE,
      });
      if (asked.outcome === "refused") {
        return {
          refused: asked.reason,
          why: said[CODE_CHANNEL_REFUSAL_NOTICE[asked.reason]],
        };
      }
      switch (asked.outcome) {
        case "there":
          return { refused: "there", why: said.codeChannelThere };
        case "nested":
          return { refused: "nested", why: said.codeChannelNested };
        default:
          return { asked: true };
      }
    },
  };
}
