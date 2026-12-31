import {
  type ConversationTurnEndReason,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { expireTurnCalls } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { askedByPerson } from "./follow-up-asker.ts";
import type { conversationTurns } from "./schema.ts";

const EMERGENCY_STOPPED = TURN_EMERGENCY_STOPPED_REASON;

/** One agent's place in one Slack channel. */
export type ChannelTurnPlace = {
  workspaceId: string;
  agentId: string;
  channelId: string;
};

/** The ids of the agent's conversations in the channel of Slack team `team`. */
export const channelConversationIds = (place: ChannelTurnPlace, team: SQL) =>
  sql`SELECT c.id FROM conversations c
            WHERE c.workspace_id = ${place.workspaceId}::uuid
              AND c.agent_id = ${place.agentId}::uuid
              AND c.channel_id = ${place.channelId}
              -- The same channel id in another team is another channel.
              AND c.team_id = ${team}`;

/**
 * The agent's conversation turns in the channel of Slack team `team` end
 * without a decision:
 * one running (its permit takes no more provider calls), and one still
 * waiting in the queue or leased to a runtime (it is never handed out or
 * taken). The queue's lock first, as every queue change takes it, then
 * each turn's permit before the turn, as a provider call and a turn's end
 * take them.
 */
export async function stopChannelConversationTurns(
  tx: Database,
  place: ChannelTurnPlace,
  team: SQL,
): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const open = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ct.id::text AS id FROM conversation_turns ct
      JOIN conversations c ON c.id = ct.conversation_id
      WHERE ct.workspace_id = ${place.workspaceId}::uuid
        AND ct.agent_id = ${place.agentId}::uuid
        AND c.channel_id = ${place.channelId}
        AND c.team_id = ${team}
        AND (ct.state = 'running' OR EXISTS (
          SELECT 1 FROM conversation_turn_queue q
          WHERE q.turn_id = ct.id AND q.state IN ('queued', 'leased')))
      ORDER BY ct.id`),
  ).map((row) => row.id);
  if (open.length === 0)
    return (await endWaitingMentionTries(tx, place, team, [])).length;
  const { ended, dequeued } = await endOpenTurns(tx, open);
  const waiting = await endWaitingMentionTries(
    tx,
    place,
    team,
    ended.map((row) => row.id),
  );
  return new Set([...ended, ...dequeued, ...waiting].map((row) => row.id)).size;
}

/**
 * Every conversation turn of the agent, in every channel and DM, ends
 * without a decision as a channel's stop ends its own: one running, one
 * waiting in the queue or leased, and one that keeps its input to be tried
 * again. The queue's lock first, as every queue change takes it. The caller
 * holds the agent's row, as a turn's start reads it before the queue.
 */
export async function stopAgentConversationTurns(
  tx: Database,
  place: Omit<ChannelTurnPlace, "channelId">,
): Promise<number> {
  return stopConversationTurnsOf(
    tx,
    place.workspaceId,
    sql`AND ct.agent_id = ${place.agentId}::uuid`,
  );
}

/**
 * The same for every conversation turn of the workspace, whatever its
 * agent. The caller holds the workspace's row, as a turn's start reads it
 * before the queue.
 */
export async function stopWorkspaceConversationTurns(
  tx: Database,
  workspaceId: string,
): Promise<number> {
  return stopConversationTurnsOf(tx, workspaceId, sql``);
}

/**
 * The same for every turn of the topics an owner hides, as a turn that was
 * cut off: no stop is to be read as its reason.
 */
export async function stopTopicConversationTurns(
  tx: Database,
  workspaceId: string,
  topicIds: SQL,
): Promise<number> {
  return stopConversationTurnsOf(
    tx,
    workspaceId,
    sql`AND ct.topic_id IN (${topicIds})`,
    "interrupted",
  );
}

/**
 * The same for every turn a person asked for in the workspace, as they are
 * disabled: cut off, and never tried again.
 */
export async function stopConversationTurnsOfPerson(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): Promise<number> {
  return stopConversationTurnsOf(
    tx,
    workspaceId,
    sql`AND ${askedByPerson(sql`ct.requester_kind`, sql`ct.requester_id`, { workspaceId, userId })}`,
    "interrupted",
  );
}

async function stopConversationTurnsOf(
  tx: Database,
  workspaceId: string,
  covered: SQL,
  reason: ConversationTurnEndReason = EMERGENCY_STOPPED,
): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const open = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ct.id::text AS id FROM conversation_turns ct
      WHERE ct.workspace_id = ${workspaceId}::uuid
        ${covered}
        AND (ct.state = 'running' OR EXISTS (
          SELECT 1 FROM conversation_turn_queue q
          WHERE q.turn_id = ct.id AND q.state IN ('queued', 'leased')))
      ORDER BY ct.id`),
  ).map((row) => row.id);
  const { ended, dequeued } =
    open.length === 0
      ? { ended: [], dequeued: [] }
      : await endOpenTurns(tx, open, reason);
  const endedHere =
    ended.length === 0
      ? sql`false`
      : sql`q.turn_id IN (${sql.join(
          ended.map((row) => sql`${row.id}::uuid`),
          sql`, `,
        )})`;
  const waiting = rowsOf<{ id: string }>(
    await tx.execute(sql`
    UPDATE conversation_turn_queue q
    SET outcome = ${JSON.stringify({ outcome: "failed", reason })}::jsonb,
      turn_nonce = NULL, turn_ciphertext = NULL, input_kept_until = NULL
    FROM conversation_turns ct
    WHERE q.turn_id = ct.id AND q.state = 'ended'
      AND (q.turn_ciphertext IS NOT NULL OR ${endedHere})
      -- Given up already: kept unanswered, no try left to stop.
      AND q.input_unanswered_at IS NULL
      AND ct.origin = 'm2' AND ct.state = 'no_decision'
      AND ct.requester_kind <> 'operator'
      AND ct.workspace_id = ${workspaceId}::uuid
      ${covered}
    RETURNING q.turn_id::text AS id`),
  );
  return new Set([...ended, ...dequeued, ...waiting].map((row) => row.id)).size;
}

