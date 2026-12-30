import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SlackUserKind } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { oneRead } from "../one-read.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackPeopleKinds } from "../surface/schema-slack-people.ts";
import { createPostgresSlackInstallStore } from "../surface/slack-install-states.ts";
import { createPostgresSlackPeopleKindStore } from "../surface/slack-people-kinds.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import {
  createPostgresLinkedSlackAccountStore,
  heldRequesterKind,
  linkedSlackTeams,
  memberNow,
} from "./linked-slack-accounts.ts";
import { userKindNow } from "./person-kind.ts";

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
  /** When the account was linked: long before anything told, if not said. */
  verifiedAt?: Date;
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
  {
    workspaceId = ws,
    teamId = TEAM,
    verifiedAt = new Date(Date.now() - 1_000 * HOUR),
  }: Place = {},
) =>
  db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId: id,
    provider: "slack",
    externalTenant: teamId,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt,
  });

const unlink = (
  id: string,
  revokedReason: "unlinked" | "offboarded" = "unlinked",
) =>
  db
    .update(schema.linkedAccounts)
    .set({ status: "revoked", revokedReason, revokedAt: new Date() })
    .where(eq(schema.linkedAccounts.userId, id));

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

const saidOf = async (id = userId) =>
  (await store().accountsOf(ws, id)).map((one) => [one.slackUserId, one.kind]);

test("a guest or one of another organization stays so with the link taken off, by themselves or as they left; a member's link goes", async () => {
  const { id } = await install(1);
  for (const reason of ["unlinked", "offboarded"] as const) {
    for (const [kind, expected] of [
      ["guest", [["U0A", "guest"]]],
      ["external", [["U0A", "external"]]],
      ["member", []],
    ] as const) {
      await db.delete(slackPeopleKinds);
      await told(id, kind, 2);
      await unlink(userId, reason);
      expect(await saidOf()).toEqual(expected.map((one) => [...one]));
      // Told before the install was verified, and still not asked of again.
      expect(await store().accountsOf(ws, userId)).not.toMatchObject([
        { ask: true },
      ]);
    }
  }
  await db.delete(slackPeopleKinds);
  expect(await saidOf()).toEqual([]);
  expect(await due()).toEqual([]);
});

test("a later link clears it once its account is told to be a member's, and not before", async () => {
  const { id } = await install(1);
  await told(id, "guest");
  await unlink(userId);
  await link(userId, "U0NEW");
  expect((await saidOf()).sort()).toEqual([
    ["U0A", "guest"],
    ["U0NEW", null],
  ]);
  await told(id, "member", 0, "U0NEW");
  expect(await saidOf()).toEqual([["U0NEW", "member"]]);
  // And stays cleared with that link taken off in its turn.
  await unlink(userId);
  expect(await saidOf()).toEqual([]);
});

test("a member's account linked before it clears nothing", async () => {
  const { id } = await install(1);
  await told(id, "member");
  await unlink(userId);
  await link(userId, "U0NEW");
  await told(id, "guest", 0, "U0NEW");
  await unlink(userId);
  expect(await saidOf()).toEqual([["U0NEW", "guest"]]);
});

test("nor does a later member's in another team or workspace, or another person's", async () => {
  await told((await install(1)).id, "guest");
  await unlink(userId);
  for (const what of ["team", "workspace"] as const) {
    const place = await another(what);
    await link(userId, "U0NEW", place);
    await told((await install(1, place)).id, "member", 0, "U0NEW");
  }
  await person(randomUUID(), "U0B");
  await told((await install(1)).id, "member", 0, "U0B");
  expect((await saidOf()).sort()).toEqual([
    ["U0A", "guest"],
    ["U0NEW", "member"],
  ]);
});

test("the same account linked again speaks for itself; a member's in another team clears nothing", async () => {
  const { id } = await install(1);
  await told(id, "guest");
  await unlink(userId);
  await link(userId, "U0OTHER", { teamId: "T0OTHER" });
  expect((await saidOf()).sort()).toEqual([
    ["U0A", "guest"],
    ["U0OTHER", null],
  ]);
  await link(userId, "U0A");
  expect((await saidOf()).sort()).toEqual([
    ["U0A", "guest"],
    ["U0OTHER", null],
  ]);
  await db.update(slackPeopleKinds).set({ kind: "member" });
  expect((await saidOf()).sort()).toEqual([
    ["U0A", "member"],
    ["U0OTHER", null],
  ]);
});

