import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpAsker,
  followUpHeld,
  followUpPlace,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show
 * two calls in one thread at once. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const CALLS = 6;

integration("follow-ups racing on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let world: FollowUpWorld;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "follow_up_race" });
    pool = new Pool({ connectionString: database.url, max: CALLS + 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    await followUpPlace(db, world);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const states = async (topicId: string) =>
    rowsOf<{ state: string; count: string }>(
      await db.execute(sql`
        SELECT state, count(*)::text AS count FROM conversation_follow_ups
        WHERE topic_id = ${topicId}::uuid GROUP BY state ORDER BY state`),
    );

  test("sets at once in one thread each succeed and leave one pending, each replacing the one before", async () => {
    const topicId = await followUpThread(db, world, "1700000000.000100");
    const turns = await Promise.all(
      Array.from({ length: CALLS }, () => followUpTurn(db, world, topicId)),
    );
    // Every lease is there before the first set, so the sets alone race.
    const holders: Awaited<ReturnType<typeof followUpHeld>>["holder"][] = [];
    for (const turnId of turns) {
      holders.push((await followUpHeld(db, turnId)).holder);
    }
    const results = await Promise.all(
      turns.map((turnId, i) =>
        createPostgresFollowUpStore(db).armAtomic({
          ...followUpArmInput(world, turnId, { note: `note ${i}` }),
          holder: holders[i] as (typeof holders)[number],
        }),
      ),
    );
    expect(results.map((result) => result.outcome)).toEqual(
      Array(CALLS).fill("armed"),
    );
    expect(await states(topicId)).toEqual([
      { state: "pending", count: "1" },
      { state: "replaced", count: String(CALLS - 1) },
    ]);
    // Each but the first replaced another's note: one chain, no note lost.
    const handedBack = results
      .flatMap((result) =>
        result.outcome === "armed" && result.replacedNote !== null
          ? [result.replacedNote]
          : [],
      )
      .sort();
    const [pending] = rowsOf<{ note: string }>(
      await db.execute(sql`
        SELECT note FROM conversation_follow_ups
        WHERE topic_id = ${topicId}::uuid AND state = 'pending'`),
    );
    expect([...handedBack, pending?.note].sort()).toEqual(
      Array.from({ length: CALLS }, (_, i) => `note ${i}`).sort(),
    );
  });

  test("cancels at once end the follow-up once", async () => {
    const topicId = await followUpThread(db, world, "1700000000.000300");
    const armed = await followUpArm(
      db,
      followUpArmInput(world, await followUpTurn(db, world, topicId)),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    const cancels = await Promise.all(
      Array.from({ length: CALLS }, (_, i) =>
        createPostgresFollowUpStore(db).cancelAtomic({
          workspaceId: world.workspaceId,
          target:
            i % 2 === 0
              ? { id: armed.followUp.id }
              : { agentId: world.agentId, topicId, asker: followUpAsker() },
          by:
            i % 2 === 0 ? { kind: "person", userId: null } : { kind: "agent" },
        }),
      ),
    );
    expect(cancels.filter((cancel) => cancel !== null)).toHaveLength(1);
    expect(await states(topicId)).toEqual([{ state: "cancelled", count: "1" }]);
  });

  test("people cancelling at once from the console end it once, with one receipt", async () => {
    const topicId = await followUpThread(db, world, "1700000000.000500");
    const armed = await followUpArm(
      db,
      followUpArmInput(world, await followUpTurn(db, world, topicId)),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    const cancels = await Promise.all(
      Array.from({ length: CALLS }, () =>
        createPostgresFollowUpStore(db).cancelAudited(
          {
            workspaceId: world.workspaceId,
            id: armed.followUp.id,
            userId: null,
          },
          {
            principal: { ownerId: world.workspaceId },
            receiptId: crypto.randomUUID(),
          },
        ),
      ),
    );
    expect(cancels.filter((cancel) => cancel?.receiptId != null)).toHaveLength(
      1,
    );
    expect(cancels.map((cancel) => cancel?.followUp.state)).toEqual(
      Array(CALLS).fill("cancelled"),
    );
    const [receipts] = rowsOf<{ count: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS count FROM receipts
        WHERE operation = 'cancel_follow_up'
          AND result->>'follow_up_id' = ${armed.followUp.id}`),
    );
    expect(receipts).toEqual({ count: "1" });
  });
});