/**
 * Ends those of the turns `open` that have not decided. Each turn's permit
 * before the turn, as a provider call and a turn's end take them. Under the
 * queue's lock, taken by the caller.
 */
export async function endOpenTurns(
  tx: Database,
  open: readonly string[],
  reason: ConversationTurnEndReason = EMERGENCY_STOPPED,
): Promise<{ ended: { id: string }[]; dequeued: { id: string }[] }> {
  const ids = sql.join(
    open.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    SELECT 1 FROM conversation_turn_permits
    WHERE turn_id IN (${ids}) ORDER BY turn_id FOR UPDATE`);
  const ended = rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE conversation_turns SET state = 'no_decision',
        ended_at = clock_timestamp(), end_reason = ${reason}
      WHERE id IN (${ids}) AND state = 'running'
      RETURNING id::text AS id`),
  );
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id IN (${ids})`);
  // A call under way (a decided turn's closing one too) is regranted no more.
  await expireTurnCalls(tx, open);
  const dequeued = rowsOf<{ id: string }>(
    await tx.execute(sql`
    UPDATE conversation_turn_queue
    SET state = 'ended',
      outcome = ${JSON.stringify({ outcome: "failed", reason })}::jsonb,
      ended_at = clock_timestamp(), search_pass = NULL,
      turn_nonce = NULL, turn_ciphertext = NULL
    WHERE turn_id IN (${ids}) AND state IN ('queued', 'leased')
    RETURNING turn_id::text AS id`),
  );
  return { ended, dequeued };
}

/** What an emergency stop stopped: the agent, all of them, or one place. */
export type StoppedScope = NonNullable<
  typeof conversationTurns.$inferSelect.givenUpBy
>;

/**
 * What a conversation turn decided to say in Slack and no pass has seen
 * through yet, of the turns `covered` picks (over alias `t`), is never said:
 * its answer, its proposal's card, or its channel's introduction. Nor is a
 * task it decided to start or hand its message to, and has not yet: its
 * thread is told that `by` was stopped. The mark is on the turn, so it holds
 * for one with no place in Slack yet and for a row written beside this stop.
 * Run before the stop cancels its unsent posts: a proposal's writer holds its
 * turn, so its row is there to cancel once this has waited for it. After the
 * agents, bindings and sessions the stop holds: whoever holds one of these
 * turns against this has taken what it needs of those before. Answers the
 * turns it marked.
 */
export async function giveUpDecisions(
  tx: Database,
  covered: SQL,
  by: StoppedScope,
): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
    UPDATE conversation_turns t SET given_up_at = now(), given_up_by = ${by}
    WHERE t.state = 'decided' AND t.given_up_at IS NULL AND ${covered}
      AND t.id IN (
        -- Each arm as its index of the turns still due finds them.
        SELECT d.id FROM conversation_turns d
        WHERE d.origin = 'm2' AND d.slack_status_reset_at IS NULL
          AND d.slack_installation_id IS NOT NULL
          AND d.requester_kind <> 'operator'
          AND (d.decision IN ('reply', 'propose_task', 'propose_routine')
            OR (d.decision IN ('spawn_task', 'route_to_task')
              AND d.task_effect IS NULL))
        UNION ALL
        SELECT w.id FROM conversation_turns w
        WHERE w.origin = 'm2' AND w.slack_status_reset_at IS NULL
          AND w.slack_installation_id IS NULL AND w.requester_kind = 'user'
          AND (w.decision IN ('reply', 'propose_task', 'propose_routine')
            OR (w.decision IN ('spawn_task', 'route_to_task')
              AND w.task_effect IS NULL))
        UNION ALL
        SELECT e.id FROM conversation_turns e
        WHERE e.web_effects_due AND e.slack_status_reset_at IS NOT NULL
          AND e.origin = 'm2' AND e.slack_installation_id IS NULL
          AND e.requester_kind = 'user'
          AND (e.decision IN ('reply', 'propose_task', 'propose_routine')
            OR (e.decision IN ('spawn_task', 'route_to_task')
              AND e.task_effect IS NULL))
        UNION ALL
        SELECT ci.turn_id FROM channel_introductions ci
        WHERE ci.state = 'turn_queued' AND ci.turn_id IS NOT NULL)
    RETURNING t.id::text AS id`),
  ).map((row) => row.id);
}

