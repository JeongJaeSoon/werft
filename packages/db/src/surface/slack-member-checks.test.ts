import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  linkedAccounts,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  createPostgresChannelMemberStore,
  forgetInstallationMembers,
} from "./slack-channel-members.ts";
import {
  registerSlackInstallation,
  revokeSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresMemberCheckStore } from "./slack-member-checks.ts";

let client: PGlite;
let db: Database;
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterEach(() => client.close());

async function workspace() {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: `ws-${id}`, name: "ws" });
  return id;
}

async function installed(workspaceId: string) {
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
  const made = await registerSlackInstallation(db, { ...key, workspaceId });
  if (made.outcome === "app_deleted") throw new Error("app deleted");
  const installationId = made.installation.id;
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
  return { agentId, installationId, key };
}

async function person(workspaceId: string, teamId?: string, account = "U0ONE") {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  if (teamId) {
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId,
      provider: "slack",
      externalTenant: teamId,
      externalUserId: account,
      status: "active",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  }
  return userId;
}

test("the last failure is told until Slack answers, with when it may be asked again", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { agentId, installationId, key } = await installed(workspaceId);
  const of = { workspaceId, userId: await person(workspaceId, key.teamId) };
  expect(await store.failureFor(of)).toBeNull();

  await store.failed({ installationId, channelId: "G0A" }, "timeout", 0);
  expect(await store.failureFor(of)).toMatchObject({
    installationId,
    agentId,
    channelId: "G0A",
    cause: "timeout",
    due: true,
    linked: true,
  });

  await store.failed({ installationId, channelId: "G0B" }, "rate_limited", 300);
  const last = await store.failureFor(of);
  expect(last).toMatchObject({
    channelId: "G0B",
    cause: "rate_limited",
    due: false,
  });
  expect(last?.againAt.getTime()).toBeGreaterThan(Date.now() + 200_000);

  await store.answered(installationId);
  expect(await store.failureFor(of)).toBeNull();
});

test("whoever is in the private channel and whoever is not are told the same", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { installationId, key } = await installed(workspaceId);
  const inside = await person(workspaceId, key.teamId, "U0IN");
  const outside = await person(workspaceId, key.teamId, "U0OUT");
  await Bun.sleep(2);
  const members = createPostgresChannelMemberStore(db);
  const { checkedAt } = await members.cached(installationId, "G0A");
  await members.remember(installationId, "G0A", ["U0IN"], checkedAt);

  await store.failed({ installationId, channelId: "G0A" }, "timeout", 60);
  const told = await store.failureFor({ workspaceId, userId: inside });
  expect(told).not.toBeNull();
  expect(await store.failureFor({ workspaceId, userId: outside })).toEqual(
    told,
  );
});

test("a person with no account linked in the app's team is told apart, and another workspace is told nothing", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { installationId } = await installed(workspaceId);
  await store.failed({ installationId, channelId: "G0A" }, "timeout", 60);
  expect(
    await store.failureFor({ workspaceId, userId: await person(workspaceId) }),
  ).toMatchObject({ linked: false });
  expect(
    await store.failureFor({
      workspaceId,
      userId: await person(workspaceId, "T0ELSEWHERE"),
    }),
  ).toMatchObject({ linked: false });

  const other = await workspace();
  expect(
    await store.failureFor({ workspaceId: other, userId: await person(other) }),
  ).toBeNull();
});

test("only the person's own account, active and in this workspace, counts as linked", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { installationId, key } = await installed(workspaceId);
  await store.failed({ installationId, channelId: "G0A" }, "timeout", 60);
  const linked = async (userId: string) =>
    (await store.failureFor({ workspaceId, userId }))?.linked;

  const own = await person(workspaceId, key.teamId, "U0OWN");
  expect(await linked(own)).toBe(true);
  expect(await linked(await person(workspaceId))).toBe(false);
  expect(
    await linked(await person(await workspace(), key.teamId, "U0AWAY")),
  ).toBe(false);
  await db
    .update(linkedAccounts)
    .set({
      status: "revoked",
      revokedAt: new Date(),
      revokedReason: "unlinked",
    })
    .where(eq(linkedAccounts.userId, own));
  expect(await linked(own)).toBe(false);
});

test("an app whose agent no longer has it is told of no longer", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { installationId, key } = await installed(workspaceId);
  const of = { workspaceId, userId: await person(workspaceId, key.teamId) };
  await store.failed({ installationId, channelId: "G0A" }, "timeout", 60);
  expect(await store.failureFor(of)).not.toBeNull();
  await db
    .update(agentIdentities)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(agentIdentities.installationId, installationId));
  expect(await store.failureFor(of)).toBeNull();
});

test("of two failing apps, the one in the person's own team is told", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const apps = [await installed(workspaceId), await installed(workspaceId)];
  for (const { installationId } of apps) {
    await store.failed({ installationId, channelId: "G0A" }, "timeout", 60);
  }
  for (const { installationId, key } of apps) {
    const userId = await person(workspaceId, key.teamId);
    expect(await store.failureFor({ workspaceId, userId })).toMatchObject({
      installationId,
      linked: true,
    });
  }
});

test("a revoked install is told of no longer, nor is one that fails after it", async () => {
  const store = createPostgresMemberCheckStore(db);
  const workspaceId = await workspace();
  const { installationId, key } = await installed(workspaceId);
  const of = { workspaceId, userId: await person(workspaceId, key.teamId) };
  await store.failed({ installationId, channelId: "G0A" }, "disconnected", 60);

  await forgetInstallationMembers(db, installationId);
  expect(await store.failureFor(of)).toBeNull();

  await revokeSlackInstallation(db, key);
  await store.failed({ installationId, channelId: "G0A" }, "disconnected", 60);
  expect(await store.failureFor(of)).toBeNull();
});
