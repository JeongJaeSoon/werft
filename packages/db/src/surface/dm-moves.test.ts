import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationInputId,
  ConversationTopicId,
  MoveDmMessageRequest,
  SessionId,
} from "@werft-ai/contracts";
import {
  createDmMoves,
  createInterruptService,
  type DmMoveStore,
  messageFilesAgain,
  SessionServiceError,
  type ThreadPostText,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import {
  createPostgresMessageFiles,
  createPostgresSessionStops,
  createPostgresTalkToldStore,
  createPostgresTurnInterrupts,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { asks, QUESTION } from "../testing/asking-session.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork, NOTHING_READ } from "../testing/dm-work.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresDmMoveStore } from "./dm-moves.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

const uploads = createMemoryCheckpointObjectStore({ versioned: true });

type Dm = Awaited<ReturnType<typeof world.person>>;

const talks = () => createPostgresDmTalkReadStore(db);
const own = (dm: Dm) => ({
  workspaceId: world.workspaceId,
  conversationId: dm.conversationId,
});

function moves(
  over: {
    store?: Partial<DmMoveStore>;
    post?: ThreadPostText;
    /** The refusal the threads' work gives every message. */
    refusing?: ConstructorParameters<typeof SessionServiceError>[0];
  } = {},
) {
  const { refusing } = over;
  const authorization = {
    authorize: async () =>
      ({ outcome: "allow", reason_code: "allowed" }) as never,
  };
  return createDmMoves({
    authorization,
    store: { ...createPostgresDmMoveStore(db), ...over.store },
    talks: talks(),
    postTexts: {
      texts: async ({ posts }) =>
        new Map(
          posts.map(({ ts }) => [
            ts,
            over.post ?? { state: "read", text: "as Slack has it" },
          ]),
        ),
    },
    sessions: {
      ...work,
      ...(refusing && {
        appendMessage: async () => {
          throw new SessionServiceError(refusing, "takes no more messages");
        },
      }),
    },
    stops: createPostgresSessionStops(db),
    interrupts: createInterruptService({
      authorization,
      store: createPostgresTurnInterrupts(db),
    }),
    talkBefore: createPostgresTopicTurnContexts(db, async () => null)
      .talkBefore,
    talk: createPostgresTalkToldStore(db),
    channelReads: NOTHING_READ,
    carriedAuthors: async () => [],
    filesAgain: (owner, ids) =>
      messageFilesAgain(
        { store: createPostgresMessageFiles(db), objects: uploads },
        owner,
        ids,
      ),
  });
}

const move = (
  dm: Dm,
  messageId: ConversationInputId,
  from: ConversationTopicId | null,
  to: MoveDmMessageRequest["to"],
  over: Parameters<typeof moves>[0] = {},
) =>
  moves(over).move(
    work.effects(dm).caller,
    {
      ...own(dm),
      agentId: world.agentId,
      userId: dm.userId,
      releaseId: world.releaseId,
    },
    messageId,
    { from_topic_id: from, to },
  );

/** The refusal's code, with its reason where it has one. */
async function refusal(moved: Promise<unknown>): Promise<string> {
  try {
    await moved;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const { reason_code } = (error.details ?? {}) as { reason_code?: string };
    return reason_code ?? error.code;
  }
  return "moved";
}

/** The turns of a thread's work, oldest first. */
async function turnsOf(sessionId: string) {
  const { rows } = await client.query<{
    sequence: number;
    status: string;
    message: string;
  }>(
    "SELECT sequence, status, message FROM turns WHERE session_id = $1 ORDER BY sequence",
    [sessionId],
  );
  return rows;
}

const threadOf = async (dm: Dm, topicId: string | null) => {
  const { items } = await talks().threads({
    ...own(dm),
    cursor: undefined,
    limit: 50,
  });
  return items.find(({ id }) => id === topicId);
};

const linesOf = async (dm: Dm) => {
  const { items } = await talks().talk({
    ...own(dm),
    cursor: undefined,
    limit: 50,
  });
  return items.map((item) =>
    item.kind === "message"
      ? [item.body, item.threads.map(({ topic_id }) => topic_id)]
      : item.kind === "answer"
        ? ["answer", item.text]
        : ["asks", item.asks],
  );
};

/** How the undoing is asked for ends: what becomes of the rest of the work. */
const GO_ON = "Go on with the rest as before.";
const STAY_STOPPED = "Leave the rest of the work stopped until I write again.";

describe("moving a message of the talk", () => {
  test("to another thread before its turn started: only that turn is taken back, and nothing is to be undone", async () => {
    const dm = await world.person({ linked: false });
    const notes = await work.askedFor(dm, "write the notes");
    await work.ended(notes.sessionId, 1, "written");
    const report = await work.askedFor(dm, "make the report shorter");
    await work.saidInThread(dm, report.sessionId, "said in the thread");

    expect(
      await move(dm, report.messageId, report.topicId, {
        kind: "thread",
        topic_id: notes.topicId,
      }),
    ).toEqual({ topic_id: notes.topicId });

    expect(await turnsOf(report.sessionId)).toMatchObject([
      { status: "cancelled" },
      { status: "queued", message: "said in the thread" },
    ]);
    expect(await turnsOf(notes.sessionId)).toMatchObject([
      { status: "completed" },
      { status: "queued", message: "make the report shorter" },
    ]);
    expect((await threadOf(dm, report.topicId))?.from_talk).toEqual([
      {
        turn_id: "1",
        message_id: report.messageId,
        moved: true,
        undo_turn_id: null,
      },
    ]);
    expect((await threadOf(dm, notes.topicId))?.from_talk).toMatchObject([
      { turn_id: "1", message_id: notes.messageId },
      { turn_id: "2", message_id: report.messageId, moved: false },
    ]);
    expect(await linesOf(dm)).toContainEqual([
      "make the report shorter",
      [notes.topicId],
    ]);
  });

  test("to a new thread, whose work is the person's alone and knows the words", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "check the invoice");
    const { topic_id } = await move(dm, report.messageId, report.topicId, {
      kind: "new_thread",
    });
    expect(topic_id).not.toBe(report.topicId);
    const thread = await threadOf(dm, topic_id);
    expect(thread?.from_talk).toMatchObject([
      { turn_id: "1", message_id: report.messageId, moved: false },
    ]);
    const { rows } = await client.query(
      `SELECT sh.scope, s.created_by_user_id, s.parent_conversation_id,
         t.message LIKE '%check the invoice%' AS told
       FROM conversation_topics th JOIN sessions s ON s.id = th.session_id
       JOIN session_shares sh ON sh.session_id = s.id
       JOIN turns t ON t.session_id = s.id AND t.sequence = 1
       WHERE th.id = $1`,
      [topic_id],
    );
    expect(rows).toEqual([
      {
        scope: "private",
        created_by_user_id: dm.userId,
        parent_conversation_id: dm.conversationId,
        told: true,
      },
    ]);
  });

  test("[보안] to a new thread, which stays its person's own where the agent's notes of the talk were read for it", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "check the invoice");
    await createPostgresTalkToldStore(db).keepTold(report.turnId, {
      sources: { direct: [], inherited: [], overflow: false },
      notes: true,
    });
    const { topic_id } = await move(dm, report.messageId, report.topicId, {
      kind: "new_thread",
    });
    const { rows } = await client.query(
      `SELECT s.stays_private FROM sessions s
       JOIN conversation_topics th ON th.session_id = s.id WHERE th.id = $1`,
      [topic_id],
    );
    expect(rows).toEqual([{ stays_private: true }]);
  });

  test("[보안] to a new thread, which stays its person's own where an answer told to it was given from notes gone since", async () => {
    const dm = await world.person({ linked: false });
    await work.answeredFromNotes(dm, "as I said, in May");
    const report = await work.askedFor(dm, "check the invoice");
    const { topic_id } = await move(dm, report.messageId, report.topicId, {
      kind: "new_thread",
    });
    const { rows } = await client.query(
      `SELECT s.stays_private FROM sessions s
       JOIN conversation_topics th ON th.session_id = s.id WHERE th.id = $1`,
      [topic_id],
    );
    expect(rows).toEqual([{ stays_private: true }]);
  });

  test.each(["another thread", "a new thread"])(
    "to %s with its files, which the first thread keeps",
    async (where) => {
      const dm = await world.person({ linked: false });
      const notes = await work.askedFor(dm, "write the notes");
      const text = new TextEncoder().encode("rows");
      const id = await work.uploaded(dm, "march.csv", text);
      await uploads.putImmutable(`uploads/${world.workspaceId}/${id}`, text);
      const report = await work.askedFor(dm, "read this", [id]);

      const { topic_id } = await move(
        dm,
        report.messageId,
        report.topicId,
        where === "a new thread"
          ? { kind: "new_thread" }
          : { kind: "thread", topic_id: notes.topicId },
      );

      const { rows } = await client.query<{ id: string; topic: string }>(
        `SELECT f.id, th.id AS topic FROM message_files f
       JOIN conversation_topics th ON th.session_id = f.session_id
       WHERE f.user_id = $1 AND f.name = 'march.csv'`,
        [dm.userId],
      );
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual({ id, topic: report.topicId });
      const copy = rows.find((file) => file.id !== id);
      expect(copy?.topic).toBe(topic_id as string);
      expect(uploads.keys()).toContain(
        `uploads/${world.workspaceId}/${copy?.id}`,
      );
    },
  );

  test("out of a thread that worked on it: the agent is asked there to undo it, and its answers are told in the talk no more", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "rename the file");
    await work.ended(report.sessionId, 1, "renamed");
    expect(await linesOf(dm)).toContainEqual(["answer", "renamed"]);

    expect(
      await move(dm, report.messageId, report.topicId, { kind: "talk" }),
    ).toEqual({ topic_id: null });

    const [, undo, ...more] = await turnsOf(report.sessionId);
    expect(more).toEqual([]);
    expect(undo?.message).toContain("> rename the file");
    expect((await threadOf(dm, report.topicId))?.from_talk).toMatchObject([
      { moved: true, undo_turn_id: "2" },
    ]);
    await work.ended(report.sessionId, 2, "named back");
    expect(await linesOf(dm)).toEqual([["rename the file", []]]);
  });

  test("out of a thread that takes no more messages: it is moved, and the person is told that nobody was asked to undo it", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "rename the file");
    await work.ended(report.sessionId, 1, "renamed");
    expect(
      await move(
        dm,
        report.messageId,
        report.topicId,
        { kind: "talk" },
        { refusing: "SESSION_CLOSED" },
      ),
    ).toEqual({ topic_id: null, undo_not_asked: true });
    expect((await threadOf(dm, report.topicId))?.from_talk).toMatchObject([
      { moved: true, undo_turn_id: null },
    ]);
  });

  test.each([
    [
      "under way is stopped",
      false,
      { stops: 1, settled_outcome: null, rests: false },
    ],
    [
      "parked on a question is asked it no more",
      true,
      { stops: 0, settled_outcome: "cancelled", rests: false },
    ],
  ])(
    "whose turn %s, and undone, while the rest of the work goes on",
    async (_, parked, left) => {
      const dm = await world.person({ linked: false });
      const report = await work.askedFor(dm, "deploy it");
      const { requestId } = await asks(db, report.sessionId, QUESTION);
      if (parked) {
        await work.ended(report.sessionId, 1, null);
        await client.query(
          "UPDATE pending_requests SET parked_at = now() WHERE request_id = $1",
          [requestId],
        );
      }

      await move(dm, report.messageId, report.topicId, { kind: "talk" });

      const { rows } = await client.query(
        `SELECT r.settled_outcome,
         (SELECT count(*)::int FROM control_intents c
          WHERE c.session_id = r.session_id AND c.kind = 'interrupt') AS stops,
         EXISTS (SELECT 1 FROM session_stops s
          WHERE s.session_id = r.session_id AND s.held_by IS NOT NULL) AS rests
       FROM pending_requests r WHERE r.request_id = $1`,
        [requestId],
      );
      expect(rows).toEqual([left]);
      expect((await turnsOf(report.sessionId))[1]?.message).toContain(
        "> deploy it",
      );
    },
  );

  describe.each(["a call was denied", "the work was stopped"] as const)(
    "out of a thread at rest since %s",
    (since) => {
      const restsNow = (sessionId: string) =>
        createPostgresDmMoveStore(db).rests(sessionId, null);

      const handedOut = (sessionId: string, turn: number) =>
        client.query(
          `UPDATE turns SET status = 'running', started_at = clock_timestamp(),
             delivery_started_at = clock_timestamp()
           WHERE session_id = $1 AND sequence = $2`,
          [sessionId, turn],
        );
      const endedAs = (
        sessionId: string,
        turn: number,
        status = "completed",
        reason: string | null = null,
      ) =>
        client.query(
          `UPDATE turns SET status = $3, terminal_reason = $4,
             ended_at = clock_timestamp()
           WHERE session_id = $1 AND sequence = $2`,
          [sessionId, turn, status, reason],
        );

      /** A person has the thread's first turn, at work, go no further. */
      async function rest(dm: Dm, sessionId: string) {
        await handedOut(sessionId, 1);
        if (since === "the work was stopped") {
          await createPostgresSessionStops(db).cancelQueued({
            principal: work.effects(dm).caller,
            sessionId: sessionId as SessionId,
            idempotencyKey: randomUUID(),
          });
        } else {
          await client.query(
            `INSERT INTO pending_requests (request_id, session_id, turn_id,
               attempt_id, kind, payload, input_hash, expires_at, resolved_at,
               answered_at, answer, settled_reason)
             SELECT $2, session_id, id, 'att-1', 'permission',
               '{"kind":"permission","tool":"Bash","input":{}}'::jsonb, 'h',
               now(), now(),
               clock_timestamp(), '{"decision":"deny"}'::jsonb, 'request_denied'
             FROM turns WHERE session_id = $1`,
            [sessionId, randomUUID()],
          );
        }
        // Its worker's next one needs no save of it.
        await endedAs(sessionId, 1, "interrupted", "interrupted_before_input");
        await client.query("DELETE FROM queue_messages WHERE session_id = $1", [
          sessionId,
        ]);
        expect(await restsNow(sessionId)).toBe(true);
      }

      test("only the undoing is asked for, it rests on once that is done, and the person's next words take it on", async () => {
        const dm = await world.person({ linked: false });
        const report = await work.askedFor(dm, "rename the file");
        const { sessionId } = report;
        await rest(dm, sessionId);

        await move(dm, report.messageId, report.topicId, { kind: "talk" });
        const [, undo] = await turnsOf(sessionId);
        expect(undo?.status).toBe("queued");
        expect(undo?.message).toContain("> rename the file");
        expect(undo?.message).toEndWith(STAY_STOPPED);
        expect(undo?.message).not.toContain(GO_ON);
        await handedOut(sessionId, 2);
        await endedAs(sessionId, 2);
        expect(await restsNow(sessionId)).toBe(true);

        await work.saidInThread(dm, sessionId, "now go on");
        await handedOut(sessionId, 3);
        expect(await restsNow(sessionId)).toBe(false);
      });

      test("whose words had taken it on and are at work: it rests once more, and only the undoing is asked for", async () => {
        const dm = await world.person({ linked: false });
        const first = await work.askedFor(dm, "write the notes");
        const { sessionId } = first;
        await rest(dm, sessionId);
        const more = await dm.writeOnWeb("and rename the file");
        await dm.decided(more.turnId, "which?");
        const { inputId } = more.receipt;
        await move(dm, inputId, null, {
          kind: "thread",
          topic_id: first.topicId,
        });
        await asks(db, sessionId, QUESTION);
        expect(await restsNow(sessionId)).toBe(false);

        await move(dm, inputId, first.topicId, { kind: "talk" });
        expect((await turnsOf(sessionId))[2]?.message).toEndWith(STAY_STOPPED);
        await endedAs(sessionId, 2, "cancelled");
        expect(await restsNow(sessionId)).toBe(true);
      });

      test("asked again after the person spoke there, it is undone once", async () => {
        const dm = await world.person({ linked: false });
        const report = await work.askedFor(dm, "rename the file");
        const { sessionId } = report;
        await rest(dm, sessionId);
        await expect(
          move(
            dm,
            report.messageId,
            report.topicId,
            { kind: "talk" },
            {
              store: {
                record: async () => {
                  throw new Error("cut off");
                },
              },
            },
          ),
        ).rejects.toThrow("cut off");
        await work.saidInThread(dm, sessionId, "now go on");
        await handedOut(sessionId, 3);
        await move(dm, report.messageId, report.topicId, { kind: "talk" });
        expect(await turnsOf(sessionId)).toHaveLength(3);
        expect((await threadOf(dm, report.topicId))?.from_talk).toMatchObject([
          { moved: true, undo_turn_id: "2" },
        ]);
      });
    },
  );

  test("out of a thread at work, the agent is asked to go on with the rest", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "rename the file");
    await work.ended(report.sessionId, 1, "renamed");
    await move(dm, report.messageId, report.topicId, { kind: "talk" });
    expect((await turnsOf(report.sessionId))[1]?.message).toEndWith(GO_ON);
  });

  test("that went to no thread puts it in one, written on the web or in Slack", async () => {
    const dm = await world.person();
    const notes = await work.askedFor(dm, "write the notes");
    const chat = await dm.writeOnWeb("that was about the notes");
    await dm.decided(chat.turnId, "which?");
    const post = await dm.writeInSlack("");
    await dm.decided(post.turnId, "what?");
    for (const messageId of [chat.receipt.inputId, post.messageId]) {
      await move(dm, messageId, null, {
        kind: "thread",
        topic_id: notes.topicId,
      });
    }
    expect(await turnsOf(notes.sessionId)).toMatchObject([
      {},
      { message: "that was about the notes" },
      { message: "as Slack has it" },
    ]);
  });

  test("asked twice, or again after it was cut off half way, is one move", async () => {
    const dm = await world.person({ linked: false });
    const notes = await work.askedFor(dm, "write the notes");
    const report = await work.askedFor(dm, "shorten it");
    await work.ended(report.sessionId, 1, "shortened");
    const to = { kind: "thread", topic_id: notes.topicId } as const;
    await expect(
      move(dm, report.messageId, report.topicId, to, {
        store: {
          record: async () => {
            throw new Error("cut off");
          },
        },
      }),
    ).rejects.toThrow("cut off");
    for (const _ of [1, 2]) {
      expect(await move(dm, report.messageId, report.topicId, to)).toEqual({
        topic_id: notes.topicId,
      });
    }
    expect(await turnsOf(notes.sessionId)).toHaveLength(2);
    expect(await turnsOf(report.sessionId)).toHaveLength(2);

    const again = await work.askedFor(dm, "and this");
    const made = await move(dm, again.messageId, again.topicId, {
      kind: "new_thread",
    });
    // Back and out once more: another move, not the first one's thread.
    await move(dm, again.messageId, made.topic_id, { kind: "talk" });
    const second = await move(dm, again.messageId, null, {
      kind: "new_thread",
    });
    expect(second.topic_id).not.toBe(made.topic_id);
  });

  test("is refused when it is elsewhere by now, not settled yet, or not to be read", async () => {
    const dm = await world.person();
    const notes = await work.askedFor(dm, "write the notes");
    const report = await work.askedFor(dm, "shorten it");
    const to = { kind: "thread", topic_id: notes.topicId } as const;
    // Moved by another request after this one read where it was.
    const store = createPostgresDmMoveStore(db);
    expect(
      await refusal(
        move(dm, report.messageId, report.topicId, to, {
          store: {
            record: async (given) => {
              await move(dm, report.messageId, report.topicId, {
                kind: "talk",
              });
              return store.record(given);
            },
          },
        }),
      ),
    ).toBe("message_moved");
    expect(
      await refusal(
        move(dm, report.messageId, report.topicId, { kind: "new_thread" }),
      ),
    ).toBe("message_moved");

    const busy = await dm.writeOnWeb("not answered yet");
    expect(await refusal(move(dm, busy.receipt.inputId, null, to))).toBe(
      "message_not_settled",
    );

    const post = await dm.writeInSlack("");
    await dm.decided(post.turnId, "what?");
    expect(
      await refusal(
        move(dm, post.messageId, null, to, { post: { state: "deleted" } }),
      ),
    ).toBe("message_unreadable");
  });
});

