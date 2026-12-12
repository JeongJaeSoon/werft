import {
  DEFAULT_USER_LOCALE,
  RESPONSE_LANGUAGE_VALUES,
  type UserLocale,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The language a Slack thread's notice is written in: the agent card's, as
 * the release given fixed it, else, its card following the user, the Werft
 * language of the person given (whoever started the session or the turn).
 * Null for neither; the reader falls back to English.
 */
export function noticeLocale(
  release: SQL,
  person: SQL,
): SQL<UserLocale | null> {
  return sql<UserLocale | null>`coalesce(
  (SELECT nr.runtime_config_snapshot ->> 'language'
   FROM agent_releases nr
   WHERE nr.id = ${release}
     AND nr.runtime_config_snapshot ->> 'language' IN (${sqlLiterals(RESPONSE_LANGUAGE_VALUES)})),
  ${person}
)`;
}

/**
 * `noticeLocale` for a conversation turn row `t`: the release it ran on, else
 * its agent's active one.
 */
export function turnNoticeLocale(t: SQL, person: SQL): SQL<UserLocale | null> {
  return noticeLocale(
    sql`coalesce(${t}.release_id, (SELECT a.active_release_id FROM agents a WHERE a.id = ${t}.agent_id))`,
    person,
  );
}

/** What a line Werft says in a conversation turn's thread is written in. */
export async function conversationTurnLocale(
  db: Database,
  turnId: string,
): Promise<UserLocale> {
  const [turn] = rowsOf<{ locale: UserLocale | null }>(
    await db.execute(sql`
      SELECT ${turnNoticeLocale(sql`t`, sql`u.locale`)} AS locale
      FROM conversation_turns t
      LEFT JOIN users u
        ON t.requester_kind = 'user' AND u.id::text = t.requester_id
      WHERE t.id = ${turnId}::uuid`),
  );
  return turn?.locale ?? DEFAULT_USER_LOCALE;
}
