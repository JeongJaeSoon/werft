// Test fixtures only.
import { randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  SessionId,
} from "@werft-ai/contracts";
import type {
  FollowUpArm,
  FollowUpArmInput,
  FollowUpTurnAsker,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresFollowUpStore } from "../conversations/follow-ups.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "./fixture-agent.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { makeFixtureRelease } from "./spec-pins.ts";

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
 * Makes the world's channel one a follow-up wakes in: the agent published and
 * its rollout on, its Slack app and install, and the channel's binding, public and on
 * unless told.
 */
export async function followUpPlace(
  db: Database,
  world: FollowUpWorld,
  binding: {
    kind?: "public_channel" | "private_channel";
    /** The caller publishes the agent with a release of its own. */
    unpublished?: true;
  } = {},
): Promise<{ installationId: string; bindingId: string }> {
  const installationId = randomUUID();
  const bindingId = randomUUID();
  // Published: nobody but its owners may use one that is not.
  if (!binding.unpublished) {
    await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
    });
  }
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

/**
 * A session that is the work of the world's thread, linked `agoMs` before the
 * database's now. The world's place is made first.
 */
export async function followUpSession(
  db: Database,
  world: FollowUpWorld,
  threadTs: string,
  agoMs = 0,
): Promise<SessionId> {
  const sessionId = randomUUID() as SessionId;
  await db.execute(sql`
    INSERT INTO sessions (id, workspace_id, owner_id, repository_mode)
    VALUES (${sessionId}::uuid, ${world.workspaceId}::uuid,
      ${world.workspaceId}, 'none')`);
  await followUpLink(db, world, threadTs, sessionId, agoMs);
  return sessionId;
}

