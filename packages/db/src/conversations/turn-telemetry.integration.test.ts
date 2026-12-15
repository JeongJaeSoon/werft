import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresConversationTurnTelemetryStore } from "./turn-telemetry.ts";

// node-postgres reads a bigint as a string and PGlite as a number: the
// time since a turn was lost must be a number from either.

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a conversation turn's hold on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "turn_telemetry_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  async function leased() {
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const now = new Date();
    const turn = await fixture.turn();
    await queue.enqueue(turn, {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: "U0TRACE" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    });
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (taken?.turn_id !== turn.turn_id) throw new Error("not leased");
    return {
      queue,
      now,
      lease: { turnId: turn.turn_id, runtimeId, leaseId: taken.lease_id },
    };
  }

  test("D1 a held turn is held and lost for the number 0", async () => {
    const { lease } = await leased();
    const hold =
      await createPostgresConversationTurnTelemetryStore(db).holdOf(lease);
    expect(hold).toMatchObject({ turnId: lease.turnId, held: true });
    if (typeof hold === "string") throw new Error(hold);
    expect([hold.lostForMs, typeof hold.lostForMs]).toEqual([0, "number"]);
  }, 60_000);

  test("D3 a turn reported 2 s ago is lost for a number of ms from 2,000", async () => {
    const { queue, now, lease } = await leased();
    await queue.report({
      ...lease,
      result: { outcome: "completed", text: "the answer" },
      now,
    });
    await pool.query(
      "UPDATE conversation_turn_queue SET ended_at = now() - interval '2 seconds' WHERE turn_id = $1",
      [lease.turnId],
    );
    const hold =
      await createPostgresConversationTurnTelemetryStore(db).holdOf(lease);
    if (typeof hold === "string") throw new Error(hold);
    expect([hold.held, typeof hold.lostForMs]).toEqual([false, "number"]);
    expect(hold.lostForMs).toBeGreaterThanOrEqual(2_000);
    expect(hold.lostForMs).toBeLessThan(3_000);
  }, 60_000);

  test("D12 ids in upper case find the same row, whose turn id comes back in lower case", async () => {
    const { lease } = await leased();
    const hold = await createPostgresConversationTurnTelemetryStore(db).holdOf({
      turnId: lease.turnId.toUpperCase() as ConversationTurnId,
      runtimeId: conversationRuntimeIdSchema.parse(
        lease.runtimeId.toUpperCase(),
      ),
      leaseId: conversationTurnLeaseIdSchema.parse(lease.leaseId.toUpperCase()),
    });
    expect(hold).toMatchObject({ turnId: lease.turnId, held: true });
  }, 60_000);
});
