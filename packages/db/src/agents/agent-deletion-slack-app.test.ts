import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackAppStore } from "../surface/slack-apps.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";

const {
  agentReleases,
  agents,
  receipts,
  secretValues,
  slackAppCleanups,
  slackApps,
} = schema;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let slackAppId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const store = () => createPostgresSlackAppStore(db, key);

/** An agent with the app Werft made for it, installed. */
beforeEach(async () => {
  await db.delete(slackAppCleanups);
  await db.delete(secretValues);
  workspaceId = randomUUID();
  slackAppId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  await store().beginAgentApp({
    workspaceId,
    agentId,
    actor: null,
    redirectUrl: "https://console.example/cb",
    newId: slackAppId,
    staleBefore: new Date(0),
    replaceUncertain: false,
  });
  await store().finishCreate({
    workspaceId,
    slackAppId,
    tokenUserId: "U0MAKER",
    tokenTeamId: null,
    created: {
      appId: `A0${randomBytes(4).toString("hex").toUpperCase()}`,
      clientId: "1.2",
      clientSecret: randomUUID(),
      signingSecret: randomUUID(),
    },
  });
  await store().storeBotToken({
    workspaceId,
    slackAppId,
    botToken: randomUUID(),
    scopes: ["chat:write"],
    actor: null,
  });
});

async function deleteAgent() {
  const admin = await person(db, workspaceId, "owner");
  const deleted = await createPostgresAgentStore(db).archive({
    principal: admin,
    workspaceId,
    agentId,
    deletedBy: idOf(admin),
  });
  expect(deleted.outcome).toBe("archived");
}

const secretsLeft = async () =>
  (await db.select({ purpose: secretValues.purpose }).from(secretValues)).map(
    ({ purpose }) => purpose,
  );

test("deleting an agent alone cuts its Slack app off and leaves the app in Slack", async () => {
  await deleteAgent();

  expect(await db.select().from(slackAppCleanups)).toEqual([]);
  expect(await secretsLeft()).toEqual([]);
  expect(
    await db
      .select({ state: slackApps.state })
      .from(slackApps)
      .where(eq(slackApps.id, slackAppId)),
  ).toEqual([{ state: "created" }]);
});

test("the app of a deleted agent is listed as one, and an owner deletes it with a receipt", async () => {
  const listed = async () =>
    (await store().listMade(workspaceId)).map(({ app, agent }) => [
      app.id,
      agent?.deleted,
    ]);
  expect(await listed()).toEqual([[slackAppId, false]]);
  await deleteAgent();
  expect(await listed()).toEqual([[slackAppId, true]]);

  const owner = await person(db, workspaceId, "owner");
  const deleted = await store().deleteApp({
    workspaceId,
    slackAppId,
    actor: { principal: owner, action: "binding.manage" },
  });
  expect(deleted.outcome).toBe("deleted");
  expect(await listed()).toEqual([]);
  expect(await db.select().from(slackAppCleanups)).toHaveLength(1);
  expect(
    await db
      .select({ actor: receipts.actor })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, "delete_slack_app"),
        ),
      ),
  ).toEqual([
    { actor: expect.objectContaining({ actor_user_id: idOf(owner) }) },
  ]);
});

test("an app deleted just before its agent is still taken out of Slack, its bot token revoked", async () => {
  const deleted = await store().deleteApp({
    workspaceId,
    slackAppId,
    actor: null,
  });
  if (deleted.outcome !== "deleted") throw new Error(deleted.outcome);
  const booked = await db.select().from(slackAppCleanups);
  expect(booked).toHaveLength(1);
  await deleteAgent();

  expect(await db.select().from(slackAppCleanups)).toEqual(booked);
  expect(await secretsLeft()).toEqual(["slack_bot_token"]);
});