/** Has the session be the work of the world's thread, since `agoMs` ago. */
export async function followUpLink(
  db: Database,
  world: Pick<FollowUpWorld, "workspaceId" | "agentId">,
  threadTs: string,
  sessionId: string,
  agoMs = 0,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id,
      thread_id, opened_by_ts, agent_id, release_id, created_at, closed_at,
      closed_reason)
    SELECT gen_random_uuid(), b.workspace_id, ${world.workspaceId},
      ${sessionId}::uuid, b.installation_id, b.id,
      ${`${FOLLOW_UP_CHANNEL}:${threadTs}`}, ${FOLLOW_UP_CHANNEL},
      ${threadTs}, ${threadTs}, a.id, a.active_release_id,
      now() - ${agoMs} * interval '1 millisecond', now(), 'completed'
    FROM surface_bindings b JOIN agents a ON a.id = b.agent_id
    WHERE b.agent_id = ${world.agentId}::uuid
      AND b.external_surface_id = ${FOLLOW_UP_CHANNEL}`);
}

/** A post the inbox took in from the thread, `agoMs` before the database's now. */
export async function followUpPost(
  db: Database,
  world: FollowUpWorld,
  input: {
    threadTs: string;
    agoMs: number;
    fromBot?: boolean;
    author?: string;
    /** Taken in and not looked at yet. */
    unread?: boolean;
  },
): Promise<void> {
  await db.execute(sql`
    INSERT INTO slack_inbound_events (id, workspace_id, agent_id, team_id,
      slack_app_id, app_id, event_id, event_type, status, payload, from_bot,
      author_user_id, conversation_key, received_at)
    SELECT gen_random_uuid(), sa.workspace_id, sa.agent_id, ${FOLLOW_UP_TEAM},
      sa.id, sa.app_id, ${`Ev${randomUUID()}`}, 'message',
      ${input.unread ? "received" : "processed"},
      ${input.unread ? sql`'{}'::jsonb` : sql`NULL`},
      ${input.fromBot ?? false}, ${input.author ?? FOLLOW_UP_ASKER},
      sa.id::text || ${`:${FOLLOW_UP_CHANNEL}:${input.threadTs}`},
      now() - ${input.agoMs} * interval '1 millisecond'
    FROM slack_apps sa WHERE sa.agent_id = ${world.agentId}::uuid`);
}

/** Moves a follow-up's time to `agoMs` before the database's now, set an hour before that. */
export async function followUpDueSince(
  db: Database,
  id: string,
  agoMs: number,
): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_follow_ups
    SET created_at = now() - ${agoMs + 3_600_000} * interval '1 millisecond',
      wakes_since = now() - ${agoMs + 3_600_000} * interval '1 millisecond',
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

/**
 * What a set asks beyond its input, there for one call: the turn's permit, a
 * runtime's lease of it and the agent's binding of the channel. Hands back
 * the lease's holder; `release` takes away what was missing before.
 */
export async function followUpHeld(
  db: Database,
  turnId: ConversationTurnId,
): Promise<{
  holder: FollowUpArmInput["holder"];
  release(): Promise<void>;
}> {
  const [turn] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    channel_id: string | null;
  }>(
    await db.execute(sql`
      SELECT t.workspace_id, t.agent_id, c.channel_id
      FROM conversation_turns t
      JOIN conversations c ON c.id = t.conversation_id
      WHERE t.id = ${turnId}::uuid`),
  );
  if (turn === undefined) throw new Error("no such turn");
  const installationId = randomUUID();
  const [bound] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM surface_bindings
      WHERE agent_id = ${turn.agent_id}::uuid
        AND external_surface_id = ${turn.channel_id}`),
  );
  // A DM's conversation names no channel to bind.
  if (bound === undefined && turn.channel_id !== null) {
    // An app id of its own: another world's install may hold the shared one.
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${turn.workspace_id}::uuid,
        ${`A-${installationId}`}, ${FOLLOW_UP_TEAM})`);
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
      VALUES (${randomUUID()}::uuid, ${turn.workspace_id}::uuid,
        ${turn.agent_id}::uuid, 'slack', ${installationId}::uuid,
        ${turn.channel_id}, 'public_channel', 'on', 'mention', '{}',
        'full', 'ready')`);
  }
  const permit = rowsOf(
    await db.execute(sql`
      INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
        connection_id, path, model, max_tokens, max_request_bytes, call_key,
        expires_at)
      VALUES (${turnId}::uuid, sha256(convert_to(${turnId}, 'UTF8')), 'none',
        'conn-messages', '/v1/messages', 'claude-haiku-4-5', 256, 4096,
        ${`${turnId}:m2`}, now() + interval '3 minutes')
      ON CONFLICT (turn_id) DO NOTHING RETURNING turn_id`),
  );
  const leaseOf = async () =>
    rowsOf<{ lease_id: string | null; runtime_id: string | null }>(
      await db.execute(sql`
        SELECT lease_id, runtime_id FROM conversation_turn_queue
        WHERE turn_id = ${turnId}::uuid`),
    )[0];
  const before = await leaseOf();
  if (before === undefined) {
    await followUpQueuedTry(db, {
      followUpId: randomUUID(),
      turnId,
      // In no thread's line: it holds up no other turn of the thread.
      topicId: randomUUID() as ConversationTopicId,
      agentId: turn.agent_id,
      state: "leased",
    });
  }
  const lease = before ?? (await leaseOf());
  return {
    holder: {
      leaseId: (lease?.lease_id ?? randomUUID()) as ConversationTurnLeaseId,
      runtimeId: (lease?.runtime_id ?? randomUUID()) as ConversationRuntimeId,
    },
    async release() {
      if (before === undefined) {
        await db.execute(sql`
          DELETE FROM conversation_turn_queue WHERE turn_id = ${turnId}::uuid`);
      }
      if (permit.length > 0) {
        await db.execute(sql`
          DELETE FROM conversation_turn_permits
          WHERE turn_id = ${turnId}::uuid`);
      }
      if (bound === undefined) {
        await db.execute(sql`
          DELETE FROM surface_bindings
          WHERE installation_id = ${installationId}::uuid`);
        await db.execute(sql`
          DELETE FROM slack_installations
          WHERE id = ${installationId}::uuid`);
      }
    },
  };
}

/** `armAtomic` as the runtime that holds the turn asks it. */
export async function followUpArm(
  db: Database,
  input: Omit<FollowUpArmInput, "holder">,
): Promise<FollowUpArm> {
  const held = await followUpHeld(db, input.armedTurnId);
  try {
    return await createPostgresFollowUpStore(db).armAtomic({
      ...input,
      holder: held.holder,
    });
  } finally {
    await held.release();
  }
}

/** The Slack person every fixture turn and follow-up is for, asking again. */
export const followUpAsker = (): FollowUpTurnAsker => ({
  askedBy: { kind: "slack_user", id: FOLLOW_UP_ASKER },
  turnId: randomUUID() as ConversationTurnId,
});

/** A set of a follow-up by `armedTurnId`, in an hour unless told. */
export const followUpArmInput = (
  world: FollowUpWorld,
  armedTurnId: ConversationTurnId,
  overrides: Partial<Omit<FollowUpArmInput, "holder">> = {},
): Omit<FollowUpArmInput, "holder"> => ({
  id: randomUUID(),
  workspaceId: world.workspaceId,
  armedTurnId,
  askedBy: { kind: "slack_user", id: FOLLOW_UP_ASKER },
  sourceTs: "1700000000.000200",
  afterMinutes: 60,
  note: "check whether the pull request merged",
  hold: null,
  ...overrides,
});