/**
 * The agent's Slack and web turns not started yet end with no decision for
 * `reason`: one queued, and one written but not queued yet (the
 * queue then finds it ended and never queues it). A turn a runtime leased
 * goes on to its answer, as a task session does. The queue's lock first, as
 * every queue change takes it, then each turn's permit before the turn, as a
 * turn's end takes them. Answers the turns it ended. `dmOnly`: only the
 * Slack and web turns of the agent's DM conversations; its channel turns go
 * on.
 */
export async function endUnstartedAgentTurns(
  tx: Database,
  agentId: string,
  reason: Extract<
    ConversationTurnEndReason,
    "rollout_lowered" | "dm_turned_off"
  >,
  options: { dmOnly?: boolean } = {},
): Promise<string[]> {
  const inDm = options.dmOnly
    ? sql`AND EXISTS (SELECT 1 FROM conversations c
          WHERE c.id = ct.conversation_id AND c.kind = 'dm')`
    : sql``;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const unstarted = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ct.id::text AS id FROM conversation_turns ct
      LEFT JOIN conversation_turn_queue q ON q.turn_id = ct.id
      WHERE ct.agent_id = ${agentId}::uuid
        AND ct.origin = 'm2'
        -- A Slack or web turn's, not an operator's, which the rollout does
        -- not gate.
        AND ct.requester_kind <> 'operator'
        AND ct.state = 'running'
        AND (q.turn_id IS NULL OR q.state = 'queued')
        ${inDm}
      ORDER BY ct.id`),
  ).map((row) => row.id);
  if (unstarted.length === 0) return [];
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
        ended_at = clock_timestamp(), end_reason = ${reason}
      WHERE id IN (${ids}) AND state = 'running'
      RETURNING id::text AS id`),
  ).map((row) => row.id);
  if (ended.length === 0) return [];
  const endedIds = sql.join(
    ended.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id IN (${endedIds})`);
  const unqueued = rowsOf<{ id: string }>(
    await tx.execute(sql`
    UPDATE conversation_turn_queue
    SET state = 'ended',
      outcome = ${JSON.stringify({ outcome: "failed", reason })}::jsonb,
      ended_at = clock_timestamp(), search_pass = NULL,
      turn_nonce = NULL, turn_ciphertext = NULL,
      input_kept_until = NULL
    WHERE turn_id IN (${endedIds}) AND state = 'queued'
    RETURNING turn_id::text AS id`),
  ).map((row) => row.id);
  // Whoever waits for one of these turns looks once this has committed.
  await notifyAfterCommit(tx, "conversation_turn_queue", ...unqueued);
  return ended;
}

/**
 * The agent's Slack and web DM tries that ended with no decision and keep
 * their input to be tried again end for `reason`: none follows, and their
 * input goes.
 * Under the queue's lock, taken by `endUnstartedAgentTurns` first.
 */
export async function endWaitingDmTries(
  tx: Database,
  agentId: string,
  reason: string,
): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
    UPDATE conversation_turn_queue q
    SET outcome = ${JSON.stringify({ outcome: "failed", reason })}::jsonb,
      turn_nonce = NULL, turn_ciphertext = NULL, input_kept_until = NULL
    FROM conversation_turns ct
    JOIN conversations c ON c.id = ct.conversation_id
    WHERE q.turn_id = ct.id AND q.state = 'ended'
      AND q.turn_ciphertext IS NOT NULL
      -- Given up already: kept unanswered, no try left to stop.
      AND q.input_unanswered_at IS NULL
      AND ct.origin = 'm2' AND ct.state = 'no_decision'
      AND ct.requester_kind <> 'operator'
      AND ct.agent_id = ${agentId}::uuid AND c.kind = 'dm'
    RETURNING q.turn_id::text AS id`),
  ).map((row) => row.id);
}

