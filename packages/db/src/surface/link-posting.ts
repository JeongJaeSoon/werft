import {
  defaultReportMode,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import {
  isCodeChannelEnd,
  isSentFilesKey,
  surfaceToldKey,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, slackOutbox } from "../schema.ts";
import {
  laterTurnEnded,
  laterTurnLeft,
  type PassedTurnAlias,
  type TurnPlace,
  turnCompleted,
  turnIsRetry,
  type WaitingTurnAlias,
  waitingTurnColumns,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { originThreadOfTurn } from "./code-channel-audience.ts";

/**
 * How long an answer an engine gave after its turn may still go to its thread,
 * from when it was given, and how long a closed link still takes the
 * follow-ups of answers stored before it closed (afterTurnReplies). A
 * follow-up waits for its turn's reply, which retries and rate limits hold for
 * minutes, hours at worst; a day covers that, and bounds the closed links each
 * pass reads to a day's.
 */
export const AFTER_TURN_CLOSED_LINK_GRACE = sql.raw("interval '1 day'");

// A `summary` link the start pass has not moved yet still reads NULL, true,
// true: it posts nothing until moved, as before the columns. The pass may run
// late or fail on a start, so every gate holds this, not the pass alone.
const unmovedSummary = (link: SQL) =>
  sql`(${link}.visibility = 'summary' AND ${link}.report_mode IS NULL)`;

/**
 * The report mode a link's thread hears of its work by: the link's own, else
 * its channel's, else the default of its agent's conversation rollout
 * (`defaultReportMode`). A DM has no report mode to choose: its
 * binding's value is never read. Read on every pass while the link is open:
 * a channel picking a mode changes the open threads that pick none. A rollout
 * moving across `on` first writes the mode such a thread followed to its link
 * (`setConversationRollout`), so its open threads keep theirs. A closing link keeps the mode it closed under
 * (`closingReportMode`); a channel link closed with none, before closes kept
 * one, reads as it did then: per_step, every channel's value before 0395.
 */
export const reportModeOf = (link: SQL) => sql`coalesce(
  ${link}.report_mode,
  (SELECT CASE WHEN pb.surface_kind = 'dm' THEN NULL
     WHEN ${link}.closed_at IS NOT NULL THEN ${defaultReportMode("off")}
     ELSE pb.report_mode END
   FROM surface_bindings pb WHERE pb.id = ${link}.surface_binding_id),
  (SELECT CASE pa.conversation_rollout WHEN 'on' THEN ${defaultReportMode("on")}
     ELSE ${defaultReportMode("off")} END
   FROM agents pa WHERE pa.id = ${link}.agent_id),
  ${defaultReportMode("off")}
)`;

/**
 * The mode a link stores as it closes: the one it closed under, so a channel
 * or a rollout changed later never moves what a closed thread still takes
 * (its follow-ups, a day on). An unmoved `summary` link keeps its NULL.
 */
export const closingReportMode = (
  link: SQL,
) => sql`(CASE WHEN ${unmovedSummary(link)}
  THEN ${link}.report_mode ELSE ${reportModeOf(link)} END)`;

/**
 * Whether a link's thread hears of its turns: replies, failures and notices.
 * Its mode is `reportModeOf`. Only `none` (a moved
 * `summary` link) is silent; until the modes post differently, every other
 * one posts once per turn, as `full` did.
 */
export const reportsTurns = (link: SQL) => sql`(
  NOT ${unmovedSummary(link)} AND ${reportModeOf(link)} <> 'none'
)`;

/** Whether a link's thread keeps a progress message (`report_mode` progress). */
export const reportsProgress = (link: SQL) => sql`(
  NOT ${unmovedSummary(link)} AND ${reportModeOf(link)} = 'progress'
)`;

// Whether link `link` keeps a progress message (progressDue): a primary
// link with a thread whose report mode is progress.
export const keepsProgressMessage = (link: SQL) => sql`(
  ${link}.role = 'primary' AND ${link}.thread_id <> '' AND ${reportsProgress(link)}
)`;

/**
 * Whether the thread of link `link` has a progress message Slack took, which
 * still takes the work's every change.
 */
export const showsProgressMessage = (link: SQL) => sql`(
  ${keepsProgressMessage(link)} AND NOT ${link}.muted
  AND ${link}.closed_at IS NULL AND ${link}.revoked_at IS NULL
  AND EXISTS (
    SELECT 1 FROM slack_outbox sm
    WHERE sm.installation_id = ${link}.installation_id
      AND sm.progress_key = 'progress:' || ${link}.id
      AND sm.status = 'sent')
)`;

// Whether link `link` has a progress message up (Slack took it, or may be
// taking it) that it no longer keeps: its mode moved off progress mid-work
// (a channel's pick, an agent's rollout). The message takes no more
// updates, but still the work's end (idle, then closed), so it never stays
// at running. The end is only ever an edit (beginSend): one never up gets
// none.
export const endsProgressMessage = (link: SQL) => sql`(
  ${link}.role = 'primary' AND ${link}.thread_id <> '' AND ${reportsTurns(link)}
  AND EXISTS (
    SELECT 1 FROM slack_outbox pm
    WHERE pm.installation_id = ${link}.installation_id
      AND pm.progress_key = 'progress:' || ${link}.id
      AND pm.status IN ('sent', 'sending'))
)`;

/**
 * Whether a link's thread hears only of its work's ends (`notify_only`,
 * `progress`): the reply once nothing is left to run, each failure, a
 * person needed, and what background work brings after its turn ended.
 * `per_step` hears of every turn.
 */
export const reportsWorkOnly = (link: SQL) => sql`(
  NOT ${unmovedSummary(link)}
  AND ${reportModeOf(link)} IN ('notify_only', 'progress')
)`;

// Work moved to a code channel is answered in two places: there, and in the
// thread it left for what was asked there since. One's answer is not the
// other's.
const inOriginThread =
  (link: SQL): TurnPlace =>
  (askedIn, askedAt) =>
    sql`(CASE
    WHEN ${link}.thread_id <> ${SLACK_CHANNEL_THREAD_TS}::text THEN false
    ELSE ${originThreadOfTurn(sql`${link}.id`, askedIn, askedAt)} IS NOT NULL END)`;

// A completed turn of a link that hears only of its work's ends
// whose reply waits: a later turn not stopped is still to end, or ended.
// The reply goes once nothing is left to run and it is the last to end.
// A later outcome_unknown does not hold it: recovery may yet cancel that
// turn, and this one would then be the last. In the thread work left for a code
// channel, one that waits on an approval does not hold it: the thread has no
// progress message to say the turn ended, and the wait may last days.
export const completedWaits = (
  db: Database,
  turn: WaitingTurnAlias,
  link: SQL,
) => sql`(
  ${turnCompleted(turn)} AND ${reportsWorkOnly(link)} AND ${laterTurnLeft(db, turn, inOriginThread(link), sql`true`)})`;
// One the work went on past for good: a later turn completed or failed, so
// it never owes its reply. Those stay ended, so this holds once true.
export const completedPassed = (turn: PassedTurnAlias, link: SQL) => sql`(
  ${turnCompleted(turn)} AND ${reportsWorkOnly(link)} AND ${laterTurnEnded(turn, inOriginThread(link))})`;

/** Whether a link's thread is told once that its work started (`notify_only`). */
export const reportsStartOnly = (link: SQL) => sql`(
  NOT ${unmovedSummary(link)} AND ${reportModeOf(link)} = 'notify_only'
)`;

/** Whether inputs asked from the web or the API show in the link's thread. */
export const mirrorsInstructions = (link: SQL) =>
  sql`(${link}.mirror_instructions AND NOT ${unmovedSummary(link)})`;

// A turn asked from the web or the API after its thread was linked, with no
// `instruction` row yet, or, `settled`, none past its sends: an answer waits
// for it, a backoff included, so it never goes first. A platform turn has no
// channel; NULL here would make `NOT owesInstruction` drop its answer. A
// cut-off turn's run again repeats an input the thread was shown. A muted link
// is shown no input, so nothing waits for one.
export const owesInstruction = (
  alias: WaitingTurnAlias,
  link: SQL,
  settled = false,
) => {
  const turn = waitingTurnColumns(alias);
  return sql`(
  coalesce(${turn.channel} IN ('web', 'api'), false)
  AND NOT ${turnIsRetry(alias)}
  AND ${turn.createdAt} >= ${link}.created_at
  AND ${mirrorsInstructions(link)}
  AND NOT ${link}.muted
  AND NOT EXISTS (
    SELECT 1 FROM slack_outbox oi
    WHERE oi.dedupe_key = 'instruction:' || ${link}.id || ':' || ${turn.sequence}
      ${settled ? sql`AND oi.status NOT IN ('pending', 'sending')` : sql``}
  )
)`;
};

/** Whether approval cards and questions go to the link's thread. */
export const postsPrompts = (link: SQL) =>
  sql`(${link}.post_prompts AND NOT ${unmovedSummary(link)})`;

const UNCERTAIN_PREFIX = "uncertain:";

// A closed link takes no new row but the notice that one of its own rows
// went uncertain: its last report must not vanish unconfirmed. The share
// lock orders this against closeFinishedLinks.
export async function linkTakesNew(
  tx: Database,
  linkId: string,
  dedupeKey: string,
  kind: string,
): Promise<boolean> {
  const [link] = await tx
    .select({
      closedAt: sessionLinks.closedAt,
      lately: sql<boolean>`${sessionLinks.closedAt} > now() - ${AFTER_TURN_CLOSED_LINK_GRACE}`,
    })
    .from(sessionLinks)
    .where(eq(sessionLinks.id, linkId))
    .for("share");
  if (link === undefined || link.closedAt === null) return true;
  // The line in place of a last report its thread is not shown.
  if (dedupeKey === surfaceToldKey(linkId)) return true;
  // What the thread a code channel's work came from is told of its end.
  if (isCodeChannelEnd(dedupeKey)) return true;
  // A follow-up of an answer stored before the link closed.
  if (
    link.lately &&
    kind === "reply" &&
    dedupeKey.startsWith(`after_turn:${linkId}:`)
  ) {
    return true;
  }
  // The files of such an answer, and the line on those left out.
  if (link.lately && isSentFilesKey(linkId, dedupeKey)) return true;
  const lost = dedupeKey.startsWith(UNCERTAIN_PREFIX)
    ? dedupeKey.slice(UNCERTAIN_PREFIX.length)
    : null;
  if (lost === null || !UUID.test(lost)) return false;
  const [own] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(and(eq(slackOutbox.id, lost), eq(slackOutbox.sessionLinkId, linkId)))
    .limit(1);
  return own !== undefined;
}

const MOVE_BATCH = 500;

/**
 * Moves every `summary` link to the columns that say the same: no turns, no
 * mirrored inputs, no cards. A `full` link needs nothing, the columns'
 * defaults being what it meant. Run at each host start, in batches, since
 * session_links only grows: a moved link is not found again (its
 * `report_mode` is set), and no writer makes a `summary` link.
 */
export async function moveSummaryLinks(db: Database): Promise<number> {
  let moved = 0;
  for (;;) {
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
        UPDATE session_links SET report_mode = 'none',
          mirror_instructions = false, post_prompts = false
        WHERE id IN (
          SELECT id FROM session_links
          WHERE visibility = 'summary' AND report_mode IS NULL
          LIMIT ${MOVE_BATCH}
          -- Waits for a link another writer holds rather than skipping it,
          -- so a short batch means none is left.
          FOR UPDATE
        )
        AND visibility = 'summary' AND report_mode IS NULL
        RETURNING id
      `),
    );
    moved += rows.length;
    if (rows.length < MOVE_BATCH) return moved;
  }
}
