// Test fixtures only.
import { randomUUID } from "node:crypto";
import type { SlackUserKind } from "@werft-ai/contracts";
import { guestUse } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackInstallations,
  slackPeopleKinds,
  workspaces,
} from "../schema.ts";

/**
 * Links a Slack account to the person, in a team of its own whose app says
 * what they are to it; `untold` when it has yet to say.
 */
export async function linkSlackAccount(
  db: Database,
  input: {
    workspaceId: string;
    agentId: string;
    userId: string;
    kind: SlackUserKind | "untold";
  },
): Promise<void> {
  const { workspaceId, agentId, userId, kind } = input;
  const installationId = randomUUID();
  const short = installationId.slice(0, 8).toUpperCase();
  const slackUserId = `U${short}`;
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${short}`,
    teamId: `T${short}`,
    botUserId: `B${short}`,
    status: "verified",
    verifiedAt: sql`now() - interval '1 hour'`,
  });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: `B${short}`,
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: `T${short}`,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: sql`now()`,
  });
  if (kind !== "untold") {
    await db
      .insert(slackPeopleKinds)
      .values({ installationId, slackUserId, kind, seenAt: sql`now()` });
  }
}

/** Runs with guest use open, so the stored settings are what is read. */
export async function withGuestUseOpen<T>(run: () => Promise<T>): Promise<T> {
  guestUse.open = true;
  try {
    return await run();
  } finally {
    guestUse.open = false;
  }
}

/** Stores the workspace's guest setting. */
export const allowGuests = (
  db: Database,
  workspaceId: string,
  enabled: boolean,
) =>
  db
    .update(workspaces)
    .set({
      settings: sql`jsonb_set(${workspaces.settings}, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
    })
    .where(sql`${workspaces.id} = ${workspaceId}`);
