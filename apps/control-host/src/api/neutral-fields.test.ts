import { expect, spyOn, test } from "bun:test";
import * as schema from "@werft-ai/db";
import { type Database, projectToolCalls } from "@werft-ai/db";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eventNeutralizer, startNeutralFill } from "./neutral-fields.ts";

const quiet = { info: () => {}, warn: () => {} };

test("fills what was stored without the fields, then stops, and the tool call projection goes on without it", async () => {
  const client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const sessionId = crypto.randomUUID();
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: "owner-neutral",
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    ...sessionPinColumns(),
  });
  const stored = async (id: string, neutral: object | null) => {
    await db.insert(schema.events).values({
      sessionId,
      type: "tool_use",
      payload: {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id, name: "Bash", input: {} }],
        },
        parent_tool_use_id: null,
      },
      neutral,
      createdAt: new Date(Date.now() - 600_000),
    });
  };
  const lastEvent = async () => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT max(id) AS id FROM events",
    );
    return Number(rows[0]?.id);
  };
  const filledThrough = async () => {
    const { rows } = await client.query<{ through: string }>(
      "SELECT filled_through AS through FROM neutral_field_progress",
    );
    return Number(rows[0]?.through);
  };

  await stored("before", null);
  await client.query(
    "UPDATE neutral_field_progress SET filled_through = 0, history_through = (SELECT max(id) FROM events)",
  );
  let passes = 0;
  startNeutralFill(db, eventNeutralizer(quiet), quiet, async () => {
    passes += 1;
  });
  for (let i = 0; i < 100 && (await filledThrough()) <= 1_000; i++) {
    await Bun.sleep(20);
  }
  const { rows: bare } = await client.query(
    "SELECT id FROM events WHERE neutral IS NULL",
  );
  expect(bare).toEqual([]);

  // Stored as this release's api stores it, with no fill left to run.
  await stored("after", {
    tool_call: { id: "after", name: "Bash", input: {} },
  });
  const projected = await projectToolCalls(db, {
    batchSize: 100,
    budgetMs: 10_000,
  });
  expect(projected.appliedThrough).toBe(await lastEvent());
  expect(projected.heldByFillSeconds).toBeNull();
  const { rows: calls } = await client.query<{ tool_use_id: string }>(
    "SELECT tool_use_id FROM tool_calls ORDER BY use_event_id",
  );
  expect(calls.map((call) => call.tool_use_id)).toEqual(["before", "after"]);
  expect(passes).toBe(1);
  await client.close();
}, 60_000);

/** `count` tool calls stored without the fields, and a fill that starts at 0. */
async function storedBare(count: number) {
  const client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const sessionId = crypto.randomUUID();
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: "owner-neutral",
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    ...sessionPinColumns(),
  });
  await client.query(
    `INSERT INTO events (session_id, type, payload, created_at)
     SELECT $1, 'tool_use', jsonb_build_object(
       'type', 'assistant', 'parent_tool_use_id', NULL,
       'message', jsonb_build_object('content', jsonb_build_array(
         jsonb_build_object('type', 'tool_use', 'id', 'call-' || n, 'name', 'Bash', 'input', '{}'::jsonb)))),
       now() - interval '10 minutes'
     FROM generate_series(1, $2::int) AS n`,
    [sessionId, count],
  );
  await client.query(
    "UPDATE neutral_field_progress SET filled_through = 0, history_through = (SELECT max(id) FROM events)",
  );
  const one = async (query: string) =>
    Number((await client.query<{ n: string }>(query)).rows[0]?.n);
  const bare = () =>
    one("SELECT count(*) AS n FROM events WHERE neutral IS NULL");
  const filledThrough = () =>
    one("SELECT filled_through AS n FROM neutral_field_progress");
  const finished = async () => {
    for (let i = 0; i < 500; i++) {
      if ((await filledThrough()) === Number.MAX_SAFE_INTEGER) return;
      await Bun.sleep(20);
    }
    throw new Error("the fill did not finish");
  };
  return { client, db, one, bare, filledThrough, finished };
}

test("a pass its budget cut short is followed by one that fills the rest", async () => {
  const { client, db, one, bare, finished } = await storedBare(5_100);
  const neutralize = eventNeutralizer(quiet);
  const real = Date.now;
  let ahead = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => real() + ahead);
  let passes = 0;
  try {
    startNeutralFill(
      db,
      (...args) => {
        // The first batch of 5,000 takes longer than a pass may.
        ahead = 11_000;
        return neutralize(...args);
      },
      quiet,
      async () => {
        passes += 1;
      },
    );
    await finished();
  } finally {
    clock.mockRestore();
  }
  expect(await bare()).toBe(0);
  expect(passes).toBe(2);
  await projectToolCalls(db, { batchSize: 10_000, budgetMs: 10_000 });
  expect(await one("SELECT count(*) AS n FROM tool_calls")).toBe(5_100);
  await client.close();
}, 60_000);

test("a fill another replica holds is not marked done, and is taken up later", async () => {
  const { client, db, bare, filledThrough, finished } = await storedBare(1);
  // PGlite has one connection, so no other can hold the lock: a function of
  // the same name, found first, refuses it while `held` has a row.
  await client.exec(`
    CREATE SCHEMA other_replica;
    CREATE TABLE other_replica.held AS SELECT 1 AS n;
    CREATE FUNCTION other_replica.pg_try_advisory_xact_lock(bigint) RETURNS boolean
      LANGUAGE sql AS 'SELECT NOT EXISTS (SELECT 1 FROM other_replica.held)';
    SET search_path = other_replica, public, pg_catalog;
  `);
  const timers = globalThis.setTimeout;
  const later = Promise.withResolvers<() => void>();
  // Only the wait for the other replica is taken over; PGlite keeps its own.
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (ms !== 15_000) return timers(run, ms, ...rest);
    later.resolve(run);
    return { unref: () => {} };
  }) as typeof setTimeout);
  try {
    startNeutralFill(db, eventNeutralizer(quiet), quiet, async () => {});
    const again = await Promise.race([
      later.promise,
      finished().then(() => null),
    ]);
    expect(again).not.toBeNull();
    expect(await filledThrough()).toBe(0);
    expect(await bare()).toBe(1);

    await client.query("DELETE FROM other_replica.held");
    again?.();
    await finished();
    expect(await bare()).toBe(0);
  } finally {
    timer.mockRestore();
  }
  await client.close();
}, 60_000);
