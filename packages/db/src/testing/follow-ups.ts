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
