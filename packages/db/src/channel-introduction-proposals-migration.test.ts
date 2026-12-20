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
    entry.tag.endsWith("_channel_introduction_proposals"),
  )?.tag ?? "channel_introduction_proposals";

let client: PGlite;
let before: string;

afterEach(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const insertProposal = (turnId: string, seq?: number) =>
  client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
       topic_id, turn_id, ${seq === undefined ? "" : "seq, "}source_ts, draft,
       state, expires_at)
     VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), gen_random_uuid(), $1, ${seq === undefined ? "" : `${seq}, `}
       '1700000000.000100', '{}'::jsonb, 'open', now() + interval '1 day')`,
    [turnId],
  );

test("a proposal from before reads as the turn's first, and a turn may now hold up to three", async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows a proposal names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  const old = crypto.randomUUID();
  await insertProposal(old);
  await client.exec("SET session_replication_role = origin");

  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

  const read = await client.query<{ seq: number }>(
    "SELECT seq FROM task_proposals WHERE turn_id = $1",
    [old],
  );
  expect(read.rows).toEqual([{ seq: 0 }]);

  await client.exec("SET session_replication_role = replica");
  const turn = crypto.randomUUID();
  for (const seq of [0, 1, 2]) await insertProposal(turn, seq);
  // The same place of the same turn is one proposal; another turn's first is
  // no clash; a fourth place is none.
  await expect(insertProposal(turn, 1)).rejects.toThrow();
  await expect(insertProposal(old, 0)).rejects.toThrow();
  await expect(insertProposal(crypto.randomUUID(), 0)).resolves.toBeDefined();
  await expect(insertProposal(crypto.randomUUID(), 3)).rejects.toThrow();
  await client.exec("SET session_replication_role = origin");

  const checks = await client.query<{ conname: string; convalidated: boolean }>(
    `SELECT conname, convalidated FROM pg_constraint
     WHERE conname IN ('task_proposals_seq_check', 'task_proposals_turn_seq_uniq')
        OR conname = 'task_proposals_turn_uniq'
     ORDER BY conname`,
  );
  expect(checks.rows).toEqual([
    { conname: "task_proposals_seq_check", convalidated: true },
    { conname: "task_proposals_turn_seq_uniq", convalidated: true },
  ]);
});

test("an introduction may be greeted", async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

  const check = await client.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
     WHERE conname = 'channel_introductions_state_check'`,
  );
  expect(check.rows[0]?.def).toContain("'greeted'");
});

test("an introduction's outbox row may have no turn, and no other kind but a reply or a proposal's gains one", async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.exec("SET session_replication_role = replica");

  const row = (kind: string, turn: string | null, threadTs: string) =>
    client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         conversation_turn_id)
       VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), gen_random_uuid(), $1, 'C0CHANNEL', $2,
         '{"text":"x"}'::jsonb, $3, $4)`,
      [kind, threadTs, `rule:${crypto.randomUUID()}`, turn],
    );
  const turn = () => crypto.randomUUID();

  await expect(row("channel_introduction", null, "")).resolves.toBeDefined();
  await expect(row("channel_introduction", turn(), "")).resolves.toBeDefined();
  // Still at the top of its channel.
  await expect(
    row("channel_introduction", null, "1700000000.000100"),
  ).rejects.toThrow(/slack_outbox_conversation_reply_check/);
  // A reply or a proposal still names its turn, and no other kind does.
  await expect(
    row("conversation_reply", null, "1700000000.000100"),
  ).rejects.toThrow(/slack_outbox_conversation_reply_check/);
  await expect(row("task_proposal", null, "1700000000.000100")).rejects.toThrow(
    /slack_outbox_conversation_reply_check/,
  );
  await expect(row("channel_notice", turn(), "")).rejects.toThrow(
    /slack_outbox_conversation_reply_check/,
  );
});

test("the partial index of the cards a redraw may owe takes the introduction's kind", async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

  const index = await client.query<{ def: string }>(
    `SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'slack_outbox_settle_idx'`,
  );
  expect(index.rows).toHaveLength(1);
  expect(index.rows[0]?.def).toContain("'channel_introduction'");
  expect(index.rows[0]?.def).toContain("'task_proposal'");
});
