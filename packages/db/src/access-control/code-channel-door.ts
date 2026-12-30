import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { type Ids, uuidIn } from "./conversation-visibility.ts";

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
  presentIn: Ids | ((conversationId: SQL) => SQL),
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
  if (sessionId !== null) {
    if (!UUID.test(sessionId)) return [];
    const placesOf = origin === "any" ? anyPlacesOf : privatePlacesOf;
    return placesOf(db, workspaceId, sessionId);
  }
  return rowsOf<CodeChannelPlace>(
    await db.execute(
      placesWhere(
        sql`SELECT cc.session_id AS id
          UNION ALL SELECT h.receiver_session_id FROM agent_handoffs h
          WHERE h.giver_session_id = cc.session_id
            AND h.receiver_session_id IS NOT NULL`,
        sql`cc.workspace_id::text = ${workspaceId}`,
        origin,
      ),
    ),
  );
};

type CodeChannelPlace = {
  sessionId: string;
  conversationId: string;
  agentId: string;
  channelId: string;
  /** Whoever is in the code channel has to be in this one too. */
  openedFromChannelId: string;
};

const placesWhere = (
  sessionIds: SQL,
  where: SQL,
  origin: "private" | "any",
) => sql`
  SELECT s.id AS "sessionId",
    cc.conversation_id AS "conversationId", cc.agent_id AS "agentId",
    cc.channel_id AS "channelId",
    cc.origin_channel_id AS "openedFromChannelId"
  FROM code_channels cc
  CROSS JOIN LATERAL (${sessionIds}) s
  WHERE ${where} AND ${origin === "any" ? movedTo() : ofPrivateOrigin()}
  ORDER BY cc.id, s.id`;

const placesOfSession = (origin: "private" | "any") =>
  readEach((db, asked: [workspaceId: string, sessionId: string][]) =>
    rowsOfEach<CodeChannelPlace>(
      db,
      {
        workspace_id: ["text", asked.map(([workspace]) => workspace)],
        session_id: ["uuid", asked.map(([, session]) => session)],
      },
      placesWhere(
        sql`SELECT asked.session_id AS id`,
        sql`cc.workspace_id::text = asked.workspace_id
          AND cc.session_id IN (asked.session_id,
            (SELECT hs.handed_from_session_id FROM sessions hs
              WHERE hs.id = asked.session_id))`,
        origin,
      ),
    ),
  );
// Apart, so the one is never answered with the other's channels.
const privatePlacesOf = placesOfSession("private");
const anyPlacesOf = placesOfSession("any");
