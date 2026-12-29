import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { DOCKER_ON_NOT_YET, GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import { repositoryDockerText } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { testDatabaseUrl, withTempDatabase } from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle as postgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { pendingConfigReads } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { settledNotices } from "../testing/settle-notices.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  notifyRepositoryDocker,
  repositoryDockerNoticesFor,
  tellDockerBlocked,
} from "./repository-docker-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const repositoryId = "web";
const url = "https://github.com/acme/web.git";
const config = (docker: boolean) => ({
  version: 1,
  docker,
  tools: {},
  setup: [],
  start: [],
  env: {},
});

async function fixture(db: Database) {
  const workspaceId = crypto.randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { agentId } = await releaseAgent(db, releaseId);
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: [repositoryId],
      github_app_repositories: "listed",
    },
  });
  await db
    .insert(schema.catalogRepositories)
    .values({
      id: repositoryId,
      owner: "acme",
      name: "web",
      url,
      branch: "main",
      source: "seed",
    })
    .onConflictDoNothing({ target: schema.catalogRepositories.id });
  await db.insert(schema.repositoryConfigs).values({
    workspaceId,
    repositoryId,
    branch: "main",
    checkedAt: new Date(),
    outcome: "ok",
    goodConfig: config(true),
    goodAt: new Date(),
    goodCommit: "abc",
    headCommit: "abc",
  });
  async function session(agentReleaseId = releaseId) {
    const id = crypto.randomUUID();
    await db.insert(schema.sessions).values({
      id,
      ownerId: workspaceId,
      workspaceId,
      agentReleaseId,
      repositoryId,
      repoUrl: url,
      branch: "main",
      ...sessionPinColumns(),
    });
    return id;
  }
  const sessionId = await session();
  await fixtureSessionThread(db, sessionId);
  async function person(
    slackId: string | null,
    role: "owner" | "member" = "member",
    adminOf?: string,
  ) {
    const id = crypto.randomUUID();
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.invalid`, displayName: "person" });
    await db
      .insert(schema.memberships)
      .values({ userId: id, workspaceId, role });
    if (adminOf)
      await db
        .insert(schema.agentAdmins)
        .values({ workspaceId, agentId: adminOf, userId: id });
    if (slackId)
      await db.insert(schema.linkedAccounts).values({
        id: crypto.randomUUID(),
        workspaceId,
        userId: id,
        provider: "slack",
        externalTenant: "T1",
        externalUserId: slackId,
        status: "active",
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
    return id;
  }
  const warnings: string[] = [];
  const announce = (id: string = sessionId, docker = true) =>
    notifyRepositoryDocker(db, {
      sessionId: id,
      repositoryId,
      installed: { highest: true, docker },
      logger: {
        warn: (text) => {
          warnings.push(text);
        },
      },
    });
  const rows = () => db.select().from(schema.repositoryDockerNotices);
  const sent = async () =>
    (await db.select().from(schema.slackOutbox)).map((r) => r.channelId).sort();
  const claim = async () =>
    (
      await createPostgresSlackOutboxStore(db).claim({
        limit: 10,
        leaseMs: 30000,
      })
    )
      .map((c) => c.channelId)
      .sort();
  const web = (userId: string) =>
    repositoryDockerNoticesFor(db, workspaceId, userId);
  return {
    workspaceId,
    sessionId,
    agentId,
    person,
    announce,
    rows,
    sent,
    claim,
    warnings,
    web,
    session,
  };
}

describe("the first repository Docker notice", () => {
  let client: PGlite;
  let db: Database;
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema });
    f = await fixture(db);
  }, 60000);
  afterEach(async () => {
    await client.close();
  });

  test("only agent managers hear while any are active, once across sessions", async () => {
    const manager = await f.person("U0MANAGER", "owner");
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.person("U0OTHER");
    await f.announce();
    await f.announce(await f.session());
    expect(await f.sent()).toEqual(["U0OWNER"]);
    expect(await f.claim()).toEqual(["U0OWNER"]);
    expect(await f.web(owner)).toHaveLength(1);
    expect(await f.web(manager)).toHaveLength(0);
    expect(await f.rows()).toHaveLength(1);
  });
  test("without an agent manager only workspace owners hear", async () => {
    const manager = await f.person("U0MANAGER", "owner");
    await f.person("U0OTHER");
    await f.announce();
    expect(await f.sent()).toEqual(["U0MANAGER"]);
    expect(await f.claim()).toEqual(["U0MANAGER"]);
    expect(await f.web(manager)).toHaveLength(1);
  });
  test("no recipients leaves one console notice for a future manager", async () => {
    await f.announce();
    await f.announce();
    expect(await f.sent()).toEqual([]);
    expect(f.warnings).toEqual([
      "No Slack recipient for repository Docker notice",
    ]);
    expect(await f.web(await f.person(null, "owner"))).toHaveLength(1);
    expect(await db.select().from(schema.events)).toHaveLength(1);
  });
  test("a disabled agent manager does not prevent fallback", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.person("U0MANAGER", "owner");
    await db
      .update(schema.memberships)
      .set({ disabledAt: new Date() })
      .where(eq(schema.memberships.userId, owner));
    await f.announce();
    expect(await f.sent()).toEqual(["U0MANAGER"]);
    expect(await f.claim()).toEqual(["U0MANAGER"]);
  });
  test("a new block or a change of Slack tenant cancels delivery", async () => {
    await f.person("U0OWNER", "member", f.agentId);
    await f.announce();
    await db.update(schema.agents).set({ dockerPolicy: "blocked" });
    expect(await f.claim()).toEqual([]);
    await db.update(schema.agents).set({ dockerPolicy: "repository" });
    await db
      .update(schema.repositoryConfigs)
      .set({ goodConfig: config(false) });
    await f.announce();
    await db.update(schema.repositoryConfigs).set({ goodConfig: config(true) });
    await f.announce();
    expect(await f.sent()).toEqual(["U0OWNER", "U0OWNER"]);
    await db.update(schema.linkedAccounts).set({ externalTenant: "T2" });
    expect(await f.claim()).toEqual([]);
  });
  test("a block takes every manager's notice down, naming who made it even where the change was seen first", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.person("U0SECOND", "member", f.agentId);
    await f.announce();
    const at = sql`UPDATE slack_outbox SET status = 'sent', slack_ts = '1.1'`;
    await db.execute(at);
    expect(await settledNotices(db)).toEqual([]);

    await db.update(schema.agents).set({ dockerPolicy: "blocked" });
    const over = { tells: "repository.docker_on", standing: "over" as const };
    expect(await settledNotices(db)).toMatchObject([over, over]);
    await tellDockerBlocked(db, f.agentId, owner);
    expect(await settledNotices(db)).toMatchObject([over, over]);
    expect(await settledNotices(db)).toEqual([]);
    for (const { body } of await db.select().from(schema.slackOutbox)) {
      expect(body.over).toContain("person");
    }
  });
  const sentAll = () =>
    db.execute(sql`UPDATE slack_outbox SET status = 'sent', slack_ts = '1.1'`);
  test.each([
    [
      "with their membership turned off",
      sql`UPDATE memberships SET disabled_at = now()`,
    ],
    ["no longer its manager", sql`DELETE FROM agent_admins`],
    [
      "with their Slack account unlinked",
      sql`UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked'`,
    ],
    [
      "with another Slack account",
      sql`UPDATE linked_accounts SET external_user_id = 'U0ELSE'`,
    ],
  ])(
    "a block changes the notice of the agent's managers of that time, not of one %s",
    async (_, change) => {
      const owner = await f.person("U0OWNER", "member", f.agentId);
      const second = await f.person("U0SECOND", "member", f.agentId);
      await f.announce();
      await sentAll();
      await db.execute(sql`${change} WHERE user_id = ${second}`);
      await db.update(schema.agents).set({ dockerPolicy: "blocked" });
      await tellDockerBlocked(db, f.agentId, owner);
      const over = new Map(
        (await db.select().from(schema.slackOutbox)).map((row) => [
          row.channelId,
          row.body.over,
        ]),
      );
      expect(over.get("U0SECOND")).toBeUndefined();
      expect(over.get("U0OWNER")).toContain("person");
      expect(await settledNotices(db)).toHaveLength(1);
      expect(await settledNotices(db)).toEqual([]);
    },
  );
  test("one who stops being its manager after a block keeps the notice as it was", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    const second = await f.person("U0SECOND", "member", f.agentId);
    await f.announce();
    await sentAll();
    await db.update(schema.agents).set({ dockerPolicy: "blocked" });
    await tellDockerBlocked(db, f.agentId, owner);
    await db
      .delete(schema.agentAdmins)
      .where(eq(schema.agentAdmins.userId, second));
    expect(await settledNotices(db)).toHaveLength(1);
    expect(await settledNotices(db)).toEqual([]);
  });
  test.each([
    [
      "their membership turned off",
      sql`UPDATE memberships SET disabled_at = now()`,
    ],
    ["no longer its manager", sql`DELETE FROM agent_admins`],
    [
      "their account now another Slack team's",
      sql`UPDATE linked_accounts SET external_tenant = 'T0ELSE'`,
    ],
  ])(
    "a notice due to change after a block is judged again as it changes: %s, it stays as it was",
    async (_, change) => {
      const owner = await f.person("U0OWNER", "member", f.agentId);
      const second = await f.person("U0SECOND", "member", f.agentId);
      await f.announce();
      await sentAll();
      await db.update(schema.agents).set({ dockerPolicy: "blocked" });
      await tellDockerBlocked(db, f.agentId, owner);
      expect(await createPostgresSlackOutboxStore(db).cards?.markDue()).toBe(2);
      await db.execute(sql`${change} WHERE user_id = ${second}`);
      const drawn = await settledNotices(db);
      const of = (userId: string) =>
        drawn.find(({ key }) => key.includes(userId))?.standing;
      expect([of(owner), of(second)]).toEqual(["over", "up"]);
    },
  );
  test.each(["before the block", "once the change is due"])(
    "a manager by their team made only its member %s keeps the notice as it was, and a member of it gets none",
    async (when) => {
      const [agent] = await db
        .select({ teamId: schema.agents.managingTeamId })
        .from(schema.agents)
        .where(eq(schema.agents.id, f.agentId));
      const inTeam = async (slackId: string, role: "manager" | "member") => {
        const userId = await f.person(slackId);
        await db.insert(schema.memberTeamMembers).values({
          id: crypto.randomUUID(),
          workspaceId: f.workspaceId,
          teamId: agent?.teamId as string,
          userId,
          role,
        });
        return userId;
      };
      const stays = await inTeam("U0STAYS", "manager");
      const leaves = await inTeam("U0LEAVES", "manager");
      await inTeam("U0MEMBER", "member");
      await f.announce();
      expect(await f.sent()).toEqual(["U0LEAVES", "U0STAYS"]);
      await sentAll();
      const madeMember = () =>
        db
          .update(schema.memberTeamMembers)
          .set({ role: "member" })
          .where(eq(schema.memberTeamMembers.userId, leaves));
      if (when === "before the block") await madeMember();
      await db.update(schema.agents).set({ dockerPolicy: "blocked" });
      await tellDockerBlocked(db, f.agentId, stays);
      if (when !== "before the block") {
        expect(await createPostgresSlackOutboxStore(db).cards?.markDue()).toBe(
          2,
        );
        await madeMember();
      }
      const over = (await settledNotices(db)).filter(
        ({ standing }) => standing === "over",
      );
      expect(over.map(({ key }) => key.includes(stays))).toEqual([true]);
    },
  );
  test("a block changes no notice of Docker that was over before it", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.announce();
    await sentAll();
    await db
      .update(schema.repositoryDockerNotices)
      .set({ clearedAt: new Date() });
    await tellDockerBlocked(db, f.agentId, owner);
    const [line] = await db.select().from(schema.slackOutbox);
    expect(line?.body.over).toBeUndefined();
  });
  test("a new agent manager cancels a queued fallback before delivery", async () => {
    await f.person("U0MANAGER", "owner");
    await f.announce();
    expect(await f.sent()).toEqual(["U0MANAGER"]);
    await f.person("U0OWNER", "member", f.agentId);
    expect(await f.claim()).toEqual([]);
  });
  test("disabled recipients are dropped before sending", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.announce();
    expect(await f.sent()).toEqual(["U0OWNER"]);
    await db
      .update(schema.users)
      .set({ disabledAt: new Date() })
      .where(eq(schema.users.id, owner));
    expect(await f.claim()).toEqual([]);
    expect(await f.web(owner)).toEqual([]);
  });
  test("an agent manager without Slack sees the console notice and no fallback DM goes out", async () => {
    const owner = await f.person(null, "member", f.agentId);
    await f.person("U0MANAGER", "owner");
    await f.announce();
    expect(await f.sent()).toEqual([]);
    expect(await f.web(owner)).toHaveLength(1);
    expect(f.warnings).toEqual([
      "No Slack recipient for repository Docker notice",
    ]);
    expect((await db.select().from(schema.events))[0]?.payload).toMatchObject({
      subtype: "repository_docker_no_recipient",
    });
  });
  test("unsupported and blocked installations do not consume the first notification", async () => {
    await f.person("U0OWNER", "member", f.agentId);
    await f.announce(undefined, false);
    expect(await f.rows()).toEqual([]);
    await db.update(schema.agents).set({ dockerPolicy: "blocked" });
    await f.announce();
    expect(await f.rows()).toEqual([]);
    await db.update(schema.agents).set({ dockerPolicy: "repository" });
    await f.announce();
    expect(await f.sent()).toEqual(["U0OWNER"]);
  });
  test("switching off clears all standing notices and a later enable starts a new run", async () => {
    const owner = await f.person("U0OWNER", "member", f.agentId);
    await f.announce();
    await db
      .update(schema.repositoryConfigs)
      .set({ goodConfig: config(false) });
    await f.announce();
    expect(await f.web(owner)).toEqual([]);
    expect(await f.claim()).toEqual([]);
    await db.update(schema.repositoryConfigs).set({ goodConfig: config(true) });
    await f.announce();
    expect(await f.sent()).toEqual(["U0OWNER", "U0OWNER"]);
    expect(await f.claim()).toEqual(["U0OWNER"]);
  });
  test("switching off a shared repository keeps the other workspace's notice and DM", async () => {
    const other = await fixture(db);
    const first = await f.person("U0FIRST", "member", f.agentId);
    const second = await other.person("U0SECOND", "member", other.agentId);
    await f.announce();
    await other.announce();
    const open = await other.web(second);
    expect(open).toHaveLength(1);
    expect(await f.sent()).toEqual(["U0FIRST", "U0SECOND"]);

    await db
      .update(schema.repositoryConfigs)
      .set({ goodConfig: config(false) })
      .where(eq(schema.repositoryConfigs.workspaceId, f.workspaceId));
    await f.announce();
    expect(await f.web(first)).toEqual([]);
    expect(await other.web(second)).toEqual(open);
    expect(await other.claim()).toEqual(["U0SECOND"]);
  });
  test("a manager of two workspaces sees only the asked workspace's notices", async () => {
    const other = await fixture(db);
    const manager = await f.person(null, "owner");
    await db.insert(schema.memberships).values({
      userId: manager,
      workspaceId: other.workspaceId,
      role: "owner",
    });
    await other.announce();
    expect(await f.web(manager)).toEqual([]);
    expect(await other.web(manager)).toHaveLength(1);
  });
  test("a second agent on the same commit has its own audience", async () => {
    const releaseId = await makeFixtureRelease(db, {
      workspaceId: f.workspaceId,
    });
    const second = await releaseAgent(db, releaseId);
    const sessionId = await f.session(releaseId);
    await fixtureSessionThread(db, sessionId);
    await f.person("U0OWNER", "member", f.agentId);
    await f.person("U0SECOND", "member", second.agentId);
    await db.update(schema.repositoryConfigs).set({ checkedAt: new Date(0) });
    await db
      .insert(schema.unassignedSessions)
      .values([{ sessionId: f.sessionId }, { sessionId }]);
    const pending = await pendingConfigReads(db, 10);
    expect(pending).toHaveLength(1);
    const ids = pending[0]?.sessionIds ?? [];
    expect(ids.sort()).toEqual([f.sessionId, sessionId].sort());
    for (const id of ids) await f.announce(id);
    expect(await f.sent()).toEqual(["U0OWNER", "U0SECOND"]);
  });
  test("a failed enqueue rolls back the notice and leaves the read usable for retry", async () => {
    await f.person("U0OWNER", "member", f.agentId);
    await db.execute(
      sql`ALTER TABLE slack_outbox ADD CONSTRAINT reject_test_dm CHECK (kind <> 'agent_admin_dm')`,
    );
    await f.announce();
    expect(f.warnings).toEqual(["Repository Docker notification failed"]);
    expect(await f.rows()).toEqual([]);
    await db.execute(
      sql`ALTER TABLE slack_outbox DROP CONSTRAINT reject_test_dm`,
    );
    await f.announce();
    expect(await f.sent()).toEqual(["U0OWNER"]);
  });
});

