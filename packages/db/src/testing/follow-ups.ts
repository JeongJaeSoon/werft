// Test fixtures only.
import { randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { FollowUpArmInput } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import { fixtureAgent } from "./fixture-agent.ts";
import { fixtureTeam } from "./fixture-team.ts";

export const FOLLOW_UP_TEAM = "T0FOLLOW";
export const FOLLOW_UP_CHANNEL = "C0FOLLOW";
export const FOLLOW_UP_ASKER = "U0ASKER";

export type FollowUpWorld = {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
};

/** A workspace with an agent and its conversation in one Slack channel. */
export async function followUpWorld(db: Database): Promise<FollowUpWorld> {
  const workspaceId = randomUUID();
  await db.execute(sql`
    INSERT INTO workspaces (id, slug, name)
    VALUES (${workspaceId}::uuid, ${`w-${workspaceId}`}, 'follow-ups')`);
  const agentId = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "agent",
    name: "agent",
    status: "active",
  });
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
  });
  return { workspaceId, agentId, conversationId: conversation.id };
}

/** The thread of the world's channel under `threadTs`. */
export async function followUpThread(
  db: Database,
  world: FollowUpWorld,
  threadTs: string,
): Promise<ConversationTopicId> {
  const topic = await createPostgresConversationStore(
    db,
  ).findOrCreateThreadTopic(world.conversationId, {
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs,
  });
  return topic.id;
}

/** A running turn a Slack person called in the thread. */
export async function followUpTurn(
  db: Database,
  world: FollowUpWorld,
  topicId: ConversationTopicId,
): Promise<ConversationTurnId> {
  const id = randomUUID() as ConversationTurnId;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id)
    VALUES (${id}::uuid, ${world.workspaceId}::uuid, ${world.agentId}::uuid,
      ${world.conversationId}::uuid, ${topicId}::uuid, 'm2', 'running',
      'slack_user', ${FOLLOW_UP_ASKER})`);
  return id;
}

export const FOLLOW_UP_APP = "A0FOLLOW";

/**
 * Makes the world's channel one a follow-up wakes in: the agent's rollout
 * on, its Slack app and install, and the channel's binding, public and on
 * unless told.
 */
export async function followUpPlace(
  db: Database,
  world: FollowUpWorld,
  binding: { kind?: "public_channel" | "private_channel" } = {},
): Promise<{ installationId: string; bindingId: string }> {
  const installationId = randomUUID();
  const bindingId = randomUUID();
  await db.execute(sql`
    UPDATE agents SET conversation_rollout = 'on'
    WHERE id = ${world.agentId}::uuid`);
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    VALUES (${installationId}::uuid, ${world.workspaceId}::uuid,
      ${FOLLOW_UP_APP}, ${FOLLOW_UP_TEAM})`);
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
      client_id, redirect_url)
    VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid, 'agent',
      ${world.agentId}::uuid, 'created', ${FOLLOW_UP_APP}, '1.follow',
      'https://example.invalid/slack/callback')`);
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
    VALUES (${bindingId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, 'slack', ${installationId}::uuid,
      ${FOLLOW_UP_CHANNEL}, ${binding.kind ?? "public_channel"}, 'on',
      'mention', '{}', 'full', 'ready')`);
  return { installationId, bindingId };
}

/** Moves a follow-up's time to `agoMs` before the database's now. */
export async function followUpDueSince(
  db: Database,
  id: string,
  agoMs: number,
): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_follow_ups
    SET created_at = now() - ${agoMs + 3_600_000} * interval '1 millisecond',
      due_at = now() - ${agoMs} * interval '1 millisecond'
    WHERE id = ${id}::uuid`);
}

/**
 * A try of the follow-up in its thread's line, written as the queue keeps
 * one: waiting there, out to a runtime, or ended by the line for `ended`.
 */
export async function followUpQueuedTry(
  db: Database,
  input: {
    followUpId: string;
    turnId: ConversationTurnId;
    topicId: ConversationTopicId;
    agentId: string;
    attempt?: number;
    state?: "queued" | "leased";
    ended?: string;
  },
): Promise<void> {
  const state = input.ended === undefined ? (input.state ?? "queued") : "ended";
  const leased = state === "leased";
  await db.execute(sql`
    INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
      state, take_by, take_ms, priority_class, requester_kind, requester_id,
      turn_nonce, turn_ciphertext, lease_id, runtime_id, lease_expires_at,
      outcome, ended_at, created_at)
    VALUES (${input.turnId}::uuid, ${input.followUpId}::uuid,
      ${input.attempt ?? 1}, ${input.topicId}::uuid, ${state},
      now() + interval '30 seconds', 30000, 'scheduled', 'agent',
      ${input.agentId},
      ${state === "queued" ? sql`'\\x00'::bytea` : sql`NULL`},
      ${state === "queued" ? sql`'\\x00'::bytea` : sql`NULL`},
      ${leased ? sql`gen_random_uuid()` : sql`NULL`},
      ${leased ? sql`gen_random_uuid()` : sql`NULL`},
      ${leased ? sql`now() + interval '3 minutes'` : sql`NULL`},
      ${
        input.ended === undefined
          ? sql`NULL`
          : sql`${JSON.stringify({ outcome: "failed", reason: input.ended })}::jsonb`
      },
      ${input.ended === undefined ? sql`NULL` : sql`now()`}, now())`);
}

/** A set of a follow-up by `armedTurnId`, in an hour unless told. */
export const followUpArmInput = (
  world: FollowUpWorld,
  armedTurnId: ConversationTurnId,
  overrides: Partial<FollowUpArmInput> = {},
): FollowUpArmInput => ({
  id: randomUUID(),
  workspaceId: world.workspaceId,
  armedTurnId,
  askedBy: { kind: "slack_user", id: FOLLOW_UP_ASKER },
  sourceTs: "1700000000.000200",
  afterMinutes: 60,
  note: "check whether the pull request merged",
  ...overrides,
});