describe("[보안] moving a message of the talk", () => {
  test("takes the person's own message to their own threads alone", async () => {
    const [mine, other] = [
      await world.person({ linked: false }),
      await world.person({ linked: false }),
    ];
    const theirs = await work.askedFor(other, "their plan");
    const ours = await work.askedFor(mine, "my plan");
    const tries = [
      move(mine, theirs.messageId, theirs.topicId, { kind: "talk" }),
      move(mine, theirs.messageId, theirs.topicId, { kind: "new_thread" }),
      move(mine, ours.messageId, ours.topicId, {
        kind: "thread",
        topic_id: theirs.topicId,
      }),
    ];
    for (const tried of tries) expect(await refusal(tried)).toBe("NOT_FOUND");
    for (const { sessionId } of [theirs, ours]) {
      expect((await turnsOf(sessionId)).map((each) => each.status)).toEqual([
        "queued",
      ]);
    }
  });

  test("reaches no thread that is hidden", async () => {
    const dm = await world.person({ linked: false });
    const leak = await work.askedFor(dm, "look into the leak");
    const ours = await work.askedFor(dm, "my plan");
    const owner = await person(db, world.workspaceId, "owner");
    await client.query(
      "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
      [world.workspaceId, idOf(owner)],
    );
    const hidden = await createPostgresConversationHiding(db, "disabled").hide({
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
      ref: { by: "id", id: leak.topicId },
      reason: "sensitive",
      keep: [],
    });
    expect(hidden.outcome).toBe("hidden");
    expect(
      await refusal(
        move(dm, ours.messageId, ours.topicId, {
          kind: "thread",
          topic_id: leak.topicId,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});