test("an account linked again is asked about anew, and stands as it was told until Slack answers", async () => {
  const { id } = await install(9);
  await told(id, "guest", 2);
  expect(await mine()).toMatchObject({ kind: "guest", ask: false });
  await unlink(userId);
  await link(userId, "U0A", { verifiedAt: new Date(Date.now() - HOUR) });
  expect(await mine()).toMatchObject({ kind: "guest", ask: true });
  expect(await due()).toEqual(["U0A"]);
  expect(await heldRequesterKind(db, ws, { kind: "user", id: userId })).toBe(
    "guest",
  );
  await createPostgresSlackPeopleKindStore(db).applyChange({
    installationId: id,
    slackUserId: "U0A",
    kind: "member",
    seenAt: new Date(),
  });
  expect(await mine()).toMatchObject({ kind: "member", ask: false });
  expect(await due()).toEqual([]);
  expect(
    await heldRequesterKind(db, ws, { kind: "user", id: userId }),
  ).toBeNull();
});

test("removing an app drops what it said, and nothing another team's or another live app did", async () => {
  const revoke = (key: { appId: string; teamId: string }) =>
    createPostgresSlackInstallStore(db).revokeInstallation(key, null);
  const elsewhere = { teamId: "T0OTHER" };
  await person(randomUUID(), "U0B", elsewhere);
  const other = await install(1, elsewhere);
  await told(other.id, "guest", 0, "U0B");
  await revoke(other.key);
  const live = await install(1);
  await told(live.id, "member", 0, "U0C");
  const removed = await install(1);
  await told(removed.id, "member", 0, "U0D");
  await revoke(removed.key);
  const kept = await db.select().from(slackPeopleKinds);
  expect(
    kept.map((row) => [row.installationId, row.slackUserId]).sort(),
  ).toEqual(
    [
      [other.id, "U0B"],
      [live.id, "U0C"],
    ].sort(),
  );
});

test("a guest told before another account was confirmed a member's does not come back when the app that confirmed it goes", async () => {
  const revoke = (key: { appId: string; teamId: string }) =>
    createPostgresSlackInstallStore(db).revokeInstallation(key, null);
  const first = await install(1);
  await told(first.id, "guest");
  await unlink(userId);
  await revoke(first.key);
  expect(await saidOf()).toEqual([["U0A", "guest"]]);
  const second = await install(1);
  await link(userId, "U0NEW");
  await told(second.id, "member", 0, "U0NEW");
  await revoke(second.key);
  expect(await db.select().from(slackPeopleKinds)).toEqual([]);
  expect(await saidOf()).toEqual([["U0NEW", null]]);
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

test("a team's people are read through its live apps, newest first, and not once the apps or the links are gone", async () => {
  const first = await install(3);
  const second = await install(2);
  await install(1, { teamId: "T0NOBODY" });
  expect(await linkedSlackTeams(db)).toEqual([
    {
      workspaceId: ws,
      teamId: TEAM,
      agentIds: [second.agentId, first.agentId],
    },
  ]);

  await db
    .update(schema.slackInstallations)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(schema.slackInstallations.id, second.id));
  await db
    .update(schema.agentIdentities)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(schema.agentIdentities.agentId, first.agentId));
  expect(await linkedSlackTeams(db)).toEqual([]);

  const third = await install(0);
  await unlink(userId);
  expect(await linkedSlackTeams(db)).toEqual([]);
  // One turned off is still asked about: turned on again, the next time counts.
  await db.insert(schema.slackAccountStates).values({
    workspaceId: ws,
    teamId: TEAM,
    slackUserId: "U0A",
    deactivated: true,
    seenAt: new Date(),
  });
  expect(await linkedSlackTeams(db)).toMatchObject([
    { agentIds: [third.agentId] },
  ]);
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
  await db.update(schema.memberships).set({ role: "owner" });
  expect(await held()).toEqual(["guest", "guest"]);
  for (const requester of [
    { kind: "agent", id: userId },
    { kind: "api_key", id: agentKeyId },
    { kind: null, id: null },
  ]) {
    expect(await heldRequesterKind(db, ws, requester)).toBeNull();
  }
  await db.delete(slackPeopleKinds);
  expect(await held()).toEqual([null, null]);
});

