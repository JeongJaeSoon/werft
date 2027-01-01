import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";

// No statement of a deletion may read all of one table for each row of
// another: in a long DM it would run into the limit of one statement, and the
// deletion would never end. Told by the rows each plan read, not by a clock.

const MESSAGES = 500;
/** Each has one message; the first has half of them besides. */
const THREADS = MESSAGES / 2;
/** How many times over one step of a plan may read as many rows as that. */
const AT_MOST = 12;

type Plan = {
  "Node Type": string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Join Filter"?: number;
  Plans?: Plan[];
};

/** The most rows one step of the plan read, over all its loops. */
const mostRead = (plan: Plan): number =>
  Math.max(
    (plan["Actual Rows"] +
      (plan["Rows Removed by Filter"] ?? 0) +
      (plan["Rows Removed by Join Filter"] ?? 0)) *
      plan["Actual Loops"],
    ...(plan.Plans ?? []).map(mostRead),
  );

const id = (kind: string, n = "n") => `md5('${kind}' || ${n})::uuid`;
const ts = (second: number, n = "n") =>
  `'${second}.' || lpad((${n})::text, 6, '0')`;

/** Copies the row of `table` that `where` finds `n` times, but for `over`. */
async function copies(
  client: PGlite,
  table: string,
  where: string,
  over: Record<string, string>,
  n = MESSAGES,
) {
  const { rows } = await client.query<{ name: string }>(
    `SELECT attname AS name FROM pg_attribute
     WHERE attrelid = '${table}'::regclass AND attnum > 0
       AND NOT attisdropped AND attgenerated = '' ORDER BY attnum`,
  );
  const { affectedRows } = await client.query(
    `INSERT INTO ${table} (${rows.map(({ name }) => `"${name}"`).join(", ")})
     OVERRIDING SYSTEM VALUE
     SELECT ${rows.map(({ name }) => over[name] ?? `x."${name}"`).join(", ")}
     FROM (SELECT * FROM ${table} WHERE ${where} LIMIT 1) x,
       generate_series(1, ${n}) n`,
  );
  expect([table, affectedRows]).toEqual([table, n]);
}

/** A DM with a long talk and its threads; the ids of both to delete. */
async function longDm(client: PGlite, db: Database) {
  const world = await dmTalkWorld(db);
  const dm = await world.person();
  const work = dmWork(db, world);
  const inSlack = await dm.writeInSlack("known");
  const asked = await work.askedFor(dm, "work");
  await work.ended(asked.sessionId, 1, "ok");
  const { receipt, turnId } = await dm.writeOnWeb("hello");
  await dm.mirrored(receipt.inputId);
  await dm.decided(turnId, "answer");
  await world.replies.post(turnId);
  const place = {
    slack_team_id: `'${world.teamId}'`,
    slack_channel_id: `'${dm.channelId}'`,
  };
  const named = (n: string) =>
    `jsonb_build_object('direct', jsonb_build_array(jsonb_build_object(
      'team_id', '${world.teamId}', 'channel_id', '${dm.channelId}',
      'ts', ${ts(1670000000, n)})))`;

  return {
    hiddenOf: async (thread: boolean) => {
      const hiddenId = randomUUID();
      await db.execute(sql`
        INSERT INTO hidden_conversations (id, workspace_id, topic_id,
          slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
          hider_saw, hidden_at, delete_reason, delete_after)
        SELECT ${hiddenId}::uuid, ${world.workspaceId}::uuid, tp.id,
          CASE WHEN ${thread} THEN tp.slack_team_id END,
          CASE WHEN ${thread} THEN tp.slack_channel_id END,
          tp.slack_thread_ts, 'delete_scheduled', 'sensitive', true, now(),
          'personal_data', now()
        FROM conversation_topics tp WHERE tp.id = ${
          thread ? sql.raw(id("topic", "1")) : sql`${receipt.topicId}::uuid`
        }`);
      if (thread) {
        await db.execute(sql`
          INSERT INTO hidden_sessions (hidden_id, session_id, relation)
          VALUES (${hiddenId}::uuid, ${asked.sessionId}::uuid, 'own')`);
      }
    },
    fill: async () => {
      await client.exec("SET session_replication_role = replica");
      const answer = `id = '${turnId}'`;
      // Messages of the web, each with its answer and the post of it.
      await copies(
        client,
        "conversation_turns",
        `id = (SELECT conversation_turn_id FROM conversation_inputs
          WHERE id = '${receipt.inputId}')`,
        { id: id("text") },
      );
      await copies(client, "conversation_turns", answer, { id: id("answer") });
      await copies(client, "conversation_inputs", `id = '${receipt.inputId}'`, {
        id: id("message"),
        conversation_turn_id: id("text"),
        seq: "n + 1000",
        client_message_id: "'c' || n",
        slack_ts: ts(1600000000),
      });
      await copies(client, "conversation_turn_queue", `turn_id = '${turnId}'`, {
        turn_id: id("answer"),
        input_id: id("message"),
        seq: "n + 100000",
      });
      const reply = `dedupe_key = 'conversation_reply:${turnId}'`;
      await copies(client, "slack_outbox", reply, {
        id: id("post"),
        dedupe_key: `'conversation_reply:' || (${id("answer")})::text`,
        conversation_turn_id: id("answer"),
        seq: "n + 100000",
        slack_ts: ts(1650000000),
        status: "'sent'",
        held_for_input_id: "NULL",
      });
      // Posts of a later talk.
      await copies(client, "slack_outbox", reply, {
        id: id("later"),
        dedupe_key: `'person-routine-run:' || (${id("run")})::text`,
        kind: "'routine_notice'",
        conversation_turn_id: "NULL",
        created_at: "now() + interval '1 minute'",
        seq: "n + 200000",
        slack_ts: ts(1660000000),
        status: "'sent'",
        held_for_input_id: "NULL",
      });
      // Messages of Slack, each with a file, and the work handed on for them.
      const mention = `id = '${inSlack.turnId}'`;
      await copies(client, "conversation_turns", mention, {
        id: id("mention"),
        sources: named("n"),
      });
      await copies(
        client,
        "conversation_engagements",
        `conversation_turn_id = '${inSlack.turnId}'`,
        { conversation_turn_id: id("mention"), ts: ts(1670000000) },
      );
      await client.exec(`
        INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts,
          author_kind, author_id, files)
        SELECT '${world.workspaceId}', '${world.teamId}', '${dm.channelId}',
          ${ts(1670000000)}, 'slack_user', 'U1',
          '[{"id": "F1", "name": "a"}]'::jsonb
        FROM generate_series(1, ${MESSAGES}) n;
        INSERT INTO handoff_lines (id, workspace_id, giver_turn_id)
        SELECT ${id("line")}, '${world.workspaceId}', ${id("mention")}
        FROM generate_series(1, ${MESSAGES}) n;
        INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
          conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
          source_ts, due_at, note, state)
        SELECT ${id("again")}, '${world.workspaceId}', '${world.agentId}',
          '${dm.conversationId}', ${id("topic")}, ${id("answer")},
          'user', '${dm.userId}', ${ts(1600000000)}, now() + interval '1 hour', 'look',
          'pending'
        FROM generate_series(1, ${THREADS}) n`);
      // Threads, and the work that was told of the talk.
      await copies(
        client,
        "conversation_topics",
        `id = '${asked.topicId}'`,
        {
          ...place,
          id: id("topic"),
          session_id: id("session"),
          slack_thread_ts: ts(1600000000),
        },
        THREADS,
      );
      await copies(
        client,
        "conversation_message_threads",
        `topic_id = '${asked.topicId}'`,
        {
          message_id: id("message"),
          topic_id: `CASE WHEN n > ${THREADS} THEN ${id("topic", "1")}
            ELSE ${id("topic")} END`,
        },
      );
      await copies(client, "conversation_turns", mention, {
        id: id("reply"),
        topic_id: id("topic", `1 + n % ${THREADS}`),
        sources: named("n"),
      });
      const first = `session_id = '${asked.sessionId}' AND sequence = 1`;
      await copies(
        client,
        "turns",
        first,
        {
          id: "n + 1000000",
          session_id: id("session"),
          talk_before: `jsonb_build_object('text', 'said', 'direct',
            jsonb_build_array(jsonb_build_object('input_id', ${id("message")})))`,
        },
        THREADS,
      );
      await copies(client, "turns", first, {
        id: "n + 2000000",
        sequence: "n + 1",
        sources: named("n"),
      });
      await client.exec("SET session_replication_role = origin");
    },
  };
}

