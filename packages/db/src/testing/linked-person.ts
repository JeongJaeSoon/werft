// Test fixtures only.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackInstallations,
  slackPeopleKinds,
  users,
} from "../schema.ts";
import type { RoutineWorld } from "./routines.ts";

export type ToldOfPerson =
  | "guest"
  | "external"
  | "member"
  | "unconfirmed"
  | "unlinked";

/** A person of the workspace, by what Slack said of the account they linked. */
export async function linkedPerson(
  db: Database,
  world: RoutineWorld,
  told: ToldOfPerson,
): Promise<string> {
  const id = randomUUID();
  await db.insert(users).values({
    id,
    email: `${id}@example.invalid`,
    displayName: told,
  });
  if (told === "unlinked") return id;
  const [app] = await db
    .update(slackInstallations)
    .set({ status: "verified", verifiedAt: new Date() })
    .where(eq(slackInstallations.id, world.installationId))
    .returning({ teamId: slackInstallations.teamId });
  if (app === undefined) throw new Error("no install");
  await db
    .insert(agentIdentities)
    .values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      provider: "slack_bot",
      installationId: world.installationId,
      externalPrincipalId: "U0BOT",
      credentialRef: `slack_app:${world.installationId}/slack_bot_token`,
      status: "active",
    })
    .onConflictDoNothing();
  const account = `U${id.slice(0, 8).toUpperCase()}`;
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId: id,
    provider: "slack",
    externalTenant: app.teamId,
    externalUserId: account,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  if (told !== "unconfirmed") {
    await db.insert(slackPeopleKinds).values({
      installationId: world.installationId,
      slackUserId: account,
      kind: told,
      seenAt: new Date(Date.now() + 1_000),
    });
  }
  return id;
}
