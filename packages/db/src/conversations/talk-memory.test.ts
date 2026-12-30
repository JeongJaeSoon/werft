import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  createTalkRecordTool,
  storedSourceSet,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTalkToldStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import {
  createPostgresTalkRecordStore,
  createPostgresTopicTurnContexts,
} from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import {
  createPostgresTalkFoldStore,
  talkStretches,
} from "./topic-summaries.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let owner: Awaited<ReturnType<typeof person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  owner = await person(db, world.workspaceId, "owner");
  await client.query(
    "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
    [world.workspaceId, idOf(owner)],
  );
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** What Slack holds now, by ts: every message written there and not deleted. */
const inSlack = new Map<string, string>();
/** The threads Slack was asked for. */
const askedOfSlack: string[] = [];
const postTexts: ThreadPostTexts = {
  texts: async ({ posts, thread }) => {
    askedOfSlack.push(thread.ts);
    return new Map(
      posts.map(({ ts }) => {
        const text = inSlack.get(ts);
        return [
          ts,
          text === undefined ? { state: "deleted" } : { state: "read", text },
        ];
      }),
    );
  },
};
const contexts = () =>
  createPostgresTopicTurnContexts(db, async () => "internal", postTexts);
const folds = () => createPostgresTalkFoldStore(db);
const marks = () => createPostgresSlackSourceMarkStore(db);

async function onWeb(dm: Dm, text: string, answer: string | null) {
  const { receipt, turnId } = await dm.writeOnWeb(text);
  await dm.decided(turnId, answer);
  return { id: receipt.inputId, topicId: receipt.topicId, turnId };
}
async function onSlack(
  dm: Dm,
  text: string,
  answer: string | null,
  threadTs?: string,
) {
  const { ts, topicId, turnId, messageId } = await dm.writeInSlack(
    text,
    threadTs,
  );
  inSlack.set(ts, text);
  await dm.decided(turnId, answer);
  return { id: messageId, ts, topicId, turnId };
}

const refOf = (
  dm: Dm,
  topicId: Awaited<ReturnType<typeof onWeb>>["topicId"],
) => ({
  workspaceId: world.workspaceId,
  agentId: world.agentId,
  conversationId: dm.conversationId,
  topicId,
});

/** A post of another channel, for a turn to have read. */
const readElsewhere = () => ({
  inputId: null,
  place: {
    teamId: world.teamId,
    channelId: "C0ELSEWHERE",
    ts: world.nextTs(),
  },
});

/** What a run that starts anew for the turn is told. */
const told = async (...of: Parameters<typeof contextOf>) =>
  (await contextOf(...of)).text;
async function contextOf(
  dm: Dm,
  topicId: Awaited<ReturnType<typeof onWeb>>["topicId"],
  turnId: ConversationTurnId,
) {
  const context = await contexts().assemble(refOf(dm, topicId), {
    instructions: "",
    turnId,
    current: {
      inputId: null,
      body: "the message to answer",
      sources: [],
      receivedAt: new Date(),
    },
  });
  if (context.outcome !== "assembled") throw new Error(context.outcome);
  return context;
}

async function summedUp(
  topicId: Awaited<ReturnType<typeof onWeb>>["topicId"],
  text: string,
  count = 50,
) {
  const read = await folds().read(topicId, count);
  return folds().add(topicId, {
    text,
    messages: read.messages,
    readAt: read.readAt,
  });
}
const notes = async (topicId: string) =>
  (await talkStretches(db, topicId)).map((stretch) => stretch.text);

const deletedInSlack = async (dm: Dm, ts: string) => {
  inSlack.delete(ts);
  await marks().markDeleted({
    workspaceId: world.workspaceId,
    teamId: world.teamId,
    channelId: dm.channelId,
    ts,
    at: new Date(),
  });
};

