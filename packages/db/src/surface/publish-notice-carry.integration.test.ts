import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  memberTeams,
  slackApps,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresChannelIntroductionTurns } from "./channel-introduction-turns.ts";
import { createPostgresChannelIntroductionStore } from "./channel-introductions.ts";
import { createPostgresPublishNoticeStore } from "./publish-notices.ts";
import { closeSlackApp } from "./slack-app-close.ts";

const CHANNEL = "C0CARRY";

/**
 * A published agent whose team named `CHANNEL`, its app installed, a public
 * channel bound that it reads, and the introduction a person's invite queued.
 */
export async function carryWorld(db: Database) {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const agentId = randomUUID();
  const teamRow = await fixtureTeam(db, workspaceId);
  await db
    .update(memberTeams)
    .set({ managingSlackChannelId: CHANNEL })
    .where(eq(memberTeams.id, teamRow));
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: teamRow,
    slug: `carry-${agentId.slice(0, 8)}`,
    name: "agent",
    conversationRollout: "on",
  });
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
  const slackAppId = `A${agentId.slice(0, 8).toUpperCase()}`;
  const appRowId = randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: slackAppId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://console.example/cb",
    botTokenRef: `slack_app:${agentId}/slack_bot_token`,
  });
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: slackAppId,
    teamId: "T0CARRY",
  });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
  });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: CHANNEL,
    surfaceKind: "public_channel",
    mode: "on",
    listen: "free",
    membership: "joined",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  const claimed = await createPostgresChannelIntroductionStore(db).claim({
    installationId,
    channelId: CHANNEL,
    inviterSlackUserId: "U0PERSON",
  });
  if (claimed !== "queued") throw new Error(claimed);
  const turns = createPostgresChannelIntroductionTurns(db, {
    noticeText: () => "The agent reads this channel.",
    openForMs: async () => 60_000,
    greetingText: (name) => `Hello, ${name}`,
  });
  const intro = async () => {
    const found = (await turns.due(1_000)).find(
      (each) => each.installationId === installationId,
    );
    if (found === undefined) throw new Error("not due");
    return found;
  };
  return {
    workspaceId,
    agentId,
    appRowId,
    installationId,
    slackAppId,
    turns,
    intro,
    notices: createPostgresPublishNoticeStore(db),
    noticeEntry: () => ({
      workspaceId,
      agentId,
      appId: appRowId,
      installationId,
      kind: "publish_notice" as const,
      channelId: CHANNEL,
      threadTs: "",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { tells: "published.team" as const, text: "published" },
      dedupeKey: `publish-notice:${agentId}`,
    }),
  };
}

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the publish notice and the introduction that may carry it", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "publish_carry_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  // Other sessions waiting on a lock, counted until `n` queue.
  async function waitForWaiters(n: number) {
    for (let tries = 0; ; tries++) {
      const { rows } = await pool.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (rows[0].n >= n) return;
      if (tries > 200) throw new Error("the writers never queued");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  test("a notice and an introduction put in at the same moment put the publish card up once", async () => {
    const w = await carryWorld(db);
    const holder = await pool.connect();
    let both: Promise<unknown> | undefined;
    try {
      // Both are held at the app's row, as if another writer had it.
      await holder.query("BEGIN");
      await holder.query(
        "SELECT id FROM slack_apps WHERE id = $1 FOR NO KEY UPDATE",
        [w.appRowId],
      );
      both = Promise.all([
        w.notices.enqueueAtomic(w.noticeEntry()),
        w.turns.greetAtomic(await w.intro(), "en"),
      ]);
      await waitForWaiters(2);
      await holder.query("COMMIT");
      await both;
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
      await both?.catch(() => {});
    }
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM slack_outbox
       WHERE installation_id = $1
         AND (kind = 'publish_notice' OR body ? 'publish')`,
      [w.installationId],
    );
    expect(rows[0].n).toBe(1);
  }, 30_000);

  test("an introduction that meets the app's delete waits for it, as the delete holds the app before the binding, and does not deadlock", async () => {
    const w = await carryWorld(db);
    let greet: Promise<string> | undefined;
    await db.transaction(async (tx) => {
      // The delete's order: the agent, then the app, then the bindings.
      await tx.execute(sql`
        SELECT id FROM agents WHERE id = ${w.agentId}::uuid FOR KEY SHARE`);
      await tx.execute(sql`
        SELECT id FROM slack_apps WHERE id = ${w.appRowId}::uuid
        FOR NO KEY UPDATE`);
      greet = w.turns.greetAtomic(await w.intro(), "en");
      await waitForWaiters(1);
      await closeSlackApp(tx, {
        workspaceId: w.workspaceId,
        slackAppId: w.appRowId,
        appId: w.slackAppId,
        agentId: w.agentId,
        closedBy: null,
      });
    });
    expect(await greet).toBe("withdrawn");
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM slack_outbox WHERE installation_id = $1",
      [w.installationId],
    );
    expect(rows[0].n).toBe(0);
  }, 30_000);
});
