import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserId,
} from "@werft-ai/contracts";
import {
  approvalStageKeyPrefix,
  approvalWaitDedupeKey,
  type SurfaceApprovalCalls,
  type SurfaceOutboxBody,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { approvalDmRecipientHolds } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox } from "../schema.ts";
import {
  type ApprovalWaitDmWords,
  type ApprovalWaitNotice,
  type ApprovalWaitNotices,
  answerableInParkedTurn,
  type Expression,
  expression,
  parkedGroupWaits,
  sessionOver,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { linkDetached } from "./detached-threads.ts";
import { personNoticeBody } from "./person-notices.ts";
import { channelNotWaiting } from "./slack-channel-left.ts";

// The parked turn an approval wait's row is about, from its key.
const turnOf = (row: SQL) => sql`split_part(${row}.dedupe_key, ':', 2)::bigint`;

/**
 * An approval wait's row (approvalWaitDedupeKey) goes while its group still
 * waits: a parked request of the turn unanswered, and the session paused by
 * the platform on it, not by a person. The expiry's line is written once the
 * group waits no more, so it goes regardless. A direct message also needs its
 * person still the agent's manager (or, told as the requester, still a member)
 * with the Slack account it goes to still linked; whether they are in the
 * private channels of the work (`member_of`) the sender asks Slack before it
 * goes.
 */
const approvalWaits = (db: Database, row: SQL) => sql`(
  ${row}.dedupe_key ~ '^approval_wait:[0-9]+:[a-z0-9_]+:[0-9a-f-]{36}(:|$)'
  AND (split_part(${row}.dedupe_key, ':', 3) = 'expired' OR ${parkedGroupWaits(
    sql`${row}.session_id`,
    turnOf(row),
  )})
  AND (${row}.kind <> 'approval_dm' OR ${approvalDmRecipientHolds(db, row)})
)`;

/**
 * Whether a call already sent (`called`) still holds: a request of its turn
 * takes an answer, past its expiry and under a person's pause too, its session
 * is neither closed nor hidden, and the person of a direct message may still
 * give it.
 */
const approvalCallStands = (db: Database, row: Expression) => sql`(
  NOT ${sessionOver(expression(sql`${row}.session_id`))}
  AND EXISTS (${answerableInParkedTurn(db, turnOf(row), sql`${row}.session_id`)})
  AND (${row}.kind <> 'approval_dm' OR ${approvalDmRecipientHolds(db, row)})
)`;

/**
 * Whether the thread has a later line of the same wait: one stands at a time.
 * A `sent` one is taken down once the later one is up, one still to go is left
 * out for it.
 */
export const approvalToldSince = (row: SQL, sent: boolean) => sql`(
  ${row}.session_link_id IS NOT NULL
  AND ${row}.dedupe_key LIKE 'approval_wait:%'
  AND EXISTS (
    SELECT 1 FROM slack_outbox later
    WHERE later.session_id = ${row}.session_id
      AND later.session_link_id = ${row}.session_link_id
      AND later.seq > ${row}.seq
      AND ${
        sent
          ? sql`later.status = 'sent'`
          : sql`later.status NOT IN ('failed', 'uncertain')`
      }
      AND starts_with(later.dedupe_key,
        concat('approval_wait:', split_part(${row}.dedupe_key, ':', 2), ':')))
)`;

/** Whether an approval wait's row, `sent` or still to go, holds. */
export const approvalRowHolds = (
  db: Database,
  row: Expression,
  sent: boolean,
) => sql`(${sent ? approvalCallStands(db, row) : approvalWaits(db, row)}
  AND NOT ${approvalToldSince(row, sent)})`;

/**
 * The outbox row `row` is a thread's line of an approval wait that ended with
 * no word from Slack that it is up, for any reason but an emergency stop, and
 * nobody was turned to in its place yet.
 */
const lostLine = (row: SQL) => sql`(
  ${row}.status IN ('failed', 'uncertain')
  AND ${row}.session_link_id IS NOT NULL
  AND ${row}.error_code IS DISTINCT FROM ${TURN_EMERGENCY_STOPPED_REASON}
  AND ${row}.body ->> 'moved_to_dm' IS NULL)`;

/**
 * Takes up the group's stage: `untold` with no row of it yet; `lost` when its
 * thread's line never got there, once, for its people to be told in direct
 * messages; else `told`, however its thread changes after.
 */
export async function takeApprovalStage(
  tx: Database,
  at: Omit<ApprovalWaitNotice, "said">,
): Promise<"untold" | "told" | "lost"> {
  const ofStage = and(
    eq(slackOutbox.sessionId, at.sessionId),
    sql`starts_with(${slackOutbox.dedupeKey}, ${approvalStageKeyPrefix(at.turnRowId, at.stage)})`,
  );
  const lost = await tx
    .update(slackOutbox)
    .set({
      body: sql`${slackOutbox.body} || jsonb_build_object('moved_to_dm', true)`,
    })
    .where(and(ofStage, lostLine(sql.raw('"slack_outbox"'))))
    .returning({ id: slackOutbox.id });
  if (lost.length > 0) return "lost";
  const [row] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(ofStage)
    .limit(1);
  return row === undefined ? "untold" : "told";
}

/** SQL: the line that the turn's group expired is lost (`lostLine`). */
export const approvalExpiryLost: ApprovalWaitNotices["expiryLost"] = ({
  sessionId,
  turnRowId,
}) => sql`EXISTS (
  SELECT 1 FROM slack_outbox o
  WHERE o.session_id = ${sessionId}
    AND starts_with(o.dedupe_key, concat('approval_wait:', ${turnRowId}, ':expired:'))
    AND ${lostLine(sql.raw("o"))})`;

// Whether the thread's channel takes a line now: Slack still has it, it waits
// for no approval, and the thread is still its session's.
async function takesLine(tx: Database, linkId: string): Promise<boolean> {
  const rows = rowsOf<{ one: number }>(
    await tx.execute(sql`
      SELECT 1 AS one FROM session_links l
      CROSS JOIN LATERAL (SELECT l.installation_id, l.channel_id, l.session_id,
        'failure_notice'::text AS kind) o
      WHERE l.id = ${linkId}::uuid AND NOT ${linkDetached()}
        AND ${channelNotWaiting(sql.raw("o"))}`),
  );
  return rows.length > 0;
}

// A line of the session's thread, by who it is for; "no_thread" for a session
// with none to take it (started from the web or the API, or its thread muted
// or closed, or its channel gone or waiting for approval).
async function enqueueLine(
  tx: Database,
  input: ApprovalWaitNotice,
  to: {
    userId?: UserId | undefined;
    body?: Pick<SurfaceOutboxBody, "called" | "calls">;
  },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  const link = await sessionNoticeThread(tx, input.sessionId);
  if (!link || !(await takesLine(tx, link.id))) return "no_thread";
  const locale = link.locale ?? DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: { ...input.said(locale), locale, ...to.body },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        ...(to.userId === undefined ? {} : { userId: to.userId }),
        sessionLinkId: link.id,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

// The expiry's words stay: nothing after it takes them back.
const calledAt = (stage: ApprovalWaitNotice["stage"]) =>
  stage === "expired" ? {} : { called: true as const };

const channelRefs = (
  channels: readonly { agentId: string; channelId: string }[],
) =>
  channels.map((channel) => ({
    agent_id: channel.agentId,
    channel_id: channel.channelId,
  }));

/**
 * The line in the session's thread that its parked turn waits on its person,
 * or on nobody Slack knows, once per group and stage. In the caller's
 * transaction.
 */
export const enqueueApprovalWaitLine: ApprovalWaitNotices["line"] = (
  tx,
  input,
) => enqueueLine(tx, input, { userId: input.recipient?.userId });

/**
 * The line in the session's thread that calls people to its parked turn, once
 * per group and stage. Who of them the channel has is read as it is sent. In
 * the caller's transaction.
 */
export const enqueueApprovalCall: ApprovalWaitNotices["call"] = async (
  tx,
  input,
) => {
  const people: SurfaceApprovalCalls["people"] = [];
  for (const { userId, slackUserId, name, as, locale } of input.people) {
    const to = { workspaceId: input.workspaceId, userId, locale };
    people.push({
      user_id: userId,
      slack_user_id: slackUserId,
      name,
      as,
      dm: { ...(await dmWords(tx, to, input.dm)), locale },
    });
  }
  return enqueueLine(tx, input, {
    body: {
      ...calledAt(input.stage),
      calls: { people, kept_to: channelRefs(input.keptTo) },
    },
  });
};

const dmWords = async (
  tx: Database,
  to: Parameters<typeof personNoticeBody>[1],
  words: ApprovalWaitDmWords,
): Promise<Omit<SurfaceApprovalCalls["people"][number]["dm"], "locale">> =>
  typeof words === "function"
    ? words(to.locale)
    : {
        tells: "approvalCallDm",
        ...(await personNoticeBody(tx, to, words)),
      };

/**
 * The direct message to one approver that the turn waits on them, from the
 * agent's app in the Slack account linked to them (`subject`); once per
 * group, stage and person. In the caller's transaction.
 */
export async function enqueueApprovalWaitDm(
  tx: Database,
  input: Parameters<ApprovalWaitNotices["dm"]>[1],
): Promise<"enqueued" | "duplicate" | "no_app"> {
  const [app] = await tx
    .select({ slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, input.subject.installationId))
    .limit(1);
  if (!app) return "no_app";
  const { locale } = input;
  const to = {
    workspaceId: input.workspaceId,
    userId: input.recipient.userId,
    locale,
  };
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      slackAppId: app.slackAppId,
      installationId: input.subject.installationId,
      ...surfaceOutboxSaid({
        kind: "approval_dm",
        body: {
          ...(await dmWords(tx, to, input.dm)),
          locale,
          approver_as: input.recipient.as,
          ...calledAt(input.stage),
          ...(input.memberOf.length === 0
            ? {}
            : {
                member_of: {
                  user_id: input.recipient.userId,
                  channels: channelRefs(input.memberOf),
                },
              }),
        },
      }),
      channelId: input.subject.slackUserId,
      threadTs: "",
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: null,
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        userId: input.recipient.userId,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}
