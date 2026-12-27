import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { conversations, sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { codeChannelOpenTo } from "./code-channel-door.ts";
import { channelKindOf, uuidIn } from "./conversation-visibility.ts";
import { andOfGiver, inPublicChannel, shareScope } from "./session-shares.ts";

/** Where words were said: a session, or a conversation outside any. */
export type WordsPlace = {
  readonly kind: "session" | "conversation";
  readonly id: string;
};

// As the doors of session-shares.ts, of someone who is in no channel: asked
// for in no DM and no private channel, a kind not known counted as one, kept
// by its starter to nobody but themselves, and not hidden since.
const sessionOpen: SQL = sql`(${shareScope} IN ('workspace', 'people', 'team')
  AND (${sessions}.parent_conversation_id IS NULL OR ${inPublicChannel})
  AND ${codeChannelOpenTo(sql`${sessions}.id`, [])}
  AND NOT ${sessionCleanedUp(sql`${sessions}.id`)})`;

/**
 * The ids of those of `places` whose words may be handed to a tool outside
 * Werft as they stand now. A DM, a private channel and a session shown to its
 * starter alone are none of them, nor is work one of these handed on.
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
      SELECT oc.id::text FROM ${conversations} oc
      WHERE ${uuidIn(sql`oc.id`, ids("conversation"))}
        AND ${channelKindOf(sql`oc`)} = 'public_channel'`),
  );
  return new Set(rows.map(({ id }) => id));
}
