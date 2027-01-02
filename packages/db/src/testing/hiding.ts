// Test fixtures only: conversations an owner hides, with what was opened from
// them, written through the stores where one makes the row.
import { randomInt, randomUUID } from "node:crypto";
import type { ConversationId } from "@werft-ai/contracts";
import type { Caller, HidingAct, SessionViewer } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { idOf, person } from "./people.ts";
import { queuedSession } from "./sessions.ts";
import { makeFixtureRelease, releaseAgent } from "./spec-pins.ts";

export const HIDING_TEAM = "T0HIDE";
export const HIDING_CHANNEL = "C0HIDE";

export type HidingWorld = {
  workspaceId: string;
  releaseId: string;
  agentId: string;
  installationId: string;
  bindingId: string;
  /** Who starts the conversations. */
  member: Caller;
  admin: Caller;
  primaryOwner: Caller;
};

/** An agent on Slack in one channel, public unless told, and its people. */
export async function hidingWorld(
  db: Database,
  kind: "public_channel" | "private_channel" = "public_channel",
): Promise<HidingWorld> {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { agentId } = await releaseAgent(db, releaseId);
  const primaryOwner = await person(db, workspaceId, "owner");
  await db.execute(sql`
    UPDATE workspaces SET primary_owner_user_id = ${idOf(primaryOwner)}::uuid
    WHERE id = ${workspaceId}::uuid`);
  const place = await onSlack(db, workspaceId, agentId, kind);
  return {
    workspaceId,
    releaseId,
    agentId,
    ...place,
    member: await person(db, workspaceId, "member"),
    admin: await person(db, workspaceId, "owner"),
    primaryOwner,
  };
}

export async function onSlack(
  db: Database,
  workspaceId: string,
  agentId: string,
  kind: "public_channel" | "private_channel",
) {
  const installationId = randomUUID();
  const bindingId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
      client_id, redirect_url)
    VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, 'agent',
      ${agentId}::uuid, 'created', ${appId}, ${`1.${appId}`},
      'https://example.invalid/slack/callback')`);
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status,
      bot_user_id, verified_at)
    VALUES (${installationId}::uuid, ${workspaceId}::uuid, ${appId},
      ${HIDING_TEAM}, 'verified', ${`U${appId}`}, now())`);
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
    VALUES (${bindingId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      'slack', ${installationId}::uuid, ${HIDING_CHANNEL}, ${kind}, 'on',
      'mention', '{}', 'full', 'ready')`);
  return { installationId, bindingId };
}

/** Another agent of the world's workspace, in the same channel. */
export async function besideAgent(
  db: Database,
  world: HidingWorld,
): Promise<HidingWorld> {
  const { workspaceId } = world;
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { agentId } = await releaseAgent(db, releaseId);
  const place = await onSlack(db, workspaceId, agentId, "public_channel");
  return { ...world, releaseId, agentId, ...place };
}

export type HidingTopic = {
  conversationId: ConversationId;
  topicId: string;
  /** The person's turn there, ended with an answer. */
  turnId: string;
  /** The session that turn opened. */
  sessionId: string;
};

/** The person's turn in the topic and the session it opened. */
async function asked(
  db: Database,
  world: HidingWorld,
  by: Caller,
  conversationId: ConversationId,
  topicId: string,
): Promise<HidingTopic> {
  const turnId = randomUUID();
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id,
      created_at, ended_at, decision, answer_text)
    VALUES (${turnId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${conversationId}::uuid, ${topicId}::uuid, 'm2',
      'decided', 'user', ${idOf(by)}, now(), now(), 'reply', 'an answer')`);
  const sessionId = await openedSession(db, world, by, conversationId);
  await db.execute(sql`
    INSERT INTO conversation_turn_sessions (turn_id, session_id)
    VALUES (${turnId}::uuid, ${sessionId}::uuid)`);
  return { conversationId, topicId, turnId, sessionId };
}

