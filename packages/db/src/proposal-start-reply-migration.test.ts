import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_proposal_start_reply"),
  )?.tag ?? "proposal_start_reply";

let client: PGlite;
let before: string;

afterEach(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const reasons = async () =>
  Object.fromEntries(
    (
      await client.query<{ state: string; withdrawn_reason: string | null }>(
        "SELECT state, withdrawn_reason FROM task_proposals",
      )
    ).rows.map((row) => [row.state, row.withdrawn_reason]),
  );

test("a proposal withdrawn before says its source was deleted; the others say nothing, and the check holds", async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows a proposal names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  for (const [state, ended] of [
    ["withdrawn", "now()"],
    ["open", "NULL"],
    ["expired", "now()"],
  ] as const) {
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, expires_at, ended_at)
       VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         '1700000000.000100', '{}'::jsonb, $1, now() + interval '1 day',
         ${ended})`,
      [state],
    );
  }
  await client.exec("SET session_replication_role = origin");

  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

  expect(await reasons()).toEqual({
    withdrawn: "source_deleted",
    open: null,
    expired: null,
  });
  const validated = await client.query<{ convalidated: boolean }>(
    "SELECT convalidated FROM pg_constraint WHERE conname = 'task_proposals_withdrawn_check'",
  );
  expect(validated.rows).toEqual([{ convalidated: true }]);
});
