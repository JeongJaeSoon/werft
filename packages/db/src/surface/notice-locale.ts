import { RESPONSE_LANGUAGE_VALUES, type UserLocale } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";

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
