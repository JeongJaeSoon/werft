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
import {
  createPostgresChannelMemberStore,
  purgeExpiredSlackChannelMembers,
  SLACK_MEMBER_READ_SPAN_MS,
} from "./slack-channel-members.ts";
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

async function installedAgent() {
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
  return { workspaceId, agentId, key, installationId };
}

test("a channel of 20,000 people is kept whole and answers who is in it", async () => {
  const { workspaceId, agentId, key, installationId } = await installedAgent();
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
  ).toBe("kept");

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

// A read that began `ms` ago, on an install verified long before it.
async function readBegun(installationId: string, ms: number) {
  await db.execute(sql`
    UPDATE slack_installations
    SET verified_at = verified_at - make_interval(secs => ${SLACK_MEMBER_READ_SPAN_MS / 1000 + 600})
    WHERE id = ${installationId}`);
  const read = await createPostgresChannelMemberStore(db).cached(
    installationId,
    "G0HUGE",
  );
  return new Date(read.checkedAt.getTime() - ms);
}

test("a read longer than the TTL is kept as of its end and answers a TTL from then", async () => {
  const { installationId } = await installedAgent();
  const store = createPostgresChannelMemberStore(db);
  const began = await readBegun(installationId, 330_000);

  expect(
    await store.remember(installationId, "G0HUGE", ["U0MEMBER"], began),
  ).toBe("kept");
  const read = await store.cached(installationId, "G0HUGE");
  expect(read.memberIds).toEqual(["U0MEMBER"]);
  expect(read.fetchedAt?.getTime()).toBeGreaterThan(began.getTime() + 300_000);
});

test("a void while a long read ran keeps its list out, also after the purge", async () => {
  const { installationId } = await installedAgent();
  const store = createPostgresChannelMemberStore(db);
  const began = await readBegun(installationId, 600_000);
  await store.forget(installationId, "G0HUGE");
  // The void came 200 s after the read began, older than the TTL by now.
  await db.execute(sql`
    UPDATE ${slackChannelMemberCache}
    SET invalidated_at = ${new Date(began.getTime() + 200_000).toISOString()}::timestamptz
    WHERE installation_id = ${installationId}`);
  expect(
    await purgeExpiredSlackChannelMembers(db, { limit: 100, dryRun: false }),
  ).toBe(0);

  expect(
    await store.remember(installationId, "G0HUGE", ["U0MEMBER"], began),
  ).toBe("overtaken");
  const after = await store.cached(installationId, "G0HUGE");
  expect(after.memberIds).toBeNull();
  // A question now can tell the read begun before the void will be refused.
  expect(after.voidedAt?.getTime()).toBe(began.getTime() + 200_000);
});

test("a read longer than the read span is stale and not kept", async () => {
  const { installationId } = await installedAgent();
  const store = createPostgresChannelMemberStore(db);
  const began = await readBegun(
    installationId,
    SLACK_MEMBER_READ_SPAN_MS + 60_000,
  );

  expect(
    await store.remember(installationId, "G0HUGE", ["U0MEMBER"], began),
  ).toBe("stale");
  expect((await store.cached(installationId, "G0HUGE")).memberIds).toBeNull();
});

test("a void lands at or after the list it voids, so a list written late is voided too", async () => {
  const { installationId } = await installedAgent();
  const store = createPostgresChannelMemberStore(db);
  const read = await store.cached(installationId, "G0HUGE");
  expect(
    await store.remember(
      installationId,
      "G0HUGE",
      ["U0MEMBER"],
      read.checkedAt,
    ),
  ).toBe("kept");
  // As if the list's write had finished while the void waited on its row.
  await db.execute(sql`
    UPDATE ${slackChannelMemberCache}
    SET fetched_at = statement_timestamp() + make_interval(secs => 1)
    WHERE installation_id = ${installationId}`);

  await store.forget(installationId, "G0HUGE");
  expect((await store.cached(installationId, "G0HUGE")).memberIds).toBeNull();
});
