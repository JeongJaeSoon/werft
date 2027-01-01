import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemoryStore } from "../index.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresMentionStore } from "../surface/github-work.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { sweepSlackPostAuthors } from "../surface/slack-post-author-sweep.ts";
import {
  authorsToAsk,
  textAuthorsFor,
  touchSlackPostAuthors,
} from "../surface/slack-post-authors.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { teamPerson } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import {
  askedInsideAgent,
  attemptAskedInside,
  attemptTurnsOf,
  turnAskedFromOutside,
} from "./attempt-requesters.ts";
import { memoryOfNext, memorySince } from "./memory-turns.ts";

// The planner's estimate of every statement that judges a turn's memory
// access or an MCP call's account, against the cost PostgreSQL starts compiling a statement at: past
// it, each of these reads takes about a second on any data.

const JIT_ABOVE_COST = 100_000;
const EARLIER = 2_000;
const PEOPLE = 1_000;
const LONG = EARLIER + 1;
const NEXT = EARLIER + 2;

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let conversationTurn: string;
const seen: { query: string; params: unknown[] }[] = [];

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
  const { workspaceId, agentId, sessionId, installationId } = world;
  const userId = await teamPerson(db, workspaceId);
  await db
    .update(schema.agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(schema.agents.id, agentId));
  await db
    .update(schema.sessions)
    .set({ workspaceId })
    .where(eq(schema.sessions.id, sessionId));
  await db.execute(sql`
    UPDATE surface_bindings SET external_surface_id = 'C1', external_shared = false,
      external_shared_at = now() WHERE agent_id = ${agentId}`);
  await db.execute(sql`
    INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at)
    SELECT ${installationId}, 'C1', array_agg('U' || n), now()
    FROM generate_series(1, ${PEOPLE}::int) n`);
  await db.execute(sql`
    INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at)
    SELECT ${installationId}, 'U' || n, 'member', now()
    FROM generate_series(1, ${PEOPLE}::int) n`);
  await db.execute(sql`
    INSERT INTO slack_people_reads (installation_id, read_at)
    VALUES (${installationId}, now())`);
  // Everyone who writes is of the agent's team, so each is judged to the end.
  await db.execute(sql`
    WITH made AS (
      INSERT INTO users (id, email, password_hash, display_name)
      SELECT gen_random_uuid(), 'p' || n || '@example.invalid', 'x', 'U' || n
      FROM generate_series(1, ${PEOPLE}::int) n
      RETURNING id, display_name
    ), member AS (
      INSERT INTO memberships (workspace_id, user_id, role)
      SELECT ${workspaceId}::uuid, id, 'member' FROM made
    ), team AS (
      INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
      SELECT gen_random_uuid(), a.workspace_id, a.managing_team_id, made.id, 'manager'
      FROM made, agents a WHERE a.id = ${agentId}
    )
    INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant,
      external_user_id, verified_via, verified_at)
    SELECT gen_random_uuid(), ${workspaceId}::uuid, id, 'slack', 'T1', display_name,
      'slack_oidc', now() FROM made`);
  const { turnId, scope } = await conversationTurnOf(
    db,
    { workspaceId, agentId, userId },
    { teamId: "T1", channelId: "C1" },
  );
  conversationTurn = turnId;
  await db
    .update(schema.sessions)
    .set({ parentConversationId: scope.conversation_id })
    .where(eq(schema.sessions.id, sessionId));
  await db.execute(sql`
    INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
      conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
    VALUES (${scope.topic_id}, ${workspaceId}, ${agentId}, ${scope.conversation_id},
      'channel', 'T1', 'C1', '1.000001')`);
  const [everyone] = await memoryFoldersOf(db, { workspaceId, agentId }, [
    { kind: "everyone" },
  ]);
  if (everyone === undefined) throw new Error("no folder");
  // Three posts a turn before, and one that answers as many as there are people.
  await db.execute(sql`
    INSERT INTO turns (session_id, sequence, message, status, attempt_id, started_at,
      requester_kind, requester_id, memory_access, memory_folder_ids,
      memory_write_folder_id, sources)
    SELECT ${sessionId}, n, 'hi', CASE n WHEN ${NEXT}::int THEN 'queued' ELSE 'completed' END,
      CASE n WHEN ${NEXT}::int THEN NULL ELSE gen_random_uuid()::text END,
      CASE n WHEN ${NEXT}::int THEN NULL ELSE now() END,
      'user', ${userId}, 'read_write', ARRAY[${everyone.id}::uuid], ${everyone.id}::uuid,
      jsonb_build_object('inherited', '[]'::jsonb, 'direct', (
        SELECT jsonb_agg(jsonb_build_object(
          'team_id', 'T1', 'channel_id', 'C1', 'ts', n || '.' || lpad(p::text, 6, '0')))
        FROM generate_series(1, CASE WHEN n < ${LONG}::int THEN 3 ELSE ${PEOPLE}::int END) p))
    FROM generate_series(1, ${NEXT}::int) n
    ON CONFLICT (session_id, sequence) DO UPDATE SET sources = excluded.sources,
      status = excluded.status, attempt_id = excluded.attempt_id,
      started_at = excluded.started_at, memory_access = excluded.memory_access,
      memory_folder_ids = excluded.memory_folder_ids,
      memory_write_folder_id = excluded.memory_write_folder_id,
      requester_kind = excluded.requester_kind, requester_id = excluded.requester_id`);
  await db.execute(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
      slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, turn_id)
    SELECT gen_random_uuid(), ${workspaceId}, ${agentId}, ${scope.topic_id},
      row_number() OVER (), 'T1', 'C1', post->>'ts', 'slack_user',
      'U' || (1 + (row_number() OVER ()) % ${PEOPLE}::int), t.id
    FROM turns t CROSS JOIN LATERAL jsonb_array_elements(t.sources->'direct') post
    WHERE t.session_id = ${sessionId}`);
  await db.execute(
    sql`DELETE FROM queue_messages WHERE session_id = ${sessionId}`,
  );
  await db.execute(sql`
    INSERT INTO queue_messages (session_id, turn_id, kind, payload)
    SELECT session_id, id, 'message', '{}' FROM turns
    WHERE session_id = ${sessionId} AND sequence = ${NEXT}`);
}, 120_000);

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

/**
 * What an MCP call reads to choose its account: on the long turn, on it as one
 * the agent went on with by itself, which counts every turn before, and before
 * the attempt's first turn.
 */
async function accountReads() {
  const { workspaceId, agentId, sessionId } = world;
  const [long] = await db
    .select({ attemptId: schema.turns.attemptId })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.sessionId, sessionId),
        eq(schema.turns.sequence, LONG),
      ),
    );
  const ran = await attemptTurnsOf(db, {
    sessionId,
    attemptId: long?.attemptId ?? "",
  });
  expect(ran.own).toHaveLength(1);
  const byItself = {
    ...ran,
    own: ran.own.map((turn) => ({ ...turn, requesterKind: "agent" })),
  };
  return [ran, byItself, { own: [], counted: [] }].map(
    (turns) => () =>
      attemptAskedInside(db, { workspaceId, agentId }, sessionId, turns),
  );
}

test("everyone the turns take words from counts, however many they are", async () => {
  const { workspaceId, agentId, sessionId } = world;
  const inside = (...asked: Parameters<typeof askedInsideAgent>[2][number][]) =>
    askedInsideAgent(db, { workspaceId, agentId }, asked);
  const writer = (id: string | null) => ({
    requesterKind: "slack_user",
    requesterId: id,
    requesterAuth: null,
  });
  const writers = Array.from({ length: PEOPLE }, (_, n) => writer(`U${n + 1}`));
  expect(await inside(...writers)).toBe(true);
  for (const id of ["U0", "", null]) {
    expect([id, await inside(...writers, writer(id))]).toEqual([id, false]);
  }
  const [long] = await db
    .select()
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.sessionId, sessionId),
        eq(schema.turns.sequence, LONG),
      ),
    );
  if (long === undefined) throw new Error("no long turn");
  expect(await inside(long)).toBe(true);
  const { sources } = long;
  await db
    .update(schema.turns)
    .set({
      sources: {
        inherited: [],
        direct: [
          ...(sources?.direct ?? []),
          { team_id: "T1", channel_id: "C1", ts: "9.000009" },
        ],
      },
    })
    .where(eq(schema.turns.id, long.id));
  expect(await inside(long)).toBe(false);
  await db
    .update(schema.turns)
    .set({ sources })
    .where(eq(schema.turns.id, long.id));
}, 60_000);

describe("with who wrote each post kept", () => {
  const SET = 256;
  const conversationSources = {
    inherited: [],
    direct: Array.from({ length: SET }, (_, n) => ({
      team_id: "T1",
      channel_id: "C1",
      ts: `${LONG}.${String(n + 1).padStart(6, "0")}`,
    })),
  };

  beforeAll(async () => {
    const { workspaceId, sessionId } = world;
    await db.execute(sql`
      INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts, author_kind, author_id)
      SELECT i.workspace_id, i.slack_team_id, i.slack_channel_id, i.slack_ts, 'slack_user', i.requester_id
      FROM conversation_inputs i
      WHERE i.workspace_id = ${workspaceId}::uuid AND i.slack_ts IS NOT NULL
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      UPDATE turns t SET text_authors = (
        SELECT jsonb_agg(jsonb_build_object('kind', 'slack_user', 'team_id', 'T1',
          'id', a.author_id, 'standing', 'member'))
        FROM jsonb_array_elements(t.sources->'direct') post
        JOIN slack_post_authors a ON a.workspace_id = ${workspaceId}::uuid
          AND a.team_id = 'T1' AND a.channel_id = 'C1' AND a.ts = post->>'ts')
      WHERE t.session_id = ${sessionId}`);
  });

  afterAll(async () => {
    await db.execute(sql`
      UPDATE turns SET text_authors = NULL WHERE session_id = ${world.sessionId}`);
    await db.execute(sql`DELETE FROM slack_post_authors`);
  });

  for (const analyzed of [false, true]) {
    test(`every statement that keeps, reads and judges them stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
      if (analyzed) await client.exec("ANALYZE");
      const readers = slackSessionPlaceParticipation;
      const { workspaceId, sessionId } = world;
      const [long] = await db
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.sessionId, sessionId),
            eq(schema.turns.sequence, LONG),
          ),
        );
      if (long === undefined) throw new Error("no long turn");
      expect(long.textAuthors).toHaveLength(PEOPLE);
      expect(await turnAskedFromOutside(db, long)).toBe(false);
      expect((await memorySince(db, sessionId, LONG, readers)).access).toBe(
        "read_write",
      );
      const sources = conversationSources;
      expect(await authorsToAsk(db, workspaceId, sources)).toHaveLength(SET);
      for (const read of [
        ...(await accountReads()),
        () => turnAskedFromOutside(db, long),
        () => memorySince(db, sessionId, LONG, readers),
        () => memoryOfNext(db, sessionId, readers),
        () => authorsToAsk(db, workspaceId, sources),
        () => textAuthorsFor(db, { workspaceId, sources, standings: [] }),
        () =>
          touchSlackPostAuthors(
            db,
            workspaceId,
            sources.direct.map(({ ts }) => ({
              inputId: null,
              place: { teamId: "T1", channelId: "C1", ts },
            })),
          ),
        () =>
          sweepSlackPostAuthors(db, { limit: 1_000, dryRun: true, checkMs: 0 }),
      ]) {
        const { cost, query } = await costliest(read);
        if (cost >= JIT_ABOVE_COST) console.error(query);
        expect(cost).toBeLessThan(JIT_ABOVE_COST);
      }
    }, 60_000);
  }
});