/**
 * A mention's try in the channel that ended with no decision and is not
 * done with is ended by the stop: one it ended just above whose runtime
 * reported first, and one that keeps its input for a try again (waiting
 * out its delay). No try or line follows it once the channel is on, and
 * its input goes.
 */
async function endWaitingMentionTries(
  tx: Database,
  place: ChannelTurnPlace,
  team: SQL,
  endedHere: readonly string[],
): Promise<{ id: string }[]> {
  const here =
    endedHere.length === 0
      ? sql`false`
      : sql`q.turn_id IN (${sql.join(
          endedHere.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`;
  // Counted as stopped only while it holds its mention (or ended here):
  // one whose mention a next try holds already is that try's.
  return rowsOf<{ id: string; held: boolean }>(
    await tx.execute(sql`
    UPDATE conversation_turn_queue q
    SET outcome = ${JSON.stringify({ outcome: "failed", reason: EMERGENCY_STOPPED })}::jsonb,
      turn_nonce = NULL, turn_ciphertext = NULL, input_kept_until = NULL
    FROM conversation_turns ct
    JOIN conversations c ON c.id = ct.conversation_id
    WHERE q.turn_id = ct.id AND q.state = 'ended'
      AND (q.turn_ciphertext IS NOT NULL OR ${here})
      -- Given up already: kept unanswered, no try left to stop.
      AND q.input_unanswered_at IS NULL
      AND ct.origin = 'm2' AND ct.state = 'no_decision'
      -- A Slack mention's, not an operator's: its report stays as it came.
      AND ct.slack_installation_id IS NOT NULL
      AND ct.workspace_id = ${place.workspaceId}::uuid
      AND ct.agent_id = ${place.agentId}::uuid
      AND c.channel_id = ${place.channelId}
      AND c.team_id = ${team}
    RETURNING q.turn_id::text AS id,
      (${here} OR EXISTS (SELECT 1 FROM conversation_engagements e
        WHERE e.conversation_turn_id = q.turn_id AND e.kind = 'mention')) AS held`),
  ).filter((row) => row.held);
}
