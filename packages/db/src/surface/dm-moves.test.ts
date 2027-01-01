import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationInputId,
  ConversationTopicId,
  HandoffId,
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
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import { stoppedHandoffsLine } from "../handoffs/index.ts";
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
import { dmWork, NOTHING_READ, talkReadsOf } from "../testing/dm-work.ts";
import { hiddenBy } from "../testing/hiding.ts";
import { createPostgresDmMoveStore } from "./dm-moves.ts";
import { createPostgresEarlierWork } from "./earlier-work.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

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
    /** What happens once the input is taken back, and its turn runs still. */
    halfWay?: () => Promise<unknown>;
  } = {},
) {
  const { refusing } = over;
  const stops = createPostgresSessionStops(db);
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
    stops: {
      ...stops,
      cancelQueued: async (input) => {
        const stopped = await stops.cancelQueued(input);
        await over.halfWay?.();
        return stopped;
      },
    },
    interrupts: createInterruptService({
      authorization,
      store: createPostgresTurnInterrupts(db),
    }),
    ...talkReadsOf(db),
    earlier: createPostgresEarlierWork(db),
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
        : [item.kind, item.id],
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

  test("to a new thread, which is given its file and those an earlier one handed over", async () => {
    const dm = await world.person({ linked: false });
    const made = await work.askedFor(dm, "make the form");
    await work.ended(made.sessionId, 1, "made it");
    await client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key)
       VALUES (gen_random_uuid(), $1, 1, 'a', 0, 'out/form.md', $2, 3, 'k')`,
      [made.sessionId, "a".repeat(64)],
    );
    const text = new Uint8Array([1]);
    const file = await work.uploaded(dm, "names.txt", text);
    await uploads.putImmutable(`uploads/${world.workspaceId}/${file}`, text);
    const report = await work.askedFor(dm, "check the invoice", [file]);
    const { topic_id } = await move(dm, report.messageId, report.topicId, {
      kind: "new_thread",
    });
    const { rows } = await client.query(
      `SELECT f.name, t.talk_before->'earlier'->0->>'text' LIKE '%Result: made it%' AS told
       FROM conversation_topics th
       JOIN message_files f ON f.session_id = th.session_id
       JOIN turns t ON t.session_id = th.session_id AND t.sequence = 1
       WHERE th.id = $1 ORDER BY f.position`,
      [topic_id],
    );
    expect(rows).toEqual([
      { name: "names.txt", told: true },
      { name: "form.md", told: true },
    ]);
  });

  test("[보안] to a new thread, which stays its person's own where the agent's notes of the talk were read for it", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "check the invoice");
    await createPostgresTalkToldStore(db).keepTold(report.turnId, {
      sources: { direct: [], inherited: [], overflow: false },
      notes: true,
      work: [],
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
        createPostgresDmMoveStore(db).rests(sessionId);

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
        await endedAs(sessionId, 2, "interrupted", "interrupted");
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

  describe("out of a thread that handed work to other agents", () => {
    /** Work the turn handed on, still being done. */
    async function handsOn(
      { sessionId, dm }: { sessionId: string; dm: Dm },
      turn: number,
      title: string,
    ) {
      await client.exec("SET session_replication_role = replica");
      await db.insert(schema.agentHandoffs).values({
        id: randomUUID() as HandoffId,
        workspaceId: world.workspaceId,
        giverAgentId: world.agentId,
        receiverAgentId: randomUUID(),
        giverSessionId: sessionId as SessionId,
        giverTurnSequence: turn,
        sendKey: title,
        title,
        askedByUserId: dm.userId,
        personWroteAt: new Date(),
        nextOpenAt: new Date(),
      });
      await client.exec("SET session_replication_role = origin");
    }

    /** What of it still goes on. */
    const goesOn = async (sessionId: string) =>
      (
        await client.query<{ title: string }>(
          `SELECT title FROM agent_handoffs
           WHERE giver_session_id = $1 AND state <> 'ended' ORDER BY title`,
          [sessionId],
        )
      ).rows.map(({ title }) => title);

    /** Two messages of the talk in one thread, the second one's turn at work. */
    async function twoAtWork() {
      const dm = await world.person({ linked: false });
      const first = await work.askedFor(dm, "write the notes");
      const { sessionId, topicId } = first;
      await work.ended(sessionId, 1, "written", "interrupted");
      // Its worker's next one needs no save of it.
      await client.query(
        `UPDATE turns SET terminal_reason = 'interrupted_before_input'
         WHERE session_id = $1`,
        [sessionId],
      );
      await client.query("DELETE FROM queue_messages WHERE session_id = $1", [
        sessionId,
      ]);
      const more = await dm.writeOnWeb("and rename the file");
      await dm.decided(more.turnId, "which?");
      const second = more.receipt.inputId;
      await move(dm, second, null, { kind: "thread", topic_id: topicId });
      await asks(db, sessionId, QUESTION);
      const out = async (
        messageId: ConversationInputId,
        over?: Parameters<typeof moves>[0],
      ) => {
        await move(dm, messageId, topicId, { kind: "talk" }, over);
        const sequence = (await turnsOf(sessionId)).at(-1)?.sequence ?? 0;
        return stoppedHandoffsLine(db, { sessionId, sequence });
      };
      return { sessionId, dm, first: first.messageId, second, out };
    }

    test("what the message at work handed on ends, and what another did goes on", async () => {
      const at = await twoAtWork();
      await handsOn(at, 1, "of the first");
      await handsOn(at, 2, "of the second");
      const told = await at.out(at.second);
      expect(await goesOn(at.sessionId)).toEqual(["of the first"]);
      expect(told).toContain('- "of the second" to "": stopped');
      expect(told).toContain("do not say that it was undone");
      expect(told).not.toContain("of the first");
    });

    test("what a message whose turn is over handed on ends, and what another did goes on", async () => {
      const at = await twoAtWork();
      await handsOn(at, 1, "of the first");
      await handsOn(at, 2, "of the second");
      await at.out(at.first);
      expect(await goesOn(at.sessionId)).toEqual(["of the second"]);
    });

    test("what the message handed on while it was being taken out ends too", async () => {
      const at = await twoAtWork();
      await handsOn(at, 1, "of the first");
      await at.out(at.second, {
        halfWay: () => handsOn(at, 2, "of the second"),
      });
      expect(await goesOn(at.sessionId)).toEqual(["of the first"]);
    });

    test("what a turn that went on with the message handed on is the message's", async () => {
      const at = await twoAtWork();
      await client.query(
        `INSERT INTO turns (session_id, sequence, message, status,
           asked_sequence, prepended_turn)
         VALUES ($1, 3, 'its worker was lost', 'completed', 1, 1)`,
        [at.sessionId],
      );
      await handsOn(at, 2, "of the second");
      await handsOn(at, 3, "once more of the first");
      await at.out(at.first);
      expect(await goesOn(at.sessionId)).toEqual(["of the second"]);
    });

    test("what the message handed on ends where another joined it only later", async () => {
      const at = await twoAtWork();
      await client.query(
        `INSERT INTO turns (session_id, sequence, message, status,
           asked_sequence, prepended_turn)
         VALUES ($1, 3, 'an answer came back', 'completed', 1, 2)`,
        [at.sessionId],
      );
      await handsOn(at, 1, "of the first");
      await handsOn(at, 3, "of the two");
      await at.out(at.first);
      expect(await goesOn(at.sessionId)).toEqual(["of the two"]);
    });

    describe.each([
      ["took the first along", "UPDATE turns SET taken_along_by = 2", 1],
      ["was given the first ahead", "UPDATE turns SET prepended_turn = 1", 2],
      [
        "was told the first again, its work not saved",
        "UPDATE turns SET quoted_after = 0, quoted_through = 1",
        2,
      ],
    ])("whose second message %s", (_, given, turn) => {
      test.each(["first", "second"] as const)(
        "what was handed on for the two goes on without the %s, and the agent is told so",
        async (which) => {
          const at = await twoAtWork();
          await client.query(
            `${given} WHERE session_id = $1 AND sequence = $2`,
            [at.sessionId, turn],
          );
          await handsOn(at, 2, "of the two");
          const told = await at.out(at[which]);
          expect(await goesOn(at.sessionId)).toEqual(["of the two"]);
          expect(told).toContain('- "of the two" to "": still being done');
        },
      );
    });

    test("what a turn that took two posts handed on goes on", async () => {
      const at = await twoAtWork();
      await handsOn(at, 2, "of the two");
      await client.exec("SET session_replication_role = replica");
      for (const seq of [901, 902]) {
        await client.query(
          `INSERT INTO conversation_inputs (id, workspace_id, agent_id,
             topic_id, seq, slack_team_id, slack_channel_id, slack_ts,
             requester_kind, requester_id, turn_id)
           SELECT $2::uuid, $3, $4, $2::uuid, $5::int, 'T0MOVES', 'C0MOVES',
             '1700000000.000' || $5::int, 'user', $6, id
           FROM turns WHERE session_id = $1 AND sequence = 2`,
          [
            at.sessionId,
            randomUUID(),
            world.workspaceId,
            world.agentId,
            seq,
            at.dm.userId,
          ],
        );
      }
      await client.exec("SET session_replication_role = origin");
      await at.out(at.second);
      expect(await goesOn(at.sessionId)).toEqual(["of the two"]);
    });

    test("a stop of the whole work ends what every message handed on", async () => {
      const at = await twoAtWork();
      await handsOn(at, 1, "of the first");
      await handsOn(at, 2, "of the second");
      await createPostgresSessionStops(db).cancelQueued({
        principal: work.effects(at.dm).caller,
        sessionId: at.sessionId as SessionId,
        idempotencyKey: randomUUID(),
      });
      expect(await goesOn(at.sessionId)).toEqual([]);
    });
  });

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

describe("[보안] a thread's files go with the messages they came of", () => {
  /** A message of the Slack DM, put in the thread by its person. */
  async function putIn(dm: Dm, topicId: ConversationTopicId) {
    const post = await dm.writeInSlack("");
    await dm.decided(post.turnId, "what?");
    await move(dm, post.messageId, null, { kind: "thread", topic_id: topicId });
    return post;
  }
  /** The turns whose files and tool records go once the post is deleted. */
  async function goneWith(dm: Dm, sessionId: string, { ts }: { ts: string }) {
    const at = [world.workspaceId, dm.place.teamId, dm.place.channelId, ts];
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
         deleted_at) VALUES ($1, $2, $3, $4, now())`,
      at,
    );
    const { all, turns } = await judgedTurnsOf(db, sessionId);
    await client.query(
      `DELETE FROM deleted_sources WHERE workspace_id = $1 AND team_id = $2
         AND channel_id = $3 AND ts = $4`,
      at,
    );
    return all ?? [...turns].sort();
  }

  test.each([
    {
      told: "the message was told of the other's work",
      first: "the other",
      ofOther: [2, 3, 4],
      ofMessage: [3, 4],
    },
    {
      told: "the other was told of the message's work",
      first: "the message",
      ofOther: [3, 4],
      ofMessage: [2, 3, 4],
    },
  ])("after a move, where $told", async ({ first, ofOther, ofMessage }) => {
    const dm = await world.person();
    const { sessionId, topicId } = await work.askedFor(dm, "write the notes");
    const two = [await putIn(dm, topicId), await putIn(dm, topicId)] as const;
    const [message, other] =
      first === "the message" ? two : ([two[1], two[0]] as const);
    for (const turn of [1, 2, 3]) await work.ended(sessionId, turn, "done");
    await client.query(
      `UPDATE turns SET delivery_started_at = now(),
           quoted_after = CASE WHEN sequence = 3 THEN 1 END,
           quoted_through = CASE WHEN sequence = 3 THEN 2 END
         WHERE session_id = $1`,
      [sessionId],
    );
    await move(dm, message.messageId, topicId, { kind: "talk" });
    await work.saidInThread(dm, sessionId, "something else");
    expect(await turnsOf(sessionId)).toHaveLength(5);

    expect(await goneWith(dm, sessionId, other)).toEqual([...ofOther]);
    expect(await goneWith(dm, sessionId, message)).toEqual([...ofMessage]);
    expect(await goneWith(dm, sessionId, { ts: world.nextTs() })).toEqual([]);
  });

  test("in the thread one was moved to, and all of one that it began", async () => {
    const dm = await world.person();
    const notes = await work.askedFor(dm, "write the notes");
    const report = await work.askedFor(dm, "write the report");
    const post = await putIn(dm, notes.topicId);
    await move(dm, post.messageId, notes.topicId, {
      kind: "thread",
      topic_id: report.topicId,
    });
    await work.saidInThread(dm, report.sessionId, "something else");
    expect(await goneWith(dm, report.sessionId, post)).toEqual([2]);

    const { topic_id } = await move(dm, post.messageId, report.topicId, {
      kind: "new_thread",
    });
    const { session } = (await threadOf(dm, topic_id)) ?? {};
    expect(await goneWith(dm, session?.id ?? "", post)).toBe("session_request");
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
    await hiddenBy(db, world, dm.caller, leak.topicId);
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
