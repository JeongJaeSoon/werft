import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  actIn,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

// A conversation of more messages than one statement of its deletion takes.

const MESSAGES = 2_300;
const TURNS = 1_100;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let mine: HidingTopic;
let other: HidingTopic;

/** The time of the thread's message `n`; the other thread's are `2…`. */
const tsOf = (n: string, first = 1) =>
  `(${first}720000000 + ${n})::text || '.000100'`;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
  world = await hidingWorld(db);
  mine = await hidingThread(db, world, "1710000001.000100");
  other = await hidingThread(db, world, "1710000002.000100");
  const own = `'${world.workspaceId}', '${world.agentId}'`;
  const at = `'${HIDING_TEAM}', '${HIDING_CHANNEL}'`;
  const by = `'user', '${idOf(world.member)}'`;
  const inputs = (topic: HidingTopic, first: number, count: number) => `
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
      slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id,
      client_message_id, slack_mirror, body)
    SELECT gen_random_uuid(), ${own}, '${topic.topicId}', n + 100, ${at},
      ${tsOf("n", first)}, ${by}, '${topic.topicId}-' || n, 'not_target', 'words'
    FROM generate_series(1, ${count}) n`;
  const judgments = (kind: string, refs: string, count: number) => `
    INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, rule_decision, rule_reason, outcome, decision, reason,
      judged_at, created_at)
    SELECT md5('${kind}' || n)::uuid, ${own}, '${mine.conversationId}', 'm1',
      ${at}, ${refs}, 1, 'reply', 'default_reply', 'judged', 'quiet',
      'not_for_agent', now(), now() - make_interval(secs => n / 100)
    FROM generate_series(1, ${count}) n`;
  await client.exec("SET session_replication_role = replica");
  await client.exec(
    [
      inputs(mine, 1, MESSAGES),
      inputs(other, 2, 5),
      judgments("mine", `ARRAY[${tsOf("n")}, '1710000001.000100']`, MESSAGES),
      judgments("both", `ARRAY[${tsOf("n")}, ${tsOf("1", 2)}]`, 40),
      judgments("other", `ARRAY[${tsOf("1", 2)}]`, 3),
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id,
         slack_installation_id, answer_text, decision, created_at, ended_at)
       SELECT md5('t' || n)::uuid, ${own}, '${mine.conversationId}',
         '${mine.topicId}', 'm2', 'decided', ${by}, '${world.installationId}',
         'words', 'reply', now(), now() FROM generate_series(1, ${TURNS}) n`,
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key, status,
         slack_ts, conversation_turn_id)
       SELECT gen_random_uuid(), ${own}, a.id, '${world.installationId}',
         'conversation_reply', '${HIDING_CHANNEL}', '1710000001.000100',
         '{"text": "words"}', 'part-' || n, 'sent', ${tsOf("n", 3)},
         md5('t' || n)::uuid
       FROM generate_series(1, ${TURNS}) n,
         (SELECT id FROM slack_apps WHERE agent_id = '${world.agentId}' LIMIT 1) a`,
    ].join(";"),
  );
  await client.exec("SET session_replication_role = origin");
  const hiding = createPostgresConversationHiding(db, "disabled");
  const as = actIn(world, world.primaryOwner);
  const done = await hiding.hide({
    ...as,
    ref: { by: "id", id: mine.topicId },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  // Booked, and its days over.
  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'delete_scheduled',
      delete_reason = 'personal_data',
      delete_by_user_id = ${idOf(world.primaryOwner)}::uuid,
      delete_after = now() - interval '1 minute'
    WHERE id = ${done.hiddenId}::uuid`);
}, 120_000);

afterEach(() => client.close());

/** What is there of each: the conversation's own, and what is not its alone. */
async function left() {
  const { rows } = await client.query<Record<string, number>>(
    `SELECT
      (SELECT count(*) FROM conversation_inputs WHERE topic_id = $1)::int AS inputs,
      (SELECT count(*) FROM conversation_turns WHERE topic_id = $1)::int AS turns,
      (SELECT count(*) FROM slack_outbox WHERE thread_ts = '1710000001.000100'
        AND body ->> 'text' <> '')::int AS posts,
      (SELECT count(*) FROM conversation_judgments WHERE cardinality(refs) = 2
        AND refs[2] = '1710000001.000100')::int AS judgments,
      (SELECT count(*) FROM conversation_judgments WHERE cardinality(refs) = 2
        AND refs[2] <> '1710000001.000100')::int AS covering_both,
      (SELECT count(*) FROM conversation_judgments WHERE cardinality(refs) = 1
        AND refs[1] LIKE '2%')::int AS other_judgments,
      (SELECT count(*) FROM conversation_inputs WHERE topic_id = $2
        AND slack_ts LIKE '2%')::int AS other_inputs`,
    [mine.topicId, other.topicId],
  );
  return rows[0];
}

const KEPT = { covering_both: 40, other_judgments: 3, other_inputs: 5 };
const GONE = { inputs: 0, turns: 0, posts: 0, judgments: 0, ...KEPT };

const pass = (options: { budgetMs?: number } = {}) => {
  const failures: unknown[] = [];
  return createPostgresConversationDeletion(db, "disabled", options)
    .run((error) => failures.push(error))
    .then((run) => ({ ...run, failures }));
};

/** Its session's content goes, and the pass after that ends the deletion. */
async function ends() {
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  expect(await pass()).toMatchObject({ finished: 1, failed: 0 });
}

describe("the deletion of a conversation of very many messages", () => {
  test("is done in one pass, and a judgment that also covers another thread's message stays", async () => {
    expect(await pass()).toMatchObject({ waiting: 1, failed: 0 });
    expect(await left()).toEqual(GONE);
    await ends();
  }, 60_000);

  test("whose time ran out goes on in the next passes, each leaving less", async () => {
    let before = await left();
    expect(before).toMatchObject({ judgments: MESSAGES, ...KEPT });
    let passes = 0;
    while (JSON.stringify(before) !== JSON.stringify(GONE)) {
      expect(await pass({ budgetMs: -1 })).toMatchObject({
        waiting: 1,
        failed: 0,
      });
      const after = await left();
      expect(after).toMatchObject(KEPT);
      expect(after).not.toEqual(before);
      before = after;
      passes += 1;
    }
    expect(passes).toBeGreaterThan(3);
    await ends();
  }, 60_000);

  test("cut short among its messages is taken up by the next pass", async () => {
    await client.exec(`
      CREATE FUNCTION cut() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'connection lost'; END $$;
      CREATE TRIGGER cut BEFORE DELETE ON conversation_inputs FOR EACH ROW
        WHEN (OLD.seq = 1600) EXECUTE FUNCTION cut()`);
    const failed = await pass();
    expect(failed).toMatchObject({ failed: 1 });
    expect(failed.failures).toHaveLength(1);
    const midway = await left();
    expect(midway).toMatchObject({ judgments: 0, turns: TURNS + 1, ...KEPT });
    expect(midway?.inputs).toBeGreaterThan(0);
    expect(midway?.inputs).toBeLessThan(MESSAGES);

    await client.exec("DROP TRIGGER cut ON conversation_inputs");
    expect(await pass()).toMatchObject({ waiting: 1, failed: 0 });
    expect(await left()).toEqual(GONE);
    await ends();
  }, 60_000);

  test("that another run ended meanwhile takes nothing more", async () => {
    await client.exec(`
      CREATE FUNCTION ended() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE hidden_conversations SET state = 'deleted', deleted_at = now()
        WHERE state = 'deleting';
        RETURN OLD;
      END $$;
      CREATE TRIGGER ended BEFORE DELETE ON conversation_inputs FOR EACH ROW
        WHEN (OLD.seq = 1600) EXECUTE FUNCTION ended()`);
    expect(await pass()).toMatchObject({ finished: 0, waiting: 0, failed: 0 });
    const after = await left();
    expect(after?.inputs).toBeGreaterThan(0);
    expect(after).toMatchObject({ turns: TURNS + 1, ...KEPT });
  }, 60_000);
});
