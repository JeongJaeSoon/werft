import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import {
  hashConversationCallToken,
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  directSourceDeletedAt,
  lockedDeletedSource,
  lockedReadChanges,
} from "../conversations/deleted-sources.ts";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import { conversationSessionSourceParticipation } from "../conversations/session-source-participation.ts";
import { forgetHandoffsOfTurns } from "../handoffs/index.ts";
import {
  createPostgresTopicHandoffWakes,
  createWithheldFilesReader,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { talkToldFirst } from "../sessions/talk-told.ts";
import { rowsOf } from "../statement-rows.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { hiddenBy } from "../testing/hiding.ts";
import { talkDeletion } from "../testing/talk-deletion.ts";
import { finishEarlierRecordDeletes } from "./conversation-records.ts";
import { createPostgresRoutineCardStore } from "./routine-cards.ts";
import { lookBackStoppedKey } from "./scheduled-work.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

// What the deletion of a DM's talk, or of a thread of it, does to what Slack
// holds of the DM and to the work that stays.

let client: PGlite;
let db: Database;
let { hidden, booked, deleted, remove } = {} as ReturnType<typeof talkDeletion>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ hidden, booked, deleted, remove } = talkDeletion(db));
  await markDeletionsReplayed(db, await servedBy(db));
}, 60_000);

afterAll(() => client.close());

/** A person's talk in Slack, which Slack has shown already. */
async function scene() {
  const world = await dmTalkWorld(db);
  const dm = await world.person();
  const first = await dm.writeInSlack("so the DM is known");
  const work = dmWork(db, world);
  /** A thread whose work `text` asked for, its first turn over. */
  const thread = async (text: string) => {
    const asked = await work.askedFor(dm, text);
    await work.ended(asked.sessionId, 1, "Done.");
    return {
      ...asked,
      workspaceId: world.workspaceId,
      sessionIds: [asked.sessionId],
    };
  };
  const talk = {
    workspaceId: world.workspaceId,
    topicId: first.topicId,
    sessionIds: [],
  };
  return { ...world, dm, work, thread, talk };
}
type Scene = Awaited<ReturnType<typeof scene>>;

/** The thread under the post at `ts`, where a reply in Slack made it. */
const threadUnder = async (s: Scene, ts: string) => ({
  workspaceId: s.workspaceId,
  topicId: (await s.dm.writeInSlack("go on", ts)).topicId,
  sessionIds: [],
});

/** The card of a routine, with `word` in it, that the turn of `said` offered. */
function routineCard(
  s: Scene,
  said: { topicId: string; turnId: string },
  word: string,
) {
  return createPostgresRoutineCardStore(db).put({
    act: "make",
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    place: { topicId: said.topicId, turnId: said.turnId },
    words: {
      name: "morning",
      instructions: `do ${word}`,
      schedule: { kind: "daily", at: "09:00" },
      timeZone: "Asia/Tokyo",
    },
    target: {
      installationId: s.installationId,
      channelId: "C1",
      threadTs: null,
    },
  } as never);
}

/** `rowsHolding`, but for the fixture's key of a start, which has its words. */
async function wordsLeft(word: string) {
  const { "idempotency_keys.payload_hash": _, ...left } = await rowsHolding(
    db,
    word,
  );
  return left;
}

