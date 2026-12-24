import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import {
  createPostgresLookAroundChannels,
  emptyFindings,
  recordChannelFindings,
} from "../routines/look-around-channels.ts";
import * as schema from "../schema.ts";
import { createPostgresLookAroundPosts } from "../surface/look-around-posts.ts";
import { readByMembersOnly } from "../surface/session-slack-place.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { createPostgresContextFragmentSource } from "./context-fragments.ts";
import { lockedTurnReadDeleted } from "./conversation-turns.ts";
import { answersForLaterTurns, leftForLaterTurns } from "./input-texts.ts";
import {
  answerChannelsRead,
  createPostgresChannelReadStore,
  turnChannelReads,
} from "./turn-channel-reads.ts";

// The planner's estimate of every statement a turn's reads of other channels
// add, against the cost PostgreSQL starts compiling a statement at: past it,
// each takes about a second on any data.

const JIT_ABOVE_COST = 100_000;
const TURNS = 20_000;
const CHANNELS = 400;
const RUNS = 5_000;
const PEOPLE = 1_000;
const TEAM = "T0COST";
const TURN = 1;

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const seen: { query: string; params: unknown[] }[] = [];

// The n-th of each kind of row, by an id a test can name.
const idOf = async (kind: string, n: number) =>
  (
    await client.query<{ id: string }>("SELECT md5($1)::uuid::text AS id", [
      `${kind}${n}`,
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
  const { agentId, installationId } = world;
  // Rows the statements read; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  const [agent] = (
    await client.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM agents WHERE id = $1",
      [agentId],
    )
  ).rows;
  const ws = agent?.workspace_id;
  world = { ...world, workspaceId: ws as string };
  await db.execute(
    sql`UPDATE slack_installations SET team_id = ${TEAM}, status = 'verified',
      verified_at = now() WHERE id = ${installationId}`,
  );
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
      external_surface_id, surface_kind, mode, membership, status, external_shared,
      external_shared_at, ceiling_actions, ceiling_disclosure)
    SELECT gen_random_uuid(), ${ws}::uuid, ${agentId}, 'slack', ${installationId}, 'C0N' || n,
      'public_channel', 'on', 'joined', 'ready', false, now(), '{}', 'full'
    FROM generate_series(0, ${CHANNELS - 1}::int) n`);
  await db.execute(sql`
    INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
    SELECT md5('conversation' || n)::uuid, ${ws}::uuid, ${agentId}, 'channel', ${TEAM}, 'C0N' || n
    FROM generate_series(0, ${CHANNELS - 1}::int) n`);
  // A tenth of the turns are one busy channel's.
  await db.execute(sql`
    INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
      conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
    SELECT md5('topic' || n)::uuid, ${ws}::uuid, ${agentId}, md5('conversation' || of)::uuid,
      'channel', ${TEAM}, 'C0N' || of, n || '.000001'
    FROM (SELECT n, CASE WHEN n % 10 = 1 THEN 1 ELSE n % ${CHANNELS}::int END AS of
      FROM generate_series(1, ${TURNS}::int) n) t`);
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id,
      origin, state, requester_kind, requester_id, decision, answer_text, sources, ended_at,
      slack_installation_id)
    SELECT md5('turn' || n)::uuid, workspace_id, agent_id, conversation_id, id, 'm2',
      'decided', 'slack_user', 'U1', 'reply', 'a',
      jsonb_build_object('direct', '[]'::jsonb, 'inherited', '[]'::jsonb, 'overflow', true),
      now(), ${installationId}
    FROM generate_series(1, ${TURNS}::int) n
    JOIN conversation_topics t ON t.id = md5('topic' || n)::uuid`);
  await db.execute(sql`
    INSERT INTO conversation_turn_channel_reads (turn_id, team_id, channel_id, channel_name,
      method, since, until, posts)
    SELECT md5('turn' || n)::uuid, ${TEAM}, 'C0N' || (n + of) % ${CHANNELS}::int, 'other',
      'history', now() - interval '7 days', now(), 5
    FROM generate_series(1, ${TURNS}::int) n, generate_series(1, 2) of`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind,
      channel_id, thread_ts, body, dedupe_key, status, slack_ts, conversation_turn_id)
    SELECT gen_random_uuid(), t.workspace_id, t.agent_id, gen_random_uuid(), ${installationId},
      'conversation_reply', p.slack_channel_id, p.slack_thread_ts, '{"text":"a"}',
      'conversation_reply:' || t.id::text, 'sent', p.slack_thread_ts || '1', t.id
    FROM conversation_turns t JOIN conversation_topics p ON p.id = t.topic_id`);
  await db.execute(sql`
    INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
    SELECT ${ws}::uuid, ${TEAM}, 'C0N' || n % ${CHANNELS}::int, n || '.0000011', now()
    FROM generate_series(1, ${TURNS}::int, 2) n`);
  await db.execute(sql`
    INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at)
    SELECT ${installationId}, 'C0N' || c, array_agg('U' || n), now()
    FROM generate_series(1, ${PEOPLE}::int) n, generate_series(0, 20) c GROUP BY c`);
  await db.execute(sql`
    INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at)
    SELECT ${installationId}, 'U' || n, 'member', now()
    FROM generate_series(1, ${PEOPLE}::int) n`);
  await db.execute(sql`
    INSERT INTO slack_people_reads (installation_id, read_at) VALUES (${installationId}, now())`);
  await db.execute(sql`
    INSERT INTO routines (id, workspace_id, agent_id, name, instructions, schedule, time_zone,
      installation_id, channel_id, kind, sources, state, next_run_at)
    VALUES (md5('routine')::uuid, ${ws}::uuid, ${agentId}, 'look', 'look',
      '{"kind":"daily","time":"09:00"}', 'Asia/Seoul', ${installationId}, 'C0N1',
      'look_around', '[{"id":"${sql.raw(crypto.randomUUID())}","kind":"channel","channelId":"C0N2"}]',
      'on', now())`);
  await db.execute(sql`
    INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at)
    SELECT md5('run' || n)::uuid, md5('routine')::uuid, now() - n * interval '1 hour',
      'ended', now()
    FROM generate_series(1, ${RUNS}::int) n`);
  await db.execute(sql`
    INSERT INTO look_around_channels (run_id, source_id, channel_id, state, turn_id, findings)
    SELECT md5('run' || n)::uuid, md5('source' || of)::uuid, 'C0N' || of, 'read',
      md5('turn' || n)::uuid, '[{"text":"a","posts":["1.000001"]}]'
    FROM generate_series(1, ${RUNS}::int) n, generate_series(1, 4) of`);
  // One in ten still open, none posted yet: the most a pass has to go over.
  await db.execute(sql`
    INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind, routine_run_id,
      target_key, draft, state, opened_at, expires_at, ended_at)
    SELECT md5('proposal' || n)::uuid, ${ws}::uuid, ${agentId}, 'look_around',
      md5('run' || n)::uuid, 'target' || n, '{}',
      CASE WHEN n % 10 = 0 THEN 'open' ELSE 'expired' END, now(), now() + interval '1 day',
      CASE WHEN n % 10 = 0 THEN NULL ELSE now() END
    FROM generate_series(1, ${RUNS}::int) n`);
}, 180_000);

afterAll(() => client.close());

/** The highest estimate of the statements `read` sends, and which it is of. */
async function costliest(read: () => Promise<unknown>) {
  seen.length = 0;
  await read();
  const sent = seen.splice(0);
  expect(sent.length).toBeGreaterThan(0);
  let most = { cost: 0, query: "" };
  for (const { query, params } of sent) {
    const { rows } = await client.query<Record<string, string>>(
      `EXPLAIN ${query}`,
      params,
    );
    const cost = Number(
      /\.\.([\d.]+) rows=/.exec(rows[0]?.["QUERY PLAN"] ?? "")?.[1],
    );
    expect(cost).not.toBeNaN();
    if (cost > most.cost) most = { cost, query };
  }
  return most;
}

for (const analyzed of [false, true]) {
  test(`every statement a turn's reads of other channels add stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
    if (analyzed) await client.exec("ANALYZE");
    const { agentId, installationId, workspaceId } = world;
    const install = { workspaceId, agentId, installationId };
    const store = createPostgresChannelReadStore(db);
    const lookAround = createPostgresLookAroundChannels(db);
    const viewer = { userId: agentId, agentIds: [agentId], presentIn: [] };
    const turnId = await idOf("turn", TURN);
    const conversationId = await idOf("conversation", 1);
    const topicId = await idOf("topic", TURN);
    const runId = await idOf("run", 1);
    const sourceId = await idOf("source", 1);
    const turns = await Promise.all(
      Array.from({ length: 50 }, (_, n) => idOf("turn", n + 1)),
    );
    const key = {
      kind: "channel" as const,
      workspaceId,
      agentId,
      teamId: TEAM,
      channelId: "C0N1",
    };
    const reads: Record<string, () => Promise<unknown>> = {
      "the channel asked for": () =>
        store.agentChannel({ turn: install, channelId: "C0N7", viewer }),
      "the turn's team": () => store.teamOf(install),
      "how far back to read": () => store.historyOf(workspaceId),
      "whether to search": () => store.searchOf({ turnId } as never),
      "the turn": () => store.turnOf(turnId),
      "what the turn read": () => store.channelsRead(turnId),
      "a turn's reads for its reader": () =>
        turnChannelReads(db, turnId, viewer),
      "the lines under a page of answers": () => answerChannelsRead(db, turns),
      "who reads a channel": () =>
        readByMembersOnly(db, { installationId, channelId: "C0N1" }),
      "a deleted post behind an answer": () =>
        db.transaction((tx) => lockedTurnReadDeleted(tx, turnId)),
      "an answer deleted in a thread": () =>
        createPostgresContextFragmentSource(db).recordsDeletedAt({
          workspaceId,
          agentId,
          conversationId,
          topicId,
        }),
      "what a topic's turn is given": () =>
        createPostgresContextFragmentSource(db).read(key, { topicId }),
      "the answers a later turn is given": () =>
        answersForLaterTurns(db, turns),
      "why each was decided, as a later turn is told": () =>
        db.execute(sql`
          SELECT ${leftForLaterTurns(sql`ct.decision_reason`)} AS reason
          FROM conversation_turns ct
          WHERE ct.id = ANY(${`{${turns.join(",")}}`}::uuid[])`),
      "a channel's report": () =>
        db.transaction((tx) => recordChannelFindings(tx, turnId, [])),
      "what a run's end lets go of": () => emptyFindings(db, runId),
      "a run's channels": () =>
        lookAround.channels({ id: runId, workspaceId, teamId: TEAM }, [
          { id: sourceId, kind: "channel", channelId: "C0N1" },
        ]),
      "a channel's turn": () => lookAround.turnOf(turnId),
      "what look-arounds have to post": () =>
        createPostgresLookAroundPosts(db, {
          enqueue: () => Promise.resolve("enqueued"),
        } as never)(20),
    };
    const costs: Record<string, number> = {};
    for (const [name, read] of Object.entries(reads)) {
      const { cost, query } = await costliest(read);
      costs[name] = Math.round(cost);
      if (cost >= JIT_ABOVE_COST) console.error(name, query);
    }
    expect(
      Object.entries(costs).filter(([, cost]) => cost >= JIT_ABOVE_COST),
    ).toEqual([]);
  }, 60_000);
}
