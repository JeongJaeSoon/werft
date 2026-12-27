import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresContextFragmentSource } from "../conversations/context-fragments.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { editedSources, workspaces } from "../schema.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  createPostgresSlackSourceMarkStore,
  lockSlackSourceMark,
  purgeUnknownSlackSourceMarks,
} from "./slack-source-marks.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("Slack source marks on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "slack_marks_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function message() {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    return {
      workspaceId,
      teamId: "T0MARKS",
      channelId: "C0MARKS",
      ts: "1792800000.000100",
    };
  }
  const at = new Date("2026-11-23T01:00:00.000Z");

  test("a delete waits for an edit of the same message still in flight, then drops its mark", async () => {
    const where = await message();
    const marks = createPostgresSlackSourceMarkStore(db);
    const editing = await pool.connect();
    try {
      await editing.query("BEGIN");
      await drizzle(editing).execute(lockSlackSourceMark(where));
      await editing.query(
        "INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at) VALUES ($1, $2, $3, $4, $5)",
        [where.workspaceId, where.teamId, where.channelId, where.ts, at],
      );
      let settled = false;
      const deleting = marks.markDeleted({ ...where, at }).then((result) => {
        settled = true;
        return result;
      });
      await Bun.sleep(300);
      expect(settled).toBe(false);
      await editing.query("COMMIT");
      expect(await deleting).toBe("recorded");
    } finally {
      editing.release();
    }
    expect(
      await db
        .select()
        .from(editedSources)
        .where(eq(editedSources.workspaceId, where.workspaceId)),
    ).toEqual([]);
  });

  test("an edit waits for a delete of the same message still in flight, and leaves no mark", async () => {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    const where = {
      workspaceId,
      teamId: "T0MARKS",
      channelId: "C0MARKS",
      ts: "1792800000.000100",
    };
    const at = new Date("2026-11-23T01:00:00.000Z");
    const marks = createPostgresSlackSourceMarkStore(db);

    // A delete holds the message's lock and has not committed its mark.
    const deleting = await pool.connect();
    try {
      await deleting.query("BEGIN");
      const lock = drizzle(deleting).execute(lockSlackSourceMark(where));
      await lock;
      await deleting.query(
        "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, $2, $3, $4, $5)",
        [where.workspaceId, where.teamId, where.channelId, where.ts, at],
      );
      let settled = false;
      const editing = marks.markEdited({ ...where, at }).then((result) => {
        settled = true;
        return result;
      });
      await Bun.sleep(300);
      expect(settled).toBe(false);
      await deleting.query("COMMIT");
      expect(await editing).toBe("deleted");
    } finally {
      deleting.release();
    }
    expect(
      await db
        .select()
        .from(editedSources)
        .where(eq(editedSources.workspaceId, workspaceId)),
    ).toEqual([]);
    const held = await db.execute(
      sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    expect(held.rows).toEqual([{ n: 0 }]);
  });

  test("a delete, the purge of old marks and a turn's start find an agent's post through its index in a large outbox", async () => {
    const where = await message();
    const client = await pool.connect();
    try {
      // The rows an outbox row names are not what is under test.
      await client.query("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key,
           status, slack_ts)
         SELECT gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), 'reply', 'C' || n % 50, '1.0', '{"text":"a"}',
           'reply:' || n, 'sent', '1700000000.' || n
         FROM generate_series(100000, 150000) n`,
        [where.workspaceId],
      );
      await client.query("ANALYZE slack_outbox");
      const captured: { query: string; params: unknown[] }[] = [];
      const traced = drizzle(pool, {
        schema,
        logger: {
          logQuery: (query, params) => captured.push({ query, params }),
        },
      }) as unknown as Database;
      await createPostgresSlackSourceMarkStore(
        traced,
        deletionBucket().store,
      ).markDeleted({ ...where, at });
      await purgeUnknownSlackSourceMarks(traced, { limit: 10, dryRun: true });
      await createPostgresContextFragmentSource(traced).recordsDeletedAt({
        workspaceId: where.workspaceId,
        agentId: randomUUID(),
        conversationId: conversationIdSchema.parse(randomUUID()),
        topicId: conversationTopicIdSchema.parse(randomUUID()),
      });
      const asking = captured.filter(({ query }) =>
        /slack_outbox own|max\(d\.marked_at\)/.test(query),
      );
      expect(asking).toHaveLength(3);
      for (const { query, params } of asking) {
        const { rows } = await client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (COSTS OFF) ${query}`,
          params,
        );
        const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
        // Kept in the job's log, so the plans can be read from a run.
        console.log(plan);
        // A turn start may as well go by its conversation's turns.
        if (query.includes("slack_outbox own")) {
          expect(plan).toContain("slack_outbox_post_idx");
        }
        expect(plan).not.toContain("Seq Scan on slack_outbox");
      }
    } finally {
      client.release(true);
    }
  }, 60_000);
});