describe("a message Slack deleted", () => {
  const markDeleted = (s: Scene, ts: string) =>
    createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: s.workspaceId,
      ...s.dm.place,
      ts,
      at: new Date(),
    });
  const withheld = async (sessionId: string) =>
    (
      await createWithheldFilesReader(db).withheldFiles(sessionId as never)
    ).output("out/a.md") !== null;
  /** The session's first turn made a file, which its checkpoint has. */
  async function wroteFile(sessionId: string) {
    const made: SQL = sql`
      INSERT INTO checkpoints (session_id, revision, manifest_ref,
        manifest_sha256, turn_id, changed_outputs)
      SELECT ${sessionId}::uuid, 1, 'm', ${"a".repeat(64)}, t.id,
        '[{"path": "out/a.md", "sha256": "x"}]'::jsonb
      FROM turns t WHERE t.session_id = ${sessionId}::uuid AND t.sequence = 1`;
    await client.exec("SET session_replication_role = replica");
    try {
      await db.execute(made);
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
  }

  const cases = (["the thread", "the talk"] as const).flatMap((what) =>
    (["before", "after"] as const).map((when) => [when, what] as const),
  );
  test.each(cases)(
    "%s the deletion of %s keeps the files of the work it was told to withheld",
    async (when, what) => {
      const s = await scene();
      const asked = await s.thread("look into this");
      const beside = await s.thread("and this");
      const { ts } = await s.dm.mirrored(asked.messageId);
      await wroteFile(beside.sessionId);
      expect(await withheld(beside.sessionId)).toBe(false);
      if (when === "before") {
        await markDeleted(s, ts);
        expect(await withheld(beside.sessionId)).toBe(true);
      }
      await remove(what === "the thread" ? asked : s.talk);
      if (when === "after") {
        expect(await withheld(beside.sessionId)).toBe(false);
        await markDeleted(s, ts);
      }
      expect(await withheld(beside.sessionId)).toBe(true);
    },
  );

  test("that was moved to a thread since deleted keeps the files of the work it began withheld", async () => {
    const s = await scene();
    const first = await s.thread("look into this");
    const second = await s.thread("and this");
    const { ts } = await s.dm.mirrored(first.messageId);
    await wroteFile(first.sessionId);
    await db.execute(sql`
      INSERT INTO conversation_message_threads (message_id, topic_id,
        floor_topic_id, placed_by)
      SELECT message_id, ${second.topicId}::uuid, floor_topic_id, 'person'
      FROM conversation_message_threads
      WHERE message_id = ${first.messageId}::uuid`);
    await db.execute(sql`
      UPDATE conversation_message_threads SET moved_at = now()
      WHERE topic_id = ${first.topicId}::uuid`);
    await remove(second);
    const { items } = await createPostgresDmTalkReadStore(db).threads({
      workspaceId: s.workspaceId,
      conversationId: s.dm.conversationId,
      cursor: undefined,
      limit: 20,
    });
    // Slack has the message yet; what the console is told has no words.
    expect(items).toMatchObject([
      {
        id: first.topicId,
        first_message: { source: "slack", body_state: "not_loaded" },
      },
    ]);
    await markDeleted(s, ts);
    expect(await withheld(first.sessionId)).toBe(true);
  });

  test.each(["the thread", "the talk"] as const)(
    "is found by the id of a web message after the deletion of %s",
    async (what) => {
      const s = await scene();
      const asked = await s.thread("look into this");
      const { ts } = await s.dm.mirrored(asked.messageId);
      await remove(what === "the thread" ? asked : s.talk);
      const sources = {
        direct: [{ input_id: asked.messageId }],
        inherited: [],
      };
      const found = () =>
        db.transaction(async (drizzled) => {
          const tx = drizzled as unknown as Database;
          const [read] = rowsOf<{ at: unknown }>(
            await tx.execute(
              sql`SELECT ${directSourceDeletedAt(
                sql`${JSON.stringify(sources)}::jsonb`,
                sql`${s.workspaceId}::uuid`,
              )} AS at`,
            ),
          );
          const { contextDeleted } = await lockedReadChanges(tx, {
            workspaceId: s.workspaceId,
            teamId: s.teamId,
            channelId: s.dm.channelId,
            messages: [],
            context: [{ inputId: asked.messageId, place: null }],
            readAt: sql`now()`,
          });
          return {
            locked: await lockedDeletedSource(tx, {
              workspaceId: s.workspaceId,
              sessionId: null,
              sources,
              throughTurn: null,
            }),
            contextDeleted,
            known: read?.at !== null,
          };
        });
      expect(await found()).toEqual({
        locked: null,
        contextDeleted: false,
        known: false,
      });
      await markDeleted(s, ts);
      expect(await found()).toEqual({
        locked: { ...s.dm.place, ts },
        contextDeleted: true,
        known: true,
      });
    },
  );

  test.each(["the thread", "the talk"] as const)(
    "leaves of a web message its place alone after the deletion of %s",
    async (what) => {
      const s = await scene();
      const word = randomUUID();
      const asked = await s.thread(word);
      const { ts } = await s.dm.mirrored(asked.messageId);
      const unposted = await s.thread("and this");
      await db.execute(sql`
      UPDATE conversation_inputs SET time_zone = 'Asia/Seoul',
        web_session_id = ${asked.sessionId}
      WHERE id = ${asked.messageId}::uuid`);
      expect(await rowsHolding(db, word)).toMatchObject({
        "slack_outbox.body": 1,
      });
      await remove(what === "the thread" ? asked : s.talk);
      // Its thread's work, where that stays, keeps what it was asked.
      expect(Object.keys(await wordsLeft(word)).sort()).toEqual(
        what === "the thread"
          ? []
          : [
              "queue_messages.payload",
              "sessions.task_request",
              "turns.message",
            ],
      );
      expect(
        rowsOf(
          await db.execute(sql`
          SELECT id, slack_ts, body, conversation_turn_id, body_sha256,
            time_zone, web_session_id, not_started_reason
          FROM conversation_inputs
          WHERE id = ${asked.messageId}::uuid
            OR id = ${unposted.messageId}::uuid AND ${what === "the talk"}`),
        ),
      ).toEqual([
        {
          id: asked.messageId,
          slack_ts: ts,
          body: "",
          conversation_turn_id: null,
          body_sha256: null,
          time_zone: null,
          web_session_id: null,
          not_started_reason: null,
        },
      ]);
    },
  );
});

