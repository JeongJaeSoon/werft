import { randomBytes, randomUUID } from "node:crypto";
import {
  agentIdentities,
  type Database,
  slackApps,
  slackInstallations,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";

/** An agent whose installed Slack app lacks what this build asks for. */
export async function staleAgentApp(db: Database, workspaceId: string) {
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "문서",
  });
  const id = randomUUID();
  const appId = `A${randomBytes(4).toString("hex").toUpperCase()}`;
  await db.insert(slackApps).values({
    id,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${appId}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botScopes: ["chat:write"],
  });
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId, teamId: "T0ACME" });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U1",
    credentialRef: `slack_app:${id}/slack_bot_token`,
    status: "active",
  });
}
