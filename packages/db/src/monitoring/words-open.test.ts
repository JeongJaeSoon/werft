import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_READ_TOOL_VALUES,
  conversationRuntimeIdSchema,
  conversationRuntimeTurnSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  SCHEDULED_WORK_TOOL,
  type SessionId,
} from "@werft-ai/contracts";
import {
  type ContextFragment,
  FIND_WORK_TOOL,
  WERFT_STATUS_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { deleteRuntimeTurns } from "../conversations/conversation-turns.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import {
  besideAgent,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { WORDS_FROM_AT_MOST, wordsOpenIn } from "./words-open.ts";

// Which sessions are open is in access-control's session-door.test.ts.

let client: PGlite;
let db: Database;
let world: HidingWorld;
let tick = 0;

const thread = () => {
  tick += 1;
  return `17300000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await hidingWorld(db);
});

/** Whether the words of each turn may leave Werft. */
async function open(...turnIds: string[]) {
  const ids = await wordsOpenIn(
    db,
    turnIds.map((id) => ({ kind: "turn", id })),
  );
  return turnIds.map((id) => ids.has(id));
}

const hide = (id: string) => hiddenBy(db, world, world.primaryOwner, id);

describe("[보안] the words of a conversation's turn may leave Werft", () => {
  test("in a public channel, and not in a DM, a private channel or one not known", async () => {
    const { turnId } = await hidingThread(db, world, thread());
    const dm = await hidingDm(db, world);
    const closed = await hidingWorld(db, "private_channel");
    const inPrivate = await hidingThread(db, closed, thread());
    expect(
      await open(turnId, dm.turnId, inPrivate.turnId, randomUUID(), "t1"),
    ).toEqual([true, false, false, false, false]);
    for (const change of [
      sql`UPDATE surface_bindings SET surface_kind = 'private_channel'
        WHERE id = ${world.bindingId}::uuid`,
      sql`DELETE FROM surface_bindings WHERE id = ${world.bindingId}::uuid`,
    ]) {
      await db.execute(change);
      expect(await open(turnId)).toEqual([false]);
    }
  });

  test("and of its session, while no bot is recorded to be out of its channel, nor the channel disconnected", async () => {
    const { turnId, sessionId } = await hidingThread(db, world, thread());
    const now = async () => [
      ...(await open(turnId)),
      (await wordsOpenIn(db, [{ kind: "session", id: sessionId }])).size === 1,
    ];
    const membership = (state: string | null, of = world) =>
      db.execute(sql`UPDATE surface_bindings SET membership = ${state}
        WHERE id = ${of.bindingId}::uuid`);
    // Not recorded.
    expect(await now()).toEqual([true, true]);
    await membership("joined");
    expect(await now()).toEqual([true, true]);
    for (const out of ["awaiting_invite", "join_failed", "config_error"]) {
      await membership(out);
      expect(await now()).toEqual([false, false]);
    }
    const beside = await besideAgent(db, world);
    expect(await now()).toEqual([false, false]);
    // Another agent's bot is in it.
    await membership("joined", beside);
    expect(await now()).toEqual([true, true]);
    await db.execute(sql`UPDATE surface_bindings
      SET status = 'revoked', revoked_at = now()
      WHERE id IN (${world.bindingId}::uuid, ${beside.bindingId}::uuid)`);
    expect(await now()).toEqual([false, false]);
  });

  test("not once its thread is hidden, by whichever agent it was, to the end of its deletion", async () => {
    const ts = thread();
    const mine = await hidingThread(db, world, ts);
    const theirs = await hidingThread(db, await besideAgent(db, world), ts);
    const another = await hidingThread(db, world, thread());
    const now = () => open(mine.turnId, theirs.turnId, another.turnId);
    expect(await now()).toEqual([true, true, true]);
    const hiddenId = await hide(mine.sessionId);
    expect(await now()).toEqual([false, false, true]);
    const states: SQL[] = [
      sql`state = 'delete_scheduled', delete_reason = 'personal_data',
        delete_after = now() + interval '7 days'`,
      sql`state = 'deleting'`,
      sql`state = 'deleted', deleted_at = now()`,
    ];
    for (const state of states) {
      await db.execute(sql`UPDATE hidden_conversations SET ${state}
        WHERE id = ${hiddenId}::uuid`);
      expect(await now()).toEqual([false, false, true]);
    }
  });

  test("not in a code channel the hidden work was moved to", async () => {
    await allowCodeChannels(db, world);
    const work = await begunWork(db, world, thread());
    await moveWork(db, world, work, "C0CODE1");
    const inCode = await hidingThread(
      db,
      await besideAgent(db, world),
      thread(),
      world.member,
      "C0CODE1",
    );
    await db.execute(sql`
      UPDATE surface_bindings SET surface_kind = 'public_channel'
      WHERE external_surface_id = 'C0CODE1'
        AND workspace_id = ${world.workspaceId}::uuid`);
    const another = await hidingThread(db, world, thread());
    const now = () => open(work.turnId, inCode.turnId, another.turnId);
    expect(await now()).toEqual([true, true, true]);
    await hide(work.sessionId);
    expect(await now()).toEqual([false, false, true]);
  });
});

describe("[보안] the words of what read only what every owner may open leave Werft", () => {
  const PRIVATE_CHANNEL = "C0CLOSED";
  const PUBLIC_CHANNEL = "C0OPEN";
  const ALSO_PUBLIC_CHANNEL = "C0OPEN2";
  const UNBOUND_CHANNEL = "C0ELSE";
  // Public when a bot was last in it, or it was last bound.
  const LEFT_CHANNEL = "C0LEFT";
  const REVOKED_CHANNEL = "C0GONE";
  const UNRECORDED_CHANNEL = "C0UNSAID";

  const bound = (
    channelId: string,
    kind: string | null,
    membership: string | null,
    status = "ready",
    by = world,
  ) =>
    db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, membership, status, revoked_at)
      VALUES (gen_random_uuid(), ${by.workspaceId}::uuid,
        ${by.agentId}::uuid, 'slack', ${by.installationId}::uuid,
        ${channelId}, ${kind}, 'on', 'mention', '{}', 'full', ${membership},
        ${status}, ${status === "revoked" ? sql`now()` : null})`);

  beforeEach(async () => {
    for (const [channelId, kind, membership, status] of [
      [PRIVATE_CHANNEL, "private_channel", "joined", "ready"],
      [PUBLIC_CHANNEL, "public_channel", "joined", "ready"],
      [ALSO_PUBLIC_CHANNEL, "public_channel", "joined", "ready"],
      [LEFT_CHANNEL, "public_channel", "awaiting_invite", "ready"],
      [REVOKED_CHANNEL, "public_channel", "joined", "revoked"],
      [UNRECORDED_CHANNEL, "public_channel", null, "ready"],
    ] as const) {
      await bound(channelId, kind, membership, status);
    }
  });

  /** A turn of the topic that called these read tools; null: not known. */
  async function turnOf(
    topic: HidingTopic,
    tools: string[] | null = [],
    startedAt: SQL = sql`now()`,
  ) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        created_at, ended_at, decision, answer_text)
      VALUES (${id}::uuid, ${world.workspaceId}::uuid, ${world.agentId}::uuid,
        ${topic.conversationId}::uuid, ${topic.topicId}::uuid, 'm2', 'decided',
        'user', ${idOf(world.member)}, ${startedAt}, ${startedAt}, 'reply',
        'an answer')`);
    await db.execute(sql`
      INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
        connection_id, path, model, max_tokens, max_request_bytes, call_key,
        expires_at, read_tools)
      VALUES (${id}::uuid, ${Buffer.from(randomUUID())}, 'none', 'conn',
        '/v1/messages', 'model', 256, 4096, ${`${id}:m2`}, now(),
        ${tools === null ? null : `{${tools.join(",")}}`}::text[])`);
    return id;
  }

  const session = async (id: string) =>
    (await wordsOpenIn(db, [{ kind: "session", id }])).has(id);

  const share = (sessionId: string, scope: string, at: SQL = sql`now()`) =>
    db.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope,
        updated_at)
      SELECT id, owner_id, workspace_id, ${scope}, ${at} FROM sessions
      WHERE id = ${sessionId}::uuid`);

  /** A task of the topic's channel, in no thread, begun by a turn there. */
  async function taskBeside(topic: HidingTopic, by = topic.turnId) {
    const id = await openedSession(
      db,
      world,
      world.member,
      topic.conversationId,
    );
    await db.execute(sql`
      INSERT INTO conversation_turn_sessions (turn_id, session_id)
      VALUES (${by}::uuid, ${id}::uuid)`);
    return id;
  }

  /** Work the giver handed to another agent's session, which is done. */
  async function handedFrom(
    giver: { sessionId: string } | { topic: HidingTopic; turnId: string },
    receiverSessionId: string,
  ) {
    const { agentId } = await besideAgent(db, world);
    const from =
      "sessionId" in giver
        ? {
            columns: sql`giver_session_id, giver_turn_sequence`,
            values: sql`${giver.sessionId}::uuid, 1`,
          }
        : {
            columns: sql`giver_topic_id, giver_turn_id, giver_source_ts,
              conversation_id`,
            values: sql`${giver.topic.topicId}::uuid, ${giver.turnId}::uuid,
              '1.1', ${giver.topic.conversationId}::uuid`,
          };
    await db.execute(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, send_key, title, asked_by_user_id, person_wrote_at,
        state, opened_at, receiver_session_id, ${from.columns})
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${agentId}::uuid, ${randomUUID()}, 'work',
        ${idOf(world.member)}::uuid, now(), 'working', now(),
        ${receiverSessionId}::uuid, ${from.values})`);
  }

  /** The session's first turn began with these folders of memory. */
  const remembered = (sessionId: string, folders: string[] | null) =>
    db.execute(sql`
      UPDATE turns SET started_at = now(), memory_access = 'read_only',
        memory_folder_ids = ${folders && `{${folders.join(",")}}`}::uuid[]
      WHERE session_id = ${sessionId}::uuid`);

  async function folder(kind: string, channelId = HIDING_CHANNEL) {
    const id = randomUUID();
    const member = idOf(world.member);
    const key = {
      everyone: "everyone",
      person: `person:${member}`,
      channel: `channel:${HIDING_TEAM}:${channelId}`,
      shared_channel: `shared_channel:${HIDING_TEAM}:${channelId}`,
    }[kind];
    const inChannel = kind.endsWith("channel");
    await db.execute(sql`
      INSERT INTO memory_folders (id, workspace_id, agent_id, kind, key,
        user_id, slack_team_id, channel_id, created_at)
      VALUES (${id}::uuid, ${world.workspaceId}::uuid, ${world.agentId}::uuid,
        ${kind}, ${key}, ${kind === "person" ? member : null}::uuid,
        ${inChannel ? HIDING_TEAM : null}, ${inChannel ? channelId : null},
        now() - interval '1 day')`);
    return id;
  }

  /** A turn's end after calls that `admit` let through, in their order. */
  async function called(topic: HidingTopic, tools: string[], decided = true) {
    const id = await turnOf(topic);
    const lease = {
      turnId: conversationTurnIdSchema.parse(id),
      leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
    };
    await db.execute(sql`UPDATE conversation_turns SET state = 'running',
      ended_at = NULL, decision = NULL, answer_text = NULL
      WHERE id = ${id}::uuid`);
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
      VALUES (${id}::uuid, gen_random_uuid(), 1, ${topic.topicId}::uuid,
        'leased', now(), 0, ${lease.leaseId}::uuid, ${lease.runtimeId}::uuid,
        now() + interval '1 hour')`);
    const store = createPostgresConversationReadToolStore(db);
    for (const tool of [...tools, ...(decided ? ["reply"] : [])]) {
      const { outcome } = await store.admit({
        ...lease,
        tool: tool as Parameters<typeof store.admit>[0]["tool"],
        now: new Date(),
      });
      expect(outcome).toBe("admitted");
    }
    await db.execute(
      decided
        ? sql`UPDATE conversation_turns SET state = 'decided',
            ended_at = now(), decision = 'reply', answer_text = 'an answer'
            WHERE id = ${id}::uuid`
        : sql`UPDATE conversation_turns SET state = 'no_decision',
            ended_at = now() WHERE id = ${id}::uuid`,
    );
    return id;
  }

  test("of a turn that called no tool, and of the session it opened", async () => {
    const topic = await hidingThread(db, world, thread());
    const plain = await called(topic, []);
    const task = await taskBeside(topic, plain);
    expect(await open(plain)).toEqual([true]);
    expect(await session(task)).toBe(true);
  });

  test("of a turn that read its thread and its channel's summary", async () => {
    const topic = () => hidingThread(db, world, thread());
    expect(
      await open(
        await called(await topic(), ["read_thread", "read_channel_summary"]),
        await called(await topic(), ["read_thread"], false),
      ),
    ).toEqual([true, true]);
  });

  test.each([
    ...CONVERSATION_READ_TOOL_VALUES.filter(
      (tool) => !["read_thread", "read_channel_summary"].includes(tool),
    ),
    SCHEDULED_WORK_TOOL,
    FIND_WORK_TOOL,
    WERFT_STATUS_TOOL,
    "read_handoffs",
    "a_tool_of_a_later_release",
  ])(
    "not of a turn that called %s, nor of what goes on from it",
    async (tool) => {
      const topic = await hidingThread(db, world, thread());
      const beside = await hidingThread(db, world, thread());
      const reading = await called(topic, [tool]);
      const undecided = await called(beside, [tool], false);
      const after = await turnOf(topic, [], sql`now() + interval '1 minute'`);
      const task = await taskBeside(topic, reading);
      expect(await open(reading, undecided, after, topic.turnId)).toEqual([
        false,
        false,
        false,
        true,
      ]);
      expect(await session(task)).toBe(false);
      expect(await session(topic.sessionId)).toBe(true);
    },
  );

  test("not of a turn whose permit names a tool not known here", async () => {
    const reading = async (tools: string[]) =>
      turnOf(await hidingThread(db, world, thread()), tools);
    expect(
      await open(
        await reading(["read_thread"]),
        await reading(["read_thread", "a_tool_of_a_later_release"]),
        await reading([SCHEDULED_WORK_TOOL]),
      ),
    ).toEqual([true, false, false]);
  });

  test("not of a turn that was told a task's name alone", async () => {
    const topic = await hidingThread(db, world, thread());
    const narrow = await turnOf(topic, null);
    const named = await taskBeside(topic, narrow);
    await db.execute(sql`UPDATE sessions SET title = 'a name'
      WHERE id = ${named}::uuid`);
    const reading = await called(await hidingThread(db, world, thread()), [
      FIND_WORK_TOOL,
    ]);
    expect(await session(named)).toBe(false);
    expect(await open(reading)).toEqual([false]);
  });

  test("not of a turn whose reads are not known", async () => {
    const topic = await hidingThread(db, world, thread());
    expect(await open(await turnOf(topic, null))).toEqual([false]);
  });

  test("of a turn that read other channels, while they are known to be public now", async () => {
    const topic = await hidingThread(db, world, thread());
    const read = async (
      channelId: string | null,
      method: string,
      refused: string | null = null,
    ) => {
      const id = await called(await hidingThread(db, world, thread()), [
        method === "search" ? "search_channels" : "read_channel",
      ]);
      await db.execute(sql`
        INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
          channel_id, method, posts, refused)
        VALUES (${id}::uuid, ${channelId && HIDING_TEAM}, ${channelId},
          ${method}, 1, ${refused})`);
      return id;
    };
    expect(
      await open(
        await read(PUBLIC_CHANNEL, "history"),
        await read(PRIVATE_CHANNEL, "history"),
        await read(PRIVATE_CHANNEL, "history", "withheld"),
        await read(PRIVATE_CHANNEL, "history", "channel_off"),
        await read(null, "history", "private_elsewhere"),
        topic.turnId,
      ),
    ).toEqual([true, false, false, true, true, true]);
    expect(await open(await read(PUBLIC_CHANNEL, "search"))).toEqual([true]);
    for (const channelId of [
      PRIVATE_CHANNEL,
      UNBOUND_CHANNEL,
      LEFT_CHANNEL,
      REVOKED_CHANNEL,
      UNRECORDED_CHANNEL,
    ]) {
      expect(
        await open(
          await read(channelId, "history"),
          await read(channelId, "search"),
        ),
      ).toEqual([false, false]);
    }
  });

  test("not of a turn that read a channel one bot knows to be private, or none knows the kind of now", async () => {
    const beside = await besideAgent(db, world);
    const read = async () => {
      const id = await called(await hidingThread(db, world, thread()), [
        "read_channel",
      ]);
      await db.execute(sql`
        INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
          channel_id, method, posts)
        VALUES (${id}::uuid, ${HIDING_TEAM}, ${PUBLIC_CHANNEL}, 'history', 1)`);
      return open(id);
    };
    expect(await read()).toEqual([true]);
    await bound(PUBLIC_CHANNEL, "private_channel", "joined", "ready", beside);
    expect(await read()).toEqual([false]);
    await db.execute(sql`DELETE FROM surface_bindings
      WHERE external_surface_id = ${PUBLIC_CHANNEL}`);
    await bound(PUBLIC_CHANNEL, "public_channel", "joined", "revoked");
    await bound(PUBLIC_CHANNEL, null, "joined", "failed");
    expect(await read()).toEqual([false]);
  });

  test("of a turn woken by what a search found, while those channels are known to be public now", async () => {
    const topic = await hidingThread(db, world, thread());
    const woken = async (channelId: string) => {
      const id = await turnOf(await hidingThread(db, world, thread()));
      await db.execute(sql`UPDATE conversation_turns
        SET found_by_search = ${JSON.stringify({
          history: [],
          search: [{ id: channelId, name: null }],
        })}::jsonb WHERE id = ${id}::uuid`);
      return id;
    };
    expect(
      await open(
        await woken(PUBLIC_CHANNEL),
        await woken(PRIVATE_CHANNEL),
        await woken(UNBOUND_CHANNEL),
        await woken(LEFT_CHANNEL),
        topic.turnId,
      ),
    ).toEqual([true, false, false, false, true]);
  });

  /** So many turns of the topic, a minute apart, the last one long over. */
  async function manyTurns(topic: HidingTopic, count: number) {
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        created_at, ended_at, decision, answer_text)
      SELECT gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, 'm2', 'decided', 'user', ${idOf(world.member)},
        at, at, 'reply', 'an answer'
      FROM (SELECT now() - interval '1 day' - n * interval '1 minute' AS at
        FROM generate_series(1, ${count}) n) times`);
  }

  test("not of a turn that goes on from more than is gone through", async () => {
    const topic = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    // With the one its thread began with, as many as are.
    await manyTurns(topic, WORDS_FROM_AT_MOST - 1);
    expect(await open(topic.turnId, beside.turnId)).toEqual([true, true]);
    await manyTurns(topic, 1);
    expect(await open(topic.turnId, beside.turnId)).toEqual([false, true]);
  });

  /**
   * So many turns that waited in the thread's line together, each begun before
   * any of them ended: the id of the last.
   */
  async function waitedTogether(topic: HidingTopic, count: number) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        created_at, ended_at, decision, answer_text)
      SELECT CASE n WHEN ${count} THEN ${id}::uuid ELSE gen_random_uuid() END,
        ${world.workspaceId}::uuid, ${world.agentId}::uuid,
        ${topic.conversationId}::uuid, ${topic.topicId}::uuid, 'm2', 'decided',
        'user', ${idOf(world.member)},
        now() + interval '1 minute' + n * interval '1 millisecond',
        now() + interval '2 minutes' + n * interval '1 second', 'reply',
        'an answer'
      FROM generate_series(1, ${count}) n`);
    return id;
  }

  // The most is as many as are gone through, with the two turns before them and
  // the session the last began.
  test.each([2, 50, 51, 52, WORDS_FROM_AT_MOST - 3])(
    "of the last of %d turns that waited together, while all before them are open",
    async (count) => {
      const after = async (tools: string[]) => {
        const topic = await hidingThread(db, world, thread());
        await turnOf(topic, tools);
        const last = await waitedTogether(topic, count);
        const task = await taskBeside(topic, last);
        return [...(await open(last)), await session(task)];
      };
      expect(await after([])).toEqual([true, true]);
      expect(await after(["read_turns"])).toEqual([false, false]);
    },
    60_000,
  );

  test("of a turn, while all that began in its thread before its end are open", async () => {
    const during = async (tools: string[]) => {
      const topic = await hidingThread(db, world, thread());
      const id = await turnOf(topic);
      await turnOf(topic, tools, sql`now() + interval '30 seconds'`);
      await waitedTogether(topic, 60);
      await db.execute(sql`UPDATE conversation_turns
        SET ended_at = now() + interval '1 hour' WHERE id = ${id}::uuid`);
      return open(id);
    };
    expect(await during([])).toEqual([true]);
    expect(await during(["read_turns"])).toEqual([false]);
  });

  test("not of a turn with a call no name accounts for, however many channels its one search found", async () => {
    const searched = async (calls: number) => {
      const id = await turnOf(await hidingThread(db, world, thread()));
      await db.execute(sql`UPDATE conversation_turn_permits
        SET tool_calls = ${calls} WHERE turn_id = ${id}::uuid`);
      for (const channelId of [PUBLIC_CHANNEL, ALSO_PUBLIC_CHANNEL]) {
        await db.execute(sql`
          INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
            channel_id, method, posts)
          VALUES (${id}::uuid, ${HIDING_TEAM}, ${channelId}, 'search', 1)`);
      }
      return id;
    };
    // The search and the decision, then one more.
    expect(await open(await searched(2), await searched(3))).toEqual([
      true,
      false,
    ]);
  });

  test.each(["channel", "shared_channel"])(
    "not of a turn in a channel with a %s folder of memory",
    async (kind) => {
      const { turnId } = await hidingThread(db, world, thread());
      await folder("everyone");
      expect(await open(turnId)).toEqual([true]);
      await folder(kind);
      expect(await open(turnId)).toEqual([false]);
    },
  );

  test("of a session handed memory, while its folders are everyone's", async () => {
    const { sessionId } = await hidingThread(db, world, thread());
    const everyone = await folder("everyone");
    await remembered(sessionId, [everyone]);
    expect(await session(sessionId)).toBe(true);
    for (const folders of [
      [everyone, await folder("person")],
      [await folder("channel", PRIVATE_CHANNEL)],
      [randomUUID()],
      null,
    ]) {
      await remembered(sessionId, folders);
      expect(await session(sessionId)).toBe(false);
    }
    await db.execute(sql`UPDATE turns SET memory_access = 'off'
      WHERE session_id = ${sessionId}::uuid`);
    expect(await session(sessionId)).toBe(true);
    await db.execute(sql`UPDATE turns SET memory_access = NULL
      WHERE session_id = ${sessionId}::uuid`);
    expect(await session(sessionId)).toBe(false);
  });

  test("not of a session that found other work of its agent", async () => {
    const { sessionId } = await hidingThread(db, world, thread());
    const found = await hidingThread(db, world, thread());
    expect(await session(sessionId)).toBe(true);
    await db.insert(schema.agentWorkReads).values({
      sessionId,
      workId: found.sessionId,
      channelIds: [],
    });
    expect(await session(sessionId)).toBe(false);
    expect(await session(found.sessionId)).toBe(true);
  });

  test("of a session told of other channels, while they are known and public", async () => {
    const { sessionId } = await hidingThread(db, world, thread());
    const told = async (channels: string[] | null, search: string[] = []) => {
      await db.execute(sql`UPDATE sessions SET closed_to_guests = true,
        told_channel_ids = ${channels && `{${channels.join(",")}}`}::text[],
        found_by_search = ${JSON.stringify({
          history: [],
          search: search.map((id) => ({ id, name: null })),
        })}::jsonb WHERE id = ${sessionId}::uuid`);
      return session(sessionId);
    };
    expect(await told([])).toBe(true);
    expect(await told([PUBLIC_CHANNEL])).toBe(true);
    expect(await told([PUBLIC_CHANNEL, PRIVATE_CHANNEL])).toBe(false);
    expect(await told([UNBOUND_CHANNEL])).toBe(false);
    expect(await told([PUBLIC_CHANNEL], [PUBLIC_CHANNEL])).toBe(true);
    expect(await told([UNBOUND_CHANNEL], [UNBOUND_CHANNEL])).toBe(false);
    expect(await told([], [UNBOUND_CHANNEL])).toBe(false);
    expect(await told([], [PRIVATE_CHANNEL])).toBe(false);
    expect(await told([LEFT_CHANNEL])).toBe(false);
    expect(await told(null)).toBe(false);
  });

  test("of a session that goes on from another, while that one is open", async () => {
    const source = await hidingThread(db, world, thread());
    const copy = await copyOf(
      db,
      world,
      source.sessionId,
      world.member,
      source.conversationId,
    );
    expect(await session(copy)).toBe(true);
    const carried = await openedSession(db, world, world.member, null);
    await db.execute(sql`
      INSERT INTO session_carried_turns (session_id, position, from_session_id,
        asked, answered, said_at)
      VALUES (${carried}::uuid, 0, ${source.sessionId}::uuid, 'a', 'b', now())`);
    expect(await session(carried)).toBe(true);
    await share(source.sessionId, "private");
    expect(await session(copy)).toBe(false);
    expect(await session(carried)).toBe(false);
  });

  test.each(["result", "file"])(
    "of a session given the %s of an earlier thread, while that one is open",
    async (given) => {
      const earlier = await openedSession(db, world, world.member, null);
      const later = await openedSession(db, world, world.member, null);
      await db.execute(
        given === "result"
          ? sql`UPDATE turns SET talk_before = jsonb_build_object('text', '',
                'direct', '[]'::jsonb, 'earlier', jsonb_build_array(
                  jsonb_build_object('session_id', ${earlier}::text, 'text', 'a')))
              WHERE session_id = ${later}::uuid AND sequence = 1`
          : sql`INSERT INTO message_files (id, workspace_id, user_id, name,
                bytes, sha256, session_id, turn_sequence, position,
                from_session_ids)
              VALUES (${randomUUID().replaceAll("-", "")},
                ${world.workspaceId}::uuid, ${idOf(world.member)}::uuid, 'a.md',
                1, repeat('a', 64), ${later}::uuid, 1, 1,
                ARRAY[${earlier}::uuid])`,
      );
      expect(await session(later)).toBe(true);
      await share(earlier, "private");
      expect(await session(later)).toBe(false);
    },
  );

  test("of a session in no conversation, and not once it is a thread of a team's talk", async () => {
    const id = await openedSession(db, world, world.member, null);
    expect(await session(id)).toBe(true);
    const talk = randomUUID();
    await db.execute(sql`
      INSERT INTO conversations (id, workspace_id, agent_id, kind,
        managing_team_id)
      SELECT ${talk}::uuid, workspace_id, id, 'team', managing_team_id
      FROM agents WHERE id = ${world.agentId}::uuid`);
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, session_id)
      VALUES (${randomUUID()}::uuid, ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${talk}::uuid, 'team', ${id}::uuid)`);
    expect(await session(id)).toBe(false);
  });

  test("of a session that handed work on, while the work is open", async () => {
    const { sessionId, conversationId } = await hidingThread(
      db,
      world,
      thread(),
    );
    const work = await openedSession(db, world, world.member, conversationId);
    await handedFrom({ sessionId }, work);
    expect(await session(sessionId)).toBe(true);
    await share(work, "private");
    expect(await session(sessionId)).toBe(false);
  });

  test("of a session asked in another, and of that one once it was posted to, while the other is open", async () => {
    const [asked, own, beside] = [
      await openedSession(db, world, world.member, null),
      await openedSession(db, world, world.member, null),
      await openedSession(db, world, world.member, null),
    ];
    const requesterUserId = idOf(world.member);
    const { workspaceId, agentId } = world;
    await db.insert(schema.sessionOwnWork).values({
      sessionId: own as SessionId,
      ofSessionId: asked as SessionId,
      workspaceId,
      agentId,
      requesterUserId,
    });
    expect(await session(own)).toBe(true);
    await share(asked, "private");
    expect(await session(own)).toBe(false);
    await share(beside, "private");
    await db.insert(schema.sessionPosts).values({
      id: randomUUID(),
      sessionId: own as SessionId,
      askId: randomUUID(),
      turnSequence: 1,
      fromSessionId: beside,
      requesterUserId,
      text: "412",
      textHash: "h",
      servers: [],
    });
    await db.delete(schema.sessionOwnWork);
    expect(await session(own)).toBe(false);
    await db.delete(schema.sessionPosts);
    expect(await session(own)).toBe(true);
  });

  /** Of a session begun from a proposal, a routine's run or its routine. */
  async function routine(sessionId: string | null) {
    const [routineId, runId] = [randomUUID(), randomUUID()];
    await db.execute(sql`
      INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
        schedule, time_zone, installation_id, channel_id, state, next_run_at)
      VALUES (${routineId}::uuid, ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, 'r', 'i', '{"kind":"daily","time":"09:00"}',
        'Asia/Seoul', ${world.installationId}::uuid, ${HIDING_CHANNEL}, 'on',
        now() + interval '1 day')`);
    await db.execute(sql`
      INSERT INTO routine_runs (id, routine_id, scheduled_at, state, session_id)
      VALUES (${runId}::uuid, ${routineId}::uuid, now(), 'open',
        ${sessionId}::uuid)`);
    return { routineId, runId };
  }

  const drafted = (topic: HidingTopic, turnId: string, routineId: string) =>
    db.execute(sql`
      INSERT INTO routine_proposals (id, workspace_id, agent_id,
        conversation_id, topic_id, turn_id, installation_id, channel_id, draft,
        state, expires_at, started_by_user_id, started_at, routine_id)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, ${turnId}::uuid,
        ${world.installationId}::uuid, ${HIDING_CHANNEL}, '{}'::jsonb,
        'started', now() + interval '1 day', ${idOf(world.member)}::uuid,
        now(), ${routineId}::uuid)`);

  /** A session of the topic's conversation that nothing is known to begin. */
  const unknownIn = (topic: HidingTopic) =>
    openedSession(db, world, world.member, topic.conversationId);

  /** When the conversation's records were last deleted. */
  const recordsDeleted = (topic: HidingTopic, at: SQL) =>
    db.execute(sql`UPDATE conversations SET records_deleted_at = ${at}
      WHERE id = ${topic.conversationId}::uuid`);

  test("of a session, while what the turns that gave it work read is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const giving = await turnOf(topic);
    const [routed, proposed] = [
      await taskBeside(topic),
      await unknownIn(topic),
    ];
    await db.execute(sql`UPDATE conversation_turns
      SET decision = 'route_to_task', answer_text = NULL,
        routed_session_id = ${routed}::uuid WHERE id = ${giving}::uuid`);
    await db.execute(sql`
      INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
        topic_id, turn_id, source_ts, draft, state, expires_at,
        started_by_user_id, started_at, started_session_id)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, ${giving}::uuid, '1.1', '{}'::jsonb,
        'started', now() + interval '1 day', ${idOf(world.member)}::uuid,
        now(), ${proposed}::uuid)`);
    // Its thread's turns are the giving one and the one it began with.
    await db.execute(sql`UPDATE conversation_turns
      SET created_at = now() - interval '1 hour',
        ended_at = now() - interval '1 hour'
      WHERE id = ${topic.turnId}::uuid`);
    const opened = await taskBeside(topic, giving);
    const now = async () => [
      await session(topic.sessionId),
      await session(opened),
      await session(routed),
      await session(proposed),
    ];
    expect(await now()).toEqual([true, true, true, true]);
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = NULL
      WHERE turn_id = ${giving}::uuid`);
    expect(await now()).toEqual([true, false, false, false]);
  });

  test("not of a session of a conversation that nothing is known to have begun", async () => {
    const topic = await hidingThread(db, world, thread());
    expect(await session(topic.sessionId)).toBe(true);
    expect(await session(await unknownIn(topic))).toBe(false);
    // One of no conversation is its person's own.
    expect(
      await session(await openedSession(db, world, world.member, null)),
    ).toBe(true);
    await deleteRuntimeTurns(
      db,
      topic.conversationId,
      new Date(Date.now() + 60_000).toISOString(),
    );
    expect(await session(topic.sessionId)).toBe(false);
  });

  test("not of what is as old as a delete of its channel's records", async () => {
    const topic = await hidingThread(db, world, thread());
    const now = async () => [
      ...(await open(topic.turnId)),
      await session(topic.sessionId),
    ];
    await recordsDeleted(topic, sql`now() - interval '1 day'`);
    expect(await now()).toEqual([true, true]);
    await recordsDeleted(topic, sql`now() + interval '1 minute'`);
    expect(await now()).toEqual([false, false]);
  });

  test("not of a session, once a conversation of its channel is deleted", async () => {
    const topic = await hidingThread(db, world, thread());
    const other = await hidingThread(db, world, thread());
    const elsewhere = await hidingThread(
      db,
      world,
      thread(),
      world.member,
      PUBLIC_CHANNEL,
    );
    const hiddenId = await hide(other.sessionId);
    expect(await session(topic.sessionId)).toBe(true);
    const deletion = (state: SQL) =>
      db.execute(sql`UPDATE hidden_conversations SET ${state},
        delete_reason = 'personal_data', delete_after = now()
        WHERE id = ${hiddenId}::uuid`);
    await deletion(sql`state = 'deleting'`);
    expect(await session(topic.sessionId)).toBe(false);
    expect(await session(elsewhere.sessionId)).toBe(true);
    await deletion(
      sql`state = 'deleted', deleted_at = now() + interval '1 minute'`,
    );
    expect(await session(topic.sessionId)).toBe(false);
    await deletion(
      sql`state = 'deleted', deleted_at = now() - interval '1 day'`,
    );
    expect(await session(topic.sessionId)).toBe(true);
  });

  test("not of work a conversation handed on, nor of its thread's turns since", async () => {
    const topic = await hidingThread(db, world, thread());
    const before = await turnOf(topic, [], sql`now() - interval '1 hour'`);
    const work = await openedSession(db, world, world.member, null);
    expect(await session(work)).toBe(true);
    await handedFrom({ topic, turnId: topic.turnId }, work);
    const since = await turnOf(topic, [], sql`now() + interval '1 minute'`);
    expect(await session(work)).toBe(false);
    expect(await open(before, since)).toEqual([true, false]);
  });

  test("of handed work, while what the session that gave it read is open", async () => {
    const giver = await hidingThread(db, world, thread());
    const work = await openedSession(
      db,
      world,
      world.member,
      giver.conversationId,
    );
    await handedFrom({ sessionId: giver.sessionId }, work);
    expect(await session(work)).toBe(true);
    await remembered(giver.sessionId, null);
    expect(await session(work)).toBe(false);
  });

  test("of a session begun from a look-around's proposal, while its run is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const run = await unknownIn(topic);
    const begun = await unknownIn(topic);
    const { runId } = await routine(run);
    await db.execute(sql`
      INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
        routine_run_id, target_key, draft, state, expires_at,
        started_by_user_id, started_at, started_session_id)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, 'look_around', ${runId}::uuid, 'k',
        '{}'::jsonb, 'started', now() + interval '1 day',
        ${idOf(world.member)}::uuid, now(), ${begun}::uuid)`);
    expect(await session(begun)).toBe(true);
    await remembered(run, [await folder("person")]);
    expect(await session(begun)).toBe(false);
    await remembered(run, []);
    expect(await session(begun)).toBe(true);
    await db.execute(sql`UPDATE routine_runs SET session_id = NULL
      WHERE id = ${runId}::uuid`);
    expect(await session(begun)).toBe(false);
  });

  test("of a session no turn began, while no bot is recorded to be out of its channel, nor the channel disconnected", async () => {
    const { conversationId } = await hidingThread(db, world, thread());
    const run = await openedSession(db, world, world.member, conversationId);
    await routine(run);
    expect(await session(run)).toBe(true);
    for (const change of [
      sql`membership = 'awaiting_invite'`,
      sql`membership = NULL, status = 'revoked', revoked_at = now()`,
    ]) {
      await db.execute(sql`UPDATE surface_bindings SET ${change}
        WHERE id = ${world.bindingId}::uuid`);
      expect(await session(run)).toBe(false);
    }
  });

  test("of a routine's run, while what the turn that wrote the routine read is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const drafting = await turnOf(topic);
    const [run, byHand] = [await unknownIn(topic), await unknownIn(topic)];
    await drafted(topic, drafting, (await routine(run)).routineId);
    await routine(byHand);
    const now = async () => [await session(run), await session(byHand)];
    expect(await now()).toEqual([true, true]);
    // Which of its channel's routines a turn wrote is not known since.
    await recordsDeleted(topic, sql`now() - interval '1 day'`);
    expect(await now()).toEqual([true, false]);
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = NULL
      WHERE turn_id = ${drafting}::uuid`);
    expect(await now()).toEqual([false, false]);
  });

  test("of a session told a reminder, while what the turn that set it read is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const [told, beside] = [await taskBeside(topic), await taskBeside(topic)];
    // Set once the task was begun: no turn that gave it work leads there.
    const setting = await turnOf(topic, null, sql`now() + interval '1 minute'`);
    const now = async () => [await session(told), await session(beside)];
    expect(await now()).toEqual([true, true]);
    await db.execute(sql`
      INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
        conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
        source_ts, due_at, state, ended_at, told_turn_id)
      SELECT gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, ${setting}::uuid, 'user',
        ${idOf(world.member)}, '1.1', now() + interval '1 hour', 'woken',
        now(), t.id
      FROM turns t WHERE t.session_id = ${told}::uuid`);
    expect(await now()).toEqual([false, true]);
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = '{}'
      WHERE turn_id = ${setting}::uuid`);
    expect(await now()).toEqual([true, true]);
  });
});

