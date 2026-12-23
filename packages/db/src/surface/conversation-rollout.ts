import { randomUUID } from "node:crypto";
import {
  type ConversationRollout,
  defaultReportMode,
  isWorkspaceManager,
  SETTABLE_CONVERSATION_ROLLOUT_VALUES,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type ConversationRolloutChange,
  type ConversationRolloutStore,
  liveRuntimes,
  shadowDayOf,
  shadowDayOver,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import { rolloutOf } from "../agents/index.ts";
import {
  conversationRuntimeReport,
  createPostgresConversationRuntimeTokenStore,
  dropUnlistenedBuffer,
  endUnstartedAgentTurns,
  turnsHeldByToken,
  turnThreads,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, users } from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { notDeleted } from "../soft-delete.ts";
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

const actorOf = (userId: string) => ({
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

/** The workspace's agents that answer when called: their switch is `on`. */
export async function answeringAgents(
  db: Database,
  workspaceId: string,
): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        eq(agents.conversationRollout, "on"),
        eq(agents.status, "active"),
        notDeleted(agents),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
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
 * `on` keeps each open thread's report mode. The choice is the person's from
 * then on, the value already held included: the agent's shadow day, waiting
 * or running, ends with it.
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
      await tx
        .update(agents)
        .set(NO_SHADOW_DAY)
        .where(eq(agents.id, input.agentId));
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
    return changeRollout(tx, input, before, NO_SHADOW_DAY);
  });
}

export const NO_SHADOW_DAY = {
  conversationShadowAwaitsInvite: false,
  conversationShadowSince: null,
};

/**
 * Whether the agent still waits for its first invite, its row then locked
 * for `beginShadowDay` before anything takes a share of it, so two
 * channels' passes queue on it rather than deadlock. A wait never comes
 * back once over, so an agent read not waiting needs no lock.
 */
export async function lockForShadowDay(
  tx: Database,
  agentId: string,
): Promise<boolean> {
  const waiting = () =>
    tx
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          eq(agents.conversationShadowAwaitsInvite, true),
        ),
      );
  if ((await waiting()).length === 0) return false;
  return (await waiting().for("no key update")).length > 0;
}

/**
 * A new agent's first invite that passed its guest check, in the
 * transaction that writes the introduction's turn, after `lockForShadowDay`:
 * an agent still waiting at `off` for it goes to `shadow`, its day counted
 * from `listenFrom`, when the channel could be heard (a private channel's
 * approval, not its invite). Of two channels' passes one starts the day and
 * the other finds it started. True when this one started it. On an install no
 * conversation runtime has ever asked a turn on, nothing changes and the
 * agent keeps waiting, since `shadow` then leads to an `on` whose mentions
 * nobody answers: its next invite, after a runtime reports, starts the day.
 */
export async function beginShadowDay(
  tx: Database,
  place: Place,
  listenFrom: Date,
): Promise<boolean> {
  const [agent] = await tx
    .select({
      rollout: agents.conversationRollout,
      awaitsInvite: agents.conversationShadowAwaitsInvite,
      since: agents.conversationShadowSince,
    })
    .from(agents)
    .where(and(eq(agents.id, place.agentId), notDeleted(agents)))
    .for("no key update");
  if (agent === undefined || shadowDayOf(agent) !== "awaits_invite") {
    return false;
  }
  if ((await conversationRuntimeReport(tx)) === null) return false;
  await changeRollout(
    tx,
    { ...place, rollout: "shadow", by: SHADOW_DAY },
    "off",
    {
      conversationShadowAwaitsInvite: false,
      conversationShadowSince: listenFrom,
    },
  );
  return true;
}

/**
 * Turns on each agent whose shadow day is over at `now`, one transaction
 * each, as a person raising it would: report modes kept, one receipt (`by`
 * `shadow_day`). Each is read again under its lock, so a person's choice
 * made meanwhile stands. None is turned on while no conversation runtime is
 * there, since an `on` mention then goes unanswered. Each keeps when its day
 * began and when
 * this pass ended it (`shadowDayStartedAt`, `shadowDayEndedAt`). How many were
 * turned on.
 */