/** A queued session of `by`, seen by whoever sees the conversation: a DM's alone. */
export async function openedSession(
  db: Database,
  world: Pick<HidingWorld, "releaseId">,
  by: Caller,
  conversationId: ConversationId | null,
): Promise<string> {
  const sessionId = await queuedSession(db, {
    principal: by,
    agentReleaseId: world.releaseId,
  });
  await db.execute(sql`
    UPDATE sessions SET parent_conversation_id = ${conversationId}::uuid
    WHERE id = ${sessionId}::uuid`);
  await db.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
    SELECT s.id, s.owner_id, s.workspace_id, 'private' FROM sessions s
    JOIN conversations c ON c.id = s.parent_conversation_id AND c.kind = 'dm'
    WHERE s.id = ${sessionId}::uuid`);
  return sessionId;
}

/** A thread its member began with the agent, in the world's channel or another. */
export async function hidingThread(
  db: Database,
  world: HidingWorld,
  threadTs: string,
  by = world.member,
  channelId = HIDING_CHANNEL,
): Promise<HidingTopic> {
  const store = createPostgresConversationStore(db);
  const thread = { teamId: HIDING_TEAM, channelId };
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    ...thread,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    ...thread,
    threadTs,
  });
  return asked(db, world, by, conversation.id, topic.id);
}

/** A topic of the member's DM with the agent, kept on the web alone. */
export async function hidingDm(
  db: Database,
  world: HidingWorld,
  by = world.member,
): Promise<HidingTopic> {
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "dm",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    personUserId: idOf(by),
  });
  const topicId = randomUUID();
  await db.execute(sql`
    INSERT INTO conversation_topics (id, workspace_id, agent_id,
      conversation_id, conversation_kind)
    VALUES (${topicId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${conversation.id}::uuid, 'dm')`);
  return asked(db, world, by, conversation.id, topicId);
}

/**
 * What the member wrote in the agent's talk with its team, with the session it
 * opened, or with `thread` a thread of that talk. With `teamId`, in the talk
 * of another team, which does not manage the agent: a closed one.
 */
export async function hidingTeamTalk(
  db: Database,
  world: HidingWorld,
  { thread = false, teamId }: { thread?: boolean; teamId?: string } = {},
): Promise<HidingTopic> {
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "team",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    managingTeamId: teamId ?? (await fixtureTeam(db, world.workspaceId)),
  });
  const topicId = randomUUID();
  await db.execute(sql`
    INSERT INTO conversation_topics (id, workspace_id, agent_id,
      conversation_id, conversation_kind)
    VALUES (${topicId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${conversation.id}::uuid, 'team')`);
  const topic = await asked(db, world, world.member, conversation.id, topicId);
  if (thread) {
    await db.execute(sql`
      UPDATE conversation_topics SET session_id = ${topic.sessionId}::uuid
      WHERE id = ${topicId}::uuid`);
  }
  return topic;
}

/** Shows the session to the people, or the team, chosen, and to who holds it. */
export async function shareWith(
  db: Database,
  sessionId: string,
  chosen: { people: readonly Caller[] } | { teamId: string },
): Promise<void> {
  const team = "teamId" in chosen;
  await db.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
    SELECT id, owner_id, workspace_id, ${team ? "team" : "people"}
    FROM sessions WHERE id = ${sessionId}::uuid
    ON CONFLICT (session_id) DO UPDATE SET scope = excluded.scope`);
  const targets = team
    ? [{ userId: null, teamId: chosen.teamId }]
    : chosen.people.map((one) => ({ userId: idOf(one), teamId: null }));
  for (const { userId, teamId } of targets) {
    await db.execute(sql`
      INSERT INTO session_share_targets (id, workspace_id, session_id, user_id,
        team_id)
      SELECT gen_random_uuid(), workspace_id, id, ${userId}::uuid,
        ${teamId}::uuid
      FROM sessions WHERE id = ${sessionId}::uuid`);
  }
}

/** A session `by` opened from a channel's thread that they alone see. */
export async function aloneInThread(
  db: Database,
  world: HidingWorld,
  by: Caller,
  threadTs: string,
  channelId = HIDING_CHANNEL,
): Promise<string> {
  const sessionId = await openedSession(db, world, by, null);
  await db.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
    SELECT id, owner_id, workspace_id, 'private' FROM sessions
    WHERE id = ${sessionId}::uuid`);
  await db.execute(sql`
    INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id,
      installation_id, channel_id, thread_ts, requester_user_id, post_mode)
    VALUES (${sessionId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${world.installationId}::uuid, ${channelId},
      ${threadTs}, ${idOf(by)}::uuid, 'allow')`);
  return sessionId;
}

/** A session `by` forked from another's checkpoint, theirs alone if `closed`. */
export async function copyOf(
  db: Database,
  world: HidingWorld,
  sourceId: string,
  by: Caller,
  closed?: ConversationId,
): Promise<string> {
  const sessionId = await openedSession(db, world, by, closed ?? null);
  await db.execute(sql`
    UPDATE sessions SET forked_from_session_id = ${sourceId}::uuid,
      forked_from_revision = 1
    WHERE id = ${sessionId}::uuid`);
  return sessionId;
}

/** A session `by` that carries on what was said in another, as `copyOf` has it. */
export async function carriedOn(
  db: Database,
  world: HidingWorld,
  sourceId: string,
  by: Caller,
  closed?: ConversationId,
  said = "What was said before.",
): Promise<string> {
  const sessionId = await openedSession(db, world, by, closed ?? null);
  await db.execute(sql`
    INSERT INTO session_carried_turns (session_id, position, from_session_id,
      asked, answered, said_at)
    VALUES (${sessionId}::uuid, 0, ${sourceId}::uuid, ${said}, ${said}, now()),
      (${sessionId}::uuid, 1, ${sourceId}::uuid, ${said}, ${said}, now())`);
  return sessionId;
}

type HidingPlace = Pick<HidingWorld, "workspaceId" | "agentId">;

/** What the policy says of the caller, where they are in no private channel. */
export const viewerIn = (
  world: HidingPlace,
  caller: Caller,
): SessionViewer => ({
  userId: idOf(caller),
  apiKeyId: null,
  keyAgentId: null,
  agentIds: [world.agentId],
  privateChannels: [],
});

/** One act of a person of the world, who writes no reason. */
export const actIn = (
  world: HidingPlace,
  caller: Caller,
): HidingAct & { principal: Caller } => ({
  workspaceId: world.workspaceId,
  userId: idOf(caller),
  viewer: viewerIn(world, caller),
  principal: caller,
  receiptId: randomUUID(),
  reasonWritten: false,
});

type Records = Parameters<typeof createPostgresConversationHiding>[1];

/** Hides the conversation that the session or topic is of. */
export async function hiddenBy(
  db: Database,
  world: HidingPlace,
  caller: Caller,
  id: string,
  records: Records = "disabled",
): Promise<string> {
  const hidden = await createPostgresConversationHiding(db, records).hide({
    ...actIn(world, caller),
    ref: { by: "id", id },
  });
  if (hidden.outcome !== "hidden") throw new Error(JSON.stringify(hidden));
  return hidden.hiddenId;
}

/** Books its deletion, hidden already or not. */
export async function deletedBy(
  db: Database,
  world: HidingPlace,
  caller: Caller,
  id: string,
  records: Records = "disabled",
): Promise<string> {
  const booked = await createPostgresConversationHiding(
    db,
    records,
  ).scheduleDeletion({
    ...actIn(world, caller),
    ref: { by: "id", id },
    reason: "personal_data",
  });
  if (booked.outcome !== "hidden") throw new Error(JSON.stringify(booked));
  return booked.hiddenId;
}

/** What the DM's turn answers was written in Slack, in no thread. */
export async function askedInSlack(
  db: Database,
  world: HidingWorld,
  dm: HidingTopic,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, conversation_turn_id)
    VALUES (${world.workspaceId}::uuid, ${world.agentId}::uuid,
      ${HIDING_TEAM}, 'D0HIDE', ${`${Date.now()}.${randomInt(1_000_000)}`},
      'reply', ${dm.turnId}::uuid)`);
}

/** A message its person wrote in the console, in the DM's topic. */
export async function webMessage(
  db: Database,
  world: HidingWorld,
  dm: HidingTopic,
): Promise<string> {
  const inputId = randomUUID();
  await db.execute(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
      requester_kind, requester_id, client_message_id, body, slack_mirror)
    VALUES (${inputId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${dm.topicId}::uuid,
      (SELECT count(*) + 1 FROM conversation_inputs
        WHERE topic_id = ${dm.topicId}::uuid),
      'user', ${idOf(world.member)}, ${inputId}, 'read it', 'not_target')`);
  return inputId;
}
