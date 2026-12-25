import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationToolTurn } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { directSourceDeletedAt } from "./deleted-sources.ts";
import { ANSWER_DELETED } from "./input-texts.ts";

// The turns `read_turns` lists of a channel with very many: what PostgreSQL
// guesses the statement costs, against the cost it starts compiling one at,
// and that it leaves out the turns it left out when it judged every one.

const JIT_ABOVE_COST = 100_000;
const SIZES = [2_000, 20_000];
const TOPICS = 10;
const TEAM = "T0COST";

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const seen: { query: string; params: unknown[] }[] = [];

const idOf = async (name: string) =>
  (
    await client.query<{ id: string }>("SELECT md5($1)::uuid::text AS id", [
      name,
    ])
  ).rows[0]?.id as never;

beforeAll(async () => {
  client = await migratedPGlite();
  // PGlite starts with it off, which PostgreSQL does not.
  await client.exec("SET enable_seqscan = on");
  db = drizzle(client, {
    schema,
    logger: {
      logQuery: (query, params) => void seen.push({ query, params }),
    },
  }) as unknown as Database;
  world = await routineWorld(db);
  // Rows the statement reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  const { agentId, installationId } = world;
  const [agent] = rowsOf<{ workspace_id: string }>(
    await db.execute(
      sql`SELECT workspace_id FROM agents WHERE id = ${agentId}`,
    ),
  );
  const ws = agent?.workspace_id as string;
  world = { ...world, workspaceId: ws };
  await db.execute(sql`
    UPDATE slack_installations SET team_id = ${TEAM} WHERE id = ${installationId}`);
  for (const size of SIZES) {
    const channel = `C0N${size}`;
    await db.execute(sql`
      INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
      VALUES (md5(${`conversation${size}`})::uuid, ${ws}::uuid, ${agentId}, 'channel', ${TEAM}, ${channel})`);
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
        conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
      SELECT md5(${`topic${size}`} || n)::uuid, ${ws}::uuid, ${agentId},
        md5(${`conversation${size}`})::uuid, 'channel', ${TEAM}, ${channel}, n || '.000001'
      FROM generate_series(0, ${TOPICS}::int - 1) n`);
    // A turn of two posts. Of some one is named by its web input alone, was
    // only inherited, or is past what the list holds; some are still running,
    // and three at a time ended at once.
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id,
        origin, state, requester_kind, requester_id, decision, decision_reason, answer_text,
        sources, ended_at, slack_installation_id)
      SELECT md5(${`turn${size}`} || n)::uuid, ${ws}::uuid, ${agentId},
        md5(${`conversation${size}`})::uuid,
        md5(${`topic${size}`} || n % ${TOPICS}::int)::uuid, 'm2',
        CASE WHEN n % 19 = 0 THEN 'running' ELSE 'decided' END, 'slack_user', 'U1',
        CASE WHEN n % 19 <> 0 THEN 'reply' END, CASE WHEN n % 19 <> 0 THEN 'why' END,
        CASE WHEN n % 19 <> 0 THEN 'a' END,
        CASE
          WHEN n % 23 = 0 THEN NULL
          WHEN n % 11 = 0 THEN jsonb_build_object('direct', '[]'::jsonb, 'inherited', '[]'::jsonb, 'overflow', true)
          WHEN n % 7 = 0 THEN jsonb_build_object('inherited', '[]'::jsonb, 'direct', jsonb_build_array(
            place, jsonb_build_object('input_id', md5(${`input${size}`} || n)::uuid)))
          WHEN n % 5 = 0 THEN jsonb_build_object('direct', '[]'::jsonb, 'inherited', jsonb_build_array(place))
          ELSE jsonb_build_object('inherited', '[]'::jsonb, 'direct', jsonb_build_array(
            place, place || jsonb_build_object('ts', n || '.000002'))) END,
        CASE WHEN n % 19 <> 0
          THEN date_trunc('minute', now()) - (n / 3) * interval '1 minute' END,
        ${installationId}
      FROM generate_series(1, ${size}::int) n
      CROSS JOIN LATERAL jsonb_build_object('team_id', ${TEAM}::text,
        'channel_id', ${channel}::text, 'ts', n || '.000001') place`);
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
        slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body,
        buffer_expires_at)
      SELECT md5(${`input${size}`} || n)::uuid, ${ws}::uuid, ${agentId},
        md5(${`topic${size}`} || n % ${TOPICS}::int)::uuid, n, ${TEAM}, ${channel},
        n || '.000002', 'slack_user', 'U1', 'hi', now()
      FROM generate_series(7, ${size}::int, 7) n`);
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind,
        channel_id, thread_ts, body, dedupe_key, status, slack_ts, conversation_turn_id)
      SELECT gen_random_uuid(), ${ws}::uuid, ${agentId}, gen_random_uuid(), ${installationId},
        'conversation_reply', ${channel}, n || '.000001', '{"text":"a"}',
        'conversation_reply:' || md5(${`turn${size}`} || n)::uuid, 'sent', n || '.000003',
        md5(${`turn${size}`} || n)::uuid
      FROM generate_series(1, ${size}::int) n`);
    // A deleted post of each kind, alone and with others, the newest too.
    await db.execute(sql`
      INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
      SELECT ${ws}::uuid, ${TEAM}, ${channel}, n || '.00000' || post, now()
      FROM generate_series(1, ${size}::int) n, generate_series(1, 3) post
      WHERE hashtext(n || '.' || post) % 6 = 0`);
    await db.execute(sql`
      INSERT INTO look_around_channels (run_id, source_id, channel_id, state, turn_id, findings)
      SELECT md5(${`run${size}`} || n)::uuid, md5('source')::uuid, ${channel}, 'read',
        md5(${`turn${size}`} || n)::uuid, '[]'
      FROM generate_series(17, ${size}::int, 17) n`);
  }
}, 180_000);