const act = () => ({
  workspaceId: world.workspaceId,
  userId: idOf(owner),
  viewer: {
    userId: idOf(owner),
    apiKeyId: null,
    keyAgentId: null,
    agentIds: [world.agentId],
    privateChannels: [],
  },
  all: true,
  principal: owner,
  receiptId: randomUUID(),
});
async function hide(topicId: string) {
  const done = await createPostgresConversationHiding(db, "disabled").hide({
    ...act(),
    ref: { by: "id", id: topicId },
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
}

describe("what a run of a DM's talk that starts anew is told", () => {
  test("both sides from the web and from Slack, in order, up to the message it answers", async () => {
    const dm = await world.person();
    await onWeb(dm, "plan B please", "Plan B it is.");
    await onSlack(dm, "and on Friday", "Friday, noted.");
    const now = await dm.writeOnWeb("what did we choose?");
    await onWeb(dm, "written after it", null);

    const text = await told(dm, now.receipt.topicId, now.turnId);
    const at = [
      "plan B please",
      "Plan B it is.",
      "and on Friday",
      "Friday, noted.",
    ].map((said) => text.indexOf(said));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).not.toContain("what did we choose?");
    expect(text).not.toContain("written after it");
  });

  test("nothing of another person's talk with the same agent", async () => {
    const [mine, theirs] = [await world.person(), await world.person()];
    const other = await onWeb(theirs, "their secret plan", "Their answer.");
    await summedUp(other.topicId, "notes on their plan");
    await onWeb(theirs, "their next words", null);
    const now = await mine.writeOnWeb("hello");
    const text = await told(mine, now.receipt.topicId, now.turnId);
    for (const word of [
      "their secret plan",
      "Their answer.",
      "notes on their plan",
      "their next words",
    ]) {
      expect(text).not.toContain(word);
    }
  });

  test("[보안] of the threads, only those of work the person may see now and no owner hid", async () => {
    const [dm, other] = [await world.person(), await world.person()];
    const work = dmWork(db, world);
    const thread = async (of: Dm, title: string) => {
      const asked = await work.askedFor(of, `ask for ${title}`);
      await work.ended(asked.sessionId, 1, `result of ${title}`);
      await client.query("UPDATE sessions SET title = $2 WHERE id = $1", [
        asked.sessionId,
        title,
      ]);
      return asked;
    };
    await thread(dm, "seen work");
    const lost = await thread(dm, "lost work");
    const hidden = await thread(dm, "hidden work");
    await thread(other, "their work");
    await client.query(
      `UPDATE sessions SET created_by_user_id = $2, parent_conversation_id = $3
       WHERE id = $1`,
      [lost.sessionId, other.userId, other.conversationId],
    );
    await hide(hidden.topicId);

    const now = await dm.writeOnWeb("how is it going?");
    const text = await told(dm, now.receipt.topicId, now.turnId);
    expect(text).toContain("result of seen work");
    for (const title of ["lost work", "hidden work", "their work"]) {
      expect(text).not.toContain(`result of ${title}`);
    }
  });

  test("[보안] a thread whose work's memory is not known is named, without its result", async () => {
    const dm = await world.person();
    const work = dmWork(db, world);
    const { sessionId } = await work.askedFor(dm, "look into it");
    await work.ended(sessionId, 1, "what it came to");
    await client.query("UPDATE sessions SET title = $2 WHERE id = $1", [
      sessionId,
      "the look into it",
    ]);
    const now = await dm.writeOnWeb("how is it going?");
    const known = await told(dm, now.receipt.topicId, now.turnId);
    expect(known).toContain("what it came to");
    await client.query(
      "UPDATE turns SET memory_folder_ids = NULL WHERE session_id = $1",
      [sessionId],
    );
    const text = await told(dm, now.receipt.topicId, now.turnId);
    expect(text).toContain("the look into it");
    expect(text).not.toContain("what it came to");
  });

  test("[보안] a routine's work is named only to who is inside its agent", async () => {
    const dm = await world.person();
    const { sessionId } = await dmWork(db, world).askedFor(dm, "look into it");
    await client.query(
      `UPDATE sessions SET title = 'morning check',
         requester_kind = 'routine', requester_id = $2 WHERE id = $1`,
      [sessionId, randomUUID()],
    );
    const now = await dm.writeOnWeb("how is it going?");
    const text = () => told(dm, now.receipt.topicId, now.turnId);
    expect(await text()).toContain("(untitled) | ");
    expect(await text()).not.toContain("morning check");
    await joinFixtureTeam(db, world.workspaceId, dm.userId, "member");
    expect(await text()).toContain("morning check | ");
  });

  test("[보안] an answer goes with the post it was made from, the question stays", async () => {
    const dm = await world.person();
    const { receipt, turnId } = await dm.writeOnWeb("what is new?");
    const post = readElsewhere();
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turnId,
      [post],
      [],
    );
    await dm.decided(turnId, "the merger is signed");
    const now = await dm.writeOnWeb("go on");
    const text = () => told(dm, receipt.topicId, now.turnId);
    expect(await text()).toContain("the merger is signed");
    await marks().markDeleted({
      ...post.place,
      workspaceId: world.workspaceId,
      at: new Date(),
    });
    expect(await text()).toContain("what is new?");
    expect(await text()).not.toContain("the merger is signed");
  });

  test("[보안] a thread's result is told with every post it was made from, and not told where they are more than are kept", async () => {
    const dm = await world.person();
    const { sessionId } = await dmWork(db, world).askedFor(dm, "look into it");
    await dmWork(db, world).ended(sessionId, 1, "what it came to");
    const post = readElsewhere();
    const madeFrom = async (overflow: boolean) => {
      await client.query(
        "UPDATE turns SET sources = $2 WHERE session_id = $1",
        [
          sessionId,
          storedSourceSet({ direct: [post], inherited: [], overflow }),
        ],
      );
      const now = await dm.writeOnWeb("how is it going?");
      const context = await contextOf(dm, now.receipt.topicId, now.turnId);
      return [
        context.text.includes("what it came to"),
        context.sources.keys.some(({ place }) => place?.ts === post.place.ts),
      ];
    };
    expect(await madeFrom(false)).toEqual([true, true]);
    expect(await madeFrom(true)).toEqual([false, false]);
  });

  test("the notes in place of the messages they are of", async () => {
    const dm = await world.person();
    const { topicId } = await onWeb(dm, "the long story", "I see.");
    expect(await summedUp(topicId, "the person told a story")).toBe(true);
    const now = await dm.writeOnWeb("go on");
    const text = await told(dm, topicId, now.turnId);
    expect(text).toContain("the person told a story");
    expect(text).not.toContain("the long story");
  });

  test("not a message Slack deleted, nor notes made of it; what else they were of is back", async () => {
    const dm = await world.person();
    const { topicId, ts } = await onSlack(dm, "a slip", "Heard the slip.");
    // Its words are kept here too, whatever becomes of its post.
    const web = await onWeb(dm, "a slip on the web", null);
    const post = await dm.mirrored(web.id);
    const kept = await onWeb(dm, "keep this", "Kept.");
    await summedUp(topicId, "a slip, and a thing to keep");
    await deletedInSlack(dm, ts);
    await deletedInSlack(dm, post.ts);
    expect(await notes(topicId)).toEqual([]);
    expect(
      (await folds().read(topicId, 50)).messages.map(({ id }) => id),
    ).toEqual([kept.id]);
    const now = await dm.writeOnWeb("go on");
    const text = await told(dm, topicId, now.turnId);
    expect(text).toContain("keep this");
    expect(text).not.toContain("slip");
  });

  test("notes of a message edited since are written anew", async () => {
    const dm = await world.person();
    const { topicId, ts } = await onSlack(dm, "at three", "Three.");
    await summedUp(topicId, "they meet at three");
    await marks().markEdited({
      workspaceId: world.workspaceId,
      teamId: world.teamId,
      channelId: dm.channelId,
      ts,
      at: new Date(),
    });
    expect(await notes(topicId)).toEqual([]);
  });
});

