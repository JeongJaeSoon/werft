// Test fixture only.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  channelContexts,
  conversations,
  sessions,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";

/** Moves the session to a channel; `null` is one no binding tells the kind of. */
export async function moveToChannel(
  db: Database,
  sessionId: string,
  kind: "public_channel" | null,
) {
  const [row] = await db
    .select({ workspaceId: sessions.ownerId, agentId: agentReleases.agentId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId));
  if (row === undefined) throw new Error("the session names no release");
  const { workspaceId, agentId } = row;
  const conversationId = randomUUID();
  const channelId = `C0${randomUUID().slice(0, 8).toUpperCase()}`;
  const place = { workspaceId, teamId: "T0WRITER", channelId };
  await db.insert(channelContexts).values({ id: randomUUID(), ...place });
  await db
    .insert(conversations)
    .values({ id: conversationId, agentId, kind: "channel", ...place });
  if (kind !== null) {
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A0${installationId.slice(0, 8)}`,
      teamId: place.teamId,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: kind,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  await db
    .update(sessions)
    .set({ parentConversationId: conversationId })
    .where(eq(sessions.id, sessionId));
}
