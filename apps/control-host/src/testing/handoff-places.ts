// Test fixtures only: the conversations of the giver's that work is handed on
// in, each a place of Slack's.
import { randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationTopicId,
  HandoffId,
} from "@werft-ai/contracts";
import {
  channelContexts,
  conversations,
  conversationTopics,
  type Database,
  slackInstallations,
  surfaceBindings,
} from "@werft-ai/db";
import { followUpTurn } from "@werft-ai/db/testing/follow-ups";
import { idOf } from "@werft-ai/db/testing/people";
import { eq } from "drizzle-orm";
import { type HandoffWorld, handIn } from "./handoffs.ts";

export const PLACE_TEAM = "T0HANDS";

/**
 * A conversation of the giver's: the asker's direct message, or a channel
 * `agentIds` are in, which no binding knows the kind of without any.
 */
export async function placeOf(
  db: Database,
  world: HandoffWorld,
  kind: "public_channel" | "private_channel" | "dm",
  { agentIds = [world.giver.agentId], external = false } = {},
): Promise<string> {
  const { workspaceId } = world;
  const own = { id: randomUUID(), workspaceId, agentId: world.giver.agentId };
  if (kind === "dm") {
    const personUserId = idOf(world.asker);
    await db.insert(conversations).values({ ...own, kind, personUserId });
    return own.id;
  }
  const at = {
    teamId: PLACE_TEAM,
    channelId: `C${randomUUID().slice(0, 8).toUpperCase()}`,
  };
  for (const agentId of agentIds) {
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A${installationId.slice(0, 8)}`,
      teamId: PLACE_TEAM,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: at.channelId,
      surfaceKind: kind,
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
      externalShared: external,
      externalSharedAt: new Date(),
    });
  }
  await db
    .insert(channelContexts)
    .values({ id: randomUUID(), workspaceId, ...at });
  await db.insert(conversations).values({ ...own, kind: "channel", ...at });
  return own.id;
}

/** A running turn of the giver's in a thread there. */
async function runningTurnIn(db: Database, conversationId: string) {
  const [place] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (place === undefined) throw new Error("no such conversation");
  const { workspaceId, agentId, kind } = place;
  const topicId = randomUUID() as ConversationTopicId;
  await db.insert(conversationTopics).values({
    id: topicId,
    workspaceId,
    agentId,
    conversationId: place.id,
    conversationKind: kind,
  });
  const turnId = await followUpTurn(
    db,
    { workspaceId, agentId, conversationId: place.id as ConversationId },
    topicId,
  );
  return { topicId, turnId };
}

/** Work a running turn of a thread there hands the receiver. */
export const handInThread = async (
  db: Database,
  world: HandoffWorld,
  conversationId: string,
  shareScope: "private" | "private_channel" | null,
  sources: unknown = null,
): Promise<HandoffId> =>
  handIn(db, world, {
    giver: {
      at: "conversation",
      conversationId,
      ...(await runningTurnIn(db, conversationId)),
      earlierTurnIds: [],
      sourceTs: "1700000000.000100",
      askedPosts: null,
      shareScope,
      sources,
      textAuthors: [],
    },
  });
