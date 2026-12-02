import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const TAG = "0309_slack_outbox_channel";

let client: PGlite;
let before: string;
let through: string | undefined;

afterEach(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  if (through) rmSync(through, { recursive: true, force: true });
  through = undefined;
});

async function beforeIt(rows: { kind: string; channelId: string }[]) {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows an outbox row names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  for (const [index, row] of rows.entries()) {
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), gen_random_uuid(), $1, $2, '', '{"text":"x"}', $3, 'sent')`,
      [row.kind, row.channelId, `row:${index}`],
    );
  }
  await client.exec("SET session_replication_role = origin");
}

const validated = async () =>
  (
    await client.query<{ convalidated: boolean }>(
      "SELECT convalidated FROM pg_constraint WHERE conname = 'slack_outbox_channel_check'",
    )
  ).rows.map((row) => row.convalidated);

const constraintIds = async () =>
  (
    await client.query<{ oid: number }>(
      "SELECT oid FROM pg_constraint WHERE conname = 'slack_outbox_channel_check'",
    )
  ).rows.map((row) => row.oid);

/**
 * 0309 refuses an outbox row whose channel is a Slack user id, but a model
 * notice's direct message, and checks the rows already there.
 */
describe("0309 slack_outbox_channel_check", () => {
  test("validates over the rows releases wrote: conversations and model notices", async () => {
    await beforeIt([
      { kind: "reply", channelId: "C0PUBLIC" },
      { kind: "reply", channelId: "G0PRIVATE" },
      { kind: "failure_notice", channelId: "D0DIRECT" },
      { kind: "model_notice", channelId: "U0PERSON" },
    ]);
    expect(await validated()).toEqual([]);

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    expect(await validated()).toEqual([true]);
  });

  test("stops at a row that names a person, leaving new ones refused", async () => {
    await beforeIt([{ kind: "reply", channelId: "W0GRIDPERSON" }]);

    const failed = await migrate(drizzle(client), {
      migrationsFolder: MIGRATIONS_FOLDER,
    }).then(
      () => null,
      (error: Error) => `${error.message} ${String(error.cause)}`,
    );

    expect(failed).toContain("slack_outbox_channel_check");
    expect(await validated()).toEqual([false]);
    const refused = await client
      .query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key)
         VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), gen_random_uuid(), 'reply', 'U0PERSON', '', '{"text":"x"}', 'new')`,
      )
      .then(
        () => null,
        (error: Error) => error.message,
      );
    expect(refused).toContain("slack_outbox_channel_check");
    const kept = await constraintIds();

    // The operator deletes the row and runs migrate again: the same
    // constraint is validated, never dropped and added anew. (A later
    // migration widens it by dropping and adding; this stops before that.)
    await client.exec("DELETE FROM slack_outbox");
    through = migrationsThrough(TAG);
    await migrate(drizzle(client), { migrationsFolder: through });
    expect(await validated()).toEqual([true]);
    expect(await constraintIds()).toEqual(kept);
  });
});