for (const analyzed of [false, true]) {
  test(`every statement that judges a turn's memory access stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
    if (analyzed) await client.exec("ANALYZE");
    const readers = slackSessionPlaceParticipation;
    const { sessionId } = world;
    expect((await memorySince(db, sessionId, LONG, readers)).access).toBe(
      "read_write",
    );
    for (const read of [
      ...(await accountReads()),
      () => memorySince(db, sessionId, 1, readers),
      () => memorySince(db, sessionId, EARLIER, readers),
      () => memorySince(db, sessionId, LONG, readers),
      () => memoryOfNext(db, sessionId, readers),
      () =>
        createPostgresMemoryStore(db, "disabled").conversationFolders(
          conversationTurn as never,
        ),
    ]) {
      const { cost, query } = await costliest(read);
      if (cost >= JIT_ABOVE_COST) console.error(query);
      expect(cost).toBeLessThan(JIT_ABOVE_COST);
    }
  }, 60_000);
}

// Last: what it adds to the tables stays.
describe("with work handed on to many, and by one of them on and on, back to where it began", () => {
  const MANY = 300;
  const DEEP = 40;
  /** The sessions: each of the many, then those the first of them goes to. */
  const others = Array.from({ length: MANY + DEEP }, () => randomUUID());
  const deepest = others.at(-1) ?? "";
  const went = "2026-06-01T00:00:00.123456Z";

  beforeAll(async () => {
    const { workspaceId, agentId, sessionId } = world;
    // All was written and told at one moment, so that no time ends the ring.
    await db.execute(sql`
      UPDATE turns SET created_at = CASE WHEN sequence = ${NEXT}::int
        THEN ${went}::timestamptz + interval '1 hour'
        ELSE ${went}::timestamptz END
      WHERE session_id = ${sessionId}`);
    const chain = [others[0] ?? "", ...others.slice(MANY), sessionId];
    const handed = [
      ...others.slice(0, MANY).map((to) => ({ from: sessionId, to })),
      ...chain.slice(1).map((to, n) => ({ from: chain[n], to })),
    ];
    // None of the sessions but the first is there, and no agent of theirs.
    await client.exec("SET session_replication_role = replica");
    await db.execute(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
        asked_by_user_id, person_wrote_at, state, receiver_session_id,
        opened_at, ended_at, end_reason, end_told_at)
      SELECT gen_random_uuid(), ${workspaceId}::uuid, ${agentId}::uuid,
        gen_random_uuid(), h.giver, 1, h.receiver::text, gen_random_uuid(), t.at,
        'ended', h.receiver, t.at, t.at, 'done', t.at
      FROM unnest(${sql.param(handed.map(({ from }) => from))}::uuid[],
        ${sql.param(handed.map(({ to }) => to))}::uuid[]) h (giver, receiver),
        (SELECT ${went}::timestamptz AS at) t`);
    await db.execute(sql`
      INSERT INTO handoff_messages (handoff_id, sequence, kind, written_key,
        created_at, delivered_at)
      SELECT id, 1, 'question', 'q', ended_at, end_told_at FROM agent_handoffs`);
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, started_at,
        requester_kind, requester_id)
      SELECT s, n, 'hi', 'completed', ${went}::timestamptz,
        'agent', ${agentId}
      FROM unnest(${sql.param(others)}::uuid[]) s, generate_series(1, 20) n`);
    await client.exec("SET session_replication_role = origin");
  }, 60_000);

  const reads = () => [
    () =>
      memorySince(db, world.sessionId, LONG, slackSessionPlaceParticipation),
    () => memoryOfNext(db, world.sessionId, slackSessionPlaceParticipation),
  ];

  for (const analyzed of [false, true]) {
    test(`it is read to the end, each statement under that cost, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
      if (analyzed) await client.exec("ANALYZE");
      else {
        await client.exec(`DELETE FROM pg_statistic;
          UPDATE pg_class SET reltuples = -1, relpages = 0 WHERE relkind = 'r'`);
      }
      for (const read of reads()) {
        const { cost, query } = await costliest(read);
        if (cost >= JIT_ABOVE_COST) console.error(query);
        expect(cost).toBeLessThan(JIT_ABOVE_COST);
      }
    }, 60_000);
  }

  test("a call on the last of them, by one with no linked account, counts", async () => {
    const { workspaceId, sessionId } = world;
    const writes = async () =>
      (await memorySince(db, sessionId, LONG, slackSessionPlaceParticipation))
        .write !== null;
    await createPostgresMentionStore(db).take(
      {
        workspaceId,
        repositoryId: "acme/api",
        githubRepositoryId: 77,
        number: 7,
        source: "comment",
        commentId: 1,
      },
      { id: 31, login: "mina", isBot: false },
      { at: new Date(), headSha: null, base: null },
    );
    const [call] = await db.select().from(schema.githubMentions);
    expect(await writes()).toBe(true);
    if (call === undefined) throw new Error("no call");
    const calledAt = (at: string) =>
      db.execute(sql`
        UPDATE turns SET started_at = ${at}::timestamptz,
          requester_auth = jsonb_build_object('method', 'github_mention',
            'mention_id', ${call.id}::text,
            'root', jsonb_build_object('mention_id', ${call.id}::text))
        WHERE session_id = ${deepest}::uuid AND sequence = 20`);
    await calledAt(went.replace("456Z", "457Z"));
    expect(await writes()).toBe(true);
    await calledAt(went);
    expect(await writes()).toBe(false);
  }, 60_000);
});