// What is not in these lists is not judged: `words-open.ts` is to tell who may
// open it, or to close what reads it, before it is added here.
describe("[보안] all that puts words before a turn or a session is judged", () => {
  test("a conversation's turn is handed only these", () => {
    expect(Object.keys(conversationRuntimeTurnSchema.shape).sort()).toEqual(
      [
        // Its place, its model and how it runs.
        ..."turn_id lease_id lease_expires_at scope model provider call".split(
          " ",
        ),
        ..."topic_session telemetry engine_telemetry".split(" "),
        // Its message, its agent's instructions, and the pieces below.
        ..."input fresh_input instructions_notice instructions_bytes".split(
          " ",
        ),
        // Its channel's folders of memory: the channel's having one closes it.
        ..."memory memory_folders".split(" "),
        // The tools it is given: each call is counted on its permit.
        ..."decision_tools repository_read_tools follow_up_tools".split(" "),
        ..."wait_tools scheduled_work_tools handoff_tools".split(" "),
        ..."channel_read_tools reads_first".split(" "),
        ..."tasks_read_files draft_unclear_tasks reply_calls_asker".split(" "),
        ..."tasks_keep_times answer_expected".split(" "),
      ].sort(),
    );
  });

  test("a new session of its topic begins with only these pieces", () => {
    const from: Record<ContextFragment["kind"], string> = {
      channel_summary_line: "posts of its public channel",
      buffered_message: "posts of its public channel",
      engagement: "ids and times",
      conversation_turn: "an earlier turn of its topic, gone on from",
      open_proposal: "an earlier turn of its topic, gone on from",
      talk_summary: "a DM's talk: none of a DM is open",
      talk_message: "a DM's talk: none of a DM is open",
      talk_thread: "a DM's talk: none of a DM is open",
    };
    expect(Object.keys(from)).toHaveLength(8);
  });

  test("a row ties a session or a turn to another by only these columns", async () => {
    const { rows } = (await db.execute(sql`
      SELECT table_name || '.' || column_name AS name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name ~ '_(session|turn)_ids?$' ORDER BY 1`)) as unknown as {
      rows: { name: string }[];
    };
    expect(rows.map(({ name }) => name)).toEqual(
      [
        // Followed, or closed.
        "agent_handoffs.giver_session_id",
        "agent_handoffs.giver_turn_id",
        "agent_handoffs.receiver_session_id",
        "conversation_follow_ups.told_turn_id",
        "conversation_turns.routed_session_id",
        "message_files.from_session_ids",
        "session_carried_turns.from_session_id",
        "session_own_work.of_session_id",
        "session_posts.from_session_id",
        "sessions.forked_from_session_id",
        "sessions.handed_from_session_id",
        "task_proposals.started_session_id",
        // Of one topic or one session, whose turns before are gone on from.
        "agent_waits.armed_turn_id",
        "conversation_follow_ups.armed_turn_id",
        "conversation_follow_ups.woken_turn_id",
        "conversation_inputs.conversation_turn_id",
        "handoff_messages.asker_awaited_turn_id",
        "turn_continuations.parked_turn_id",
        // Memory, judged by the folder it is in.
        "memory_revisions.author_session_id",
        "memory_revisions.author_turn_id",
        // Handed to no turn: what a place did, cost, posted or was stopped by.
        "attempts.stop_asked_turn_id",
        "control_intents.target_turn_id",
        "conversation_calls.conversation_turn_id",
        "conversation_engagements.conversation_turn_id",
        // Which task a person was asked about, compared and told to nobody.
        "conversation_turns.stop_asked_session_ids",
        // The session a row puts out of sight.
        "hidden_conversations.only_session_id",
        // No words of either: what tells a text from another, and who read it.
        "assistant_drafts.from_session_id",
        "assistant_drafts.to_session_id",
        // A sign-in, no work session.
        "conversation_inputs.web_session_id",
        "conversation_judgments.work_session_id",
        "handoff_lines.giver_session_id",
        "handoff_lines.giver_turn_id",
        "inbound_events.conversation_turn_id",
        "inbound_events.turn_session_id",
        // Its words come by session_carried_turns.
        "session_continuations.from_session_id",
        "session_forks.source_session_id",
        "session_stops.running_turn_id",
        "sessions.claude_session_id",
        "slack_outbox.conversation_turn_id",
        "web_addresses.conversation_turn_id",
      ].sort(),
    );
  });
});