describe("the DM's record, as a turn of it reads it", () => {
  const store = () => createPostgresConversationReadToolStore(db);
  /** What the turn is told, the messages' words alone. */
  async function read(
    turnId: ConversationTurnId,
    args: Record<string, unknown> = {},
  ) {
    const turn = await store().toolTurn(turnId);
    if (turn === null) throw new Error("no turn");
    const answered = await createTalkRecordTool({
      turns: { ...store(), admit: async () => ({ outcome: "admitted", turn }) },
      record: createPostgresTalkRecordStore(db),
      postTexts,
    }).call({
      runtimeId: "runtime" as never,
      turnId,
      leaseId: randomUUID() as never,
      args,
    });
    if (answered.outcome !== "answered") throw new Error(answered.outcome);
    const [data = "", more] = answered.text.split("\n");
    return {
      said: (
        JSON.parse(data) as {
          messages: { person: string | null; you: string | null }[];
        }
      ).messages.map(({ person: said, you }) => [said, you]),
      more: more === undefined ? {} : (JSON.parse(more) as object),
    };
  }

  test("holds what is summed up and what was said in threads, the newest first, and no other person's", async () => {
    const [dm, other] = [await world.person(), await world.person()];
    await onWeb(other, "their secret plan", "Their answer.");
    const root = world.nextTs();
    const old = await onSlack(dm, "the old plan", "Old, noted.", root);
    askedOfSlack.length = 0;
    const { topicId } = await onWeb(dm, "the new plan", "New, noted.");
    await summedUp(topicId, "they made plans");
    await onWeb(dm, "lunch", "Noodles.");
    const now = await dm.writeOnWeb("which plan did we have?");

    expect((await read(now.turnId)).said).toEqual([
      ["lunch", "Noodles."],
      ["the new plan", "New, noted."],
      ["the old plan", "Old, noted."],
    ]);
    // A thread's post is not among the DM's own.
    expect(askedOfSlack).toEqual([root]);
    expect((await read(now.turnId, { words: "PLAN" })).said).toEqual([
      ["the new plan", "New, noted."],
      ["the old plan", "Old, noted."],
    ]);
    // What it was told is the turn's own to answer for.
    const { rows } = await client.query<{ sources: string }>(
      "SELECT sources::text AS sources FROM conversation_turns WHERE id = $1",
      [now.turnId],
    );
    expect(rows[0]?.sources).toContain(old.ts);
  });

  test("[보안] a turn that reads back an answer made with the notes is taken to know them", async () => {
    const dm = await world.person();
    const { topicId } = await onWeb(dm, "the long story", "I see.");
    const plain = await dm.writeOnWeb("read back");
    const held = async (turnId: ConversationTurnId) =>
      (await createPostgresTalkToldStore(db).told(turnId))?.notes;
    const keep = (turnId: ConversationTurnId) =>
      createPostgresTalkToldStore(db).keepTold(turnId, {
        sources: { direct: [], inherited: [], overflow: false },
        notes: false,
        work: [],
      });
    await keep(plain.turnId);
    await read(plain.turnId);
    expect(await held(plain.turnId)).toBe(false);

    await summedUp(topicId, "the person told a story");
    await onWeb(dm, "what was it?", "A long story.");
    const now = await dm.writeOnWeb("read back again");
    await keep(now.turnId);
    await read(now.turnId);
    expect(await held(now.turnId)).toBe(true);
    // Handed out once more, it still knows them.
    await keep(now.turnId);
    expect(await held(now.turnId)).toBe(true);
  });

  test("goes on from where the last read ended", async () => {
    const dm = await world.person();
    for (let n = 0; n < 23; n += 1) await onWeb(dm, `message ${n}`, null);
    const now = await dm.writeOnWeb("read back");
    const first = await read(now.turnId);
    expect(first.said[0]).toEqual(["message 22", null]);
    expect(first.said).toHaveLength(20);
    const rest = await read(now.turnId, first.more as never);
    expect(rest).toEqual({
      said: [
        ["message 2", null],
        ["message 1", null],
        ["message 0", null],
      ],
      more: {},
    });
  });

  test("[보안] holds nothing of a hidden thread, nor a message Slack deleted", async () => {
    const dm = await world.person();
    const hidden = await onSlack(dm, "the leak", "Seen.", world.nextTs());
    const gone = await onSlack(dm, "a slip", "Heard the slip.");
    await onWeb(dm, "keep this", "Kept.");
    await hide(hidden.topicId);
    await deletedInSlack(dm, gone.ts);
    const now = await dm.writeOnWeb("read back");
    expect((await read(now.turnId)).said).toEqual([["keep this", "Kept."]]);
  });
});