export async function endShadowDays(
  db: Database,
  now: Date,
  limit: number,
): Promise<number> {
  const there = await liveRuntimes({
    rows: createPostgresConversationRuntimeTokenStore(db),
    queue: { heldByToken: (liveAt) => turnsHeldByToken(db, liveAt) },
    now,
  });
  if (there.runtimes === 0) return 0;
  const listening = await db
    .select({
      workspaceId: agents.workspaceId,
      agentId: agents.id,
      since: agents.conversationShadowSince,
    })
    .from(agents)
    .where(
      and(
        eq(agents.conversationRollout, "shadow"),
        isNotNull(agents.conversationShadowSince),
        notDeleted(agents),
      ),
    )
    .orderBy(asc(agents.conversationShadowSince))
    .limit(limit);
  let turnedOn = 0;
  for (const { since, ...place } of listening) {
    if (since === null || !shadowDayOver(since, now)) continue;
    const on = await db.transaction(async (tx) => {
      const [agent] = await tx
        .select({
          rollout: agents.conversationRollout,
          awaitsInvite: agents.conversationShadowAwaitsInvite,
          since: agents.conversationShadowSince,
        })
        .from(agents)
        .where(and(eq(agents.id, place.agentId), notDeleted(agents)))
        .for("no key update");
      if (
        agent?.since == null ||
        shadowDayOf(agent) !== "listening" ||
        !shadowDayOver(agent.since, now)
      ) {
        return false;
      }
      await changeRollout(
        tx,
        { ...place, rollout: "on", by: SHADOW_DAY },
        "shadow",
        {
          ...NO_SHADOW_DAY,
          shadowDayStartedAt: agent.since,
          shadowDayEndedAt: now,
        },
      );
      return true;
    });
    if (on) turnedOn += 1;
  }
  return turnedOn;
}

/** Who changed the switch on a new agent's day: no person, no CLI. */
const SHADOW_DAY = "shadow_day";

export async function changeRollout(
  tx: Database,
  input: Place & {
    rollout: ConversationRollout;
    by: "operator_cli" | typeof SHADOW_DAY | { userId: string };
    requestId?: string;
  },
  before: ConversationRollout,
  shadowDay: {
    conversationShadowAwaitsInvite: boolean;
    conversationShadowSince: Date | null;
    shadowDayStartedAt?: Date;
    shadowDayEndedAt?: Date;
  },
): Promise<ConversationRolloutChange> {
  await tx
    .update(agents)
    .set({ conversationRollout: input.rollout, ...shadowDay })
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
  await insertPrincipalReceipt(tx, input, {
    id: randomUUID(),
    ownerId: input.workspaceId,
    operation: "set_conversation_rollout",
    targetRef: {
      resource: { kind: "agent", id: input.agentId },
      workspace_id: input.workspaceId,
    },
    status: "succeeded",
    result: {
      agent_id: input.agentId,
      before,
      after: input.rollout,
      by: person === null ? input.by : "web",
      reason: lowersFromOn(before, input.rollout) ? ROLLOUT_LOWERED : null,
      buffered_dropped: bufferedDropped,
      cancelled_turns: cancelledTurns,
      report_modes_kept: reportModesKept,
      untold_threads: untoldThreads,
    },
    ...(person === null ? {} : { actor: actorOf(person) }),
  });
  return {
    outcome: "changed",
    before,
    after: input.rollout,
    bufferedDropped,
    cancelledTurns,
    reportModesKept,
    untoldThreads,
  };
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

/**
 * An open link whose thread takes its report mode from the rollout's default
 * (`reportModeOf`: no mode of its own, and a DM or a channel that picks none)
 * would change mode mid-thread as the rollout crosses `on`. Each is given the
 * mode it had, so the thread ends as it began: a progress message posted
 * under `on` gets its last edit after a lowering. A link the start pass has
 * not moved from `summary` keeps its NULL. Nothing moves between `off` and
 * `shadow`, whose default is the same.
 */
async function keepReportModes(
  tx: Database,
  agentId: string,
  before: ConversationRollout,
  after: ConversationRollout,
): Promise<number> {
  const kept = defaultReportMode(before);
  if (kept === defaultReportMode(after)) return 0;
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE session_links l SET report_mode = ${kept}
      FROM surface_bindings b
      WHERE b.id = l.surface_binding_id
        AND l.agent_id = ${agentId}::uuid
        AND l.closed_at IS NULL
        AND l.report_mode IS NULL
        AND l.visibility <> 'summary'
        AND (b.surface_kind = 'dm' OR b.report_mode IS NULL)
      RETURNING l.id::text AS id`),
  ).length;
}
