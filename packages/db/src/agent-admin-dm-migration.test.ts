import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const TAG = "0638_agent_admin_dm";

let client: PGlite;
let before: string;

afterEach(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const insert = (kind: string, channelId: string, key: string) =>
  client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
     VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), gen_random_uuid(), $1, $2, '', '{"text":"x"}', $3, 'sent')`,
    [kind, channelId, key],
  );

async function beforeIt() {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await client.exec("SET session_replication_role = replica");
}

describe("0638 agent_admin_dm", () => {
  test("before it the kind is refused, after it a direct message to a person is allowed and the rows already there stay", async () => {
    await beforeIt();
    await insert("reply", "C0PUBLIC", "row:0");
    await insert("model_notice", "U0PERSON", "row:1");
    await expect(insert("agent_admin_dm", "C0PUBLIC", "row:2")).rejects.toThrow(
      /slack_outbox_kind_check/,
    );

    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

    await insert("agent_admin_dm", "U0ADMIN", "row:3");
    await insert("agent_admin_dm", "C0PUBLIC", "row:4");
    await expect(insert("reply", "U0PERSON", "row:5")).rejects.toThrow(
      /slack_outbox_channel_check/,
    );
    await expect(insert("not_a_kind", "C0PUBLIC", "row:6")).rejects.toThrow(
      /slack_outbox_kind_check/,
    );
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM slack_outbox",
    );
    expect(rows[0]?.n).toBe(4);
  });

  test("the launch plans of an agent that ran at the highest level have an index of their own", async () => {
    await beforeIt();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const { rows } = await client.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'launch_plans_agent_highest_idx'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain("runtime = 'highest'");
  });
});
