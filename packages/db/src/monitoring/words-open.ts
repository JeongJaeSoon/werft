import { type SQL, sql } from "drizzle-orm";
import {
  andOfGiver,
  channelKindOf,
  codeChannelOpenTo,
  inPublicChannel,
  openedToLiveTeam,
  openToWorkspace,
  shareScope,
  uuidIn,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { topicHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  conversations,
  conversationTopics,
  conversationTurns,
  sessions,
} from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** Where words were said: a session, or a turn of a conversation outside any. */
export type WordsPlace = {
  readonly kind: "session" | "turn";
  readonly id: string;
};

// What `sessionVisibleTo` comes to for every admin of the workspace, whoever
// they are and whichever channels they are in: the one scope that names nobody,
// asked for in a public channel, or in none and left to a team that is still
// there. A scope or a channel kind not known here is closed.
const sessionOpen: SQL = sql`(${shareScope} = 'workspace'
  AND (${inPublicChannel} OR (${sessions}.parent_conversation_id IS NULL
    AND (${openToWorkspace()} OR ${openedToLiveTeam})))
  AND ${codeChannelOpenTo(sql`${sessions}.id`, [])}
  AND NOT ${sessionCleanedUp(sql`${sessions}.id`)})`;

/**
 * The ids of those of `places` whose words may be handed to a tool outside
 * Werft as they stand now: those every workspace admin may open in Werft. Work
 * handed on is one only while the session it came from is.
 */
export async function wordsOpenIn(
  db: Database,
  places: readonly WordsPlace[],
): Promise<ReadonlySet<string>> {
  const ids = (kind: WordsPlace["kind"]) =>
    places.filter((place) => place.kind === kind).map(({ id }) => id);
  if (!places.some(({ id }) => UUID.test(id))) return new Set();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT ${sessions.id}::text AS id FROM ${sessions}
      WHERE ${uuidIn(sql`${sessions.id}`, ids("session"))}
        AND ${andOfGiver(sessionOpen, sessionOpen)}
      UNION ALL
      SELECT ot.id::text FROM ${conversationTurns} ot
      JOIN ${conversationTopics} tp ON tp.id = ot.topic_id
      JOIN ${conversations} oc ON oc.id = ot.conversation_id
      WHERE ${uuidIn(sql`ot.id`, ids("turn"))}
        AND ${channelKindOf(sql`oc`)} = 'public_channel'
        AND NOT ${topicHidden("tp")}`),
  );
  return new Set(rows.map(({ id }) => id));
}
