import type { ConversationTopicId } from "@werft-ai/contracts";
import type { DmMoveStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { userLocale } from "../access-control/index.ts";
import {
  moveOutOfThread,
  placeTurnMessage,
  recordOpenedSession,
  talkMessageVersion,
  threadOfSession,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  fromTurns,
  holdSessionKey,
  sessionMadeUnderKey,
  sessionRests,
  turnAskedUnderKey,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { threadOfWebWork } from "./talk-threads.ts";

/** What moving a message between a DM's talk and its threads writes. */
export function createPostgresDmMoveStore(db: Database): DmMoveStore {
  return {
    madeSession: (workspaceId, key) =>
      sessionMadeUnderKey(db, { principal: workspaceId, key }),

    async neverRan(sessionId, turn) {
      return (
        rowsOf(
          await db.execute(sql`
            SELECT 1 ${fromTurns("t")}
            WHERE t.session_id = ${sessionId}::uuid
              AND t.sequence = ${Number(turn)} AND t.status = 'cancelled'
              AND t.started_at IS NULL`),
        ).length > 0
      );
    },

    undoAsked: ({ workspaceId, sessionId, key }) =>
      turnAskedUnderKey(db, { principal: workspaceId, sessionId, key }),

    async rests(sessionId, stopping) {
      const [row] = rowsOf<{ rests: boolean }>(
        await db.execute(sql`
          SELECT ${sessionRests(
            sql`${sessionId}::uuid`,
            stopping === null ? undefined : sql`${Number(stopping)}::int`,
          )} AS rests`),
      );
      return row?.rests === true;
    },

    localeOf: (userId) => userLocale(db, userId),

    record: ({ message, messageId, post, from, to }) =>
      db.transaction(async (tx) => {
        const { turnId, topicId: talk } = message;
        // The session before the turn, as an emergency stop takes the two; the
        // turn's row then lets one move of its message through at a time.
        if (to !== null) await holdSessionKey(tx, to.sessionId);
        await tx.execute(sql`
          SELECT 1 FROM conversation_turns WHERE id = ${turnId}::uuid
          FOR UPDATE`);
        if ((await talkMessageVersion(tx, messageId)) !== message.version) {
          return "moved";
        }
        if (from !== null) {
          await moveOutOfThread(tx, { messageId, ...from });
        }
        if (to === null) return null;
        const { sessionId } = to;
        let topicId: ConversationTopicId;
        if (to.opened) {
          await recordOpenedSession(tx, turnId, sessionId);
          topicId = await threadOfWebWork(tx, {
            turnId,
            topicId: talk,
            inputId: messageId,
            sessionId,
            post,
          });
        } else {
          topicId = await threadOfSession(tx, talk, sessionId);
        }
        await placeTurnMessage(
          tx,
          turnId,
          topicId,
          "person",
          sql`${Number(to.turn)}::int`,
        );
        return topicId;
      }),
  };
}
