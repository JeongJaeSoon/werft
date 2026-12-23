import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SlackUserKind } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackPeopleKinds } from "../surface/schema-slack-people.ts";
import { createPostgresSlackInstallStore } from "../surface/slack-install-states.ts";
import { createPostgresSlackPeopleKindStore } from "../surface/slack-people-kinds.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import {
  createPostgresLinkedSlackAccountStore,
  heldRequesterKind,
} from "./linked-slack-accounts.ts";

const ws = randomUUID();
const userId = randomUUID();
const TEAM = "T0LINKED";
const HOUR = 60 * 60_000;

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await db.insert(schema.workspaces).values({ id: ws, slug: ws, name: "ws" });
  await person(userId, "U0A");
});

afterEach(() => client.close());

async function person(id: string, slackUserId: string) {
  await db
    .insert(schema.users)
    .values({ id, email: `${id}@example.invalid`, displayName: "p" });
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: ws,
    userId: id,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
}

/** An agent's app, verified in the team `hoursAgo`. */
async function install(hoursAgo = 0) {
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
  });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  const agentId = release?.agentId as string;
  const id = randomUUID();
  const appId = `A${id.slice(0, 8).toUpperCase()}`;
  await db.insert(schema.slackInstallations).values({
    id,
    workspaceId: ws,
    appId,
    teamId: TEAM,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(Date.now() - hoursAgo * HOUR),
  });
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId: ws,
    agentId,
    provider: "slack_bot",
    installationId: id,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${id}/slack_bot_token`,
    status: "active",
  });
  return { id, agentId, key: { appId, teamId: TEAM } };
}

const told = (
  installationId: string,
  kind: SlackUserKind,
  hoursAgo = 0,
  slackUserId = "U0A",
) =>
  db.insert(slackPeopleKinds).values({
    installationId,
    slackUserId,
    kind,
    seenAt: new Date(Date.now() - hoursAgo * HOUR + 1),
  });

const store = () => createPostgresLinkedSlackAccountStore(db);
const mine = async () => {
  const [one, ...more] = await store().accountsOf(ws, userId);
  expect(more).toEqual([]);
  return one;
};
const due = async () => (await store().due(10)).map((one) => one.slackUserId);

test("nothing told is to be asked through the live installs, newest first; with none left it is not", async () => {
  expect(await mine()).toEqual({
    workspaceId: ws,
    teamId: TEAM,
    slackUserId: "U0A",
    kind: null,
    installs: [],
    ask: false,
  });
  expect(await due()).toEqual([]);
  const first = await install(3);
  const second = await install(2);
  expect(await mine()).toMatchObject({
    kind: null,
    ask: true,
    installs: [second, first].map(({ id, agentId }) => ({
      installationId: id,
      agentId,
    })),
  });
  expect(await due()).toEqual(["U0A"]);
});

test("the latest word of any install answers", async () => {
  const first = await install(9);
  const second = await install(9);
  await told(first.id, "guest", 3);
  await told(second.id, "member", 2);
  expect(await mine()).toMatchObject({ kind: "member", ask: false });
  await db
    .update(slackPeopleKinds)
    .set({ seenAt: new Date() })
    .where(eq(slackPeopleKinds.installationId, first.id));
  expect(await mine()).toMatchObject({ kind: "guest", ask: false });
  expect(await due()).toEqual([]);
});

test.each(["team", "workspace"] as const)(
  "what an app of another %s says of the same account id is not this account's",
  async (other) => {
    await install(1);
    const elsewhere = randomUUID();
    await db
      .insert(schema.workspaces)
      .values({ id: elsewhere, slug: elsewhere, name: "other" });
    const id = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id,
      workspaceId: other === "workspace" ? elsewhere : ws,
      appId: `A${id.slice(0, 8).toUpperCase()}`,
      teamId: other === "team" ? "T0OTHER" : TEAM,
    });
    await told(id, "guest");
    expect(await mine()).toMatchObject({ kind: null, ask: true });
    expect(await heldRequesterKind(db, ws, { kind: "user", id: userId })).toBe(
      "unconfirmed",
    );
  },
);

test("a requester is held by what is stored of the person behind them", async () => {
  const { id } = await install(1);
  const keyId = randomUUID();
  await db.insert(schema.memberships).values({
    workspaceId: ws,
    userId,
    role: "member",
  });
  await db.insert(schema.apiKeys).values({
    id: keyId,
    keyHash: Buffer.from(keyId),
    ownerId: ws,
    workspaceId: ws,
    kind: "personal",
    createdByUserId: userId,
    scopes: ["sessions:write"],
  });
  const held = async () => [
    await heldRequesterKind(db, ws, { kind: "user", id: userId }),
    await heldRequesterKind(db, ws, { kind: "api_key", id: keyId }),
  ];
  expect(await held()).toEqual(["unconfirmed", "unconfirmed"]);
  await told(id, "guest");
  expect(await held()).toEqual(["guest", "guest"]);
  await db.update(schema.memberships).set({ role: "admin" });
  expect(await held()).toEqual(["guest", "guest"]);
  await db.delete(slackPeopleKinds);
  expect(await held()).toEqual([null, null]);
  for (const requester of [
    { kind: "agent", id: userId },
    { kind: "slack_user", id: "U0A" },
    { kind: "api_key", id: randomUUID() },
    { kind: null, id: null },
  ]) {
    expect(await heldRequesterKind(db, ws, requester)).toBeNull();
  }
});

test("a linked guest outlives the app that said so; a member and one nobody linked do not", async () => {
  const { id, key } = await install(1);
  const member = randomUUID();
  await person(member, "U0B");
  const unlinked = randomUUID();
  await person(unlinked, "U0C");
  await db
    .update(schema.linkedAccounts)
    .set({
      status: "revoked",
      revokedReason: "unlinked",
      revokedAt: new Date(),
    })
    .where(eq(schema.linkedAccounts.userId, unlinked));
  await told(id, "guest");
  await told(id, "member", 0, "U0B");
  await told(id, "guest", 0, "U0C");
  await told(id, "guest", 0, "U0NOBODY");
  expect(
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null),
  ).toBe("revoked");
  expect(
    await db
      .select({ who: slackPeopleKinds.slackUserId })
      .from(slackPeopleKinds),
  ).toEqual([{ who: "U0A" }]);
  expect(await mine()).toMatchObject({ kind: "guest", ask: false });
  expect((await store().accountsOf(ws, member))[0]).toMatchObject({
    kind: null,
    ask: false,
  });
  expect(await store().accountsOf(ws, unlinked)).toEqual([]);

  // Installed again: whoever was held a member for want of a word, and the
  // guest, are asked about anew.
  const again = await install();
  expect(await mine()).toMatchObject({ kind: "guest", ask: true });
  expect((await store().accountsOf(ws, member))[0]).toMatchObject({
    kind: null,
    ask: true,
  });
  await createPostgresSlackPeopleKindStore(db).applyChange({
    installationId: again.id,
    slackUserId: "U0A",
    kind: "member",
    seenAt: new Date(Date.now() + 5),
  });
  expect(await mine()).toMatchObject({ kind: "member", ask: false });
});

test("the pass is given those never told first, then those told a day ago, oldest first", async () => {
  const { id } = await install(200);
  await told(id, "member", 25);
  for (const [slackUserId, hoursAgo] of [
    ["U0OLDER", 48],
    ["U0FRESH", 23],
  ] as const) {
    await person(randomUUID(), slackUserId);
    await told(id, "member", hoursAgo, slackUserId);
  }
  await person(randomUUID(), "U0NEVER");
  expect(await due()).toEqual(["U0NEVER", "U0OLDER", "U0A"]);
  expect((await store().due(1)).map((one) => one.slackUserId)).toEqual([
    "U0NEVER",
  ]);
  // One read a day old still answers whoever opens the console.
  expect(await mine()).toMatchObject({ kind: "member", ask: false });
  await db.execute(
    sql`UPDATE slack_installations SET status = 'revoked', revoked_at = now()`,
  );
  expect(await due()).toEqual([]);
});
