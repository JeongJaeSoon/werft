import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackChannelMemberCache,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresChannelMemberStore } from "./slack-channel-members.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function linkedUser(
  workspaceId: string,
  teamId: string,
  slackUserId: string,
) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: teamId,
    externalUserId: slackUserId,
    status: "active",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  return userId;
}

test("a channel of 20,000 people is kept whole and answers who is in it", async () => {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "bot",
  });
  const key = {
    appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
    teamId: `T${randomUUID().slice(0, 8).toUpperCase()}`,
  };
  const registered = await registerSlackInstallation(db, {
    ...key,
    workspaceId,
  });
  if (registered.outcome === "app_deleted") throw new Error("app deleted");
  const installationId = registered.installation.id;
  await verifySlackInstallation(db, { ...key, botUserId: "U0BOT" });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `ref-${agentId}`,
  });
  // Read times are milliseconds: one in the verify's millisecond is refused.
  await Bun.sleep(2);
  const member = await linkedUser(workspaceId, key.teamId, "U0MEMBER");
  const stranger = await linkedUser(workspaceId, key.teamId, "U0STRANGER");
  const store = createPostgresChannelMemberStore(db);
  const memberIds = [
    ...Array.from({ length: 19_999 }, (_, i) => `U0P${i}`),
    "U0MEMBER",
  ];

  const read = await store.cached(installationId, "G0CROWD");
  expect(
    await store.remember(installationId, "G0CROWD", memberIds, read.checkedAt),
  ).toBe(true);

  const [row] = await db
    .select({
      size: sql<number>`cardinality(${slackChannelMemberCache.memberIds})`,
    })
    .from(slackChannelMemberCache)
    .where(eq(slackChannelMemberCache.installationId, installationId));
  expect(Number(row?.size)).toBe(20_000);
  const answer = async (userId: string) => {
    const subject = await store.subject({ workspaceId, agentId, userId });
    if (subject === null) return "no subject";
    const cached = await store.cached(subject.installationId, "G0CROWD");
    if (cached.memberIds === null) return "unconfirmed";
    return cached.memberIds.includes(subject.slackUserId)
      ? "member"
      : "not_member";
  };
  expect(await answer(member)).toBe("member");
  expect(await answer(stranger)).toBe("not_member");
});