describe("what Werft put up in the DM itself", () => {
  const OF_A_TURN: readonly SurfaceOutboxKind[] = [
    "conversation_reply",
    "task_proposal",
    "routine_proposal",
    "channel_introduction",
  ];
  const UPDATED: readonly SurfaceOutboxKind[] = ["progress", "handoff_line"];
  /** A post of `kind` with `word` in it, in no thread unless told. */
  async function post(
    s: Omit<Scene, "work" | "thread" | "talk">,
    kind: SurfaceOutboxKind,
    word: string,
    {
      turnId = randomUUID() as string,
      key = `${kind}:${randomUUID()}`,
      dm = s.dm,
      threadTs = "",
    } = {},
  ) {
    const mirrored =
      kind === "input_mirror" && (await dm.writeOnWeb("on the web"));
    // PGlite's clock counts milliseconds: no two times here may be one.
    await Bun.sleep(2);
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, body, dedupe_key, status,
        slack_ts, slack_user_id, progress_key, input_id,
        conversation_turn_id)
      VALUES (${randomUUID()}::uuid, ${s.workspaceId}::uuid,
        ${s.agentId}::uuid, ${s.slackAppId}::uuid, ${s.installationId}::uuid,
        ${kind}, ${dm.channelId}, ${threadTs},
        ${JSON.stringify({ text: word, in_talk: true })}::jsonb, ${key},
        'sent', ${s.nextTs()}, ${kind === "notice" ? "U1" : null},
        ${UPDATED.includes(kind) ? randomUUID() : null},
        ${mirrored ? mirrored.receipt.inputId : null}::uuid,
        ${OF_A_TURN.includes(kind) ? turnId : null}::uuid)`);
    await Bun.sleep(2);
  }
  const postsWith = async (word: string) =>
    (await rowsHolding(db, word))["slack_outbox.body"] ?? 0;
  const ALL = SURFACE_OUTBOX_KIND_VALUES.length;

  test("goes with its talk, of every kind, once its person hid it; another talk's and a thread's stay", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    const other = await s.person();
    await other.writeInSlack("another DM");
    for (const kind of SURFACE_OUTBOX_KIND_VALUES) await post(s, kind, word);
    await post(s, "routine_notice", kept, { dm: other });
    await post(s, "routine_notice", kept, { threadTs: "1700000000.999999" });
    expect(await postsWith(word)).toBe(ALL);

    const id = await hiddenBy(db, s, s.dm.caller, s.talk.topicId);
    const next = await s.dm.writeInSlack("a new talk");
    expect(next.topicId).not.toBe(s.talk.topicId);
    await post(s, "routine_notice", kept);
    expect(await postsWith(word)).toBe(ALL);
    await deleted(id);
    expect(await postsWith(word)).toBe(0);
    expect(await postsWith(kept)).toBe(3);

    await remove({ ...s.talk, topicId: next.topicId });
    expect(await postsWith(kept)).toBe(2);
  });

  test("stays as a thread of the talk that is in no thread of Slack goes", async () => {
    const s = await scene();
    const kept = randomUUID();
    const asked = await s.thread("look into this");
    await post(s, "routine_notice", kept);
    await deleted(await hiddenBy(db, s, s.dm.caller, asked.topicId));
    expect(await postsWith(kept)).toBe(1);
  });

  test("goes with its talk though it was written after a thread of the talk began", async () => {
    const s = await scene();
    const word = randomUUID();
    const asked = await s.thread("look into this");
    await s.dm.mirrored(asked.messageId);
    await post(s, "routine_notice", word);
    await deleted(await hiddenBy(db, s, s.dm.caller, s.talk.topicId));
    expect(await postsWith(word)).toBe(0);
  });

  test.each(["is in Slack", "is not, and Slack has the next talk"] as const)(
    "goes with a talk written on the web alone that %s",
    async (where) => {
      const world = await dmTalkWorld(db);
      const s = { ...world, dm: await world.person() };
      const word = randomUUID();
      const { receipt } = await s.dm.writeOnWeb("hello");
      if (where === "is in Slack") await s.dm.mirrored(receipt.inputId);
      await post(s, "routine_notice", word);
      const id = await hiddenBy(db, s, s.dm.caller, receipt.topicId);
      if (where !== "is in Slack") await s.dm.writeInSlack("a new talk");
      await deleted(id);
      expect(await postsWith(word)).toBe(0);
    },
  );

  test("of an earlier talk stays as a later one goes", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    await post(s, "routine_notice", kept);
    await hiddenBy(db, s, s.dm.caller, s.talk.topicId);
    const next = await s.dm.writeInSlack("a new talk");
    await post(s, "routine_notice", word);
    await remove({ ...s.talk, topicId: next.topicId });
    expect(await postsWith(word)).toBe(0);
    expect(await postsWith(kept)).toBe(1);
  });

  test("once its talk was hidden is of the next one", async () => {
    const s = await scene();
    const word = randomUUID();
    await s.thread("look into this");
    const id = await hiddenBy(db, s, s.dm.caller, s.talk.topicId);
    await post(s, "routine_notice", word);
    await deleted(id);
    expect(await postsWith(word)).toBe(1);
    const next = await s.dm.writeInSlack("a new talk");
    await remove({ ...s.talk, topicId: next.topicId });
    expect(await postsWith(word)).toBe(0);
  });

  test("of a later talk stays as an earlier one goes that was shown again between", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    await post(s, "routine_notice", word);
    const first = await hidden(s.talk);
    await s.dm.writeInSlack("a new talk");
    await post(s, "routine_notice", kept);
    await db.execute(
      sql`DELETE FROM hidden_conversations WHERE id = ${first}::uuid`,
    );
    await remove(s.talk);
    expect(await postsWith(word)).toBe(0);
    expect(await postsWith(kept)).toBe(1);
  });

  test("for a message goes with its thread, of every kind; what is for another message stays", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    const said = await s.dm.writeInSlack("look");
    const beside = await s.dm.writeInSlack("and this");
    for (const kind of SURFACE_OUTBOX_KIND_VALUES) {
      for (const [{ turnId }, text] of [
        [said, word],
        [beside, kept],
      ] as const) {
        await post(s, kind, text, { turnId, key: `${kind}:${turnId}:1` });
      }
    }
    await remove(await threadUnder(s, said.ts));
    expect(await postsWith(word)).toBe(0);
    expect(await postsWith(kept)).toBe(ALL);
  });

  test("of a routine's card, a time to look again or work handed on goes with the message that asked", async () => {
    const s = await scene();
    const word = randomUUID();
    const said = await s.dm.writeInSlack("every morning");
    await routineCard(s, said, word);
    const lookBack = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
        conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
        source_ts, due_at, note, state)
      VALUES (${lookBack}::uuid, ${s.workspaceId}::uuid, ${s.agentId}::uuid,
        ${s.dm.conversationId}::uuid, ${said.topicId}::uuid,
        ${said.turnId}::uuid, 'user', ${s.dm.userId}, ${said.ts},
        now() + interval '1 hour', ${word}, 'pending')`);
    await post(s, "routine_notice", word, {
      key: lookBackStoppedKey(lookBack),
    });
    const line = randomUUID();
    await db.execute(sql`
      INSERT INTO handoff_lines (id, workspace_id, giver_turn_id)
      VALUES (${line}::uuid, ${s.workspaceId}::uuid, ${said.turnId}::uuid)`);
    await post(s, "handoff_line", word, { key: `handoff_line:${line}:1` });
    expect(await postsWith(word)).toBe(3);
    await remove(await threadUnder(s, said.ts));
    expect(await rowsHolding(db, word)).toEqual({});
  });
});

