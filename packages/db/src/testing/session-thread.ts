// Test fixture only.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";

export { redrawParkedCards } from "../surface/parked-card-redraws.ts";

/**
 * Gives the session a Slack thread, as a mention that opened it leaves it:
 * its agent's app, the app's installation, the channel's binding and the
 * session's primary link. The session names a release.
 */
export async function fixtureSessionThread(
  db: Database,
  sessionId: string,
): Promise<{ linkId: string; workspaceId: string }> {
  const [row] = await db
    .select({
      ownerId: sessions.ownerId,
      workspaceId: agents.workspaceId,
      releaseId: agentReleases.id,
      agentId: agentReleases.agentId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("the session names no release");
  const appRowId = randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  const installationId = randomUUID();
  const bindingId = randomUUID();
  const linkId = randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId: row.workspaceId,
    kind: "agent",
    agentId: row.agentId,
    state: "created",
    appId,
    clientId: `1.${appRowId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: row.workspaceId,
    appId,
    teamId: "T1",
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  await db.insert(surfaceBindings).values({
    id: bindingId,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: "C1",
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(sessionLinks).values({
    id: linkId,
    workspaceId: row.workspaceId,
    ownerId: row.ownerId,
    sessionId,
    installationId,
    surfaceBindingId: bindingId,
    surfaceRef: "slack:T1:C1:100.1",
    channelId: "C1",
    threadId: "100.1",
    openedByTs: "100.1",
    agentId: row.agentId,
    releaseId: row.releaseId,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  return { linkId, workspaceId: row.workspaceId };
}