/** Has every statement in a transaction told to `seen` by its plan first. */
function explained(client: PGlite, seen: (read: number, text: string) => void) {
  const transaction = client.transaction.bind(client);
  client.transaction = ((work) =>
    transaction((tx) => {
      const query = tx.query.bind(tx);
      tx.query = (async (text: string, ...rest: never[]) => {
        if (/^\s*(select|with|insert|update|delete)\b/i.test(text)) {
          await query("SAVEPOINT explained");
          const { rows } = await query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
            `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
            rest[0],
          );
          await query("ROLLBACK TO explained");
          for (const row of rows) {
            seen(mostRead(row["QUERY PLAN"][0].Plan), text);
          }
        }
        return query(text, ...rest);
      }) as typeof tx.query;
      return work(tx);
    })) as typeof client.transaction;
}

test.each(["no statistics", "statistics from before it grew", "statistics"])(
  "a thread of a long DM and its talk are deleted in statements that read each row a few times, with %s",
  async (known) => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await markDeletionsReplayed(db, await servedBy(db));
      const dm = await longDm(client, db);
      if (known === "statistics from before it grew") {
        await client.exec("ANALYZE");
      }
      await dm.fill();
      if (known === "statistics") await client.exec("ANALYZE");
      const slow: string[] = [];
      let statements = 0;
      explained(client, (read, text) => {
        statements += 1;
        if (read > AT_MOST * MESSAGES) {
          slow.push(`${read} rows: ${text.replace(/\s+/g, " ").slice(0, 400)}`);
        }
      });
      for (const thread of [true, false]) {
        await dm.hiddenOf(thread);
        const run = await createPostgresConversationDeletion(db, "disabled", {
          budgetMs: 600_000,
        }).run((error) => {
          throw error;
        });
        expect(run.failed).toBe(0);
      }
      expect(slow).toEqual([]);
      expect(statements).toBeGreaterThan(200);
      const { rows } = await client.query(
        `SELECT 1 FROM conversation_turns WHERE id = ${id("answer", "1")}
         UNION ALL SELECT 1 FROM slack_outbox
         WHERE id = ${id("post", "1")} AND body ->> 'text' <> ''
         UNION ALL SELECT 1 FROM slack_post_authors WHERE files IS NOT NULL`,
      );
      expect(rows).toEqual([]);
    } finally {
      await client.close();
    }
  },
  120_000,
);
