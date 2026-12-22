import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0666_routine_ended";

let client: PGlite;
let before: string;

/** A routine in this state, `on` unless said, with a run in this state. */
const routine = async (
  kind: "once" | "daily",
  nextRunAt: string | null,
  run: "ended" | "open" | null,
  state: "on" | "paused" | "deleted" = "on",
): Promise<string> => {
  const id = randomUUID();
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
       schedule, time_zone, installation_id, channel_id, state, next_run_at,
       paused_reason, deleted_at)
     VALUES ($1, $2, $3, 'n', 'i', $4, 'UTC', $5, 'C1', $7, $6,
       CASE WHEN $7 = 'paused' THEN 'person' END,
       CASE WHEN $7 = 'deleted' THEN now() END)`,
    [
      id,
      randomUUID(),
      randomUUID(),
      JSON.stringify({ kind, date: "2026-12-01", time: "09:00" }),
      randomUUID(),
      nextRunAt,
      state,
    ],
  );
  if (run !== null) {
    await client.query(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at)
       VALUES ($1, $2, now(), $3, CASE WHEN $3 = 'open' THEN NULL ELSE now() END)`,
      [randomUUID(), id, run],
    );
  }
  return id;
};

const ids: string[] = [];

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The agent and install a routine names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  ids.push(
    await routine("once", null, "ended"),
    await routine("once", null, "open"),
    await routine("once", "2027-01-01T09:00:00Z", null),
    await routine("daily", null, "ended"),
    await routine("once", null, "ended", "paused"),
    await routine("once", null, "ended", "deleted"),
  );
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test(`${MIGRATION} ends a one-time routine whose run is over, and no other`, async () => {
  const states = await Promise.all(
    ids.map(
      async (id) =>
        (
          await client.query<{ state: string }>(
            "SELECT state FROM routines WHERE id = $1",
            [id],
          )
        ).rows[0]?.state,
    ),
  );
  expect(states).toEqual(["ended", "on", "on", "on", "paused", "deleted"]);
});