describe("the names of files on posts", () => {
  const withFiles = (s: Scene, ts: string, word: string) =>
    db.transaction((tx) =>
      recordSlackPostAuthors(tx as unknown as Database, s.workspaceId, [
        {
          place: { ...s.dm.place, ts },
          writer: { kind: "slack_user", id: "U1" },
          files: [
            { id: "F1", name: `${word}.pdf` },
            { id: "F2", name: `${word}.zip`, held: "too_many" },
          ],
        } as never,
      ]),
    );
  const NAMED = { "slack_held_files.name": 1, "slack_post_authors.files": 1 };

  test("go with the talk they were sent in, told to work that stays or not; a thread that stays keeps its own", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    const said = await s.dm.writeInSlack("look at this");
    await withFiles(s, said.ts, word);
    await s.dm.decided(said.turnId, "Looked.");
    const reply = await s.dm.writeInSlack("and at this", said.ts);
    await withFiles(s, reply.ts, kept);
    await s.thread("look into it");
    expect(await rowsHolding(db, word)).toEqual(NAMED);
    await remove(s.talk);
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(NAMED);
  });

  test("go with the thread a message was put in, and stay on the talk's other messages", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    const said = await s.dm.writeInSlack("look at this");
    await withFiles(s, said.ts, word);
    const other = await s.dm.writeInSlack("and at this");
    await withFiles(s, other.ts, kept);
    const beside = await s.thread("look into it");
    await db.execute(sql`
      INSERT INTO conversation_message_threads (message_id, topic_id,
        floor_topic_id, placed_by)
      VALUES (${said.messageId}::uuid, ${beside.topicId}::uuid,
        ${said.topicId}::uuid, 'person')`);
    await remove(beside);
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(NAMED);
  });

  test("go with a thread on all that its turns and sessions were told of, but for what another thread holds", async () => {
    const s = await scene();
    const [word, kept] = [randomUUID(), randomUUID()];
    const sent = async (name: string) => {
      const ts = s.nextTs();
      await withFiles(s, ts, name);
      return ts;
    };
    const sources = (...posts: string[]) =>
      JSON.stringify({
        direct: posts.map((ts) => ({
          team_id: s.dm.place.teamId,
          channel_id: s.dm.place.channelId,
          ts,
        })),
      });
    const say = async (threadTs: string, told?: string) => {
      const said = await s.dm.writeInSlack("look", threadTs);
      if (told !== undefined) {
        await db.execute(sql`
          UPDATE conversation_turns SET sources = ${sources(told)}::jsonb
          WHERE id = ${said.turnId}::uuid`);
      }
      return said;
    };
    const root = await sent(word);
    const own = await sent(word);
    const told = await sent(word);
    const gone = await say(root, own);

    const otherRoot = await sent(kept);
    const otherTold = await sent(kept);
    const otherInput = await sent(kept);
    const other = await say(otherRoot, otherTold);
    const { receipt } = await s.dm.writeOnWeb("and this");
    await s.dm.mirrored(receipt.inputId);
    await db.execute(sql`
      UPDATE conversation_inputs SET slack_ts = ${otherInput},
        topic_id = ${other.topicId}::uuid
      WHERE id = ${receipt.inputId}::uuid`);
    await sent(kept);

    const asked = await s.thread("look into it");
    await db.execute(sql`
      UPDATE turns SET sources = ${sources(
        told,
        otherRoot,
        otherTold,
        otherInput,
      )}::jsonb
      WHERE session_id = ${asked.sessionId}::uuid`);
    const left = async (name: string) =>
      (await rowsHolding(db, name))["slack_post_authors.files"] ?? 0;
    expect([await left(word), await left(kept)]).toEqual([3, 4]);
    await remove({
      workspaceId: s.workspaceId,
      topicId: gone.topicId,
      sessionIds: [asked.sessionId],
    });
    expect([await left(word), await left(kept)]).toEqual([0, 4]);
  });
});

