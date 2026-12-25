import { randomUUID } from "node:crypto";
import {
  type ConversationRollout,
  defaultReportMode,
  SETTABLE_CONVERSATION_ROLLOUT_VALUES,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type ConversationRolloutChange,
  type ConversationRolloutStore,
  liveRuntimes,
  proactiveStateOf,
  roleHolds,
  shadowDayOf,
  shadowDayOver,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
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
  return roleHolds(row?.role, "workspace.manage");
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
 * (`by.userId`, checked under its lock), under the agent's row lock. `on` is
 * taken from `shadow` alone. A change writes one `set_conversation_rollout`
 * receipt in its transaction; `off` also empties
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
    by: { userId: string };
    requestId?: string;
  },
): Promise<ConversationRolloutChange> {
  return db.transaction(async (tx) => {
    // Lock order: the actor's membership, then the agent, as the identity and
    // binding stores take theirs.
    if (!(await lockManager(tx, input.workspaceId, input.by.userId))) {
      return { outcome: "not_admin" };
    }
    const before = await rolloutOf(tx, input, "no key update");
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
 * an agent still waiting for it listens for a day from `listenFrom`, when the
 * channel could be heard (a private channel's approval, not its invite), and
 * answers when called meanwhile. Of two channels' passes one starts the day
 * and the other finds it started. True when this one started it. On an
 * install no conversation runtime has ever asked a turn on, nothing changes
 * and the agent keeps waiting, since a mention answered as a conversation
 * would go unanswered: its next invite, after a runtime reports, starts the
 * day.
 */
export async function beginShadowDay(
  tx: Database,
  place: Place,
  listenFrom: Date,
): Promise<boolean> {
  const agent = await lockedDay(tx, place.agentId);
  if (agent === undefined || shadowDayOf(agent) !== "awaits_invite") {
    return false;
  }
  if ((await conversationRuntimeReport(tx)) === null) return false;
  await moveDay(tx, place, agent, {
    conversationShadowAwaitsInvite: false,
    conversationShadowSince: listenFrom,
  });
  return true;
}

/** The live agent's day and switches, its row locked for a change of them. */
async function lockedDay(tx: Database, agentId: string) {
  const [agent] = await tx
    .select({
      proactiveEnabled: agents.proactiveEnabled,
      rollout: agents.conversationRollout,
      awaitsInvite: agents.conversationShadowAwaitsInvite,
      since: agents.conversationShadowSince,
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), notDeleted(agents)))
    .for("no key update");
  return agent;
}

/**
 * Moves the agent's first day on, raising an agent that does not answer when
 * called yet to do so. A change a person can see of its speaking first writes
 * one `set_agent_proactive` receipt of no person.
 */
async function moveDay(
  tx: Database,
  place: Place,
  agent: NonNullable<Awaited<ReturnType<typeof lockedDay>>>,
  day: DayColumns & { conversationShadowSince: Date | null },
): Promise<void> {
  if (agent.rollout === "on") {
    await tx.update(agents).set(day).where(eq(agents.id, place.agentId));
  } else {
    await changeRollout(
      tx,
      { ...place, rollout: "on", by: SHADOW_DAY },
      agent.rollout,
      day,
    );
  }
  const stateAt = (at: Parameters<typeof shadowDayOf>[0]) =>
    proactiveStateOf({
      ...at,
      proactiveEnabled: agent.proactiveEnabled,
      shadowDay: shadowDayOf(at),
    }).state;
  const before = stateAt(agent);
  const after = stateAt({
    rollout: "on",
    awaitsInvite: day.conversationShadowAwaitsInvite,
    since: day.conversationShadowSince,
  });
  if (before === after) return;
  await insertPrincipalReceipt(
    tx,
    {},
    {
      id: randomUUID(),
      ownerId: place.workspaceId,
      operation: "set_agent_proactive",
      targetRef: {
        resource: { kind: "agent", id: place.agentId },
        workspace_id: place.workspaceId,
      },
      status: "succeeded",
      result: {
        agent_id: place.agentId,
        before,
        after,
        by: SHADOW_DAY,
        buffered_dropped: 0,
      },
    },
  );
}

/**
 * Whether a conversation runtime is there at `now`: with none, a mention
 * answered as a conversation would go unanswered.
 */
async function runtimeThere(db: Database, now: Date): Promise<boolean> {
  const there = await liveRuntimes({
    rows: createPostgresConversationRuntimeTokenStore(db),
    queue: { heldByToken: (liveAt) => turnsHeldByToken(db, liveAt) },
    now,
  });
  return there.runtimes > 0;
}

/**
 * Raises up to `limit` agents that open a session when called to answer as a
 * conversation, one transaction each, while a conversation runtime is there;
 * on an install with none they stay as they are. A switch a person set to
 * `off` or `shadow` in an older version becomes speaking first turned off, as
 * the console showed it; a new agent keeps waiting for its first invite, and
 * one an older version left listening is raised when its day ends. An agent
 * raised hears no message it did not hear before, so the channel notices it
 * owes go out as a person turns its speaking first on. How many were raised.
 */
export async function raiseToAnswering(
  db: Database,
  now: Date,
  limit: number,
): Promise<number> {
  if (!(await runtimeThere(db, now))) return 0;
  const held = await db
    .select({ workspaceId: agents.workspaceId, agentId: agents.id })
    .from(agents)
    .where(
      and(
        or(
          eq(agents.conversationRollout, "off"),
          and(
            eq(agents.conversationRollout, "shadow"),
            isNull(agents.conversationShadowSince),
          ),
        ),
        notDeleted(agents),
      ),
    )
    .orderBy(asc(agents.createdAt), asc(agents.id))
    .limit(limit);
  let raised = 0;
  for (const place of held) {
    const done = await db.transaction(async (tx) => {
      const agent = await lockedDay(tx, place.agentId);
      if (agent === undefined || agent.rollout === "on") return false;
      const day = shadowDayOf(agent);
      if (day === "listening") return false;
      await changeRollout(
        tx,
        { ...place, rollout: "on", by: ANSWERS_WHEN_CALLED },
        agent.rollout,
        day === null
          ? { ...NO_SHADOW_DAY, proactiveEnabled: false }
          : { conversationShadowAwaitsInvite: true },
      );
      return true;
    });
    if (done) raised += 1;
  }
  return raised;
}

/**
 * Ends the day of each agent that listened for one at `now`, one transaction
 * each: it speaks first from then on, where that is not turned off. Each is
 * read again under its lock, so a change made meanwhile stands. None ends
 * while no conversation runtime is there. Each keeps when its day began and
 * when this pass ended it (`shadowDayStartedAt`, `shadowDayEndedAt`). How
 * many ended.
 */
export async function endShadowDays(
  db: Database,
  now: Date,
  limit: number,
): Promise<number> {
  if (!(await runtimeThere(db, now))) return 0;
  const listening = await db
    .select({
      workspaceId: agents.workspaceId,
      agentId: agents.id,
      since: agents.conversationShadowSince,
    })
    .from(agents)
    .where(
      and(
        ne(agents.conversationRollout, "off"),
        isNotNull(agents.conversationShadowSince),
        notDeleted(agents),
      ),
    )
    .orderBy(asc(agents.conversationShadowSince))
    .limit(limit);
  let ended = 0;
  for (const { since, ...place } of listening) {
    if (since === null || !shadowDayOver(since, now)) continue;
    const over = await db.transaction(async (tx) => {
      const agent = await lockedDay(tx, place.agentId);
      if (
        agent?.since == null ||
        shadowDayOf(agent) !== "listening" ||
        !shadowDayOver(agent.since, now)
      ) {
        return false;
      }
      await moveDay(tx, place, agent, {
        ...NO_SHADOW_DAY,
        shadowDayStartedAt: agent.since,
        shadowDayEndedAt: now,
      });
      return true;
    });
    if (over) ended += 1;
  }
  return ended;
}

// Who changed a switch when no person did: a new agent's first day, and the
// pass that has every agent answer when called.
const SHADOW_DAY = "shadow_day";
const ANSWERS_WHEN_CALLED = "answers_when_called";

type DayColumns = Pick<
  typeof agents.$inferSelect,
  "conversationShadowAwaitsInvite"
> &
  Partial<
    Pick<
      typeof agents.$inferSelect,
      | "conversationShadowSince"
      | "shadowDayStartedAt"
      | "shadowDayEndedAt"
      | "proactiveEnabled"
    >
  >;

export async function changeRollout(
  tx: Database,
  input: Place & {
    rollout: ConversationRollout;
    by: typeof SHADOW_DAY | typeof ANSWERS_WHEN_CALLED | { userId: string };
    requestId?: string;
  },
  before: ConversationRollout,
  shadowDay: DayColumns,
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