test("three locales describe the agent-wide block without Slack mentions", () => {
  for (const [locale, words] of [
    ["ko", ["모든 저장소", "세션 자격을 읽을 수 있습니다"]],
    ["en", ["every repository", "can read its session credentials"]],
    ["ja", ["すべてのリポジトリ", "セッションの認証情報を読めます"]],
  ] as const) {
    const text = repositoryDockerText(locale, "<@U123>", "<!here>");
    for (const said of [...words, DOCKER_ON_NOT_YET[locale]])
      expect(text).toContain(said);
    expect(text).not.toMatch(/[<>@]/);
    expect(text).toContain(".werft/config.yaml");
  }
});

test.skipIf(!testDatabaseUrl())(
  "three simultaneous PostgreSQL sessions enqueue one owner DM",
  async () => {
    await withTempDatabase(async ({ url }) => {
      const pool = new Pool({ connectionString: url });
      try {
        const db = postgres(pool, { schema });
        const f = await fixture(db);
        await f.person("U0OWNER", "member", f.agentId);
        const sessions = await Promise.all([
          f.session(),
          f.session(),
          f.session(),
        ]);
        await Promise.all(sessions.map((id) => f.announce(id)));
        expect(f.warnings).toEqual([]);
        expect(await f.rows()).toHaveLength(1);
        expect(await f.sent()).toEqual(["U0OWNER"]);
      } finally {
        await pool.end();
      }
    });
  },
  60000,
);
