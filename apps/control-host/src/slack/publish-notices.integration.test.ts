import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  createPostgresChannelMemberStore,
  createPostgresSecretStore,
  createPostgresSlackPeopleKindStore,
  createPostgresSurfaceBindingStore,
  type Database,
  memberTeams,
  slackApps,
  slackInstallations,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import { guestUse, SecretKey } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { DeletionsNotReplayedError } from "../job-database.ts";
import { main, servedPass } from "./main.ts";
import {
  type PublishNoticeTurn,
  slackPublishNotices,
} from "./publish-notices.ts";

// The publish notices' step over a real database and the fake Slack, wired
// as main.ts wires it, and the `slack` role's pass that runs it.

const TEAM = "T0ACME";
const KEY_HEX = randomBytes(32).toString("hex");
const key = SecretKey.fromHex(KEY_HEX, "TEST_KEY");
const logger = createLogger({ level: "error", sinks: [] });
const slack = startFakeSlackApi({ teamId: TEAM });

afterAll(() => {
  slack.stop();
});

/** A published agent of its own team, owed its notice in `channelId`. */
async function owedAgent(db: Database, channelId: string) {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: "notes",
    managingSlackChannelId: channelId,
  });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "Notes",
      status: "active",
    },
    { teamId },
  );
  const versionId = randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  const releaseId = `rel-${randomUUID()}`;
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "a".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  const slackAppId = `A${randomBytes(4).toString("hex").toUpperCase()}`;
  const appRowId = randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: slackAppId,
    clientId: `1.${slackAppId}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: `slack_app:${appRowId}/slack_bot_token`,
    eventsState: "verified",
    eventsUrl: "https://example.invalid/slack/events",
  });
  // Made here, at runtime: the fake only checks it is one it was given.
  const token = `xoxb-${randomBytes(12).toString("hex")}`;
  await createPostgresSecretStore(db, key).put(
    {
      workspaceId,
      owner: { kind: "slack_app", id: appRowId },
      purpose: "slack_bot_token",
    },
    token,
  );
  slack.apps.set(slackAppId, {
    appId: slackAppId,
    clientId: `1.${slackAppId}`,
    clientSecret: randomBytes(8).toString("hex"),
    signingSecret: randomBytes(8).toString("hex"),
    manifest: {},
    botTokens: [token],
  });
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: slackAppId,
    teamId: TEAM,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(Date.now() - 60_000),
  });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  return { agentId, appRowId, slackAppId, installationId };
}

const holdOf = async (db: Database, appRowId: string) =>
  (
    await db
      .select({ hold: slackApps.noticeHold })
      .from(slackApps)
      .where(eq(slackApps.id, appRowId))
  )[0]?.hold;

describe("the publish notices' step", () => {
  let db: Database;
  let close = async () => {};

  async function open() {
    const client = await migratedPGlite();
    db = drizzle(client, { schema: tables }) as unknown as Database;
    close = () => client.close();
  }

  const step = (turn: PublishNoticeTurn) =>
    slackPublishNotices({
      db,
      secretKey: key,
      members: { fill: () => Promise.resolve() },
      apiUrl: slack.url,
      logger,
      turn,
    });

  test("each pass goes on from where the last one stopped, so every owed agent is asked", async () => {
    await open();
    try {
      const [first, second] = slack.seedChannels([
        { name: "first", isPrivate: true },
        { name: "second", isPrivate: true },
      ]);
      const a = await owedAgent(db, first?.id ?? "");
      const b = await owedAgent(db, second?.id ?? "");
      const turn: PublishNoticeTurn = { retryAt: new Map(), after: null };
      await step(turn)({ limit: 1 });
      await step(turn)({ limit: 1 });
      // Neither app is in its private channel: both wait for an invite.
      expect(await holdOf(db, a.appRowId)).toBe("invite_needed");
      expect(await holdOf(db, b.appRowId)).toBe("invite_needed");
    } finally {
      await close();
    }
  });

  test("a public channel a person removed the app from is not joined again: it waits for an invite", async () => {
    await open();
    try {
      const [room] = slack.seedChannels([{ name: "left" }]);
      const channelId = room?.id ?? "";
      const w = await owedAgent(db, channelId);
      await createPostgresSurfaceBindingStore(db).botLeft(
        w.installationId,
        channelId,
        Date.now() * 1000,
      );
      slack.calls.length = 0;
      await step({ retryAt: new Map(), after: null })({ limit: 10 });
      expect(slack.calls.map((call) => call.method)).not.toContain(
        "conversations.join",
      );
      expect(room?.members).not.toContain(w.slackAppId);
      expect(await holdOf(db, w.appRowId)).toBe("invite_needed");
    } finally {
      await close();
    }
  });

  test("the pass ends once the people it began reading are stored", async () => {
    await open();
    try {
      const person = `U${randomBytes(4).toString("hex").toUpperCase()}`;
      slack.users.set(person, { teamId: TEAM });
      const [room] = slack.seedChannels([{ name: "room", people: [person] }]);
      const channelId = room?.id ?? "";
      const w = await owedAgent(db, channelId);
      room?.members.push(w.slackAppId);
      await createPostgresChannelMemberStore(db).remember(
        w.installationId,
        channelId,
        [person],
        new Date(),
      );
      // Slack answers the people's read late, after the sweep is done.
      slack.holds.set(
        "users.list",
        () => new Promise((done) => setTimeout(done, 300)),
      );
      try {
        await step({ retryAt: new Map(), after: null })({ limit: 10 });
      } finally {
        slack.holds.delete("users.list");
      }
      const known = await createPostgresSlackPeopleKindStore(db).kindsOf(
        w.installationId,
        [person],
      );
      expect(known.readAt).not.toBeNull();
      expect(known.kinds.get(person)).toBe("member");
    } finally {
      await close();
    }
  });

  test.each([
    { isRestricted: true, sent: 0 },
    { isRestricted: false, sent: 1 },
  ])(
    "who is in the channel decides the notice, whatever the workspace stored for guest use: %o",
    async ({ isRestricted, sent }) => {
      expect(guestUse.open).toBe(false);
      for (const stored of [true, false]) {
        await open();
        try {
          const person = `U${randomBytes(4).toString("hex").toUpperCase()}`;
          slack.users.set(person, { teamId: TEAM, isRestricted });
          const [room] = slack.seedChannels([
            { name: "mixed", people: [person] },
          ]);
          const channelId = room?.id ?? "";
          const w = await owedAgent(db, channelId);
          room?.members.push(w.slackAppId);
          await db
            .update(workspaces)
            .set({ settings: { slack_guest_enabled: stored } });
          await createPostgresChannelMemberStore(db).remember(
            w.installationId,
            channelId,
            [person],
            new Date(),
          );
          // The first pass reads the people; the second one knows them.
          const pass = () =>
            step({ retryAt: new Map(), after: null })({ limit: 10 });
          await pass();
          expect((await pass()).sent).toBe(sent);
        } finally {
          await close();
        }
      }
    },
  );
});

describe.skipIf(testDatabaseUrl() === undefined)(
  "the slack role's pass",
  () => {
    test("runs the publish notices' step: an app not in its team's private channel is marked as needing an invite, and the next pass does not ask Slack again within the wait", async () => {
      const database = await createTempDatabase({ prefix: "slack_publish" });
      const pool = new Pool({ connectionString: database.url, max: 4 });
      try {
        const db = drizzlePostgres(pool, {
          schema: tables,
        }) as unknown as Database;
        const [hidden] = slack.seedChannels([
          { name: "managers", isPrivate: true },
        ]);
        const w = await owedAgent(db, hidden?.id ?? "");
        const pass = () =>
          main({
            DATABASE_URL: database.url,
            PLATFORM_SECRET_KEY: KEY_HEX,
            INSTALLATION_PROFILE: "test",
            MOCK_SLACK_API_URL: slack.url,
          });
        const asked = () =>
          slack.calls.filter((call) => call.method === "conversations.info")
            .length;
        slack.calls.length = 0;
        // Not before the API has carried out the recorded deletions.
        await expect(pass()).rejects.toThrow(DeletionsNotReplayedError);
        expect(slack.calls).toEqual([]);
        await schema.markDeletionsReplayed(db, await schema.servedBy(db));
        await pass();
        expect(await holdOf(db, w.appRowId)).toBe("invite_needed");
        expect(asked()).toBe(1);
        await pass();
        expect(asked()).toBe(1);
      } finally {
        await pool.end();
        await database.drop();
      }
    }, 60_000);

    test("a serving child's passes share their connections, and each sees what changed since the last: a disconnected install is not asked with, an agent added since is", async () => {
      const database = await createTempDatabase({ prefix: "slack_serving" });
      const pool = new Pool({ connectionString: database.url, max: 4 });
      const environment = {
        DATABASE_URL: database.url,
        PLATFORM_SECRET_KEY: KEY_HEX,
        INSTALLATION_PROFILE: "test",
        MOCK_SLACK_API_URL: slack.url,
      };
      try {
        const db = drizzlePostgres(pool, {
          schema: tables,
        }) as unknown as Database;
        await schema.markDeletionsReplayed(db, await schema.servedBy(db));
        const [one, two, three] = slack.seedChannels([
          { name: "served-one", isPrivate: true },
          { name: "served-two", isPrivate: true },
          { name: "served-three", isPrivate: true },
        ]);
        const backends = async () =>
          (
            await pool.query<{ pid: number }>(
              "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'werft:slack+moved-calls' ORDER BY pid",
            )
          ).rows.map(({ pid }) => pid);
        const first = await owedAgent(db, one?.id ?? "");
        await servedPass(environment);
        expect(await holdOf(db, first.appRowId)).toBe("invite_needed");
        const opened = await backends();
        expect(opened).not.toEqual([]);

        const gone = await owedAgent(db, two?.id ?? "");
        await db
          .update(slackInstallations)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(slackInstallations.id, gone.installationId));
        const added = await owedAgent(db, three?.id ?? "");
        slack.calls.length = 0;
        await servedPass(environment);
        expect(await holdOf(db, added.appRowId)).toBe("invite_needed");
        expect(
          slack.calls.filter(({ method }) => method === "conversations.info"),
        ).toHaveLength(1);
        expect(await backends()).toEqual(expect.arrayContaining(opened));
      } finally {
        await pool.end();
        await database.drop();
        // A pass that fails lets go of what the ones before it opened.
        await expect(servedPass(environment)).rejects.toThrow();
      }
    }, 60_000);
  },
);
