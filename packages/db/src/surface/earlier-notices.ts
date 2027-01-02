// Notices an earlier image put up name nothing (`body.tells`), so no rule finds
// them. Their keys say what they are: named by it here, they come down as any.
import type { SlackNoticeName, SlackStandingName } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

/** How far back a post still up is worth changing. */
const EARLIER_DAYS = 30;

/** What a row's key, as the images before wrote it, says that it tells. */
const NAME_OF_KEY = [
  ["^needs_person:[^:]+:needs_input:", "needsPersonInput"],
  ["^needs_person:[^:]+:recovery:", "needsPersonRecovery"],
  ["^outside_stop:[^:]+:paused:", "outsidePaused"],
  ["^outside_stop:[^:]+:pause_failed:", "outsidePauseFailed"],
  ["^outside_stop:[^:]+:pause_blocked:", "outsidePauseBlocked"],
  ["^outside_stop:[^:]+:unanswered:", "startFresh"],
  ["^thread_notice:.+:stopped_work:[^:]+:.+:stopped$", "workStopped"],
  ["^thread_notice:.+:stopped_work:[^:]+:.+:paused$", "workPaused"],
  ["^thread_notice:.+:bot_talk_wait:[0-9]+$", "botTalkWaitsForPerson"],
  ["^model-not-allowed:", "model.removed"],
  ["^runtime-retired:", "session.runtime_retired"],
  ["^remote-base-refused:", "repository.base_refused"],
  ["^checkpoint-transcript-full:", "transcript.full"],
  ["^checkpoint-unsaved:", "save.dropped"],
  ["^checkpoint-waits:", "save.waits"],
  ["^checkpoint-storage-limit:", "save.limit"],
  ["^checkpoint-(not-saved|failing):", "save.failing"],
  ["^drain-held:", "save.held_by_shutdown"],
  ["^approval_wait:[0-9]+:parked:", "approvalWaitParked"],
  ["^approval_wait:[0-9]+:(first|day_[0-9]+):", "approvalWaitReminder"],
  ["^approval_wait:[0-9]+:last:", "approvalWaitLastDay"],
  ["^approval_wait:[0-9]+:expired:", "approvalWaitExpired"],
  ["^mention_retry_notice:wait:[0-9a-f-]{36}$", "mentionWaiting"],
  ["^mention_retry_notice:late:[0-9a-f-]{36}$", "mentionLate"],
  ["^mention_retry_notice:[0-9a-f-]{36}$", "mentionRetrying"],
  ["^routine-run:", "routineLabel"],
  ["^wait-line:[^:]+:armed:", "wait.armed"],
  ["^wait-(told|line):[^:]+:held:", "wait.held"],
  ["^session_cleanup_notice:[0-9a-f-]{36}$", "cleanupNoticeSession"],
  ["^agent-account-paused:[^:]+:[^:]{36}:[0-9]{4}-", "agentAccountGuestPaused"],
  ["^agent-account-left:", "agentAccountGuestsLeftAdmin"],
  ["^listen_change:", "listenChanged"],
  ["^repository-docker:", "repository.docker_on"],
] as const satisfies readonly (readonly [string, SlackStandingName])[];

const named = (name: SlackNoticeName) => sqlLiterals([name]);

/** Notices no longer said, each by the name of the one it is taken down as. */
const NAME_NOW = [
  ["cleanupNoticeTask", "cleanupNoticeSession"],
  ["cleanupDeferredTask", "cleanupNoticeSession"],
  ["cleanupDeferredSession", "cleanupNoticeSession"],
  ["cleanupHiddenTask", "writeInNewThread"],
  ["cleanupHiddenSession", "writeInNewThread"],
] as const satisfies readonly (readonly [string, SlackNoticeName])[];
const noLongerSaid = sql`o.body ->> 'tells' IN (${sqlLiterals(NAME_NOW.map(([before]) => before))})`;

// A cut-off turn's line is under the key of any turn's that failed: the one
// with something to press is the one that can go on. A paused routine's with
// nothing to press may say already when it was turned back on.
const nameOfRow = sql`CASE
  ${sql.join(
    NAME_NOW.map(
      ([before, now]) =>
        sql`WHEN o.body ->> 'tells' = ${sqlLiterals([before])} THEN ${named(now)}`,
    ),
    sql` `,
  )}
  WHEN o.dedupe_key LIKE 'failure:%' THEN CASE
    WHEN o.body ? 'progress_only' THEN ${named("cutTurnRetrying")}
    WHEN o.body -> 'blocks' @> '[{"type":"actions"}]' THEN ${named("ownershipLost")}
    END
  WHEN o.dedupe_key LIKE 'routine-paused:%' THEN
    CASE WHEN o.body ? 'resume_routine_id' THEN ${named("routinePausedIgnored")} END
  ${sql.join(
    NAME_OF_KEY.map(
      ([key, name]) =>
        sql`WHEN o.dedupe_key ~ ${sqlLiterals([key])} THEN ${named(name)}`,
    ),
    sql` `,
  )} END`;

/**
 * Names what the rows after `after`, `limit` of them by id, tell where they
 * name nothing; the id to go on after, or null past the last. Named already,
 * a row is left as it is, so a page read twice changes nothing more.
 */
export async function nameEarlierNotices(
  db: Database,
  after: string | null,
  limit: number,
): Promise<string | null> {
  const [page] = rowsOf<{ last: string | null }>(
    await db.execute(sql`
      WITH page AS (
        SELECT id FROM slack_outbox
        WHERE ${after === null ? sql`true` : sql`id > ${after}::uuid`}
        ORDER BY id LIMIT ${limit}
      ), named AS (
        SELECT o.id, ${nameOfRow} AS tells
        FROM slack_outbox o JOIN page USING (id)
        WHERE o.created_at > now() - make_interval(days => ${EARLIER_DAYS})
          AND o.status IN ('pending', 'sending', 'sent') AND o.kind <> 'notice'
          AND (NOT o.body ? 'tells' OR ${noLongerSaid})
          AND o.body ->> 'text' <> ''
      ), written AS (
        UPDATE slack_outbox o
        SET body = o.body || jsonb_build_object('tells', named.tells)
        FROM named
        WHERE o.id = named.id AND named.tells IS NOT NULL
          AND (NOT o.body ? 'tells' OR ${noLongerSaid})
      )
      SELECT id AS last FROM page ORDER BY id DESC LIMIT 1`),
  );
  return page?.last ?? null;
}
