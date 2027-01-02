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
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("deleting a removed install's rows, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "uninstall_purge_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** A web session a thread of a removed install joined, with an answer sent. */
  async function joinedThread() {
    const { sessionId } = await newPartitionedSession(db, "uninstall");
    const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
    await db
      .update(schema.sessions)
      .set({ channel: "web", workspaceId })
      .where(eq(schema.sessions.id, sessionId));
    const [thread] = await db
      .select({
        agentId: schema.sessionLinks.agentId,
        installationId: schema.slackInstallations.id,
        slackAppId: schema.slackApps.id,
        appId: schema.slackInstallations.appId,
        teamId: schema.slackInstallations.teamId,
      })
      .from(schema.sessionLinks)
      .innerJoin(
        schema.slackInstallations,
        eq(schema.slackInstallations.id, schema.sessionLinks.installationId),
      )
      .innerJoin(
        schema.slackApps,
        eq(schema.slackApps.appId, schema.slackInstallations.appId),
      )
      .where(eq(schema.sessionLinks.id, linkId));
    if (!thread) throw new Error("no thread");
    const [turn] = await db
      .insert(schema.turns)
      .values({
        sessionId,
        sequence: 2,
        message: "asked",
        status: "completed",
        channel: "slack",
        slackMessage: {
          team_id: thread.teamId,
          channel_id: "C1",
          ts: "2.1",
          thread_ts: null,
          permalink: null,
        },
      })
      .returning({ id: schema.turns.id });
    if (!turn) throw new Error("no turn");
    const outboxId = randomUUID();
    await db.insert(schema.slackOutbox).values({
      id: outboxId,
      workspaceId,
      agentId: thread.agentId,
      slackAppId: thread.slackAppId,
      installationId: thread.installationId,
      kind: "reply",
      channelId: "C1",
      threadTs: "100.1",
      body: { text: "answered" },
      dedupeKey: randomUUID(),
      status: "sent",
      slackTs: "2.2",
    });
    await createPostgresSlackInstallStore(db).revokeInstallation({
      appId: thread.appId,
      teamId: thread.teamId,
    });
    return { outboxId, turnId: turn.id };
  }

  test("starts over when it loses a deadlock with a turn and its answer", async () => {
    const { outboxId, turnId } = await joinedThread();
    let purged: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      // The purge waits first, so it is the one PostgreSQL ends.
      await tx.execute(sql`SET LOCAL deadlock_timeout = '30s'`);
      await tx.execute(
        sql`SELECT 1 FROM turns WHERE id = ${turnId} FOR UPDATE`,
      );
      let settled = false;
      purged = createPostgresSlackUninstallPurge(db, "disabled")
        // Past every booking's day.
        .run(new Date(Date.now() + 40 * 86_400_000), (error) => {
          throw error;
        })
        .finally(() => {
          settled = true;
        });
      expect(await waitsOn(db, await backendPid(tx), () => settled)).toBe(true);
      await tx.execute(
        sql`SELECT 1 FROM slack_outbox WHERE id = ${outboxId}::uuid FOR UPDATE`,
      );
    });
    expect(await purged).toEqual({ finished: 1, waiting: 0, failed: 0 });
    const [turn] = await db
      .select({ message: schema.turns.message })
      .from(schema.turns)
      .where(eq(schema.turns.id, turnId));
    expect(turn?.message).toBe("");
  }, 30_000);
});