describe("a message stays", () => {
  test.each(["hidden", "delete_scheduled"] as const)(
    "while another thread it is in is %s, and goes with that one",
    async (state) => {
      const s = await scene();
      const word = randomUUID();
      const first = await s.thread(word);
      const second = await s.thread("look into it");
      await db.execute(sql`
        INSERT INTO conversation_message_threads (message_id, topic_id,
          floor_topic_id, placed_by)
        SELECT message_id, ${second.topicId}::uuid, floor_topic_id, 'person'
        FROM conversation_message_threads
        WHERE message_id = ${first.messageId}::uuid`);
      const id = await hidden(second);
      if (state === "delete_scheduled") await booked(id);
      await remove(first);
      expect(await rowsHolding(db, word)).toMatchObject({
        "conversation_turns.input_text": 1,
      });
      await deleted(id);
      expect(await wordsLeft(word)).toEqual({});
    },
  );

  test.each(["in Slack", "on the web"] as const)(
    "that was written %s at the same time in another DM of the agent",
    async (where) => {
      const s = await scene();
      const kept = randomUUID();
      const other = await s.person();
      const said = await s.dm.writeInSlack("look");
      const thread = await threadUnder(s, said.ts);
      const theirs = await other.writeInSlack("look");
      if (where === "in Slack") {
        await other.decided(theirs.turnId, kept);
        await db.execute(sql`
          UPDATE conversation_engagements SET ts = ${said.ts}
          WHERE conversation_turn_id = ${theirs.turnId}::uuid`);
      } else {
        const { receipt } = await other.writeOnWeb(kept);
        await other.mirrored(receipt.inputId);
        await db.execute(sql`
          UPDATE conversation_inputs SET slack_ts = ${said.ts}
          WHERE id = ${receipt.inputId}::uuid`);
      }
      const before = await rowsHolding(db, kept);
      expect(before).not.toEqual({});
      await remove(thread);
      expect(await rowsHolding(db, kept)).toEqual(before);
    },
  );
});

