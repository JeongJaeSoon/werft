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
import type { ConversationToolTurn } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import {
  actIn,
  besideAgent,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  viewerIn,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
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

async function hide(id: string) {
  const done = await createPostgresConversationHiding(db, "disabled").hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  return done.hiddenId;
}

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

describe("[보안] the words of what read only what every admin may open leave Werft", () => {
  const PRIVATE_CHANNEL = "C0CLOSED";
  const PUBLIC_CHANNEL = "C0OPEN";
  const UNBOUND_CHANNEL = "C0ELSE";

  beforeEach(async () => {
    for (const [channelId, kind] of [
      [PRIVATE_CHANNEL, "private_channel"],
      [PUBLIC_CHANNEL, "public_channel"],
    ]) {
      await db.execute(sql`
        INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
        VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, 'slack', ${world.installationId}::uuid,
          ${channelId}, ${kind}, 'on', 'mention', '{}', 'full', 'ready')`);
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

  /** A task of the topic's channel, in no thread. */
  const taskBeside = (topic: HidingTopic) =>
    openedSession(db, world, world.member, topic.conversationId);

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

  /** The topic without the turn it began with. */
  async function emptied(topic: HidingTopic) {
    await db.execute(sql`DELETE FROM conversation_turns
      WHERE id = ${topic.turnId}::uuid`);
    return topic;
  }

  test.each(["list_open_tasks", "read_task_progress"])(
    "of a turn that called %s, while every task there is open to them",
    async (tool) => {
      const topic = await hidingThread(db, world, thread());
      const task = await taskBeside(topic);
      const reading = await turnOf(topic, [tool]);
      const other = await turnOf(
        topic,
        ["read_thread"],
        sql`now() - interval '1 day'`,
      );
      expect(await open(reading, other)).toEqual([true, true]);
      await share(task, "private_channel");
      expect(await open(reading, other)).toEqual([false, true]);
      // One begun after it was over was not in what it read.
      await db.execute(sql`UPDATE sessions SET created_at = now()
        WHERE id = ${task}::uuid`);
      expect(await open(reading, other)).toEqual([true, true]);
    },
  );

  test("not of a turn after it in its thread, and still of another thread's", async () => {
    const topic = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    await share(await taskBeside(topic), "private_channel");
    const before = await turnOf(topic, [], sql`now() - interval '1 hour'`);
    const reading = await turnOf(topic, ["list_open_tasks"]);
    const after = await turnOf(topic, [], sql`now() + interval '1 minute'`);
    expect(await open(before, reading, after, beside.turnId)).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  test("of a turn whose list never held the task: it had left its channel by then", async () => {
    const topic = await hidingThread(db, world, thread());
    const task = await taskBeside(topic);
    const reading = await turnOf(topic, ["list_open_tasks"]);
    await share(task, "private", sql`now() - interval '1 hour'`);
    expect(await open(reading)).toEqual([true]);
    await db.execute(sql`UPDATE session_shares SET updated_at = now()
      WHERE session_id = ${task}::uuid`);
    expect(await open(reading)).toEqual([false]);
  });

  test("of a turn whose list never held the task: it was hidden, or deleted, by then", async () => {
    const topic = await hidingThread(db, world, thread());
    const hidden = await begunWork(db, world, thread());
    const tidied = await taskBeside(topic);
    const at = (minutes: number) =>
      sql`now() + ${minutes} * interval '1 minute'`;
    const before = await turnOf(topic, ["list_open_tasks"]);
    const later = await turnOf(
      await hidingThread(db, world, thread()),
      ["list_open_tasks"],
      at(5),
    );
    expect(await open(before, later)).toEqual([true, true]);
    await hide(hidden.sessionId);
    expect(await open(before, later)).toEqual([false, true]);
    await db.execute(sql`DELETE FROM hidden_sessions
      WHERE session_id = ${hidden.sessionId}::uuid`);
    expect(await open(before, later)).toEqual([true, true]);
    const cleanup = (state: "deleted" | "restored") =>
      seedSessionCleanup(db, {
        sessionId: tidied,
        workspaceId: world.workspaceId,
        state,
      });
    await cleanup("deleted");
    expect(await open(before, later)).toEqual([true, true]);
    await db.execute(sql`UPDATE session_cleanups SET deleted_at = now()
      WHERE session_id = ${tidied}::uuid`);
    expect(await open(before, later)).toEqual([false, true]);
    // Shown again, it is one of the list whatever its share says now.
    await cleanup("restored");
    await share(tidied, "private_channel");
    expect(await open(before, later)).toEqual([false, false]);
  });

  test("not of a turn that read the work of its own thread, once that is closed", async () => {
    const work = await begunWork(db, world, thread());
    const elsewhere = await hidingThread(db, world, thread());
    await db.execute(sql`UPDATE sessions SET parent_conversation_id = NULL
      WHERE id = ${work.sessionId}::uuid`);
    const reading = await turnOf(work, ["read_task_progress"]);
    const other = await turnOf(elsewhere, ["read_task_progress"]);
    expect(await open(reading, other)).toEqual([true, true]);
    await share(work.sessionId, "private");
    expect(await open(reading, other)).toEqual([false, true]);
  });

  test("not of a turn whose reads are not known", async () => {
    const topic = await hidingThread(db, world, thread());
    expect(await open(await turnOf(topic, null))).toEqual([false]);
  });

  test("of a turn that read other channels, while they are public", async () => {
    const topic = await hidingThread(db, world, thread());
    const read = async (
      channelId: string | null,
      method: string,
      refused: string | null = null,
    ) => {
      const id = await turnOf(await hidingThread(db, world, thread()), [
        "read_channel",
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
        await read(UNBOUND_CHANNEL, "history"),
        // A search finds posts of public channels alone.
        await read(UNBOUND_CHANNEL, "search"),
        await read(PRIVATE_CHANNEL, "search"),
        topic.turnId,
      ),
    ).toEqual([true, false, false, true, true, false, true, false, true]);
  });

  test("of a turn woken by what a search found, while those channels are not private", async () => {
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
        await woken(UNBOUND_CHANNEL),
        await woken(PRIVATE_CHANNEL),
        topic.turnId,
      ),
    ).toEqual([true, false, true]);
  });

  test("of a turn that handed work on, while the work is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const task = await openedSession(
      db,
      world,
      world.member,
      topic.conversationId,
    );
    await handedFrom({ topic, turnId: topic.turnId }, task);
    const woken = await turnOf(topic);
    expect(await open(topic.turnId, woken)).toEqual([true, true]);
    await remembered(task, [await folder("person")]);
    expect(await open(topic.turnId, woken)).toEqual([true, false]);
  });

  test("of a turn that read its channel's turns, while each before it read only that", async () => {
    const topic = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    const later = sql`now() + interval '1 minute'`;
    const reading = await turnOf(beside, ["read_turns"], later);
    const early = await turnOf(
      await hidingThread(db, world, thread()),
      ["read_turns"],
      sql`now() - interval '1 day'`,
    );
    const task = await taskBeside(topic);
    await turnOf(topic, ["list_open_tasks"]);
    expect(await open(reading, early)).toEqual([true, true]);
    await share(task, "private_channel");
    expect(await open(reading, early)).toEqual([false, true]);
  });

  /** Every turn of the topic was over that long ago. */
  const longOver = (topic: HidingTopic, ago: string) =>
    db.execute(sql`UPDATE conversation_turns SET
      created_at = now() - ${ago}::interval, ended_at = now() - ${ago}::interval
      WHERE topic_id = ${topic.topicId}::uuid`);

  /** So many turns of the topic, a minute apart, the last one long over. */
  async function manyTurns(
    topic: HidingTopic,
    count: number,
    sources: object | null = null,
  ) {
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        created_at, ended_at, decision, answer_text, sources)
      SELECT gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, 'm2', 'decided', 'user', ${idOf(world.member)},
        at, at, 'reply', 'an answer', ${sources && JSON.stringify(sources)}::jsonb
      FROM (SELECT now() - interval '1 day' - n * interval '1 minute' AS at
        FROM generate_series(1, ${count}) n) times`);
  }

  test("of a turn that read its channel's turns, once twenty newer ones are open", async () => {
    const topic = await hidingThread(db, world, thread());
    await longOver(topic, "2 hours");
    await turnOf(topic, null, sql`now() - interval '1 hour'`);
    const beside = await hidingThread(db, world, thread());
    const newer = (n: number) => sql`now() - ${n} * interval '1 minute'`;
    const reading = await turnOf(beside, ["read_turns"], newer(0));
    // With the one its thread began with, nineteen.
    for (let n = 1; n <= 18; n += 1) await turnOf(beside, [], newer(n));
    expect(await open(reading)).toEqual([false]);
    await turnOf(beside, [], newer(19));
    expect(await open(reading)).toEqual([true]);
  });

  test("not of a turn that read its channel's turns before one was hidden", async () => {
    const topic = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    const reading = await turnOf(beside, ["read_turns"]);
    await hide(topic.sessionId);
    const after = await turnOf(
      await hidingThread(db, world, thread()),
      ["read_turns"],
      sql`now() + interval '1 minute'`,
    );
    expect(await open(reading, after)).toEqual([false, false]);
    // Nothing it was shown had read the hidden one.
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = '{}'
      WHERE turn_id = ${reading}::uuid`);
    expect(await open(reading, after)).toEqual([true, true]);
  });

  test.each([2, 3])(
    "of a turn that read its channel's turns, while all that was read %i reads back is open",
    async (steps) => {
      const first = await hidingThread(db, world, thread());
      await longOver(first, "9 days");
      const narrow = await turnOf(first, [], sql`now() - interval '8 days'`);
      let reading = "";
      for (let step = steps; step > 0; step -= 1) {
        const ago = (hours: number) =>
          sql`now() - ${step} * interval '1 day' - ${hours} * interval '1 hour'`;
        const beside = await hidingThread(db, world, thread());
        await longOver(beside, `${step} days 23 hours`);
        // All that the read before it is the only one to have been shown.
        for (let n = 1; n <= 18; n += 1) await turnOf(beside, [], ago(n));
        reading = await turnOf(
          await emptied(await hidingThread(db, world, thread())),
          ["read_turns"],
          ago(0),
        );
      }
      expect(await open(reading)).toEqual([true]);
      await db.execute(sql`UPDATE conversation_turn_permits
        SET read_tools = NULL WHERE turn_id = ${narrow}::uuid`);
      expect(await open(reading)).toEqual([false]);
    },
  );

  test("of a turn that read its channel's turns, while what those go on from is open", async () => {
    const topic = await hidingThread(db, world, thread());
    await longOver(topic, "3 days");
    const narrow = await turnOf(topic, null, sql`now() - interval '2 days'`);
    const beside = await hidingThread(db, world, thread());
    const ago = (n: number) => sql`now() - ${n} * interval '1 minute'`;
    for (let n = 1; n <= 20; n += 1) await turnOf(beside, [], ago(n));
    const goingOn = await turnOf(topic, [], ago(5));
    const reading = await turnOf(beside, ["read_turns"]);
    expect(await open(goingOn, reading)).toEqual([false, false]);
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = '{}'
      WHERE turn_id = ${narrow}::uuid`);
    expect(await open(goingOn, reading)).toEqual([true, true]);
  });

  test("of a turn shown no turn that said nothing in its channel", async () => {
    const quiet = await turnOf(await hidingThread(db, world, thread()), null);
    const reading = await turnOf(await hidingThread(db, world, thread()), [
      "read_turns",
    ]);
    expect(await open(reading)).toEqual([false]);
    await db.execute(sql`UPDATE conversation_turns SET origin = 'routine_run'
      WHERE id = ${quiet}::uuid`);
    expect(await open(reading)).toEqual([true]);
  });

  test("not of a session, asked with an older turn, whose own turn read what is closed", async () => {
    const older = await hidingThread(db, world, thread());
    await longOver(older, "2 days");
    const early = await turnOf(
      older,
      ["read_turns"],
      sql`now() - interval '1 day'`,
    );
    const work = await hidingThread(db, world, thread());
    await turnOf(await hidingThread(db, world, thread()), null);
    const late = await turnOf(work, ["read_turns"]);
    await db.execute(sql`UPDATE conversation_turn_sessions
      SET turn_id = ${late}::uuid WHERE session_id = ${work.sessionId}::uuid`);
    expect([
      ...(await wordsOpenIn(db, [
        { kind: "turn", id: early },
        { kind: "session", id: work.sessionId },
      ])),
    ]).toEqual([early]);
  });

  test("of turns that read each other", async () => {
    const at = sql`${new Date().toISOString()}::timestamptz`;
    const [one, other] = [
      await turnOf(await hidingThread(db, world, thread()), ["read_turns"], at),
      await turnOf(await hidingThread(db, world, thread()), ["read_turns"], at),
    ];
    expect(await open(one, other)).toEqual([true, true]);
    const narrow = await turnOf(
      await hidingThread(db, world, thread()),
      null,
      at,
    );
    expect(await open(one, other, narrow)).toEqual([false, false, false]);
  });

  test("not of a turn that goes on from more than is gone through", async () => {
    const topic = await hidingThread(db, world, thread());
    const beside = await hidingThread(db, world, thread());
    // With the one its thread began with, as many as are.
    await manyTurns(topic, WORDS_FROM_AT_MOST - 1);
    expect(await open(topic.turnId, beside.turnId)).toEqual([true, true]);
    await manyTurns(topic, 1);
    expect(await open(topic.turnId, beside.turnId)).toEqual([false, true]);
  });

  test("not of a turn when the turns it was shown are not known", async () => {
    const topic = await hidingThread(db, world, thread());
    const reading = await turnOf(topic, ["read_turns"]);
    const unlisted = { direct: [], inherited: [], overflow: true };
    await manyTurns(topic, 150, unlisted);
    expect(await open(reading, topic.turnId)).toEqual([true, true]);
    await manyTurns(topic, 100, unlisted);
    expect(await open(reading, topic.turnId)).toEqual([false, true]);
  });

  test("of a turn that read its thread's work, while what that goes on from is open", async () => {
    const work = await begunWork(db, world, thread());
    // Of no channel, so that it is itself no task the turn was shown.
    const source = await openedSession(db, world, world.member, null);
    await db.execute(sql`UPDATE sessions
      SET forked_from_session_id = ${source}::uuid
      WHERE id = ${work.sessionId}::uuid`);
    const reading = await turnOf(work, ["read_task_progress"]);
    const other = await turnOf(work, [], sql`now() - interval '1 day'`);
    expect(await open(reading, other)).toEqual([true, true]);
    await remembered(source, null);
    expect(await open(reading, other)).toEqual([false, true]);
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
    expect(await told([UNBOUND_CHANNEL], [UNBOUND_CHANNEL])).toBe(true);
    expect(await told([], [PRIVATE_CHANNEL])).toBe(false);
    expect(await told(null)).toBe(false);
  });

  test("of a session that goes on from another, while that one is open", async () => {
    const source = await hidingThread(db, world, thread());
    const copy = await copyOf(db, world, source.sessionId, world.member);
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

  test("of handed work, while what its giver read is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const [ofTurn, ofSession] = [
      await taskBeside(topic),
      await taskBeside(topic),
    ];
    const giver = await hidingThread(db, world, thread());
    await handedFrom({ topic, turnId: topic.turnId }, ofTurn);
    await handedFrom({ sessionId: giver.sessionId }, ofSession);
    expect([await session(ofTurn), await session(ofSession)]).toEqual([
      true,
      true,
    ]);
    await remembered(giver.sessionId, null);
    expect([await session(ofTurn), await session(ofSession)]).toEqual([
      true,
      false,
    ]);
    await db.execute(sql`
      INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
        channel_id, method, posts)
      VALUES (${topic.turnId}::uuid, ${HIDING_TEAM}, ${PRIVATE_CHANNEL},
        'history', 1)`);
    expect(await session(ofTurn)).toBe(false);
  });

  test("of a session, while what the turns that gave it work read is open", async () => {
    const topic = await hidingThread(db, world, thread());
    const begun = await openedSession(db, world, world.member, null);
    const [opened, routed, proposed] = [
      topic.sessionId,
      await taskBeside(topic),
      await taskBeside(topic),
    ];
    const task = await taskBeside(topic);
    const now = async () => [
      await session(opened),
      await session(routed),
      await session(proposed),
      await session(begun),
    ];
    const reading = await turnOf(topic, ["list_open_tasks"]);
    await db.execute(sql`UPDATE conversation_turns
      SET decision = 'route_to_task', answer_text = NULL,
        routed_session_id = ${routed}::uuid WHERE id = ${reading}::uuid`);
    await db.execute(sql`
      INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
        topic_id, turn_id, source_ts, draft, state, expires_at,
        started_by_user_id, started_at, started_session_id)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${topic.conversationId}::uuid,
        ${topic.topicId}::uuid, ${reading}::uuid, '1.1', '{}'::jsonb,
        'started', now() + interval '1 day', ${idOf(world.member)}::uuid,
        now(), ${proposed}::uuid)`);
    expect(await now()).toEqual([true, true, true, true]);
    await share(task, "private_channel");
    expect(await now()).toEqual([true, false, false, true]);
    await db.execute(sql`UPDATE conversation_turn_permits SET read_tools = NULL
      WHERE turn_id = ${reading}::uuid`);
    await db.execute(sql`UPDATE conversation_turn_sessions
      SET turn_id = ${reading}::uuid WHERE session_id = ${opened}::uuid`);
    expect(await now()).toEqual([false, false, false, true]);
  });

  test("not of a turn shown a task its person may see and an admin may not", async () => {
    const topic = await hidingThread(db, world, thread());
    const giver = await taskBeside(topic);
    const handed = await taskBeside(topic);
    await db.execute(sql`UPDATE sessions
      SET handed_from_session_id = ${giver}::uuid,
        handed_by_agent_id = ${world.agentId}::uuid,
        handed_share_scope = 'workspace'
      WHERE id = ${handed}::uuid`);
    const reading = await turnOf(topic, ["list_open_tasks"]);
    const listed = async () =>
      (
        await createPostgresConversationReadToolStore(db).openTasks({
          turn: {
            workspaceId: world.workspaceId,
            agentId: world.agentId,
            conversationId: topic.conversationId,
            installationId: world.installationId,
            place: {
              kind: "channel",
              teamId: HIDING_TEAM,
              channelId: HIDING_CHANNEL,
            },
            thread: null,
            requester: { kind: "user", id: idOf(world.member) },
          } as unknown as ConversationToolTurn,
          viewer: viewerIn(world, world.member),
          limit: 20,
        })
      ).map(({ sessionId }) => sessionId);
    expect(await listed()).toContain(handed);
    expect(await open(reading)).toEqual([true]);
    await share(giver, "private", sql`now() - interval '1 day'`);
    expect(await listed()).toContain(handed);
    expect(await listed()).not.toContain(giver);
    expect(await open(reading)).toEqual([false]);
  });
});
