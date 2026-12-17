import {
  type ConversationRollout,
  isWorkspaceManager,
  type ReceiptActor,
  SETTABLE_CONVERSATION_ROLLOUT_VALUES,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type ConversationRolloutChange,
  type ConversationRolloutStore,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import {
  keepReportModes,
  rolloutOf,
  writeRolloutReceipt,
} from "../agents/index.ts";
import {
  dropUnlistenedBuffer,
  endUnstartedAgentTurns,
  turnThreads,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, users } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationTurnLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

export {
  type ConversationGate,
  conversationGate,
  rolloutOf,
} from "../agents/index.ts";

type Place = { workspaceId: string; agentId: string };

// Lock order: the actor's membership, then the agent, as the identity and
// binding stores take theirs.
async function lockAdminAndAgent(
  tx: Database,
  place: Place,
  userId: string,
): Promise<"not_admin" | "not_found" | null> {
  // Locks the account first, as lockedRole does for every role check, so a
  // disable committed while this waited is seen.
  const role = await lockedRole(tx, place.workspaceId, userId);
  if (!isWorkspaceManager(role)) {
    return "not_admin";
  }
  return (await rolloutOf(tx, place, "no key update")) === null
    ? "not_found"
    : null;
}

const actorOf = (userId: string): ReceiptActor => ({
  principal: { kind: "user", id: userId },
  actor_user_id: userId,
  agent_id: null,
});

/**
 * Whether the user is a live admin of the workspace now, read
 * without a lock: for what a screen offers, not for a write.
 */
export async function managesWorkspace(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return isWorkspaceManager(row?.role);
}

export function createPostgresConversationRolloutStore(
  db: Database,
): ConversationRolloutStore {
  return {
    manages: (workspaceId, userId) => managesWorkspace(db, workspaceId, userId),
    rolloutOf: (place) => rolloutOf(db, place),
    set: (input) => setConversationRollout(db, input),
  };
}

/** Why a change from `on` cancelled what it did, on its turns and receipt. */
export const ROLLOUT_LOWERED = "rollout_lowered";

/**
 * Changes the agent's conversation switch, by a workspace admin
 * (`by.userId`, checked under its lock) or the operator CLI, under the
 * agent's row lock. `on` is taken from `shadow` alone. A change writes one
 * `set_conversation_rollout` receipt in its transaction; `off` also empties
 * the agent's judgment buffer, a change from `on` cancels its Slack turns
 * not started yet and tells each of their threads once, and a change across
 * `on` keeps each open thread's report mode.
 */
export async function setConversationRollout(
  db: Database,
  input: Place & {
    rollout: ConversationRollout;
    by: "operator_cli" | { userId: string };
    requestId?: string;
  },
): Promise<ConversationRolloutChange> {
  return db.transaction(async (tx) => {
    if (typeof input.by === "string") {
      if ((await rolloutOf(tx, input, "no key update")) === null) {
        return { outcome: "not_found" };
      }
    } else {
      const refused = await lockAdminAndAgent(tx, input, input.by.userId);
      if (refused !== null) return { outcome: refused };
    }
    const before = await rolloutOf(tx, input);
    if (before === null) return { outcome: "not_found" };
    if (before === input.rollout) {
      return {
        outcome: "unchanged",
        before,
        after: before,
        bufferedDropped: 0,
        cancelledTurns: 0,
        reportModesKept: 0,
        untoldThreads: 0,
      };
    }
    if (!settable(before, input.rollout)) {
      return { outcome: "on_requires_shadow" };
    }
    await tx
      .update(agents)
      .set({ conversationRollout: input.rollout })
      .where(eq(agents.id, input.agentId));
    const reportModesKept = await keepReportModes(
      tx,
      input.agentId,
      before,
      input.rollout,
    );
    const cancelled = lowersFromOn(before, input.rollout)
      ? await endUnstartedAgentTurns(tx, input.agentId, ROLLOUT_LOWERED)
      : [];
    const cancelledTurns = cancelled.length;
    const untoldThreads = await tellCancelledThreads(tx, cancelled, {
      line: "rolloutLowered",
      keyPrefix: ROLLOUT_LOWERED_NOTICE_KEY_PREFIX,
    });
    // After the queue, as a channel's emergency stop takes the queue before
    // the same buffer rows.
    const bufferedDropped =
      input.rollout === "off"
        ? await dropUnlistenedBuffer(tx, { agentId: input.agentId })
        : 0;
    const person = typeof input.by === "string" ? null : input.by.userId;
    await writeRolloutReceipt(
      tx,
      {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        before,
        after: input.rollout,
        reason: lowersFromOn(before, input.rollout) ? ROLLOUT_LOWERED : null,
        bufferedDropped,
        cancelledTurns,
        reportModesKept,
        untoldThreads,
      },
      {
        by: person === null ? "operator_cli" : "web",
        actor: person === null ? null : actorOf(person),
        request: input,
      },
    );
    return {
      outcome: "changed",
      before,
      after: input.rollout,
      bufferedDropped,
      cancelledTurns,
      reportModesKept,
      untoldThreads,
    };
  });
}

/**
 * Says once in each thread of the cancelled turns why (`say.line`): the
 * thread's first turn carries the line, as a mention's failure line does. In
 * the language the thread's notices are written in (`noticeLocale`). A thread with no Slack app or thread ts to say it in is
 * skipped. Each thread's reads and line run in a savepoint of their own: one
 * that fails is counted and leaves the cancellation, and the other lines, as
 * they are. The list of threads is read with the cancellation and fails it.
 */
export async function tellCancelledThreads(
  tx: Database,
  turnIds: readonly string[],
  say: { line: "rolloutLowered" | "dmOff"; keyPrefix: string },
): Promise<number> {
  let untold = 0;
  let wrote = false;
  for (const thread of await turnThreads(tx, turnIds)) {
    try {
      const told = await tx.transaction(async (sp) => {
        const [speaker] = rowsOf<{ slack_app_id: string | null }>(
          await sp.execute(sql`
            SELECT
              (SELECT sa.id FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = ${thread.installationId}::uuid
                  AND sa.agent_id = ${thread.agentId}::uuid) AS slack_app_id`),
        );
        if (!speaker?.slack_app_id) return false;
        const locale = await conversationTurnLocale(sp, thread.turnId);
        return createPostgresSlackOutboxStore(sp).enqueue({
          workspaceId: thread.workspaceId,
          agentId: thread.agentId,
          appId: speaker.slack_app_id,
          installationId: thread.installationId,
          kind: "conversation_reply",
          channelId: thread.channelId,
          threadTs: thread.threadTs,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: asWerftNotice({
            text: SLACK_NOTICE_MESSAGES[locale][say.line],
            locale,
          }),
          dedupeKey: `${say.keyPrefix}${thread.turnId}`,
          sources: thread.sources,
          conversationTurnId: thread.turnId,
        });
      });
      if (told === false) untold += 1;
      else if (told === "enqueued") wrote = true;
    } catch {
      untold += 1;
    }
  }
  if (wrote) await wakeSlack(tx, "outbox");
  return untold;
}

/** The line a thread of turns cancelled as the switch left `on` is told. */
export const ROLLOUT_LOWERED_NOTICE_KEY_PREFIX = "rollout_lowered_notice:";

/** The switch's order: `on` only from `shadow`; any other change is taken. */
function settable(
  before: ConversationRollout,
  after: ConversationRollout,
): boolean {
  if (!SETTABLE_CONVERSATION_ROLLOUT_VALUES.some((v) => v === after)) {
    return false;
  }
  return after !== "on" || before === "shadow";
}

const lowersFromOn = (
  before: ConversationRollout,
  after: ConversationRollout,
) => before === "on" && after !== "on";
