import {
  type BudgetMissed,
  budgetMissedSaid,
  type ConversationTopicId,
  DEFAULT_USER_LOCALE,
  type SlackNoticeMessage,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import type { FollowUpChainHold } from "@werft-ai/contracts/follow-ups";
import {
  asWerftNotice,
  type FollowUpAskedBy,
  type FollowUpLine,
  type FollowUpRecord,
  type FollowUpStore,
  type FollowUpWake,
  type FollowUpWakeInput,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  budgetEndOfWokenTurn,
  createPostgresFollowUpStore,
  type FollowUpMissed,
  followUpMissed,
  lockFollowUpThread,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelTimeOfThread, threadTimeOpen } from "../waits/index.ts";
import { budgetMissedWhy } from "./budget-missed.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./mention-turn-retries.ts";
import { noticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { slackUserOf } from "./wait-notices.ts";

/** One "server was down" line per follow-up. */
export const followUpDownKey = (followUpId: string) =>
  `follow-up-down:${followUpId}`;

/**
 * One "cancelled" line per follow-up. Under the retry line's prefix, so it is
 * not read as something that went out of the turn that wrote it.
 */
export const followUpCancelledKey = (followUpId: string) =>
  `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-cancelled:${followUpId}`;

/**
 * One "paused" line per arming turn, however often it sets: under the retry
 * line's prefix as the cancelled one is.
 */
export const followUpHeldKey = (armedTurnId: string) =>
  `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-held:${armedTurnId}`;

/** One "not done, for the budget" line per follow-up, under the same prefix. */
export const followUpMissedKey = (followUpId: string) =>
  `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-missed:${followUpId}`;

const HELD_LINES = {
  thread_quiet: "followUpHeldQuiet",
  waits_for_person: "followUpHeldSame",
} as const satisfies Record<FollowUpChainHold, string>;

type Followed = Pick<
  FollowUpRecord,
  "workspaceId" | "agentId" | "topicId" | "armedTurnId"
> & {
  /** Whose language the line takes where the agent has none of its own. */
  askedBy?: FollowUpAskedBy;
};

type Said = ({ message: SlackNoticeMessage } | { missed: BudgetMissed }) & {
  dedupeKey: string;
  /** The Slack user it calls; none when left out. */
  calls?: string | null;
  /** What its words rest on, when they are not all Werft's own. */
  sources?: StoredSourceSet | null;
};

/**
 * The follow-ups as their thread hears of them: each cancel by its agent's
 * turn, each held for a person and each the server let pass or the agent's
 * budget did not take leaves its grey line there with the change, both or
 * neither, as no turn may say it. A set takes the place of the time the
 * thread's session has for the same person.
 */
export function createPostgresToldFollowUps(db: Database): FollowUpStore & {
  /** Ends the time the thread's session has for `askedBy`; false for none. */
  cancelInSession(
    thread: { agentId: string; topicId: ConversationTopicId },
    askedBy: FollowUpAskedBy,
  ): Promise<boolean>;
} {
  return {
    ...createPostgresFollowUpStore(db),
    armAtomic: (input) =>
      db.transaction(async (tx) => {
        const armed = await createPostgresFollowUpStore(tx).armAtomic(input);
        if (armed.outcome !== "armed") return armed;
        const { followUp } = armed;
        if (input.hold !== null) {
          const line = await lineOfThread(tx, followUp);
          if (line !== null) await held(tx, followUp, line, input.hold);
          return armed;
        }
        const inSession = await cancelTimeOfThread(tx, followUp, input.askedBy);
        return inSession === null || armed.replacedNote !== null
          ? armed
          : {
              ...armed,
              replacedNote: `The task in this thread was to look again at ${inSession.toISOString()}.`,
            };
      }),
    cancelInSession: (thread, askedBy) =>
      db.transaction(async (tx) => {
        await tx.execute(lockFollowUpThread(thread.topicId));
        return (await cancelTimeOfThread(tx, thread, askedBy)) !== null;
      }),
    openIn: async (thread) =>
      (await createPostgresFollowUpStore(db).openIn(thread)) ||
      threadTimeOpen(db, thread),
    cancelAtomic: (input) =>
      db.transaction(async (tx) => {
        const cancelled =
          await createPostgresFollowUpStore(tx).cancelAtomic(input);
        if (cancelled === null) return null;
        const { followUp } = cancelled;
        await tellItsThread(tx, followUp, {
          message: "followUpCancelled",
          dedupeKey: followUpCancelledKey(followUp.id),
        });
        return cancelled;
      }),
    wakeAtomic: (input) =>
      db.transaction(async (tx) => {
        const store = createPostgresFollowUpStore(tx);
        const missed =
          input.dryRun || input.block !== "budget_refused"
            ? null
            : await followUpMissed(tx, input.id);
        const woke = await store.wakeAtomic(input);
        if (
          missed !== null &&
          woke.outcome === "dropped" &&
          woke.reason === "budget_refused"
        ) {
          await tellMissed(tx, missed);
          return woke;
        }
        if (
          input.dryRun ||
          (woke.outcome !== "dropped" && woke.outcome !== "held") ||
          woke.line === null
        ) {
          return woke;
        }
        const followUp = await store.find(input.workspaceId, input.id);
        if (followUp === null) throw new Error("follow-up gone in its wake");
        if (woke.outcome === "held") {
          await held(tx, followUp, woke.line, woke.reason);
        } else {
          await tell(tx, followUp, woke.line, {
            message: "followUpServerDown",
            dedupeKey: followUpDownKey(followUp.id),
          });
        }
        return woke;
      }),
    wokenAtomic: (input) =>
      db.transaction(async (tx) => {
        const end = await budgetEndOfWokenTurn(tx, input.turnId);
        const missed = end === null ? null : await followUpMissed(tx, input.id);
        const woken = await createPostgresFollowUpStore(tx).wokenAtomic(input);
        if (woken && end !== null && missed !== null) {
          await tellMissed(tx, missed, end);
        }
        return woken;
      }),
  };
}

/**
 * Closes a follow-up past the grace of its time: judged as any due one is,
 * and when it would have woken, dropped as the server's down time with its
 * grey line. `dryRun` judges alone.
 */
export function createPostgresLateFollowUps(db: Database) {
  return (
    followUp: Pick<FollowUpRecord, "id" | "workspaceId">,
    input: Pick<
      FollowUpWakeInput,
      "attempt" | "block" | "asker" | "sharing" | "dryRun" | "claimMs"
    >,
  ): Promise<FollowUpWake> =>
    createPostgresToldFollowUps(db).wakeAtomic({
      ...input,
      id: followUp.id,
      workspaceId: followUp.workspaceId,
      late: true,
      turn: null,
    });
}

/** Where a follow-up's line goes; null where the agent is no longer in the channel. */
async function lineOfThread(
  tx: Database,
  followUp: Followed,
): Promise<FollowUpLine | null> {
  const [line] = rowsOf<FollowUpLine>(
    await tx.execute(sql`
      SELECT b.installation_id AS "installationId",
        tp.slack_channel_id AS "channelId",
        tp.slack_thread_ts AS "threadTs"
      FROM conversation_topics tp
      JOIN surface_bindings b ON b.external_surface_id = tp.slack_channel_id
        AND b.agent_id = ${followUp.agentId}::uuid
        AND b.surface = 'slack' AND b.revoked_at IS NULL
      JOIN slack_installations i ON i.id = b.installation_id
        AND i.team_id = tp.slack_team_id
      WHERE tp.id = ${followUp.topicId}::uuid`),
  );
  return line ?? null;
}

/** `tell`, in the topic's thread as it stands; nothing where the agent left. */
export async function tellItsThread(
  tx: Database,
  followUp: Followed,
  said: Said,
): Promise<void> {
  const line = await lineOfThread(tx, followUp);
  if (line !== null) await tell(tx, followUp, line, said);
}

/** Calls the one who asked: the chain goes on only when a person writes. */
const held = async (
  tx: Database,
  followUp: Followed & Pick<FollowUpRecord, "askedBy">,
  line: FollowUpLine,
  reason: FollowUpChainHold,
) =>
  tell(tx, followUp, line, {
    message: HELD_LINES[reason],
    dedupeKey: followUpHeldKey(followUp.armedTurnId),
    calls: await slackUserOf(tx, followUp, line.installationId),
  });

/**
 * Says that a follow-up was not done for the agent's budget, as it stands or
 * as it `ended` the turn it woke. Calls the one who asked for it; one the
 * agent set itself calls no one.
 */
async function tellMissed(
  tx: Database,
  { followUp, name, asked, sources }: FollowUpMissed,
  ended?: "spent" | "short",
): Promise<void> {
  const line = await lineOfThread(tx, followUp);
  if (line === null) return;
  await tell(tx, followUp, line, {
    missed: {
      work: asked ? "reminder" : "own_reminder",
      name,
      why: await budgetMissedWhy(tx, { ...followUp, ...line }, ended),
    },
    dedupeKey: followUpMissedKey(followUp.id),
    calls: asked ? await slackUserOf(tx, followUp, line.installationId) : null,
    sources,
  });
}

/**
 * The grey line a follow-up leaves in its thread, once for its key, in the
 * language the agent's notices take, else the one who asked's: Werft's own
 * words, with its note in the line of one not done alone, and never at the
 * top of the channel. Named by its arming turn, whose conversation it is of.
 */
async function tell(
  tx: Database,
  followUp: Followed,
  line: FollowUpLine,
  said: Said,
): Promise<void> {
  const [as] = rowsOf<{
    slack_app_id: string | null;
    locale: UserLocale | null;
  }>(
    await tx.execute(sql`
      SELECT (SELECT sa.id FROM slack_installations i
          JOIN slack_apps sa ON sa.app_id = i.app_id
          WHERE i.id = ${line.installationId}::uuid
            AND sa.agent_id = ${followUp.agentId}::uuid) AS slack_app_id,
        ${noticeLocale(
          sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ${followUp.agentId}::uuid)`,
          followUp.askedBy?.kind === "user"
            ? sql`(SELECT u.locale FROM users u
                WHERE u.id = ${followUp.askedBy.id}::uuid)`
            : sql`NULL`,
        )} AS locale`),
  );
  // The agent's app is gone: there is no one to say it as.
  if (as?.slack_app_id == null) return;
  const locale = as.locale ?? DEFAULT_USER_LOCALE;
  const { tells, text } =
    "missed" in said
      ? budgetMissedSaid(locale, said.missed)
      : slackNoticeSaid(locale, { message: said.message });
  await createPostgresSlackOutboxStore(tx).enqueue({
    workspaceId: followUp.workspaceId,
    agentId: followUp.agentId,
    appId: as.slack_app_id,
    installationId: line.installationId,
    kind: "conversation_reply",
    channelId: line.channelId,
    threadTs: line.threadTs,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    body: asWerftNotice({
      tells,
      text: said.calls ? `<@${said.calls}> ${text}` : text,
      locale,
      ...(said.calls ? { mention_user_ids: [said.calls] } : {}),
    }),
    dedupeKey: said.dedupeKey,
    sources: said.sources ?? null,
    conversationTurnId: followUp.armedTurnId,
  });
}
