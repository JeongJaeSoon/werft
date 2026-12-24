import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { conversationInputIdSchema } from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { migrate } from "../migrate.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const MIGRATION = "0521_routine_queue_values";

integration("0521 on a database with a mention's turn queued", () => {
  let database: TempDatabase;
  let pool: Pool;
  let before: string;
  let through: string;
  let db: Database;
  let fixture: Awaited<ReturnType<typeof conversationTurnQueueFixture>>;
  let queue: ReturnType<typeof createPostgresConversationTurnQueue>;
  let mentionId: string;
  const refusedBefore: string[] = [];
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  const entry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    takeBy: new Date(Date.now() + 30_000),
  });

  beforeAll(async () => {
    database = await createTempDatabase({
      migrate: false,
      prefix: "routine_queue_values_migration",
    });
    pool = new Pool({ connectionString: database.url, max: 2 });
    before = migrationsThrough(MIGRATION, { exclusive: true });
    through = migrationsThrough(MIGRATION);
    await migrate(drizzle(pool), { migrationsFolder: before });
    // Today's queue names every column it has in an insert, these from later
    // migrations too.
    await pool.query(
      "ALTER TABLE conversation_turn_queue ADD COLUMN runtime_token_id uuid, ADD COLUMN search_pass text",
    );
    await pool.query(
      "ALTER TABLE conversation_topics ADD COLUMN muted_at timestamptz",
    );
    db = drizzle(pool, { schema }) as unknown as Database;
    fixture = await conversationTurnQueueFixture(db);
    queue = createPostgresConversationTurnQueue(db, key);
    const mention = await fixture.turn();
    mentionId = mention.turn_id;
    await queue.enqueue(mention, {
      ...entry(),
      priorityClass: "called",
      requester: { kind: "user", id: "U0MIG" },
    });
    // Before it, neither value is taken.
    for (const statement of [
      "UPDATE conversation_turns SET origin = 'routine_run' WHERE id = $1",
      "UPDATE conversation_turn_queue SET priority_class = 'scheduled' WHERE turn_id = $1",
    ]) {
      await pool.query(statement, [mentionId]).then(
        () => refusedBefore.push("taken"),
        (error: Error) => refusedBefore.push(error.message),
      );
    }
    await migrate(drizzle(pool), { migrationsFolder: through });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
    for (const folder of [before, through]) {
      if (folder) rmSync(folder, { recursive: true, force: true });
    }
  });

  test("before it, a routine's run and the scheduled class are refused", () => {
    expect(refusedBefore).toHaveLength(2);
    expect(refusedBefore[0]).toContain("conversation_turns_origin_check");
    expect(refusedBefore[1]).toContain(
      "conversation_turn_queue_priority_check",
    );
  });

  test("after it, both are taken, the turn queued before stays as it was, and both CHECKs are validated", async () => {
    const run = await fixture.turn(undefined, "routine_run");
    expect(
      await queue.enqueue(run, {
        ...entry(),
        priorityClass: "scheduled",
        requester: { kind: "routine", id: crypto.randomUUID() },
        origin: "routine_run",
      }),
    ).toBe("queued");
    const rows = await pool.query<{
      id: string;
      origin: string;
      priority: string;
      state: string;
    }>(
      `SELECT t.id::text AS id, t.origin, q.priority_class AS priority, q.state
       FROM conversation_turns t
       JOIN conversation_turn_queue q ON q.turn_id = t.id
       ORDER BY q.seq`,
    );
    expect(rows.rows).toEqual([
      { id: mentionId, origin: "m2", priority: "called", state: "queued" },
      {
        id: run.turn_id,
        origin: "routine_run",
        priority: "scheduled",
        state: "queued",
      },
    ]);
    const checks = await pool.query<{ name: string; validated: boolean }>(
      `SELECT conname AS name, convalidated AS validated FROM pg_constraint
       WHERE conname IN ('conversation_turns_origin_check',
         'conversation_turn_queue_priority_check')
       ORDER BY conname`,
    );
    expect(checks.rows).toEqual([
      { name: "conversation_turn_queue_priority_check", validated: true },
      { name: "conversation_turns_origin_check", validated: true },
    ]);
    await expect(
      pool.query(
        "UPDATE conversation_turns SET origin = 'later_source' WHERE id = $1",
        [run.turn_id],
      ),
    ).rejects.toThrow(/conversation_turns_origin_check/);
  });
});