describe("a thread an owner hid", () => {
  test("takes with it what of the talk went there, notes and all", async () => {
    const dm = await world.person();
    const said = await onSlack(dm, "look into the leak", null);
    const thread = await onSlack(dm, "here", "Looking.", said.ts);
    await client.query(
      `INSERT INTO conversation_message_threads
         (message_id, topic_id, floor_topic_id, placed_by)
       VALUES ($1, $2, $3, 'agent')`,
      [said.id, thread.topicId, said.topicId],
    );
    await summedUp(said.topicId, "asked to look into the leak");
    const before = await contexts().recordsDeletedAt(refOf(dm, said.topicId));
    await hide(thread.topicId);

    expect(await notes(said.topicId)).toEqual([]);
    // Nor are they written of it again.
    expect((await folds().read(said.topicId, 50)).messages).toEqual([]);
    const now = await dm.writeOnWeb("go on");
    expect(await told(dm, said.topicId, now.turnId)).not.toContain("leak");
    // A run that knew of it does not go on.
    expect(
      await contexts().recordsDeletedAt(refOf(dm, said.topicId)),
    ).not.toEqual(before);
  });
});

describe("writing a talk's notes", () => {
  test("of a message deleted since it was read is refused", async () => {
    const dm = await world.person();
    const { topicId, ts } = await onSlack(dm, "gone soon", null);
    const read = await folds().read(topicId, 50);
    await deletedInSlack(dm, ts);
    expect(await folds().add(topicId, { text: "x", ...read })).toBe(false);
    expect(await notes(topicId)).toEqual([]);
  });

  test("[보안] of a message edited, or gone to a thread an owner hid, since it was read is refused", async () => {
    const dm = await world.person();
    const edited = await onSlack(dm, "at three", "Three.");
    const read = await folds().read(edited.topicId, 50);
    await marks().markEdited({
      workspaceId: world.workspaceId,
      teamId: world.teamId,
      channelId: dm.channelId,
      ts: edited.ts,
      at: new Date(),
    });
    expect(await folds().add(edited.topicId, { text: "x", ...read })).toBe(
      false,
    );

    const other = await world.person({ linked: false });
    const asked = await dmWork(db, world).askedFor(other, "look into the leak");
    const { topicId } = await onWeb(other, "thanks", null);
    const before = await folds().read(topicId, 1);
    expect(before.messages.map(({ id }) => id)).toEqual([asked.messageId]);
    await hide(asked.topicId);
    expect(await folds().add(topicId, { text: "x", ...before })).toBe(false);
  });

  test.each([
    [
      "the agent is stopped",
      "UPDATE agents SET status = 'paused' WHERE id = $1",
      "UPDATE agents SET status = 'active' WHERE id = $1",
    ],
    [
      "its one-to-one conversations are off",
      "UPDATE agents SET dm_enabled = false WHERE id = $1",
      "UPDATE agents SET dm_enabled = true WHERE id = $1",
    ],
    [
      "the workspace is stopped",
      `UPDATE workspaces SET settings = jsonb_set(settings, '{kill_switch}', 'true')
       WHERE id = (SELECT workspace_id FROM agents WHERE id = $1)`,
      `UPDATE workspaces SET settings = settings - 'kill_switch'
       WHERE id = (SELECT workspace_id FROM agents WHERE id = $1)`,
    ],
  ])(
    "[보안] is for no talk to be read for while %s",
    async (_name, stop, on) => {
      const dm = await world.person();
      const { topicId } = await onWeb(dm, "hello", null);
      const seen = [await folds().mayRead(topicId)];
      await client.query(stop, [world.agentId]);
      seen.push(await folds().mayRead(topicId));
      await client.query(on, [world.agentId]);
      seen.push(await folds().mayRead(topicId));
      expect(seen).toEqual([true, false, true]);
    },
  );

  test("[보안] is for no hidden talk to be read for", async () => {
    const dm = await world.person();
    const { topicId } = await onWeb(dm, "hello", null);
    await hide(topicId);
    expect(await folds().mayRead(topicId)).toBe(false);
  });

  test("of an answer whose own post was deleted leaves the answer out", async () => {
    const dm = await world.person();
    const { topicId, turnId } = await onSlack(dm, "ask", "a wrong answer");
    await world.replies.post(turnId);
    const ts = world.nextTs();
    await client.query(
      `UPDATE slack_outbox SET status = 'sent', slack_ts = $2
       WHERE conversation_turn_id = $1`,
      [turnId, ts],
    );
    const [message] = (await folds().read(topicId, 50)).messages;
    expect(message?.answer).toMatchObject({
      text: "a wrong answer",
      posts: [{ channelId: dm.channelId, ts }],
    });
    await deletedInSlack(dm, ts);
    const [left] = (await folds().read(topicId, 50)).messages;
    expect(left?.answer).toBeNull();
  });

  test("twice of one message is refused, and one stretch is left", async () => {
    const dm = await world.person();
    const { topicId } = await onWeb(dm, "once", null);
    const read = await folds().read(topicId, 50);
    expect(await folds().add(topicId, { text: "first", ...read })).toBe(true);
    expect(await folds().add(topicId, { text: "second", ...read })).toBe(false);
    expect(await notes(topicId)).toEqual(["first"]);
  });

  test("two made one still go with a message either was of", async () => {
    const dm = await world.person();
    const { topicId, ts } = await onSlack(dm, "first", null);
    await summedUp(topicId, "one");
    await onWeb(dm, "second", null);
    await summedUp(topicId, "two");
    const of = (await talkStretches(db, topicId)).map(({ id }) => id);
    expect(await folds().merge(topicId, { text: "both", of })).toBe(true);
    expect(await notes(topicId)).toEqual(["both"]);
    // One of them is gone: nothing is written.
    expect(await folds().merge(topicId, { text: "again", of })).toBe(false);
    await deletedInSlack(dm, ts);
    expect(await notes(topicId)).toEqual([]);
  });

  test("is one folding's at a time, and no thread's", async () => {
    const dm = await world.person();
    const { topicId } = await onWeb(dm, "hello", null);
    expect(await folds().claim(topicId, 60_000)).toMatchObject({
      agentId: world.agentId,
    });
    expect(await folds().claim(topicId, 60_000)).toBeNull();
    await folds().release(topicId);
    expect(await folds().claim(topicId, 60_000)).not.toBeNull();
    const thread = await onSlack(dm, "in a thread", null, world.nextTs());
    expect(await folds().claim(thread.topicId, 60_000)).toBeNull();
  });
});