afterAll(() => client.close());

const turnIn = async (size: number): Promise<ConversationToolTurn> => ({
  workspaceId: world.workspaceId as never,
  agentId: world.agentId as never,
  conversationId: await idOf(`conversation${size}`),
  topicId: await idOf(`topic${size}1`),
  turnId: await idOf(`turn${size}2`),
  requester: { kind: "agent", id: world.agentId },
  installationId: null,
  place: {
    kind: "channel",
    teamId: TEAM,
    channelId: `C0N${size}`,
    private: false,
  },
  thread: null,
});

/** The turns the statement listed when it judged each before it took the newest. */
async function listedBefore(turn: ConversationToolTurn, topicOnly: boolean) {
  const sources = sql`jsonb_build_object('direct',
    COALESCE(ct.sources -> 'direct', '[]'::jsonb) || COALESCE(ct.sources -> 'inherited', '[]'::jsonb))`;
  return rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT ct.id FROM conversation_turns ct
      WHERE ct.conversation_id = ${turn.conversationId}::uuid
        AND ct.workspace_id = ${turn.workspaceId}::uuid
        AND ct.agent_id = ${turn.agentId}::uuid
        AND ct.origin = 'm2'
        AND ct.state IN ('decided', 'no_decision')
        AND ct.ended_at IS NOT NULL
        AND ct.id <> ${turn.turnId}::uuid
        AND NOT EXISTS (SELECT 1 FROM look_around_channels lc
          WHERE lc.turn_id = ct.id)
        ${topicOnly ? sql`AND ct.topic_id = ${turn.topicId}::uuid` : sql``}
        AND NOT COALESCE(ct.sources ? 'overflow', false)
        AND ${directSourceDeletedAt(sources, sql`ct.workspace_id`)} IS NULL
        AND NOT ${ANSWER_DELETED}
      ORDER BY ct.ended_at DESC, ct.id DESC`),
  ).map(({ id }) => id);
}

for (const size of SIZES) {
  describe(`a channel of ${size} turns`, () => {
    // Judging every turn of the larger channel takes half a minute.
    for (const topicOnly of size === 2_000 ? [false, true] : [true]) {
      const of = topicOnly ? "the turn's topic" : "the channel";

      test(`lists the turns of ${of} it listed when it judged every one`, async () => {
        const turn = await turnIn(size);
        const store = createPostgresConversationReadToolStore(db);
        const before = await listedBefore(turn, topicOnly);
        const all = topicOnly ? size / TOPICS : size;
        expect(before.length).toBeGreaterThan(all * 0.2);
        expect(before.length).toBeLessThan(all * 0.7);
        for (const limit of [1, 20, size]) {
          const listed = await store.endedTurns({ turn, topicOnly, limit });
          expect(listed.map(({ turnId }) => String(turnId))).toEqual(
            before.slice(0, limit),
          );
        }
      }, 60_000);
    }

    for (const analyzed of [false, true]) {
      test(`every statement stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
        if (analyzed) await client.exec("ANALYZE");
        const turn = await turnIn(size);
        const store = createPostgresConversationReadToolStore(db);
        for (const topicOnly of [false, true]) {
          seen.length = 0;
          await store.endedTurns({ turn, topicOnly, limit: 20 });
          const sent = seen
            .splice(0)
            .filter(({ query }) => /^\s*(WITH|SELECT)/i.test(query));
          expect(sent.length).toBeGreaterThan(0);
          for (const { query, params } of sent) {
            const { rows } = await client.query<Record<string, string>>(
              `EXPLAIN ${query}`,
              params,
            );
            const cost = Number(
              /\.\.([\d.]+) rows=/.exec(rows[0]?.["QUERY PLAN"] ?? "")?.[1],
            );
            if (cost >= JIT_ABOVE_COST) console.error(query);
            expect(cost).toBeLessThan(JIT_ABOVE_COST);
          }
        }
      }, 60_000);
    }
  });
}
