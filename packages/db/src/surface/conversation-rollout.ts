import { randomUUID } from "node:crypto";
import {
  type ConversationRollout,
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  defaultReportMode,
  SETTABLE_CONVERSATION_ROLLOUT_VALUES,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import type { StoredSourceSet } from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import { dropUnlistenedBuffer } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, receipts, users } from "../schema.ts";
import { endUnstartedAgentTurns } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  createPostgresSlackOutboxStore,
  noticeLocale,
} from "./slack-outbox.ts";

// The Slack notice approval is retired: nothing here reads or writes
// `slack_notice_approvals`. Its rows stay until the table is dropped.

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
  if (role === null || !WORKSPACE_MANAGER_ROLES.some((r) => r === role)) {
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
 * Whether the user is a live owner or admin of the workspace now, read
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
  return WORKSPACE_MANAGER_ROLES.some((role) => role === row?.role);
}

export type ConversationRolloutChange =
  | {
      /** `unchanged`: the switch already held the value; nothing is written. */
      outcome: "changed" | "unchanged";
      before: ConversationRollout;
      after: ConversationRollout;
      /** Buffered messages a change to `off` removed. */
      bufferedDropped: number;
      /** Slack turns not started yet that a change from `on` cancelled. */
      cancelledTurns: number;
      /** Open links given the report mode they had, as the default moved. */
      reportModesKept: number;
      /** Threads of cancelled turns whose line could not be queued. */
      untoldThreads: number;
    }
  /** `on_requires_shadow`: `on` asked of a switch at `off`. */
  | { outcome: "not_found" | "not_admin" | "on_requires_shadow" };

/** Why a change from `on` cancelled what it did, on its turns and receipt. */
export const ROLLOUT_LOWERED = "rollout_lowered";

/**
 * Changes the agent's conversation switch, by a workspace owner or admin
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
    const untoldThreads = await tellCancelledThreads(tx, cancelled);
    // After the queue, as a channel's emergency stop takes the queue before
    // the same buffer rows.
    const bufferedDropped =
      input.rollout === "off"
        ? await dropUnlistenedBuffer(tx, { agentId: input.agentId })
        : 0;
    const person = typeof input.by === "string" ? null : input.by.userId;
    await tx.insert(receipts).values({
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
      requestId: input.requestId ?? null,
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
  });
}

/**
 * Says once in each thread of the cancelled turns that the agent is off: the
 * thread's first turn carries the line, as a mention's failure line does. In
 * the agent's card language, else the product's; the requester's own locale
 * is not read. A thread with no Slack app or thread ts to say it in is
 * skipped. Each line is queued in a savepoint of its own: one that cannot be
 * queued is counted and leaves the cancellation, and the other lines, as
 * they are.
 */
async function tellCancelledThreads(
  tx: Database,
  turnIds: readonly string[],
): Promise<number> {
  if (turnIds.length === 0) return 0;
  const threads = rowsOf<{
    turn_id: ConversationTurnId;
    workspace_id: string;
    agent_id: string;
    sources: StoredSourceSet | null;
    installation_id: string;
    channel_id: string;
    thread_ts: string;
    slack_app_id: string | null;
    locale: UserLocale | null;
  }>(
    await tx.execute(sql`
      SELECT DISTINCT ON (t.slack_installation_id, tp.slack_channel_id, tp.slack_thread_ts)
        t.id::text AS turn_id, t.workspace_id, t.agent_id, t.sources,
        t.slack_installation_id AS installation_id,
        tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts,
        (SELECT sa.id FROM slack_installations i
          JOIN slack_apps sa ON sa.app_id = i.app_id
          WHERE i.id = t.slack_installation_id
            AND sa.agent_id = t.agent_id) AS slack_app_id,
        ${noticeLocale(
          sql`coalesce(t.release_id, (SELECT a.active_release_id FROM agents a WHERE a.id = t.agent_id))`,
          sql`NULL`,
        )} AS locale
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      WHERE t.id IN (${sql.join(
        turnIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND t.slack_installation_id IS NOT NULL
        AND tp.slack_channel_id IS NOT NULL
        AND coalesce(tp.slack_thread_ts, '') <> ''
      ORDER BY t.slack_installation_id, tp.slack_channel_id, tp.slack_thread_ts,
        t.created_at, t.id`),
  );
  const outbox = createPostgresSlackOutboxStore(tx);
  let untold = 0;
  for (const thread of threads) {
    if (thread.slack_app_id === null) {
      untold += 1;
      continue;
    }
    const locale = thread.locale ?? DEFAULT_USER_LOCALE;
    try {
      await outbox.enqueue({
        workspaceId: thread.workspace_id,
        agentId: thread.agent_id,
        slackAppId: thread.slack_app_id,
        installationId: thread.installation_id,
        kind: "conversation_reply",
        channelId: thread.channel_id,
        threadTs: thread.thread_ts,
        slackUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: { text: SLACK_NOTICE_MESSAGES[locale].rolloutLowered, locale },
        dedupeKey: `${ROLLOUT_LOWERED_NOTICE_KEY_PREFIX}${thread.turn_id}`,
        sources: thread.sources,
        conversationTurnId: thread.turn_id,
      });
    } catch {
      untold += 1;
    }
  }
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

/**
 * The live agent's switch, or null for none; `lock` locks its row so. A change
 * takes `no key update`: it waits for and holds off those reading the switch
 * under a share, yet lets a row naming the agent (a link's post, a turn's
 * status) take its key share, as the change itself waits on such rows.
 */
export async function rolloutOf(
  db: Database,
  place: Place,
  lock?: "no key update" | "share",
): Promise<ConversationRollout | null> {
  const query = db
    .select({ rollout: agents.conversationRollout })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, place.workspaceId),
        eq(agents.id, place.agentId),
        notDeleted(agents),
      ),
    );
  const [agent] = await (lock === undefined ? query : query.for(lock));
  return agent?.rollout ?? null;
}

export type ConversationGate =
  | { open: true; rollout: Exclude<ConversationRollout, "off"> }
  | { open: false; reason: "agent_not_found" | "rollout_off" };

/**
 * Whether the agent may take a conversation step now: its switch is raised.
 * Asked right before a model call and right before its result is written.
 * With `lock`, called in the transaction that writes, it holds the agent's
 * row shared until commit, so a change of the switch waits for that write or
 * is seen by it.
 */
export async function conversationGate(
  db: Database,
  place: Place,
  options: { lock?: boolean } = {},
): Promise<ConversationGate> {
  const rollout = await rolloutOf(
    db,
    place,
    options.lock ? "share" : undefined,
  );
  if (rollout === null) return { open: false, reason: "agent_not_found" };
  if (rollout === "off") return { open: false, reason: "rollout_off" };
  return { open: true, rollout };
}