describe("work handed to another agent", () => {
  /** A message of the talk whose turn, which said `answer`, handed `text` on. */
  async function handed(text: string, answer: string) {
    const s = await scene();
    const other = await dmTalkWorld(db, { workspaceId: s.workspaceId });
    const said = await s.dm.writeInSlack("ask the other agent");
    await s.dm.decided(said.turnId, answer);
    const { session_id: receiver } = await s.work.createSession(
      s.work.effects(s.dm).caller,
      {
        idempotencyKey: randomUUID(),
        body: { agent_release_id: other.releaseId, message: text },
      },
    );
    await s.work.ended(receiver, 1, "ok");
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, surface_kind, mode, ceiling_actions,
        ceiling_disclosure, status)
      VALUES (${randomUUID()}::uuid, ${s.workspaceId}::uuid,
        ${s.agentId}::uuid, 'slack', ${s.installationId}::uuid, 'dm', 'on',
        '{}', 'summary', 'ready')`);
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_topic_id, giver_turn_id, giver_source_ts,
        conversation_id, send_key, title, state, asked_by_user_id,
        person_wrote_at, receiver_session_id, opened_at)
      VALUES (${id}::uuid, ${s.workspaceId}::uuid, ${s.agentId}::uuid,
        ${other.agentId}::uuid, ${said.topicId}::uuid, ${said.turnId}::uuid,
        ${said.ts}, ${s.dm.conversationId}::uuid, ${randomUUID()}, ${text},
        'working', ${s.dm.userId}::uuid, now(), ${receiver}::uuid, now())`);
    const wrote = (sequence: number, kind: string, body: string) =>
      db.execute(sql`
        INSERT INTO handoff_messages (id, handoff_id, sequence, kind, body,
          written_key)
        VALUES (${randomUUID()}::uuid, ${id}::uuid, ${sequence}, ${kind},
          ${body}, ${`call-${sequence}`})`);
    await wrote(1, "request", text);
    const state = async () =>
      rowsOf<{ state: string; title: string | null }>(
        await db.execute(
          sql`SELECT state, title FROM agent_handoffs WHERE id = ${id}::uuid`,
        ),
      )[0];
    return { s, said, receiver, id, state, wrote };
  }

  test("goes on once the thread under its message is deleted, and what comes back reaches the talk", async () => {
    const [text, answer] = [randomUUID(), randomUUID()];
    const { s, said, receiver, id, state, wrote } = await handed(text, answer);
    await remove(await threadUnder(s, said.ts));
    expect(await state()).toEqual({ state: "working", title: text });
    // The turn's own words are gone with its message.
    expect(await rowsHolding(db, answer)).toEqual({});

    await db.execute(sql`
      UPDATE agent_handoffs SET state = 'ended', end_reason = 'done',
        ended_at = now() WHERE id = ${id}::uuid`);
    await wrote(2, "result", "All done.");
    const wakes = createPostgresTopicHandoffWakes(db);
    const back = (await wakes.due()).filter(
      ({ returns }) => returns.giverTurnId === said.turnId,
    );
    expect(back.map((each) => each.text)).toEqual([
      expect.stringContaining("All done."),
    ]);
    const judged = await wakes.judge(back[0] as NonNullable<(typeof back)[0]>, {
      block: null,
      asker: "member",
      sharing: null,
      turn: null,
    });
    expect(judged).toEqual({ outcome: "would_wake" });

    // What it was handed is the work's own, and goes with it.
    await remove({
      workspaceId: s.workspaceId,
      topicId: null,
      sessionIds: [receiver],
    });
    expect(await wordsLeft(text)).toEqual({});
  });

  test.each(["this", "an earlier"] as const)(
    "[보안] goes on without the message that asked for it, here or where it was handed on in turn, once that is deleted by %s release",
    async (release) => {
      const [title, word, kept] = [randomUUID(), randomUUID(), randomUUID()];
      const { s, said, id, state } = await handed(title, "Asked.");
      const other = await handed("other work", "Asked too.");
      const { teamId, channelId } = s.dm.place;
      const keep = async (handoff: string, turnId: string, text: string) => {
        // As of a message in Slack, and of one on the web, which has no post.
        const posts = [
          { team_id: teamId, channel_id: channelId, ts: said.ts, text },
          { text },
        ];
        await db.execute(sql`
          UPDATE agent_handoffs SET asked_posts = ${JSON.stringify(posts)}::jsonb
          WHERE id = ${handoff}::uuid`);
        // What came back woke a turn, which handed the same ask on.
        const [woken, again] = [randomUUID(), randomUUID()];
        await db.execute(sql`
          INSERT INTO handoff_wakes (turn_id, handoff_id, input_id, attempt, told)
          VALUES (${woken}::uuid, ${handoff}::uuid, ${randomUUID()}::uuid, 1, '[]')`);
        await db.execute(sql`
          INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
            receiver_agent_id, giver_topic_id, giver_turn_id, giver_source_ts,
            conversation_id, send_key, title, state, asked_by_user_id,
            person_wrote_at, next_open_at, asked_posts)
          SELECT ${again}::uuid, workspace_id, giver_agent_id,
            receiver_agent_id, giver_topic_id, ${woken}::uuid, giver_source_ts,
            conversation_id, ${randomUUID()}, title, 'opening', asked_by_user_id,
            person_wrote_at, now(), asked_posts
          FROM agent_handoffs WHERE id = ${handoff}::uuid AND giver_turn_id = ${turnId}::uuid`);
        return [handoff, again];
      };
      const asked = await keep(id, said.turnId, word);
      await keep(other.id, other.said.turnId, kept);
      expect(await rowsHolding(db, word)).toEqual({
        "agent_handoffs.asked_posts": 2,
      });

      const before = rowsOf<{ id: string; asked_posts: unknown }>(
        await db.execute(sql`SELECT id, asked_posts FROM agent_handoffs`),
      ).filter((row) => asked.includes(row.id));
      await remove(await threadUnder(s, said.ts));
      if (release === "an earlier") {
        for (const row of before) {
          await db.execute(sql`
            UPDATE agent_handoffs
            SET asked_posts = ${JSON.stringify(row.asked_posts)}::jsonb
            WHERE id = ${row.id}::uuid`);
        }
        await finishEarlierRecordDeletes(db, {
          budgetMs: 1_000,
          onFailure: (_id, error) => {
            throw error;
          },
        });
      }
      expect(await rowsHolding(db, word)).toEqual({});
      expect(await rowsHolding(db, kept)).toEqual({
        "agent_handoffs.asked_posts": 2,
      });
      // What the agents wrote of the work is the work's own.
      expect(await state()).toEqual({ state: "working", title });
      expect(await rowsHolding(db, title)).toMatchObject({
        "handoff_messages.body": 1,
      });
    },
  );

  /** Work like `handoff` that turn `turnId` handed on, asked with `text`. */
  async function alsoHanded(handoff: string, turnId: string, text: string) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_topic_id, giver_turn_id, giver_source_ts,
        conversation_id, send_key, title, state, asked_by_user_id,
        person_wrote_at, next_open_at, asked_posts)
      SELECT ${id}::uuid, workspace_id, giver_agent_id, receiver_agent_id,
        giver_topic_id, ${turnId}::uuid, giver_source_ts, conversation_id,
        ${randomUUID()}, title, 'opening', asked_by_user_id, person_wrote_at,
        now(), ${JSON.stringify([{ text }])}::jsonb
      FROM agent_handoffs WHERE id = ${handoff}::uuid`);
  }

  test("keeps the message that asked for it while the turn that handed it on is under way", async () => {
    const word = randomUUID();
    const { s, id } = await handed("look", "Asked.");
    const { turnId } = await s.dm.writeInSlack("and this");
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT decision, decision_reason FROM conversation_turns
          WHERE id = ${turnId}::uuid`),
      ),
    ).toEqual([{ decision: null, decision_reason: null }]);
    await alsoHanded(id, turnId, word);
    await finishEarlierRecordDeletes(db, {
      budgetMs: 1_000,
      onFailure: (_id, error) => {
        throw error;
      },
    });
    expect(await rowsHolding(db, word)).toEqual({
      "agent_handoffs.asked_posts": 1,
    });
  });

  test("[보안] leaves no copy of the message that asked for it where it was handed on in turn, once its turn is deleted", async () => {
    const word = randomUUID();
    const { said, id } = await handed("look", "Asked.");
    const woken = randomUUID();
    await db.execute(sql`
      INSERT INTO handoff_wakes (turn_id, handoff_id, input_id, attempt, told)
      VALUES (${woken}::uuid, ${id}::uuid, ${randomUUID()}::uuid, 1, '[]')`);
    await alsoHanded(id, woken, word);
    await db.transaction((tx) =>
      forgetHandoffsOfTurns(
        tx as unknown as Database,
        sql`${said.turnId}::uuid`,
      ),
    );
    expect(await rowsHolding(db, word)).toEqual({});
  });

  test.each([false, true])(
    "[보안] the turn what came back wakes has heard of work one not known called for where the work had: %s",
    async (called) => {
      const { said, receiver, id, wrote } = await handed("make it", "Asked.");
      await db.execute(sql`
        UPDATE turns SET caller_unknown = ${called || null}::boolean
        WHERE session_id = ${receiver}::uuid`);
      await db.execute(sql`
        UPDATE agent_handoffs SET state = 'ended', end_reason = 'done',
          ended_at = now() WHERE id = ${id}::uuid`);
      await wrote(2, "result", "All done.");
      const wakes = createPostgresTopicHandoffWakes(db);
      const back = (await wakes.due()).find(
        ({ returns }) => returns.giverTurnId === said.turnId,
      );
      if (back === undefined) throw new Error("nothing came back");
      const turnId = randomUUID() as ConversationTurnId;
      expect(
        await wakes.judge(back, {
          block: null,
          asker: "member",
          sharing: null,
          turn: {
            turnId,
            tokenHash: hashConversationCallToken(randomUUID()),
            releaseId: null,
            connectionId: "conn-messages",
            path: "/v1/messages",
            model: "claude-haiku-4-5",
            maxTokens: 256,
            maxRequestBytes: 4_096,
            callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
            ttlMs: 180_000,
          },
        }),
      ).toMatchObject({ outcome: "issued" });
      expect(
        rowsOf(
          await db.execute(sql`
            SELECT caller_unknown FROM conversation_turns
            WHERE id = ${turnId}::uuid`),
        ),
      ).toEqual([{ caller_unknown: called || null }]);
    },
  );

  test("leaves nothing its turn proposed, drafted, read or waits for once the thread is deleted", async () => {
    const { s, said } = await handed("look", "Asked.");
    const word = randomUUID();
    const draft = JSON.stringify({ goal: word });
    const turn = sql`${said.turnId}::uuid`;
    const own = sql`gen_random_uuid(), ${s.workspaceId}::uuid, ${s.agentId}::uuid`;
    const at = sql`${s.dm.conversationId}::uuid, ${said.topicId}::uuid, ${turn}`;
    const later = sql`now() + interval '1 day'`;
    const made: Record<string, SQL> = {
      conversation_turn_repository_reads: sql`
        (turn_id, repository, kind, path, commit_sha)
        VALUES (${turn}, 'acme/app', 'file', ${word}, ${"a".repeat(40)})`,
      web_task_drafts: sql`(turn_id, body, sources)
        VALUES (${turn}, ${word}, '{}'::jsonb)`,
      task_proposals: sql`(id, workspace_id, agent_id, conversation_id,
          topic_id, turn_id, source_ts, draft, state, expires_at)
        VALUES (${own}, ${at}, ${said.ts}, ${draft}::jsonb, 'open', ${later})`,
      routine_proposals: sql`(id, workspace_id, agent_id, conversation_id,
          topic_id, turn_id, installation_id, channel_id, draft, state,
          expires_at)
        VALUES (${own}, ${at}, ${s.installationId}::uuid, ${s.dm.channelId},
          ${draft}::jsonb, 'open', ${later})`,
      conversation_follow_ups: sql`(id, workspace_id, agent_id,
          conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
          source_ts, due_at, note, state)
        VALUES (${own}, ${at}, 'user', ${s.dm.userId}, ${said.ts}, ${later},
          ${word}, 'pending')`,
      agent_waits: sql`(id, workspace_id, agent_id, topic_id, armed_turn_id,
          source_ts, target_kind, repository_id, pull_request_number, note,
          state, asked_by_kind, asked_by_id, expires_at)
        VALUES (${own}, ${said.topicId}::uuid, ${turn}, ${said.ts},
          'pr_merged', 'acme/app', 7, ${word}, 'waiting', 'user',
          ${s.dm.userId}, ${later})`,
    };
    for (const [table, row] of Object.entries(made)) {
      await db.execute(sql`INSERT INTO ${sql.identifier(table)} ${row}`);
    }
    await routineCard(s, said, word);
    const withWord = async () =>
      [
        ...new Set(
          Object.keys(await rowsHolding(db, word)).map(
            (column) => column.split(".")[0],
          ),
        ),
      ].sort();
    expect(await withWord()).toEqual(
      [...Object.keys(made), "routine_cards", "slack_outbox"].sort(),
    );
    await remove(await threadUnder(s, said.ts));
    expect(await withWord()).toEqual([]);
  });

  test("goes with the talk it was handed on in", async () => {
    const text = randomUUID();
    const { s, receiver, state } = await handed(text, "Asked.");
    const id = await hiddenBy(db, s, s.dm.caller, s.talk.topicId);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT session_id FROM hidden_sessions WHERE hidden_id = ${id}::uuid`),
      ),
    ).toEqual([{ session_id: receiver }]);
    await deleted(id);
    expect(await state()).toEqual({ state: "ended", title: null });
    expect(await wordsLeft(text)).toEqual({});
  });
});

test.each(["the thread", "the talk"] as const)(
  "work that was told the talk goes on after the deletion of %s, and is shown",
  async (what) => {
    const s = await scene();
    const asked = await s.thread("look into this");
    const beside = await s.thread("and this");
    await s.dm.mirrored(asked.messageId);
    const told = async () => {
      const [session] = await db
        .select()
        .from(schema.sessions)
        .where(sql`id = ${beside.sessionId}::uuid`);
      if (session === undefined) throw new Error("no session");
      return talkToldFirst(db, conversationSessionSourceParticipation, session);
    };
    expect(await told()).toContain("look into this");
    const before = "What you and the person had said";
    const earlier = "What earlier threads";
    expect(await told()).toMatch(new RegExp(`^${before}[^]*\\n${earlier}`));
    await remove(what === "the thread" ? asked : s.talk);
    // What the other thread came to is that thread's, and goes with it alone.
    const left = await told();
    expect([left?.includes(before), left?.includes(earlier)]).toEqual(
      what === "the thread" ? [undefined, undefined] : [false, true],
    );
    expect(
      await s.work.saidInThread(s.dm, beside.sessionId, "more"),
    ).toMatchObject({ receipt_status: "accepted" });
    const talks = createPostgresDmTalkReadStore(db);
    const own = {
      workspaceId: s.workspaceId,
      conversationId: s.dm.conversationId,
      cursor: undefined,
      limit: 20,
    };
    const { items } = await talks.threads(own);
    expect(items.map(({ session }) => session?.id as string)).toContain(
      beside.sessionId,
    );
    const talk = await talks.talk(own);
    expect(JSON.stringify(talk.items)).not.toContain(asked.messageId);
  },
);