test("[보안] a statement takes for a member just whom the stored kind says is one", async () => {
  const taken = async () => {
    const rows = await db
      .select({
        now: memberNow(sql`${ws}::uuid`, sql`${userId}::uuid`).mapWith(Boolean),
      })
      .from(schema.workspaces);
    return rows[0]?.now;
  };
  const agrees = async (member: boolean) => {
    expect((await userKindNow(db, ws, userId)) === "member").toBe(member);
    // Asked together with someone who is none.
    const one = oneRead(db);
    const kinds = await Promise.all(
      [randomUUID(), userId].map((id) => userKindNow(one, ws, id)),
    );
    expect(kinds.map((kind) => kind === "member")).toEqual([false, member]);
    expect(await taken()).toBe(member);
  };
  await agrees(false);
  await db
    .insert(schema.memberships)
    .values({ workspaceId: ws, userId, role: "member" });
  await agrees(true);
  const { id } = await install(1);
  for (const role of ["member", "owner"] as const) {
    await db.update(schema.memberships).set({ role });
    await db.delete(slackPeopleKinds);
    // An account no app has told of yet holds everyone but an owner.
    await agrees(role === "owner");
    for (const kind of ["guest", "external", "member"] as const) {
      await db.delete(slackPeopleKinds);
      await told(id, kind);
      await agrees(kind === "member");
    }
  }
  await db.delete(slackPeopleKinds);
  await told(id, "guest");
  await unlink(userId);
  await agrees(false);
  await db.delete(slackPeopleKinds);
  await agrees(true);
});

test("a Slack person nobody linked is held by the latest word of the workspace's own apps", async () => {
  const held = () =>
    heldRequesterKind(db, ws, { kind: "slack_user", id: "U0LOOSE" });
  const elsewhere = await install(9, await another("workspace"));
  await told(elsewhere.id, "guest", 0, "U0LOOSE");
  const [older, newer] = [await install(9), await install(9)];
  await told(older.id, "guest", 0, "U0ELSE");
  expect(await held()).toBe("unconfirmed");
  await told(older.id, "member", 2, "U0LOOSE");
  expect(await held()).toBeNull();
  for (const kind of ["guest", "external"] as const) {
    await db.delete(slackPeopleKinds);
    await told(older.id, "member", 2, "U0LOOSE");
    await told(newer.id, kind, 1, "U0LOOSE");
    expect(await held()).toBe(kind);
    // Said at once by both, it is not the member's.
    await db.update(slackPeopleKinds).set({ seenAt: new Date() });
    expect(await held()).toBe(kind);
  }
});

test("a person of another organization is told apart from a guest, and an owner is held as a guest alone", async () => {
  const { id } = await install(1);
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
  await db
    .insert(schema.memberships)
    .values({ workspaceId: ws, userId, role: "owner" });
  expect(await held()).toBe("guest");
  await db.update(slackPeopleKinds).set({ kind: "external" });
  expect(await held()).toBeNull();
});

test("whoever linked a guest's or another organization's account outlives the app that said so; a member and one nobody linked do not", async () => {
  const { id, key } = await install(1);
  const member = randomUUID();
  await person(member, "U0B");
  const unlinked = randomUUID();
  await person(unlinked, "U0C");
  await unlink(unlinked);
  await person(randomUUID(), "U0D");
  await told(id, "guest");
  await told(id, "member", 0, "U0B");
  await told(id, "guest", 0, "U0C");
  await told(id, "external", 0, "U0D");
  await told(id, "guest", 0, "U0NOBODY");
  expect(
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null),
  ).toBe("revoked");
  const kept = await db.select().from(slackPeopleKinds);
  expect(kept.map((row) => row.slackUserId).sort()).toEqual([
    "U0A",
    "U0C",
    "U0D",
  ]);
  expect(await mine()).toMatchObject({ kind: "guest", ask: false });
  expect((await store().accountsOf(ws, member))[0]).toMatchObject({
    kind: null,
    ask: false,
  });
  expect(await saidOf(unlinked)).toEqual([["U0C", "guest"]]);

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
