import {
  agentBudgetUrl,
  type BudgetZeroReader,
  budgetReserveNotice,
  budgetZeroNotice,
  type ConversationCallRefusedBy,
  type ConversationId,
  type ConversationInputId,
  type ConversationJudgmentId,
  type ConversationTopicId,
  type ConversationTurnId,
  type ConversationTurnPriorityClass,
  DEFAULT_USER_LOCALE,
  inBudgetTimeZone,
  type SlackNoticeMessage,
  slackNoticeShown,
  slackNoticeText,
  type UserId,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  ConversationTurnSurfaceSubject,
  MentionTurnAttempt,
  MentionTurnLine,
  MentionTurnRetryRequest,
  MentionTurnRetryRequests,
  MentionTurnRetryStore,
  SecretKey,
  StoredSourceSet,
  UnaskedTurnRetryRequests,
  WebInputTurnRetryRequest,
  WebInputTurnRetryRequests,
} from "@werft-ai/platform";
import {
  asWerftNotice,
  MENTION_TURN_CALL_SETTLE_WAIT_MS,
  PERSON_TURN_RUNTIME_SEEN_MS,
  PERSON_TURN_TAKE_MS,
  surfaceEveryoneRow,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { budgetZeroReader } from "../access-control/index.ts";
import {
  countedTries,
  createPostgresConversationRuntimeTokenStore,
  forgetUnansweredInputs,
  inputTexts,
  keepUnansweredInput,
  keptTurnRequest,
  markTurnEndDetail,
  markTurnGaveUp,
  outsideTry,
  placeRefusedTry,
  releaseKeptTurnRequest,
  turnClosedToAsker,
  turnsHeldByToken,
} from "../conversations/index.ts";
import {
  budgetTimeZoneNow,
  closeTurnCalls,
  providerRefusalsOf,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationReplyDedupeKey } from "./conversation-replies.ts";
import { removeMentionLines } from "./muted-lines.ts";
import { turnNoticeLocale } from "./notice-locale.ts";
import {
  MENTION_LATE_NOTICE_KEY_PREFIX,
  MENTION_RESUMED_NOTICE_KEY_PREFIX,
  MENTION_RETRY_NOTICE_KEY_PREFIX,
  MENTION_WAIT_NOTICE_KEY_PREFIX,
  mentionOf,
  receivedAt,
} from "./ports/mentions-waiting.ts";
import { forMemberInside, readByOutsider } from "./read-by-members.ts";
import { channelInside } from "./slack-channel-left.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

export {
  MENTION_LATE_NOTICE_KEY_PREFIX,
  MENTION_RESUMED_NOTICE_KEY_PREFIX,
  MENTION_RETRY_NOTICE_KEY_PREFIX,
  MENTION_WAIT_NOTICE_KEY_PREFIX,
};
const waitNoticeKeyOf = (inputId: SQL) =>
  sql`${MENTION_WAIT_NOTICE_KEY_PREFIX} || ${inputId}::text`;
const lateNoticeKeyOf = (inputId: SQL) =>
  sql`${MENTION_LATE_NOTICE_KEY_PREFIX} || ${inputId}::text`;
const resumedNoticeKeyOf = (inputId: SQL) =>
  sql`${MENTION_RESUMED_NOTICE_KEY_PREFIX} || ${inputId}::text`;
const lineKey: Partial<
  Record<MentionTurnLine, (inputId: ConversationInputId) => string>
> = {
  waiting: (inputId) => `${MENTION_WAIT_NOTICE_KEY_PREFIX}${inputId}`,
  late: (inputId) => `${MENTION_LATE_NOTICE_KEY_PREFIX}${inputId}`,
  resumed: (inputId) => `${MENTION_RESUMED_NOTICE_KEY_PREFIX}${inputId}`,
  retrying: (inputId) => `${MENTION_RETRY_NOTICE_KEY_PREFIX}${inputId}`,
};
/**
 * The mention tries still in their queue `waitMs` after their mention came
 * in whose line on the wait, keyed by `keyOf`, is not written yet. With
 * `runtimeSeen`, only those whose wait a runtime started again lately.
 */
async function waitedPastFor(
  db: Database,
  keyOf: (inputId: SQL) => SQL,
  waitMs: number,
  limit: number,
  at: SQL,
  runtimeSeen = false,
): Promise<ConversationTurnId[]> {
  return rowsOf<{ id: ConversationTurnId }>(
    await db.execute(sql`
      -- One per thread, its earliest: two mentions of a thread that
      -- pass the wait together are told by one line, not two.
      SELECT id FROM (
      SELECT DISTINCT ON (q.topic_id) t.id, t.created_at
      FROM conversation_turns t
      JOIN conversation_turn_queue q ON q.turn_id = t.id
      WHERE q.state = 'queued' AND t.origin = 'm2'
        AND t.slack_installation_id IS NOT NULL
        AND ${receivedAt(sql`q.input_id`)}
          <= ${at} - ${waitMs}::int * interval '1 millisecond'
        ${
          runtimeSeen
            ? sql`AND q.take_by >= ${at} + (q.take_ms - ${PERSON_TURN_RUNTIME_SEEN_MS}::int)
                * interval '1 millisecond'`
            : sql``
        }
        AND ${mentionOf(sql`t.id`)}
        -- One such line per mention; none once its thread was told it is
        -- tried again, which says it is on its way.
        AND NOT EXISTS (SELECT 1 FROM slack_outbox o
          WHERE o.dedupe_key IN (
            ${keyOf(sql`q.input_id`)},
            ${MENTION_RETRY_NOTICE_KEY_PREFIX} || q.input_id::text))
        -- One line per wait of the thread: none while a mention of it
        -- told so is still queued or out.
        AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue w
          JOIN slack_outbox o ON o.dedupe_key = ${keyOf(sql`w.input_id`)}
          WHERE w.topic_id = q.topic_id AND w.ended_at IS NULL
            AND w.input_id <> q.input_id)
      ORDER BY q.topic_id, t.created_at, t.id) first_of_thread
      ORDER BY created_at
      LIMIT ${limit}`),
  ).map((row) => row.id);
}

/**
 * A turn a runtime holds with nothing of it gone out: no decision or task
 * effect, no row but a line about the try. Its answer, or what else it
 * decided, says it is picked up. The pass names a try by it, and `tell` reads
 * it again as it writes the picked-up line, so what went out since the pass
 * chose the try stops the line.
 */
const heldWithNothingOut = sql`q.state = 'leased'
  AND t.decision IS NULL AND t.task_effect IS NULL
  AND NOT EXISTS (SELECT 1 FROM slack_outbox o
    WHERE o.conversation_turn_id = t.id
      AND left(o.dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX.length})
        <> ${MENTION_RETRY_NOTICE_KEY_PREFIX})`;

/**
 * Whether it is known that no runtime is there: none asked in the last minute
 * or holds a turn. False when that cannot be read.
 */
async function noRuntimeThere(db: Database, at: Date): Promise<boolean> {
  try {
    const held = await turnsHeldByToken(db, at);
    const rows = await createPostgresConversationRuntimeTokenStore(db).list();
    return !rows.some(
      (row) =>
        row.revokedAt === null &&
        ((held.get(row.id) ?? 0) > 0 ||
          (row.reportedAt !== null &&
            at.getTime() - row.reportedAt.getTime() <=
              PERSON_TURN_RUNTIME_SEEN_MS)),
    );
  } catch {
    return false;
  }
}

/**
 * A mention turn's tries: where each stands, the lines its thread
 * is told, and the input a next try is written from, an unasked turn's too.
 * Every line goes in the turn's topic thread, with the turn's sources, so a
 * delete stops it. How long a mention has waited is read by the database's
 * clock, as the console's count of late mentions is; `now` stands in for it
 * in a test.
 */
export function createPostgresMentionTurnRetries(
  db: Database,
  secretKey: SecretKey,
  now?: () => Date,
  /** For the link an admin's budget line carries; null, it goes without. */
  consoleOrigin: string | null = null,
): MentionTurnRetryStore &
  MentionTurnRetryRequests &
  WebInputTurnRetryRequests &
  UnaskedTurnRetryRequests {
  const clock = () =>
    now === undefined ? sql`now()` : sql`${now().toISOString()}::timestamptz`;
  return {
    async attemptOf(turnId): Promise<MentionTurnAttempt | null> {
      const [row] = rowsOf<{
        input_id: ConversationInputId;
        attempt: number;
        counted: number | string;
        ended_at: Date | string | null;
        went_out: boolean;
        called: boolean;
        call_in_flight: boolean;
        waited_on_provider: boolean;
        call_too_large: boolean;
        provider_refused: boolean;
        waited_out: boolean;
        agent_inactive: boolean;
        outside_tries: number | string;
        first_tried_at: Date | string | null;
        place_held_ms: number | string | null;
      }>(
        await db.execute(sql`
          SELECT q.input_id, q.attempt, q.ended_at,
            coalesce(cp.waited_on_provider, false) AS waited_on_provider,
            coalesce(cp.call_too_large, false) AS call_too_large,
            EXISTS (SELECT 1 FROM conversation_calls c
              WHERE c.conversation_turn_id = t.id
                AND EXISTS (${providerRefusalsOf(sql`c.connection_id`, sql`c.model`)}
                  AND pr.last_refused_at >= c.started_at)) AS provider_refused,
            ${countedTries(sql`q.input_id`, sql`q.attempt`)} AS counted,
            clock.outside_tries, clock.first_tried_at, clock.place_held_ms,
            (t.decision IS NOT NULL OR t.task_effect IS NOT NULL
              OR EXISTS (SELECT 1 FROM slack_outbox o
                WHERE o.conversation_turn_id = t.id
                  AND left(o.dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX.length})
                    <> ${MENTION_RETRY_NOTICE_KEY_PREFIX})
              -- A call whose report came past the wait counts as one still
              -- out then, whichever pass reads it. Not of a try whose lease
              -- ended or whose engine failed: its calls are closed, by that
              -- end or once the wait is over, and what a provider reports of
              -- one later is its cost alone.
              OR (coalesce(q.outcome ->> 'reason', '')
                  NOT IN ('lease_expired', 'engine_failed')
                AND EXISTS (SELECT 1 FROM conversation_calls c
                  WHERE c.conversation_turn_id = t.id
                    AND c.ended_at > q.ended_at
                      + ${MENTION_TURN_CALL_SETTLE_WAIT_MS} * interval '1 millisecond'))) AS went_out,
            EXISTS (SELECT 1 FROM conversation_calls c
              WHERE c.conversation_turn_id = t.id) AS called,
            EXISTS (SELECT 1 FROM conversation_calls c
              WHERE c.conversation_turn_id = t.id
                AND c.state = 'in_flight') AS call_in_flight,
            -- Queued for a person's wait (not an older slack role's 30 s)
            -- and ended by it: an untaken end at a lease, a seal no key
            -- opens, comes before it.
            coalesce(q.outcome ->> 'reason' = 'not_taken'
              AND q.take_ms >= ${PERSON_TURN_TAKE_MS}
              AND q.ended_at >= q.take_by, false) AS waited_out,
            EXISTS (SELECT 1 FROM agents a
              WHERE a.id = t.agent_id AND a.status <> 'active'
                AND a.deleted_at IS NULL) AS agent_inactive
          FROM conversation_turn_queue q
          JOIN conversation_turns t ON t.id = q.turn_id
          LEFT JOIN conversation_turn_permits cp ON cp.turn_id = t.id
          -- The input's tries up to this one, for those that ended outside
          -- the model: how many, and the time they are given up by. A try
          -- refused a place holds it from when it was queued to when the
          -- try after it was, and counts only after the first counted try.
          -- When a try was queued is its row's creation, by the writer's
          -- clock as its end is: not its take time, which a sweep moves on
          -- while it waits.
          CROSS JOIN LATERAL (
            SELECT count(*) FILTER (WHERE w.outside)::int AS outside_tries,
              min(w.queued_at) FILTER (WHERE NOT w.refused) AS first_tried_at,
              (extract(epoch FROM coalesce(sum(w.next_at - w.queued_at)
                FILTER (WHERE w.refused AND w.queued_at > w.first_counted),
                interval '0')) * 1000)::bigint AS place_held_ms
            FROM (
              SELECT v.*,
                lead(v.queued_at) OVER (ORDER BY v.attempt) AS next_at,
                min(v.queued_at) FILTER (WHERE NOT v.refused)
                  OVER () AS first_counted
              FROM (
                SELECT c.attempt, c.created_at AS queued_at,
                  coalesce(${placeRefusedTry(sql`cp2`)}, false) AS refused,
                  coalesce(${outsideTry(sql`ct2`)}, false) AS outside
                FROM conversation_turn_queue c
                LEFT JOIN conversation_turn_permits cp2
                  ON cp2.turn_id = c.turn_id
                LEFT JOIN conversation_turns ct2 ON ct2.id = c.turn_id
                WHERE c.input_id = q.input_id AND c.attempt <= q.attempt) v
            ) w
          ) clock
          WHERE q.turn_id = ${turnId}::uuid AND t.origin = 'm2'
            -- A try an emergency stop ended, read whenever: none follows it.
            AND (q.outcome IS NULL
              OR q.outcome ->> 'reason' IS DISTINCT FROM 'emergency_stopped')`),
      );
      if (row === undefined) return null;
      return {
        inputId: row.input_id,
        attempt: Number(row.attempt),
        counted: Number(row.counted),
        outsideTries: Number(row.outside_tries),
        firstTriedAt:
          row.first_tried_at === null ? null : new Date(row.first_tried_at),
        placeHeldMs: Number(row.place_held_ms ?? 0),
        endedAt: row.ended_at === null ? null : new Date(row.ended_at),
        wentOut: row.went_out,
        called: row.called,
        callInFlight: row.call_in_flight,
        waitedOnProvider: row.waited_on_provider,
        callTooLarge: row.call_too_large,
        providerRefused: row.provider_refused,
        waitedOut: row.waited_out,
        agentInactive: row.agent_inactive,
      };
    },

    async tell(turnId, line: MentionTurnLine, slackUserId?: string) {
      // A line a try ends on, with no try again: the turn's one line.
      const keyOfInput = lineKey[line];
      const last = keyOfInput === undefined;
      const reader = {
        installationId: sql`t.slack_installation_id`,
        channelId: sql`tp.slack_channel_id`,
        slackUserId: sql`t.slack_subject ->> 'slackUserId'`,
        judgedKind: sql`t.slack_subject #>> '{subject,surface,slack_user_kind}'`,
      };
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        sources: StoredSourceSet | null;
        installation_id: string | null;
        channel_id: string | null;
        thread_ts: string | null;
        slack_app_id: string | null;
        locale: UserLocale | null;
        input_id: ConversationInputId | null;
        refused_by: ConversationCallRefusedBy | null;
        unknown_price_too: boolean;
        budget_short: boolean;
        budget_held: boolean;
        unasked_root: boolean;
        budget_zero_reader: BudgetZeroReader | null;
        budget_tellable: boolean;
        stopped: boolean;
        engaged: boolean;
        engaged_reply: boolean;
        queued: boolean;
        leased: boolean;
        rollout: string;
        caller_id: string | null;
        top_level: boolean;
        outsider: boolean;
        for_member: boolean;
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.sources,
            t.slack_installation_id AS installation_id,
            tp.slack_channel_id AS channel_id,
            tp.slack_thread_ts AS thread_ts,
            (SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = t.slack_installation_id
                AND sa.agent_id = t.agent_id) AS slack_app_id,
            ${turnNoticeLocale(
              sql`t`,
              slackUserId === undefined
                ? sql`u.locale`
                : sql`(SELECT told.locale FROM linked_accounts la
                    JOIN users told ON told.id = la.user_id
                    WHERE la.workspace_id = t.workspace_id
                      AND la.provider = 'slack' AND la.status = 'active'
                      AND la.external_tenant = tp.slack_team_id
                      AND la.external_user_id = ${slackUserId}
                    LIMIT 1)`,
            )} AS locale,
            q.input_id,
            CASE WHEN p.refusal = 'budget' THEN p.refused_by END AS refused_by,
            coalesce(p.refusal = 'budget' AND p.unknown_price_too, false)
              AS unknown_price_too,
            coalesce(p.refusal = 'budget' AND p.refused_by = 'budget'
              AND p.refused_reserve_cost_usd IS NOT NULL, false)
              AS budget_short,
            coalesce(p.refused_budget_held, false) AS budget_held,
            coalesce(p.root_kind = 'none', false) AS unasked_root,
            CASE WHEN p.refused_by IS NOT NULL
              AND t.requester_kind = 'user'
            THEN ${budgetZeroReader(
              db,
              sql`t.workspace_id`,
              sql`t.agent_id`,
              sql`u.id`,
            )} END AS budget_zero_reader,
            -- Why a budget refused is said only where the workspace alone
            -- reads, to a turn someone asked: the agent's own turn has no one.
            (${channelInside(
              sql`t.slack_installation_id`,
              sql`tp.slack_channel_id`,
            )}
              AND t.requester_kind <> 'slack_user') AS budget_tellable,
            (coalesce(q.outcome ->> 'reason' = 'emergency_stopped', false)
              -- Or the channel stopped since the try ended (the stop's
              -- notice stays after it is on again), its line not yet written.
              OR EXISTS (SELECT 1 FROM slack_outbox o
                WHERE o.kind = 'emergency_stop_notice'
                  -- Not a cancelled task's line, which is in its thread.
                  AND o.thread_ts = ''
                  AND o.agent_id = t.agent_id
                  AND o.channel_id = tp.slack_channel_id
                  -- The same channel id in another Slack team is another channel.
                  AND (SELECT team_id FROM slack_installations WHERE id = o.installation_id)
                    = (SELECT team_id FROM slack_installations WHERE id = t.slack_installation_id)
                  AND o.created_at >= t.ended_at)) AS stopped,
            EXISTS (SELECT 1 FROM conversation_engagements e
              WHERE e.conversation_turn_id = t.id AND e.kind = 'mention') AS engaged,
            EXISTS (SELECT 1 FROM conversation_judgments j
              WHERE j.turn_id = t.id AND j.grade = 'm1_engaged') AS engaged_reply,
            coalesce(q.state = 'queued', false) AS queued,
            coalesce(q.state = 'leased', false) AS leased,
            (SELECT a.conversation_rollout FROM agents a
              WHERE a.id = t.agent_id) AS rollout,
            t.slack_subject ->> 'slackUserId' AS caller_id,
            EXISTS (SELECT 1 FROM conversation_engagements e
              WHERE e.conversation_turn_id = t.id
                AND e.ts = tp.slack_thread_ts) AS top_level,
            ${readByOutsider(reader)} AS outsider,
            ${forMemberInside(reader)} AS for_member
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          LEFT JOIN users u
            ON t.requester_kind = 'user' AND u.id::text = t.requester_id
          LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
          LEFT JOIN conversation_turn_permits p ON p.turn_id = t.id
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'`),
      );
      if (
        turn === undefined ||
        turn.installation_id === null ||
        turn.slack_app_id === null ||
        turn.channel_id === null ||
        !turn.thread_ts ||
        (!last && turn.input_id === null)
      ) {
        return "no_thread";
      }
      // A try an emergency stop ended, read by its pass before the stop,
      // says nothing, the channel on again or not; nor does a last line of
      // a try whose mention another pass moved to the next try, nor a
      // waiting or late line of one out of its queue since: its answer may be
      // next; nor a resumed line of one no runtime holds now.
      // A person's reply the agent chose to answer is told its budget's
      // refusal as a mention is; an overheard post's turn, nothing.
      if (
        turn.stopped ||
        (line !== "retrying" &&
          !turn.engaged &&
          !(line === "budget" && turn.engaged_reply)) ||
        ((line === "waiting" || line === "late") && !turn.queued) ||
        (line === "resumed" && !turn.leased) ||
        // Never queued as the rollout went down: its lowering's to tell.
        (line === "unfinished" && turn.rollout !== "on")
      ) {
        return "silent";
      }
      const budgetUrl = agentBudgetUrl(consoleOrigin, turn.agent_id);
      const zeroNotice =
        line === "budget" && turn.refused_by === "budget_zero"
          ? budgetZeroNotice(
              turn.budget_tellable && !turn.outsider
                ? turn.budget_zero_reader
                : null,
              budgetUrl,
            )
          : null;
      // A model of unknown price, which no budget limit lifts, else the
      // call's reserve alone when only that took the account over its line,
      // or other calls holding what it needed,
      // else the agent's account, which every call is held on, with the
      // unknown price beside it when it refused the call too.
      const short =
        line === "budget" && turn.budget_short && !turn.unknown_price_too;
      const direct = turn.channel_id.startsWith("D");
      // That its provider refused, or that an admin may be told, is the
      // company's alone to read: in a channel, said only if members alone read
      // it as the line is sent.
      const forMembers: SlackNoticeMessage | null =
        direct || !turn.for_member
          ? null
          : line === "provider_refused"
            ? "mentionProviderRefused"
            : line === "expired"
              ? "mentionExpired"
              : null;
      const text: SlackNoticeMessage =
        line === "waiting"
          ? "mentionWaiting"
          : line === "late"
            ? "mentionLate"
            : line === "resumed"
              ? "mentionResumed"
              : line === "retrying"
                ? "mentionRetrying"
                : line === "failed"
                  ? "mentionFailed"
                  : line === "too_large"
                    ? "mentionTooLarge"
                    : line === "provider_refused"
                      ? direct && turn.for_member
                        ? "mentionProviderRefused"
                        : "mentionExpiredShort"
                      : line === "expired"
                        ? !direct || turn.outsider
                          ? "mentionExpiredShort"
                          : "mentionExpired"
                        : line === "unfinished"
                          ? "mentionUnfinished"
                          : line === "author_unconfirmed"
                            ? "authorUnconfirmed"
                            : line === "agent_inactive"
                              ? "agentInactive"
                              : zeroNotice
                                ? zeroNotice.message
                                : turn.refused_by === "unknown_price_tokens"
                                  ? "unknownPriceTokens"
                                  : short
                                    ? budgetReserveNotice(
                                        turn.budget_tellable && !turn.outsider,
                                        turn.unasked_root,
                                        turn.budget_held,
                                      )
                                    : !turn.budget_tellable || turn.outsider
                                      ? "budgetUntold"
                                      : turn.unknown_price_too
                                        ? "budgetAccountAgentAndUnknownPrice"
                                        : "budgetAccountAgent";
      // A bot reads no message of its own: one that called is told nothing of
      // a wait that ran out or of no budget at all, and the rest in the thread.
      const readerId = slackUserId ?? turn.caller_id;
      if (
        !direct &&
        readerId === null &&
        (line === "expired" || zeroNotice !== null)
      ) {
        return "silent";
      }
      const toCaller =
        !direct && readerId !== null && slackNoticeShown(text).to === "one";
      // The last line is the turn's one line, as its answer would be. Of the
      // others who asked in it, each is told alone, or all by one line.
      const own = conversationReplyDedupeKey(turnId);
      const dedupeKey =
        turn.input_id !== null && keyOfInput !== undefined
          ? keyOfInput(turn.input_id)
          : slackUserId !== undefined && !toCaller
            ? `${own}:everyone`
            : readerId === turn.caller_id
              ? own
              : `${own}:${readerId}`;
      // A used-up budget's line in a DM is its reader's alone too; in a
      // channel thread others read it, so it carries no link.
      const link_url =
        zeroNotice?.link_url ??
        (text.startsWith("budgetAccountAgent") &&
        turn.budget_zero_reader?.role === "admin" &&
        direct
          ? budgetUrl
          : undefined);
      const locale = turn.locale ?? DEFAULT_USER_LOCALE;
      // A budget line lifts on the next 1st of the month under way.
      const lift = line === "budget" ? await budgetTimeZoneNow(db) : null;
      const { slack_app_id, installation_id, channel_id, thread_ts } = turn;
      const enqueue = (
        store: ReturnType<typeof createPostgresSlackOutboxStore>,
      ) =>
        store.enqueue({
          workspaceId: turn.workspace_id,
          agentId: turn.agent_id,
          appId: slack_app_id,
          installationId: installation_id,
          kind: toCaller ? "notice" : "conversation_reply",
          channelId: channel_id,
          // A line only its person sees, in a thread nothing is in yet,
          // shows nowhere they look: beside the mention then.
          threadTs: toCaller && turn.top_level ? "" : thread_ts,
          surfaceUserId: toCaller ? readerId : null,
          sessionLinkId: null,
          sessionId: null,
          body: asWerftNotice({
            tells: text,
            text: inBudgetTimeZone(
              slackNoticeText(locale, {
                ...zeroNotice,
                message: text,
              }),
              lift?.timeZone,
              lift?.liftsOn,
            ),
            locale,
            ...(line === "agent_inactive" && { under_stop: "only" as const }),
            ...(forMembers !== null && {
              for_members: slackNoticeText(locale, { message: forMembers }),
            }),
            ...(link_url === undefined ? {} : { link_url }),
          }),
          dedupeKey,
          sources: toCaller ? null : turn.sources,
          // No notice row is a turn's.
          ...(toCaller ? {} : { conversationTurnId: turnId }),
        });
      const everyone = toCaller
        ? surfaceEveryoneRow({
            workspaceId: turn.workspace_id,
            agentId: turn.agent_id,
            appId: slack_app_id,
            installationId: installation_id,
            channelId: channel_id,
            threadTs: thread_ts,
            sessionLinkId: null,
            sessionId: null,
            body: { tells: text, locale },
            dedupeKey,
          })
        : null;
      // Before its caller's: a pass that fails between the two writes both.
      if (everyone !== null) {
        await createPostgresSlackOutboxStore(db).enqueue(everyone);
      }
      // The picked-up line is read again as it is written, its turn locked
      // against a decision: the pass chose it before, and its answer may have
      // gone out since, which says it was picked up.
      const enqueued =
        line === "resumed"
          ? await db.transaction(async (tx) => {
              const [still] = rowsOf<{ id: string }>(
                await tx.execute(sql`
                  SELECT t.id FROM conversation_turns t
                  JOIN conversation_turn_queue q ON q.turn_id = t.id
                  WHERE t.id = ${turnId}::uuid AND ${heldWithNothingOut}
                  FOR SHARE OF t`),
              );
              return still === undefined
                ? "silent"
                : enqueue(createPostgresSlackOutboxStore(tx));
            })
          : await enqueue(createPostgresSlackOutboxStore(db));
      // After its last line is written, so that does not wait on this.
      if (line === "expired" && turn.input_id !== null) {
        await removeMentionLines(db, turn.input_id);
      }
      if (enqueued === "silent") return "silent";
      return enqueued === "enqueued" ? "enqueued" : "duplicate";
    },

    async closeCalls(turnId) {
      await db.transaction((tx) => closeTurnCalls(tx, [turnId]));
    },

    async letGo(turnId) {
      await releaseKeptTurnRequest(db, turnId);
    },

    async keepUnanswered(turnId, at) {
      await keepUnansweredInput(db, turnId, at);
    },

    forgetUnanswered(at, limit) {
      return forgetUnansweredInputs(db, at, limit);
    },

    async gaveUp(turnId) {
      await markTurnGaveUp(db, turnId);
    },

    async providerRefused(turnId) {
      await markTurnEndDetail(db, turnId, "provider_refused");
    },

    async requesterRefused(turnId, refusal) {
      await markTurnEndDetail(db, turnId, refusal);
    },

    async unaskedRequestOf(turnId) {
      const [turn] = rowsOf<{
        judgment_id: ConversationJudgmentId;
        priority_class: ConversationTurnPriorityClass;
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        topic_id: ConversationTopicId;
        team_id: string;
        channel_id: string;
        target_ts: string;
        input_id: ConversationInputId;
        attempt: number;
      }>(
        await db.execute(sql`
          SELECT j.id AS judgment_id, q.priority_class, t.workspace_id,
            t.agent_id, t.conversation_id, t.topic_id,
            j.slack_team_id AS team_id, j.slack_channel_id AS channel_id,
            j.target_ts, q.input_id, q.attempt
          FROM conversation_judgments j
          JOIN conversation_turns t ON t.id = j.turn_id
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          WHERE j.turn_id = ${turnId}::uuid AND j.answer IS NULL
            AND j.target_ts IS NOT NULL AND t.topic_id IS NOT NULL
            -- A By The Way question's turn goes to its work instead.
            AND q.priority_class IN ('engaged', 'overheard')`),
      );
      if (turn === undefined) return null;
      const text = await keptTurnRequest(db, secretKey, turnId);
      if (text === null) return null;
      return {
        judgmentId: turn.judgment_id,
        priorityClass: turn.priority_class,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        teamId: turn.team_id,
        channelId: turn.channel_id,
        target: { inputId: turn.input_id, ts: turn.target_ts },
        text,
        // The try it follows holds them: the issue takes them from it.
        sources: [],
        attempt: Number(turn.attempt),
      };
    },

    async waitedPast(waitMs, limit) {
      // "I'll answer soon" is not said while no runtime is there to.
      if (await noRuntimeThere(db, now?.() ?? new Date())) return [];
      return waitedPastFor(db, waitNoticeKeyOf, waitMs, limit, clock());
    },

    latePast(waitMs, limit) {
      // With none there, the line to the caller is what is said instead.
      return waitedPastFor(db, lateNoticeKeyOf, waitMs, limit, clock(), true);
    },

    async takenAfterLate(limit) {
      return rowsOf<{ id: ConversationTurnId }>(
        await db.execute(sql`
          SELECT t.id FROM conversation_turns t
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          WHERE t.origin = 'm2'
            AND t.slack_installation_id IS NOT NULL AND ${mentionOf(sql`t.id`)}
            AND EXISTS (SELECT 1 FROM slack_outbox o
              WHERE o.dedupe_key = ${lateNoticeKeyOf(sql`q.input_id`)})
            AND NOT EXISTS (SELECT 1 FROM slack_outbox o
              WHERE o.dedupe_key = ${resumedNoticeKeyOf(sql`q.input_id`)})
            AND ${heldWithNothingOut}
          ORDER BY t.created_at, t.id
          LIMIT ${limit}`),
      ).map((row) => row.id);
    },

    async requestOf(
      turnId,
    ): Promise<MentionTurnRetryRequest | "moved" | "off" | null> {
      // The kept input before the mention: a pass that writes the next try
      // moves the mention before it lets the input go, so an input another
      // pass let go is read here as a moved mention, not as one gone.
      const text = await keptTurnRequest(db, secretKey, turnId);
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        topic_id: ConversationTopicId;
        slack_installation_id: string;
        requester_id: string;
        slack_subject: ConversationTurnSurfaceSubject | null;
        input_id: ConversationInputId;
        attempt: number;
        team_id: string | null;
        channel_id: string | null;
        ts: string | null;
        rollout: string;
        carried_authors: (string | null)[];
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            t.slack_installation_id, t.requester_id, t.slack_subject,
            -- A mention it carries is engaged by it as a reply.
            ARRAY(SELECT CASE WHEN post.author_kind = 'slack_user'
                THEN post.author_id END
              FROM conversation_engagements c
              LEFT JOIN slack_post_authors post
                ON (post.workspace_id, post.team_id, post.channel_id, post.ts)
                  = (c.workspace_id, c.team_id, c.channel_id, c.ts)
              WHERE c.conversation_turn_id = t.id AND c.kind = 'reply'
              ORDER BY c.ts) AS carried_authors,
            q.input_id, q.attempt, e.team_id, e.channel_id, e.ts,
            a.conversation_rollout AS rollout
          FROM conversation_turns t
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          JOIN agents a ON a.id = t.agent_id
          LEFT JOIN conversation_engagements e
            ON e.conversation_turn_id = t.id AND e.kind = 'mention'
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.requester_kind = 'user'
            AND t.slack_installation_id IS NOT NULL
            AND t.topic_id IS NOT NULL`),
      );
      if (turn === undefined) return null;
      if (
        turn.team_id === null ||
        turn.channel_id === null ||
        turn.ts === null
      ) {
        return "moved";
      }
      // As a first mention is taken only under it, and from those let in.
      if (turn.rollout !== "on" || (await turnClosedToAsker(db, turnId))) {
        return "off";
      }
      if (text === null) return null;
      return {
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        installationId: turn.slack_installation_id,
        message: {
          teamId: turn.team_id,
          channelId: turn.channel_id,
          ts: turn.ts,
        },
        requesterUserId: turn.requester_id,
        written: [],
        text,
        surfaceSubject: turn.slack_subject,
        inputId: turn.input_id,
        attempt: Number(turn.attempt),
        carriedAuthors: turn.carried_authors,
      } as MentionTurnRetryRequest;
    },

    async webRequestOf(
      turnId,
    ): Promise<WebInputTurnRetryRequest | "moved" | "off" | null> {
      // The text from the input's own turn row, where it was taken: a web
      // input is kept as written, so no sealed copy is held for a next try.
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        topic_id: ConversationTopicId;
        requester_id: UserId;
        input_id: ConversationInputId;
        attempt: number;
        written: number;
        rollout: string;
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            t.requester_id, q.input_id, q.attempt,
            a.conversation_rollout AS rollout,
            (SELECT count(*)::int FROM conversation_turns n
              WHERE n.topic_id = t.topic_id AND n.origin = 'm2'
                AND n.sources @> jsonb_build_object('direct',
                  jsonb_build_array(jsonb_build_object('input_id', q.input_id::text))))
              AS written
          FROM conversation_turns t
          JOIN conversation_turn_queue q ON q.turn_id = t.id
          JOIN agents a ON a.id = t.agent_id
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.requester_kind = 'user'
            AND t.slack_installation_id IS NULL`),
      );
      if (turn === undefined) return null;
      // Each try is the input's next turn: one whose attempt is not how many
      // there are has a try after it.
      if (Number(turn.written) !== Number(turn.attempt)) return "moved";
      if (turn.rollout !== "on") return "off";
      const text = (await inputTexts(db, [turn.input_id])).get(turn.input_id);
      if (text === undefined) return null;
      return {
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        inputId: turn.input_id,
        requesterUserId: turn.requester_id,
        text,
        attempt: Number(turn.attempt),
      };
    },

    async webRequeueOf(
      turnId,
    ): Promise<WebInputTurnRetryRequest | "off" | null> {
      // Read with no queue row: the input from the turn's one source, and
      // the attempt from how many of the input's turns came up to it.
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        conversation_id: ConversationId;
        topic_id: ConversationTopicId;
        requester_id: UserId;
        input_id: ConversationInputId | null;
        attempt: number;
        rollout: string;
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            t.requester_id, a.conversation_rollout AS rollout,
            t.sources -> 'direct' -> 0 ->> 'input_id' AS input_id,
            (SELECT count(*)::int FROM conversation_turns n
              WHERE n.topic_id = t.topic_id AND n.origin = 'm2'
                AND n.sources @> jsonb_build_object('direct',
                  jsonb_build_array(jsonb_build_object('input_id',
                    t.sources -> 'direct' -> 0 ->> 'input_id')))
                AND n.created_at <= t.created_at)
              AS attempt
          FROM conversation_turns t
          JOIN agents a ON a.id = t.agent_id
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.requester_kind = 'user'
            AND t.slack_installation_id IS NULL`),
      );
      if (turn === undefined || turn.input_id === null) return null;
      const inputId = turn.input_id;
      const text = (await inputTexts(db, [inputId])).get(inputId);
      if (text === undefined) return null;
      if (turn.rollout !== "on") return "off";
      return {
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        inputId,
        requesterUserId: turn.requester_id,
        text,
        attempt: Number(turn.attempt),
      };
    },
  };
}
