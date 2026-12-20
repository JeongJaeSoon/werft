import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0653_routine_maker_checked";

let client: PGlite;
let before: string;

/** A routine whose runs ended in these states, the oldest first. */
const routineWithRuns = async (...states: string[]): Promise<string> => {
  const id = randomUUID();
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
       schedule, time_zone, installation_id, channel_id, state)
     VALUES ($1, $2, $3, 'n', 'i', '{"kind":"daily","time":"09:00"}',
       'Asia/Seoul', $4, 'C1', 'on')`,
    [id, randomUUID(), randomUUID(), randomUUID()],
  );
  for (const [at, state] of states.entries()) {
    await client.query(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
         ended_at)
       VALUES ($1, $2, $3, $4, $5,
         CASE WHEN $4 = 'open' THEN NULL ELSE now() END)`,
      [
        randomUUID(),
        id,
        new Date(Date.UTC(2026, 11, 1, 0, at)),
        state,
        state === "skipped" ? "place_unreachable" : null,
      ],
    );
  }
  return id;
};

const checked = async (id: string) =>
  (
    await client.query<{ maker_checked: boolean }>(
      "SELECT maker_checked FROM routines WHERE id = $1",
      [id],
    )
  ).rows[0]?.maker_checked;

const ids: Record<string, string> = {};

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The agent and install a routine names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  ids.ranThrough = await routineWithRuns("failed", "ended", "skipped");
  ids.neverRan = await routineWithRuns();
  ids.neverEnded = await routineWithRuns("failed", "skipped", "open");
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  ids.writtenAfter = await routineWithRuns();
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe(`${MIGRATION}`, () => {
  test("a routine with a run that ran through counts as asked for its maker", async () => {
    expect(await checked(ids.ranThrough as string)).toBe(true);
  });

  test("one with no run that ran through is asked at its next time, and so is one an older release writes afterwards", async () => {
    expect(
      await Promise.all(
        [ids.neverRan, ids.neverEnded, ids.writtenAfter].map((id) =>
          checked(id as string),
        ),
      ),
    ).toEqual([false, false, false]);
  });
});
