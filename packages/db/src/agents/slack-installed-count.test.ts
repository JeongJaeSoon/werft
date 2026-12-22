import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agents,
  memberships,
  slackApps,
  slackInstallations,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresAgentStore } from "./agents.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  admin = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  await db.insert(users).values({
    id: admin,
    email: `${admin}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "admin",
  });
  await db
    .insert(memberships)
    .values({ workspaceId, userId: admin, role: "admin" });
});

afterEach(async () => {
  await client.close();
});

async function agent() {
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
    },
    { userId: admin },
  );
  return agentId;
}

// A bot installed from an app: console-made when `made` names its state.
async function install(
  agentId: string,
  made?: "created" | "deleted",
  status: "active" | "revoked" = "active",
) {
  const appId = `A${randomUUID().slice(0, 8).toUpperCase()}`;
  if (made)
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: made,
      appId,
      clientId: `1.${appId}`,
      redirectUrl: "https://example.invalid/slack/callback",
      botTokenRef: `slack_app:${agentId}/slack_bot_token`,
    });
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId, teamId: "T1" });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: `U${appId}`,
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status,
    ...(status === "revoked" ? { revokedAt: new Date() } : {}),
  });
}

const slackInstalled = async () =>
  (await createPostgresAgentStore(db).count(workspaceId, { userId: admin }))
    .slack_installed;

describe("the agent counts' slack_installed", () => {
  test("a workspace whose only Slack app is hand-made counts its agent", async () => {
    await install(await agent());
    await agent();
    expect(await slackInstalled()).toBe(1);
  });

  test("a console-made app counts as well", async () => {
    await install(await agent(), "created");
    expect(await slackInstalled()).toBe(1);
  });

  test("no bot, a revoked bot and a deleted app's bot count none", async () => {
    await agent();
    await install(await agent(), undefined, "revoked");
    await install(await agent(), "deleted");
    expect(await slackInstalled()).toBe(0);
  });

  test("an archived agent's bot is not counted", async () => {
    const archived = await agent();
    await install(archived);
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, archived));
    expect(await slackInstalled()).toBe(0);
  });

  test("a bot on an agent the reader cannot see is not counted", async () => {
    await install(await agent());
    const outsider = randomUUID();
    await db.insert(users).values({
      id: outsider,
      email: `${outsider}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "outsider",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: outsider, role: "member" });
    const store = createPostgresAgentStore(db);
    expect(
      (await store.count(workspaceId, { userId: outsider })).slack_installed,
    ).toBe(0);
    expect(await slackInstalled()).toBe(1);
  });
});
