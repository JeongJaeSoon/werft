import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { uuidIn } from "./conversation-visibility.ts";

/**
 * Whether the channel the work of `cc`, a `code_channels` row, came from is to
 * be taken for private: it was as the work moved, or no live binding says it
 * is public now.
 */
export const originPrivateNow = (cc: SQL) => sql<boolean>`(${cc}.origin_private
  OR NOT EXISTS (
    SELECT 1 FROM surface_bindings ob
    WHERE ob.installation_id = ${cc}.installation_id
      AND ob.external_surface_id = ${cc}.origin_channel_id
      AND ob.revoked_at IS NULL AND ob.surface_kind = 'public_channel'))`;

/** Whether the code channel of `cc` is known to be a private one now. */
export const codeChannelPrivateNow = (cc: SQL) => sql<boolean>`EXISTS (
  SELECT 1 FROM surface_bindings cb
  WHERE cb.installation_id = ${cc}.installation_id
    AND cb.external_surface_id = ${cc}.channel_id
    AND cb.revoked_at IS NULL AND cb.surface_kind = 'private_channel')`;

// A session's code channel, past the ask and not left again by a person who
// archived it. An archived one still holds what was said in it.
const movedTo = () => sql`cc.conversation_id IS NOT NULL
  AND cc.state <> 'returned'`;
const ofPrivateOrigin = () =>
  sql`${movedTo()} AND ${originPrivateNow(sql.raw("cc"))}`;

/**
 * Beside the door of where `session`, a session's id, was asked for: work a
 * private channel moved to a code channel is seen by those in both. `presentIn`
 * is the channels someone is in, or SQL that says it of a conversation's id.
 */
export const codeChannelOpenTo = (
  session: SQL,
  presentIn: readonly string[] | ((conversationId: SQL) => SQL),
): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM code_channels cc
    WHERE cc.session_id = ${session} AND ${ofPrivateOrigin()}
      AND NOT ${
        typeof presentIn === "function"
          ? presentIn(sql`cc.conversation_id`)
          : uuidIn(sql`cc.conversation_id`, presentIn)
      })`;

/**
 * Whether `cc`, a `code_channels` row, is one `codeChannelOpenTo` asks about
 * for `session` or, of work handed on, for the session it came `from`.
 */
export const codeChannelAsked = (session: SQL, from: SQL) =>
  sql`cc.session_id IN (${session}, ${from}) AND ${ofPrivateOrigin()}`;

/**
 * The code channels `codeChannelOpenTo` asks about, of one session or all;
 * with `any`, those of a public channel's work too. Work a session handed on
 * is seen by who sees that session, so its places are that one's.
 */
export const codeChannelPlaces = async (
  db: Database,
  workspaceId: string,
  sessionId: string | null,
  origin: "private" | "any" = "private",
) => {
  if (sessionId !== null && !UUID.test(sessionId)) return [];
  return rowsOf<{
    sessionId: string;
    conversationId: string;
    agentId: string;
    channelId: string;
    /** Whoever is in the code channel has to be in this one too. */
    openedFromChannelId: string;
  }>(
    await db.execute(sql`
      SELECT s.id AS "sessionId",
        cc.conversation_id AS "conversationId", cc.agent_id AS "agentId",
        cc.channel_id AS "channelId",
        cc.origin_channel_id AS "openedFromChannelId"
      FROM code_channels cc
      CROSS JOIN LATERAL (${
        sessionId === null
          ? sql`SELECT cc.session_id AS id
            UNION ALL SELECT h.receiver_session_id FROM agent_handoffs h
            WHERE h.giver_session_id = cc.session_id
              AND h.receiver_session_id IS NOT NULL`
          : sql`SELECT ${sessionId}::uuid AS id`
      }) s
      WHERE cc.workspace_id::text = ${workspaceId}
        AND ${
          sessionId === null
            ? sql`true`
            : sql`cc.session_id IN (${sessionId}::uuid,
                (SELECT hs.handed_from_session_id FROM sessions hs
                  WHERE hs.id = ${sessionId}::uuid))`
        }
        AND ${origin === "any" ? movedTo() : ofPrivateOrigin()}
      ORDER BY cc.id, s.id`),
  );
};
