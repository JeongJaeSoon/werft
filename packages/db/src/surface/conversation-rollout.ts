import { randomUUID } from "node:crypto";
import {
  type ConversationRollout,
  defaultReportMode,
  SETTABLE_CONVERSATION_ROLLOUT_VALUES,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import { dropUnlistenedBuffer } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, receipts, users } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";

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
 * not started yet, and a change across `on` keeps each open thread's report
 * mode.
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
    const cancelledTurns = lowersFromOn(before, input.rollout)
      ? await cancelUnstartedTurns(tx, input.agentId)
      : 0;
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
    };
  });
}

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
 * The agent's Slack turns not started yet end with no decision as
 * `rollout_lowered`: one queued, and one written but not queued yet (the
 * queue then finds it ended and never queues it). A turn a runtime leased
 * goes on to its answer, as a task session does. The queue's lock first, as
 * every queue change takes it, then each turn's permit before the turn, as a
 * turn's end takes them.
 */
async function cancelUnstartedTurns(
  tx: Database,
  agentId: string,
): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const unstarted = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ct.id::text AS id FROM conversation_turns ct
      LEFT JOIN conversation_turn_queue q ON q.turn_id = ct.id
      WHERE ct.agent_id = ${agentId}::uuid
        AND ct.origin = 'm2'
        -- A Slack turn's, not an operator's, which the rollout does not gate.
        AND ct.slack_installation_id IS NOT NULL
        AND ct.state = 'running'
        AND (q.turn_id IS NULL OR q.state = 'queued')
      ORDER BY ct.id`),
  ).map((row) => row.id);
  if (unstarted.length === 0) return 0;
  const ids = sql.join(
    unstarted.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    SELECT 1 FROM conversation_turn_permits
    WHERE turn_id IN (${ids}) ORDER BY turn_id FOR UPDATE`);
  const ended = rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE conversation_turns SET state = 'no_decision',
        ended_at = clock_timestamp()
      WHERE id IN (${ids}) AND state = 'running'
      RETURNING id::text AS id`),
  ).map((row) => row.id);
  if (ended.length === 0) return 0;
  const endedIds = sql.join(
    ended.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id IN (${endedIds})`);
  await tx.execute(sql`
    UPDATE conversation_turn_queue
    SET state = 'ended',
      outcome = ${JSON.stringify({ outcome: "failed", reason: ROLLOUT_LOWERED })}::jsonb,
      ended_at = clock_timestamp(), turn_nonce = NULL, turn_ciphertext = NULL,
      input_kept_until = NULL
    WHERE turn_id IN (${endedIds}) AND state = 'queued'
    RETURNING pg_notify('conversation_turn_queue', turn_id::text)`);
  return ended.length;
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
