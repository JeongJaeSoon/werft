import {
  DEFAULT_USER_LOCALE,
  type HideAsk,
  RESPONSE_LANGUAGE_VALUES,
  type UserLocale,
} from "@werft-ai/contracts";
import { textLanguage } from "@werft-ai/system";
import { type SQL, sql } from "drizzle-orm";
import { wokenTurns } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  type Expression,
  expression,
  firstTurnActor,
  releaseOfSession,
} from "../sessions/index.ts";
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
 * `noticeLocale` for a notice of the agent itself, which no one's message or
 * run asked for: the person is who published the release.
 */
export const publishedNoticeLocale = (release: SQL) =>
  noticeLocale(
    release,
    sql`(SELECT pu.locale FROM agent_releases pr
      JOIN users pu ON pu.id = pr.created_by WHERE pr.id = ${release})`,
  );

/**
 * What the buttons and lines of a card an agent wrote are in: the language
 * its release fixed, else the one its own words read as, else the person's.
 */
export const cardLocale = (
  fixed: UserLocale | null,
  words: string,
  person: UserLocale | null = null,
): UserLocale | null => fixed ?? textLanguage(words) ?? person;

/**
 * `noticeLocale` for a notice in a session's Slack thread: the session's
 * release, and the person whose work it is: who asked its first turn, else
 * whose message opened the thread (`linkCreatedBy`), else, for a session a
 * routine's run opened, who made the routine, as the run's own line reads.
 */
export function sessionNoticeLocale(
  session: Expression,
  linkCreatedBy: SQL,
): SQL<UserLocale | null> {
  return noticeLocale(
    releaseOfSession(session),
    sessionPersonLocale(session, linkCreatedBy),
  );
}

const sessionPersonLocale = (session: Expression, linkCreatedBy: SQL) =>
  sql<UserLocale | null>`(
  SELECT su.locale FROM users su
  WHERE su.id = coalesce(
    ${firstTurnActor(session)},
    ${linkCreatedBy},
    (SELECT r.created_by_user_id FROM turns rt
     JOIN routines r ON r.id::text = rt.requester_id
     WHERE rt.session_id = ${session} AND rt.sequence = 1
       AND rt.requester_kind = 'routine')
  )
)`;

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

/** The language of who wrote the post an unasked turn answers. */
const judgedWriterLocale = (turnId: SQL) => sql`(
  SELECT wu.locale FROM conversation_judgments j
  JOIN slack_post_authors post
    ON (post.workspace_id, post.team_id, post.channel_id, post.ts)
      = (j.workspace_id, j.slack_team_id, j.slack_channel_id, j.target_ts)
    AND post.author_kind = 'slack_user'
  JOIN linked_accounts la ON la.provider = 'slack' AND la.status <> 'revoked'
    AND la.workspace_id = post.workspace_id
    AND la.external_tenant = post.team_id
    AND la.external_user_id = post.author_id
  JOIN users wu ON wu.id = la.user_id
  WHERE j.turn_id = ${turnId})`;

/**
 * The language of the person the answer of a conversation turn row `t` is for:
 * who asked it, else who asked for what woke it, else who wrote the post it
 * answers unasked.
 */
export const answeredPersonLocale = (t: SQL) => sql<UserLocale | null>`coalesce(
  (SELECT u.locale FROM users u
    WHERE ${t}.requester_kind = 'user' AND u.id::text = ${t}.requester_id),
  (SELECT u.locale FROM ${wokenTurns} woke
    JOIN users u ON u.id::text = woke.asked_by_id
    WHERE woke.turn_id = ${t}.id AND woke.asked_by_kind = 'user'),
  ${judgedWriterLocale(sql`${t}.id`)})`;

/**
 * How the engine of a turn or a session tells its person to ask for a hide:
 * in their own language, else the one Werft's lines there are written in, and
 * with a mention in a channel's thread. A channel's turn names no page: the
 * console has none of a thread by itself.
 */
export function createPostgresHideAskReader(db: Database) {
  const read = async (query: SQL): Promise<HideAsk | null> => {
    const [row] = rowsOf<
      Omit<HideAsk, "locale"> & { locale: UserLocale | null }
    >(await db.execute(query));
    return row === undefined
      ? null
      : { ...row, locale: row.locale ?? DEFAULT_USER_LOCALE };
  };
  return {
    ofTurn: (turnId: string) =>
      read(sql`
        SELECT coalesce(u.locale, ${judgedWriterLocale(sql`t.id`)},
            ${turnNoticeLocale(sql`t`, sql`NULL`)}) AS locale,
          c.kind = 'dm' AS page, c.kind <> 'dm' AS mention
        FROM conversation_turns t
        JOIN conversations c ON c.id = t.conversation_id
        LEFT JOIN users u
          ON t.requester_kind = 'user' AND u.id::text = t.requester_id
        WHERE t.id = ${turnId}::uuid`),
    ofSession: (sessionId: string) => {
      const session = expression(sql`${sessionId}::uuid`);
      const opener = sql`(SELECT l.created_by FROM session_links l
        WHERE l.session_id = ${session} ORDER BY l.created_at LIMIT 1)`;
      return read(sql`
        SELECT coalesce(${sessionPersonLocale(session, opener)},
            ${sessionNoticeLocale(session, opener)}) AS locale, true AS page,
          EXISTS (SELECT 1 FROM sessions s
            JOIN conversations c ON c.id = s.parent_conversation_id
            WHERE s.id = ${session} AND c.kind <> 'dm') AS mention`);
    },
  };
}
