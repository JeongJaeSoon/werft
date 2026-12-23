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

interface Place {
  workspaceId?: string;
  teamId?: string;
}

/** The team, or the workspace, that is not the account's. */
async function another(what: "team" | "workspace"): Promise<Place> {
  if (what === "team") return { teamId: "T0OTHER" };
  const id = randomUUID();
  await db.insert(schema.workspaces).values({ id, slug: id, name: "other" });
  return { workspaceId: id };
}

async function person(id: string, slackUserId: string, place: Place = {}) {
  await db
    .insert(schema.users)
    .values({ id, email: `${id}@example.invalid`, displayName: "p" });
  await link(id, slackUserId, place);
}

const link = (
  id: string,
  slackUserId: string,
  { workspaceId = ws, teamId = TEAM }: Place,
) =>
  db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId: id,
    provider: "slack",
    externalTenant: teamId,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });

/** An agent's app, verified in the team `hoursAgo`. */
async function install(
  hoursAgo = 0,
  { workspaceId = ws, teamId = TEAM }: Place = {},
) {
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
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
    workspaceId,
    appId,
    teamId,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(Date.now() - hoursAgo * HOUR),
  });
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId: id,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${id}/slack_bot_token`,
    status: "active",
  });
  return { id, agentId, key: { appId, teamId } };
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
    const elsewhere = await install(1, await another(other));
    await told(elsewhere.id, "guest");
    // Nor is the account asked about through it.
    expect(await mine()).toMatchObject({
      kind: null,
      installs: [],
      ask: false,
    });
    const own = await install(1);
    expect(await mine()).toMatchObject({
      kind: null,
      installs: [{ installationId: own.id, agentId: own.agentId }],
      ask: true,
    });
    expect(await heldRequesterKind(db, ws, { kind: "user", id: userId })).toBe(
      "unconfirmed",
    );
  },
);

test("an account is asked about only through agents still connected", async () => {
  await install(1);
  await db
    .update(schema.agentIdentities)
    .set({ status: "revoked", revokedAt: new Date() });
  expect(await mine()).toMatchObject({ installs: [], ask: false });
});

test("a person's accounts are the ones linked in the workspace asked about", async () => {
  const place = { ...(await another("workspace")), teamId: "T0OTHER" };
  await link(userId, "U0A", place);
  expect(await mine()).toMatchObject({ workspaceId: ws, teamId: TEAM });
});

test("of two words told at once the guest's counts, whichever app said it", async () => {
  const [one, two] = [await install(9), await install(9)];
  const seenAt = new Date();
  for (const [guest, member] of [
    [one, two],
    [two, one],
  ] as const) {
    await db.delete(slackPeopleKinds);
    await db.insert(slackPeopleKinds).values([
      { installationId: member.id, slackUserId: "U0A", kind: "member", seenAt },
      { installationId: guest.id, slackUserId: "U0A", kind: "guest", seenAt },
    ]);
    expect(await mine()).toMatchObject({ kind: "guest" });
  }
});

test.each(["team", "workspace"] as const)(
  "an account linked in another %s keeps no row of a removed app",
  async (other) => {
    const { id, key } = await install(1);
    await person(randomUUID(), "U0ELSEWHERE", await another(other));
    await told(id, "guest", 0, "U0ELSEWHERE");
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null);
    expect(await db.select().from(slackPeopleKinds)).toEqual([]);
  },
);

test("a requester is held by what is stored of the person behind them", async () => {
  const { id, agentId } = await install(1);
  const keyId = randomUUID();
  const agentKeyId = randomUUID();
  await db.insert(schema.memberships).values({
    workspaceId: ws,
    userId,
    role: "member",
  });
  await db.insert(schema.apiKeys).values(
    (
      [
        { id: keyId, kind: "personal" },
        { id: agentKeyId, kind: "agent", agentId },
      ] as const
    ).map((key) => ({
      ...key,
      keyHash: Buffer.from(key.id),
      ownerId: ws,
      workspaceId: ws,
      createdByUserId: userId,
      scopes: ["sessions:write" as const],
    })),
  );
  const held = async () => [
    await heldRequesterKind(db, ws, { kind: "user", id: userId }),
    await heldRequesterKind(db, ws, { kind: "api_key", id: keyId }),
  ];
  expect(await held()).toEqual(["unconfirmed", "unconfirmed"]);
  await told(id, "guest");
  expect(await held()).toEqual(["guest", "guest"]);
  await db.update(schema.memberships).set({ role: "admin" });
  expect(await held()).toEqual(["guest", "guest"]);
  for (const requester of [
    { kind: "agent", id: userId },
    { kind: "slack_user", id: "U0A" },
    { kind: "api_key", id: agentKeyId },
    { kind: null, id: null },
  ]) {
    expect(await heldRequesterKind(db, ws, requester)).toBeNull();
  }
  await db.delete(slackPeopleKinds);
  expect(await held()).toEqual([null, null]);
});

test("a person of another organization is told apart, whatever their role; a guest of any team is a guest", async () => {
  const { id } = await install(1);
  await db
    .insert(schema.memberships)
    .values({ workspaceId: ws, userId, role: "admin" });
  const held = () => heldRequesterKind(db, ws, { kind: "user", id: userId });
  await told(id, "external");
  expect(await held()).toBe("external");
  const elsewhere = { teamId: "T0OTHER" };
  await link(userId, "U0B", elsewhere);
  const other = await install(1, elsewhere);
  // Nothing is known of the second account yet.
  expect(await held()).toBe("external");
  await told(other.id, "guest", 0, "U0B");
  expect(await held()).toBe("guest");
  await db.update(slackPeopleKinds).set({ kind: "member" });
  expect(await held()).toBeNull();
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
