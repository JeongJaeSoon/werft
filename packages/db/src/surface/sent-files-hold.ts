import type { SentFilesHeld, SentFilesOf } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  fromSessions,
  sessionHidden,
  sessionHiddenByAdmin,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { withheldFilesOf } from "./withheld-files.ts";

/**
 * What holds back the files of turn `turn` of link `link`'s session, whatever
 * their thread takes: an emergency stop, one that ended since they were picked
 * too, the agent being deleted, or the session being hidden, by an owner or by
 * the cleanup of unused ones. Null for none.
 */
const heldOf = (link: SQL, turn: SQL) => sql<SentFilesHeld | null>`(
  SELECT CASE WHEN ${workspaceStoppedOf(sql`l.workspace_id`)} OR EXISTS (
      SELECT 1 FROM agents a
      WHERE a.id = l.agent_id AND a.emergency_stopped_at IS NOT NULL
    ) OR EXISTS (
      SELECT 1 FROM session_sent_files sf
      WHERE sf.session_id = l.session_id AND sf.turn_sequence = ${turn}
        AND sf.stopped_at IS NOT NULL
    ) THEN 'stopped'
    WHEN ${sessionHidden("s")} OR ${sessionHiddenByAdmin(sql`s.id`)} OR EXISTS (
      SELECT 1 FROM agents a
      WHERE a.id = l.agent_id AND a.deleted_at IS NOT NULL
    ) THEN 'gone' END
  ${fromSessions("s")} JOIN session_links l ON l.session_id = s.id
  WHERE l.id = ${link})`;

export async function sentFilesHeld(
  db: Database,
  { linkId, sessionId, turn }: { linkId: string } & SentFilesOf,
): Promise<SentFilesHeld | null> {
  const [row] = rowsOf<{ held: SentFilesHeld | null; paths: string[] }>(
    await db.execute(sql`
      SELECT ${heldOf(sql`${linkId}::uuid`, sql`${turn}::int`)} AS held,
        ARRAY(SELECT path FROM session_sent_files
          WHERE session_id = ${sessionId}::uuid AND turn_sequence = ${turn})
          AS paths`),
  );
  if (row?.held) return row.held;
  // They go up together, so one that nobody is given keeps the others back.
  const withheld = await withheldFilesOf(db, sessionId);
  return withheld.turn(turn) ||
    row?.paths.some((path) => withheld.output(path, { turn }) !== null)
    ? "gone"
    : null;
}

// The keys sentFilesPostKey and sentFilesNoticeKey write.
const ofFiles = (row: SQL) =>
  sql`${row}.dedupe_key ~ '^files(?:_unsent)?:[^:]+:[0-9]+$'`;
const turnOf = (row: SQL) => sql`split_part(${row}.dedupe_key, ':', 3)::int`;

/** Outbox row `row` shows a turn's files, or tells of them, and they are held. */
export const ofHeldFiles = (row: SQL) => sql`(
  CASE WHEN ${ofFiles(row)}
    THEN ${heldOf(sql`${row}.session_link_id`, turnOf(row))} IS NOT NULL
    ELSE false END)`;

/**
 * Holds the files that outbox row `id` is about to the end of the transaction,
 * after its channel's bindings and before the row itself: an emergency stop
 * takes them in that order, so one under way is waited for and `ofHeldFiles`
 * reads it.
 */
export async function lockFilesAtSend(tx: Database, id: string): Promise<void> {
  const o = sql.raw("o");
  await tx.execute(sql`
    SELECT 1 FROM session_sent_files sf
    WHERE (sf.session_id, sf.turn_sequence) = (
      SELECT l.session_id, CASE WHEN ${ofFiles(o)} THEN ${turnOf(o)} END
      FROM slack_outbox o JOIN session_links l ON l.id = o.session_link_id
      WHERE o.id = ${id}::uuid)
    ORDER BY sf.position FOR SHARE`);
}

/**
 * An emergency stop's part in the files not all in Slack yet, of the sessions
 * with a thread `covered` picks: none goes, now or once the stop has ended,
 * whether or not a row of theirs is in the outbox. Those are looked at at
 * once, to be told of on the session's page.
 */
export async function stopSentFiles(tx: Database, covered: SQL): Promise<void> {
  await tx.execute(sql`
    UPDATE session_sent_files SET stopped_at = now(), next_at = now()
    WHERE next_at IS NOT NULL AND session_id IN (
      SELECT session_id FROM session_links WHERE ${covered})`);
}
