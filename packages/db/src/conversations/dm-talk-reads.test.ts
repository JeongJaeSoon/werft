import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  type ListDmThreadsQuery,
  listDmThreadsResponseSchema,
  readDmTalkResponseSchema,
  type SessionId,
  TURN_REQUEST_DENIED_REASON,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createDirectMessageReadService,
  InvalidCursorError,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { asks, PERMISSION, QUESTION } from "../testing/asking-session.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { actIn, hiddenBy } from "../testing/hiding.ts";
import { leavesWork } from "../testing/left-work.ts";
import { createPostgresConversationAccess } from "./conversation-access.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresDirectMessageReadStore } from "./direct-message-reads.ts";
import { createPostgresDmTalkReadStore } from "./dm-talk-reads.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let askedFor: typeof work.askedFor;
let ended: typeof work.ended;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
  ({ askedFor, ended } = work);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

const service = () =>
  createDirectMessageReadService({
    authorization: createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
      agents: {
        agentOf: async () => null,
        relationTo: async () => null,
        usageOf: async () => ({ allowed: true, basis: "public", teamId: null }),
      },
      conversations: createPostgresConversationAccess(db, {
        members: { subject: async () => null },
        channelMembers: { isMember: async () => false },
      }),
    }),
    store: createPostgresDirectMessageReadStore(db),
    talks: createPostgresDmTalkReadStore(db),
    // Slack's own words, named by the thread they are read in.
    postTexts: {
      texts: async ({ thread, posts }) =>
        new Map(
          posts.map(({ ts }) => [ts, { state: "read", text: thread.ts }]),
        ),
    },
    agents: { get: async () => null },
    catalog: { connections: {} },
    runtimeKinds: [],
    channelNames: async () => new Set(),
  });
const callerOf = (dm: Dm) =>
  callerFor(
    userPrincipal(dm.userId, world.workspaceId, "member"),
    { kind: "web" },
    "r",
  );
const talkOf = async (
  dm: Dm,
  query: { limit?: number; cursor?: string } = {},
) =>
  readDmTalkResponseSchema.parse(
    await service().readTalk(callerOf(dm), world.agentId, {
      limit: 50,
      ...query,
    }),
  );
const threadsOf = async (dm: Dm, query: Partial<ListDmThreadsQuery> = {}) =>
  listDmThreadsResponseSchema.parse(
    await service().listThreads(callerOf(dm), world.agentId, {
      limit: 50,
      ...query,
    }),
  );

const handedOver = (sessionId: string, turnSequence: number, path: string) =>
  db.insert(schema.sessionSentFiles).values({
    id: randomUUID(),
    sessionId: sessionId as SessionId,
    turnSequence,
    attemptId: "att-1",
    position: 0,
    path,
  });

/** What `act` told the open consoles of whose talk to read again. */
async function toldBy(act: () => Promise<unknown>): Promise<string[]> {
  const heard: string[] = [];
  const stop = await client.listen("session_events", (payload) => {
    if (payload.startsWith("talk:")) heard.push(payload);
  });
  await act();
  await stop();
  return heard;
}
const talkWord = (dm: Dm) =>
  `talk:${world.workspaceId}:${dm.userId}:${world.agentId}`;

const linesOf = (read: Awaited<ReturnType<typeof talkOf>>) =>
  read.items.map((item) =>
    item.kind === "message"
      ? item.body
      : item.kind === "answer"
        ? `> ${item.text}`
        : `? ${item.kind === "request" ? item.asks : item.kind}`,
  );

describe("a DM read as one talk", () => {
  test("is empty before its first message, and nothing is made", async () => {
    const dm = await world.person({ linked: false });
    expect(await talkOf(dm)).toMatchObject({
      items: [],
      topic_id: null,
      in_slack: null,
    });
    expect((await threadsOf(dm)).items).toEqual([]);
  });

  test("is told of to its person's consoles for a message written in Slack, and for one refused before its turn waited", async () => {
    const dm = await world.person();
    let turnId = "" as ConversationTurnId;
    expect(
      await toldBy(async () => {
        ({ turnId } = await dm.writeInSlack("from Slack"));
      }),
    ).toEqual([talkWord(dm)]);
    expect(
      await toldBy(() =>
        createPostgresConversationCalls(db).endTurnAtomic({ turnId }),
      ),
    ).toEqual([talkWord(dm)]);
  });

  test("has the messages of the talk with the threads they went to, and an older conversation as the message it began with", async () => {
    const dm = await world.person();
    const thread = world.nextTs();
    const older = await dm.writeInSlack("before", thread);
    await dm.writeInSlack("more of it", thread);
    const chat = await dm.writeOnWeb("hello");
    await dm.decided(chat.turnId, "hi");
    const asked = await askedFor(dm, "look into it");
    const inSlack = await dm.writeInSlack("from Slack");
    const under = await dm.writeInSlack("a reply under it", inSlack.ts);

    const read = await talkOf(dm);
    expect(
      read.items.map((item) =>
        item.kind === "message"
          ? [item.id, item.topic_id, item.threads]
          : item.kind,
      ),
    ).toEqual([
      [
        older.messageId,
        older.topicId,
        [{ topic_id: older.topicId, placed_by: null }],
      ],
      [chat.receipt.inputId, chat.receipt.topicId, []],
      [
        asked.messageId,
        chat.receipt.topicId,
        [{ topic_id: asked.topicId, placed_by: "agent" }],
      ],
      [
        inSlack.messageId,
        chat.receipt.topicId,
        [{ topic_id: under.topicId, placed_by: null }],
      ],
    ]);
    expect(read.topic_id).toBe(chat.receipt.topicId);
    expect(read.in_slack?.url).toEndWith(dm.channelId);
    // Slack's text of the talk is read in the DM itself, not in a thread.
    expect(linesOf(read)[3]).not.toBe(inSlack.ts);
  });

  test("tells what a thread's work answered the talk with, and nothing of what was asked in the thread", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "look into it");
    await ended(asked.sessionId, 1, "Found two.");
    await work.saidInThread(dm, asked.sessionId, "and the third?");
    await ended(asked.sessionId, 2, "Only in the thread.");
    // It failed, and what ran in its place is the answer.
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, asked_sequence, ended_at)
       VALUES ($1, 3, 'go on', 'failed', 1, now()),
         ($1, 4, 'go on', 'queued', 1, NULL)`,
      [asked.sessionId],
    );
    await ended(asked.sessionId, 4, "Found three.");
    expect(linesOf(await talkOf(dm))).toEqual([
      "look into it",
      "> Found two.",
      "> Found three.",
    ]);
  });

  test("gives the files a thread's work handed over with the answer they came with, words or none", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "make a table");
    await ended(asked.sessionId, 1, "");
    await handedOver(asked.sessionId, 1, "out/table.csv");
    await work.saidInThread(dm, asked.sessionId, "and a picture");
    await ended(asked.sessionId, 2, "Here.");
    await handedOver(asked.sessionId, 2, "only-in-the-thread.png");
    expect(
      (await talkOf(dm)).items.flatMap((item) =>
        item.kind === "answer"
          ? [[item.text, item.sent_files?.map(({ path }) => path)]]
          : [],
      ),
    ).toEqual([[null, ["out/table.csv"]]]);
  });

  test("tells of work left running what could not wait and its end, never news on the way", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "build it");
    await ended(asked.sessionId, 1, "Building.");
    // Its worker still runs it, and nothing is saved.
    await client.query(
      `UPDATE sessions s SET checkpoint_pending_reason = 'background_writer',
         checkpoint_pending_attempt_id = (SELECT attempt_id FROM turns t
           WHERE t.session_id = s.id AND t.sequence = 1)
       WHERE s.id = $1`,
      [asked.sessionId],
    );
    const on = { running: true, failed: false };
    await work.saidAfter(asked.sessionId, 1, "Halfway.", on);
    await work.saidAfter(asked.sessionId, 1, "A shard failed.", {
      ...on,
      failed: true,
    });
    await work.saidAfter(asked.sessionId, 1, "Nearly.", on);
    const told = ["build it", "> Building.", "> A shard failed."];
    expect(linesOf(await talkOf(dm))).toEqual(told);
    await work.saidAfter(asked.sessionId, 1, "Built.", {
      running: false,
      failed: false,
    });
    expect(linesOf(await talkOf(dm))).toEqual([...told, "> Built."]);
  });

  test("tells all that was held of work that was stopped as one answer cut short, though the next turn was cancelled", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "build it");
    await ended(asked.sessionId, 1, "Building.");
    await client.query(
      `UPDATE sessions s SET checkpoint_pending_reason = 'background_writer',
         checkpoint_pending_attempt_id = (SELECT attempt_id FROM turns t
           WHERE t.session_id = s.id AND t.sequence = 1)
       WHERE s.id = $1`,
      [asked.sessionId],
    );
    const on = { running: true, failed: false };
    await work.saidAfter(asked.sessionId, 1, "Halfway.", on);
    await work.saidAfter(asked.sessionId, 1, "Nearly.", on);
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id, ended_at)
       SELECT session_id, 2, 'how is it?', 'cancelled', attempt_id, now()
       FROM turns WHERE session_id = $1 AND sequence = 1`,
      [asked.sessionId],
    );
    expect(linesOf(await talkOf(dm))).toEqual(["build it", "> Building."]);
    await client.query(
      `INSERT INTO checkpoints (session_id, revision, manifest_ref,
         manifest_sha256, committed_at)
       VALUES ($1, 1, 'ref', 'sha', now() + interval '1 second')`,
      [asked.sessionId],
    );
    const { items } = await talkOf(dm);
    expect(
      items.flatMap((item) =>
        item.kind === "answer" && item.turn_id === "1"
          ? [[item.text, item.status]]
          : [],
      ),
    ).toEqual([
      ["Building.", "completed"],
      ["Halfway.\n\nNearly.", "interrupted"],
    ]);

    // What it says of work begun since is an answer of its own.
    await client.query(
      `UPDATE events SET created_at = now() - interval '1 minute'
       WHERE session_id = $1`,
      [asked.sessionId],
    );
    await client.query(
      `UPDATE checkpoints SET committed_at = now() - interval '30 seconds'
       WHERE session_id = $1`,
      [asked.sessionId],
    );
    await work.saidAfter(asked.sessionId, 1, "Again.", on);
    await client.query(
      `INSERT INTO checkpoints (session_id, revision, manifest_ref,
         manifest_sha256, committed_at)
       VALUES ($1, 2, 'ref', 'sha', now() + interval '1 second')`,
      [asked.sessionId],
    );
    expect(
      linesOf(await talkOf(dm)).filter((line) =>
        /Halfway|Again/.test(line ?? ""),
      ),
    ).toEqual(["> Halfway.\n\nNearly.", "> Again."]);
  });

  test("tells what was held of work that is over though a turn of the thread's own answered since, or told its whole result there", async () => {
    const dm = await world.person({ linked: false });
    const inThread = async (then: (sessionId: string) => Promise<unknown>) => {
      const asked = await askedFor(dm, "build it");
      await ended(asked.sessionId, 1, "Building.");
      await work.saidAfter(asked.sessionId, 1, "Built.", {
        running: true,
        failed: false,
      });
      await work.saidInThread(dm, asked.sessionId, "how is it?");
      await ended(asked.sessionId, 2, "It is built.");
      // The same engine had both turns.
      for (const table of ["events", "turns"]) {
        await client.query(
          `UPDATE ${table} SET attempt_id = $2,
             ${table === "events" ? "source_sequence = id" : "sequence = sequence"}
           WHERE session_id = $1`,
          [asked.sessionId, `att-both-${asked.sessionId}`],
        );
      }
      await then(asked.sessionId);
      await client.query(
        `INSERT INTO checkpoints (session_id, revision, manifest_ref,
           manifest_sha256, committed_at)
         VALUES ($1, 1, 'ref', 'sha', now() + interval '1 second')`,
        [asked.sessionId],
      );
      return (await talkOf(dm)).items.flatMap((item) =>
        item.kind === "answer" && item.session_id === asked.sessionId
          ? [item.text]
          : [],
      );
    };
    expect(await inThread(async () => {})).toEqual(["Building.", "Built."]);
    expect(
      await inThread((sessionId) =>
        work.saidAfter(sessionId, 2, "All of it passed.", {
          running: false,
          failed: false,
        }),
      ),
    ).toEqual(["Building.", "Built."]);
  });

  test("tells what a thread's work said on its own after its turn, each once, and nothing after a turn of the thread's own", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "build it");
    await ended(asked.sessionId, 1, "Building.");
    await work.saidAfter(asked.sessionId, 1, "Built.");
    await work.saidAfter(asked.sessionId, 1, null);
    await work.saidAfter(asked.sessionId, 1, "And tested.");
    await work.saidInThread(dm, asked.sessionId, "and the docs?");
    await ended(asked.sessionId, 2, "In a while.");
    await work.saidAfter(asked.sessionId, 2, "Docs built.");
    const read = await talkOf(dm);
    const { items } = read;
    expect(linesOf(read)).toEqual([
      "build it",
      "> Building.",
      "> Built.",
      "> And tested.",
    ]);
    expect(new Set(items.map(({ id }) => id)).size).toBe(4);
    expect(items[2]).toMatchObject({
      topic_id: asked.topicId,
      session_id: asked.sessionId,
      turn_id: "1",
      status: "completed",
    });
  });

  test("tells what a thread's work asks the person, open while it waits", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "look into it");
    const { requestId } = await asks(db, asked.sessionId, QUESTION);
    const open = (await talkOf(dm)).items[1];
    expect(open).toMatchObject({
      kind: "request",
      request_id: requestId,
      session_id: asked.sessionId,
      asks: "question",
      open: true,
    });
    await client.query(
      "UPDATE pending_requests SET expires_at = now() WHERE request_id = $1",
      [requestId],
    );
    expect((await talkOf(dm)).items[1]).toMatchObject({ open: false });
  });

  test("waits for no answer in work that takes none, its first message deleted", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "look into it");
    await asks(db, asked.sessionId, QUESTION);
    expect((await talkOf(dm)).items[1]).toMatchObject({ open: true });
    await client.query(
      "UPDATE sessions SET source_deleted_at = now() WHERE id = $1",
      [asked.sessionId],
    );
    expect((await talkOf(dm)).items[1]).toMatchObject({ open: false });
  });

  test("leaves what the work asks about a message of the thread to the thread", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "look into it");
    const { requestId } = await asks(db, asked.sessionId, PERMISSION);
    expect(linesOf(await talkOf(dm))).toEqual(["look into it", "? permission"]);
    await work.saidInThread(dm, asked.sessionId, "and the third?");
    await client.query(
      `UPDATE pending_requests SET turn_id =
         (SELECT id FROM turns WHERE session_id = $1 AND sequence = 2)
       WHERE request_id = $2`,
      [asked.sessionId, requestId],
    );
    expect(linesOf(await talkOf(dm))).toEqual(["look into it"]);
  });

  test("asks for the files and the later words of all its threads at once, each kept to its own", async () => {
    const dm = await world.person({ linked: false });
    let sent = 0;
    const counted = createPostgresDmTalkReadStore(
      drizzle(client, {
        schema,
        logger: { logQuery: () => void sent++ },
      }) as unknown as Database,
    );
    const worked = async (name: string) => {
      const { sessionId } = await askedFor(dm, name);
      await ended(sessionId, 1, `${name} done`);
      await handedOver(sessionId, 1, `${name}.csv`);
      await work.saidAfter(sessionId, 1, `${name} built`);
      await work.saidAfter(sessionId, 1, `${name} tested`);
    };
    const read = async () => {
      const { items } = await talkOf(dm);
      const [conversation] = await db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.personUserId, dm.userId));
      if (conversation === undefined) throw new Error("no DM");
      sent = 0;
      await counted.talk({
        workspaceId: world.workspaceId,
        conversationId: conversation.id as ConversationId,
        cursor: undefined,
        limit: 50,
      });
      return {
        sent,
        // Two of one millisecond stand in either order.
        answers: items
          .flatMap((item) =>
            item.kind === "answer"
              ? [
                  [
                    item.text,
                    ...(item.sent_files ?? []).map(({ path }) => path),
                  ].join(": "),
                ]
              : [],
          )
          .sort(),
      };
    };
    const answersOf = (name: string) => [
      `${name} built`,
      `${name} done: ${name}.csv`,
      `${name} tested`,
    ];
    await worked("a");
    const one = await read();
    expect(one.answers).toEqual(answersOf("a"));
    for (const name of ["b", "c", "d"]) await worked(name);
    expect(await read()).toEqual({
      sent: one.sent,
      answers: ["a", "b", "c", "d"].flatMap(answersOf),
    });
  });

  test("pages back through messages and answers with none lost or twice", async () => {
    const dm = await world.person({ linked: false });
    for (const text of ["one", "two"]) {
      const { sessionId } = await askedFor(dm, text);
      await ended(sessionId, 1, `${text} done`);
    }
    const whole = linesOf(await talkOf(dm));
    expect(whole).toHaveLength(4);
    const paged: typeof whole = [];
    let cursor: string | undefined;
    do {
      const page = await talkOf(dm, { limit: 1, ...(cursor && { cursor }) });
      paged.unshift(...linesOf(page));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(paged).toEqual(whole);
    await expect(talkOf(dm, { cursor: "forged" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });
});

describe("a DM's threads", () => {
  test("come last once their work takes no more messages, while it is not still running", async () => {
    const dm = await world.person({ linked: false });
    const rests = await askedFor(dm, "rests");
    const over = await askedFor(dm, "over");
    const winding = await askedFor(dm, "winding down");
    for (const { sessionId } of [rests, over])
      await ended(sessionId, 1, "done");
    await client.query(
      "UPDATE sessions SET admission_state = 'closed' WHERE id = $1",
      [over.sessionId],
    );
    await client.query(
      "UPDATE sessions SET admission_state = 'stopping' WHERE id = $1",
      [winding.sessionId],
    );
    const first = await threadsOf(dm, { limit: 2 });
    const rest = await threadsOf(dm, {
      limit: 2,
      cursor: first.next_cursor ?? undefined,
    });
    expect(
      [...first.items, ...rest.items].map(({ id, group }) => [id, group]),
    ).toEqual([
      [winding.topicId, "working"],
      [rests.topicId, "resting"],
      [over.topicId, "ended"],
    ]);
  });

  test("stand as waiting, working and resting, the latest first, across pages", async () => {
    const dm = await world.person({ linked: false });
    const rested = await askedFor(dm, "rested");
    const waits = await askedFor(dm, "waits");
    const works = await askedFor(dm, "works");
    const later = await askedFor(dm, "rested later");
    await asks(db, waits.sessionId, QUESTION);
    await ended(rested.sessionId, 1, "done");
    await client.query(
      "UPDATE sessions SET updated_at = now() - interval '1 day' WHERE id = $1",
      [rested.sessionId],
    );
    await client.query(
      "UPDATE conversation_topics SET created_at = now() - interval '2 days' WHERE id = $1",
      [rested.topicId],
    );
    await ended(later.sessionId, 1, "done");

    const { items } = await threadsOf(dm);
    expect(
      items.map(({ id, group, session, first_message }) => [
        id,
        group,
        session?.status,
        first_message?.preview,
      ]),
    ).toEqual([
      [waits.topicId, "waiting", "needs_input", "waits"],
      [works.topicId, "working", "queued", "works"],
      [later.topicId, "resting", "idle", "rested later"],
      [rested.topicId, "resting", "idle", "rested"],
    ]);
    // As the session's own list has it, which kind of answer it waits for.
    expect(items.map(({ session }) => session?.awaiting)).toEqual([
      ["question"],
      [],
      [],
      [],
    ]);
    await client.query(
      "UPDATE turns SET status = 'failed', terminal_reason = 'worker_gone' WHERE session_id = $1",
      [rested.sessionId],
    );
    expect(
      (await threadsOf(dm)).items.map(
        ({ session }) => session?.last_turn_cut_off,
      ),
    ).toEqual([false, false, false, true]);
    expect(items[0]?.from_talk).toEqual([
      {
        turn_id: "1",
        message_id: waits.messageId,
        moved: false,
        undo_turn_id: null,
      },
    ]);

    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await threadsOf(dm, { limit: 1, ...(cursor && { cursor }) });
      paged.push(...page.items.map(({ id }) => id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(paged).toEqual(items.map(({ id }) => id));
    await expect(threadsOf(dm, { cursor: "forged" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });
});

test("a thread begun in Slack with no work is called by the words it began with, and by none once they are deleted", async () => {
  const dm = await world.person();
  const [kept, gone] = [world.nextTs(), world.nextTs()];
  const first = await dm.writeInSlack("under one", kept);
  const second = await dm.writeInSlack("under another", gone);
  const names = async () =>
    new Map(
      (await threadsOf(dm)).items.map(({ id, first_message }) => [
        id,
        [first_message?.source, first_message?.preview],
      ]),
    );
  expect(await names()).toEqual(
    new Map([
      [second.topicId, ["slack", gone]],
      [first.topicId, ["slack", kept]],
    ]),
  );
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: world.workspaceId,
    teamId: world.teamId,
    channelId: dm.channelId,
    ts: gone,
    at: new Date(),
  });
  expect(await names()).toEqual(
    new Map([
      [second.topicId, ["slack", null]],
      [first.topicId, ["slack", kept]],
    ]),
  );
});

test("a thread whose message written on the web has no words left is not one begun in Slack", async () => {
  const dm = await world.person({ linked: false });
  const asked = await askedFor(dm, "sort the tickets");
  const first = async () => (await threadsOf(dm)).items[0]?.first_message;
  expect(await first()).toMatchObject({ source: "web" });
  // As one written before there was a talk: its turn is the thread's own.
  await client.query(
    "UPDATE conversation_turns SET topic_id = $2 WHERE id = $1",
    [asked.turnId, asked.topicId],
  );
  await client.query(
    `UPDATE conversation_inputs SET body = '', conversation_turn_id = NULL,
       body_sha256 = NULL, slack_team_id = $2, slack_channel_id = $3,
       slack_ts = $4 WHERE id = $1`,
    [asked.messageId, world.teamId, dm.channelId, world.nextTs()],
  );
  expect(await first()).toBeNull();
});

test("work a person stopped by denying a call is told apart from work stopped otherwise", async () => {
  const dm = await world.person({ linked: false });
  const [denied, stopped] = [
    await askedFor(dm, "push it"),
    await askedFor(dm, "build it"),
  ];
  const stops = (sessionId: string, reason: string) =>
    client.query(
      `UPDATE turns SET status = 'interrupted', terminal_reason = $2,
         ended_at = now() WHERE session_id = $1`,
      [sessionId, reason],
    );
  await stops(denied.sessionId, TURN_REQUEST_DENIED_REASON);
  await stops(stopped.sessionId, "interrupted");
  const deniedOf = new Map(
    (await talkOf(dm)).items.flatMap((item) =>
      item.kind === "answer" ? [[item.topic_id, item.denied] as const] : [],
    ),
  );
  expect(deniedOf.size).toBe(2);
  expect(deniedOf.get(denied.topicId)).toBe(true);
  expect(deniedOf.get(stopped.topicId)).toBeUndefined();
});

test("a DM's thread works for as long as work runs behind its turn, and rests by itself after", async () => {
  const dm = await world.person({ linked: false });
  const { sessionId } = await askedFor(dm, "watch the build");
  await ended(sessionId, 1, "I am watching it.");
  await leavesWork(db, sessionId);
  const stands = async () =>
    (await threadsOf(dm)).items.map(({ group, session }) => [
      group,
      session?.state,
      session?.background_work,
    ]);

  expect(await stands()).toEqual([
    ["working", "background", { turn_id: "1", stopping: false }],
  ]);
  await client.query(
    "UPDATE sessions SET checkpoint_pending_reason = NULL, checkpoint_pending_attempt_id = NULL WHERE id = $1",
    [sessionId],
  );
  expect(await stands()).toEqual([["resting", "idle", null]]);
});

test("a thread with no work works while its turn does, and is then the last one something happened in", async () => {
  const dm = await world.person();
  const thread = world.nextTs();
  const first = await dm.writeInSlack("first", thread);
  await dm.decided(first.turnId, "Yes.");
  const second = await dm.writeInSlack("second", world.nextTs());
  await dm.decided(second.turnId, "No.");
  const stands = async () =>
    (await threadsOf(dm)).items.map(({ id, group }) => [id, group]);
  expect(await stands()).toEqual([
    [second.topicId, "resting"],
    [first.topicId, "resting"],
  ]);
  const again = await dm.writeInSlack("once more", thread);
  expect(await stands()).toEqual([
    [first.topicId, "working"],
    [second.topicId, "resting"],
  ]);
  await dm.decided(again.turnId, "Done.");
  expect(await stands()).toEqual([
    [first.topicId, "resting"],
    [second.topicId, "resting"],
  ]);
});

describe("[보안] a DM's talk and threads", () => {
  test("are its person's alone", async () => {
    const mine = await world.person({ linked: false });
    const other = await world.person({ linked: false });
    const asked = await askedFor(other, "my own secret plan");
    await ended(asked.sessionId, 1, "kept to us");
    const own = await askedFor(mine, "mine");
    expect(linesOf(await talkOf(mine))).toEqual(["mine"]);
    expect(
      (await threadsOf(mine)).items.map((item) => item.first_message?.preview),
    ).toEqual(["mine"]);

    // Asked for alone, by the thread or by its session.
    await askedFor(mine, "another");
    const alone = async (of: { topicId: string; sessionId: string }) => {
      const topic_id = of.topicId as ConversationTopicId;
      const session_id = of.sessionId as SessionId;
      return [
        ...(await threadsOf(mine, { topic_id })).items,
        ...(await threadsOf(mine, { session_id })).items,
      ].map((item) => item.id as string);
    };
    expect(await alone(own)).toEqual([own.topicId, own.topicId]);
    expect(await alone(asked)).toEqual([]);
  });

  test("tell nothing of work their person may not see", async () => {
    const dm = await world.person({ linked: false });
    const asked = await askedFor(dm, "look into it");
    await ended(asked.sessionId, 1, "Found two.");
    await client.query("UPDATE sessions SET title = 'two' WHERE id = $1", [
      asked.sessionId,
    ]);
    const someone = await world.person({ linked: false });
    // The work is another person's now.
    await client.query(
      `UPDATE sessions SET created_by_user_id = $2, parent_conversation_id = $3
       WHERE id = $1`,
      [asked.sessionId, someone.userId, someone.conversationId],
    );
    expect(linesOf(await talkOf(dm))).toEqual(["look into it"]);
    expect((await threadsOf(dm)).items).toMatchObject([
      { id: asked.topicId, group: "resting", session: null, from_talk: [] },
    ]);
  });

  test("name a routine only to who is inside its agent", async () => {
    const dm = await world.person({ linked: false });
    const { sessionId } = await askedFor(dm, "look into it");
    await client.query(
      `UPDATE sessions SET title = 'morning check',
         requester_kind = 'routine', requester_id = $2 WHERE id = $1`,
      [sessionId, randomUUID()],
    );
    const titles = async () =>
      (await threadsOf(dm)).items.map((item) => item.session?.title);
    expect(await titles()).toEqual([null]);
    await joinFixtureTeam(db, world.workspaceId, dm.userId, "member");
    expect(await titles()).toEqual(["morning check"]);
  });

  test("tell nothing of a thread an owner hid, nor the message that went there", async () => {
    const dm = await world.person({ linked: false });
    const kept = await dm.writeOnWeb("hello");
    await dm.decided(kept.turnId, "hi");
    const asked = await askedFor(dm, "look into the leak");
    await ended(asked.sessionId, 1, "The leak is there.");
    let hiddenId = "";
    const told = await toldBy(async () => {
      hiddenId = await hiddenBy(db, world, dm.caller, asked.topicId);
    });
    expect(told).toEqual([talkWord(dm)]);
    const read = await talkOf(dm);
    expect(linesOf(read)).toEqual(["hello"]);
    expect(read.hidden_topics.map((each) => each.topic_id)).toEqual([
      asked.topicId,
    ]);
    expect((await threadsOf(dm)).items).toEqual([]);
    const messages = await service().listMessages(callerOf(dm), world.agentId, {
      limit: 50,
    });
    expect(messages.messages.map((message) => message.body)).toEqual(["hello"]);
    const hiding = createPostgresConversationHiding(db, "disabled");
    expect(
      await toldBy(() =>
        hiding.restore({ ...actIn(world, dm.caller), hiddenId }),
      ),
    ).toEqual([talkWord(dm)]);
    expect(linesOf(await talkOf(dm))).toHaveLength(3);
  });

  test("keep back the answer to a message deleted in Slack", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    const { ts } = await dm.mirrored(receipt.inputId);
    await dm.askedForWork(turnId);
    await work.effects(dm).spawn(turnId);
    const [thread] = await work.threadsOf(dm);
    const sessionId = thread?.session_id ?? "";
    await ended(sessionId, 1, "Found two.");
    await handedOver(sessionId, 1, "out/two.csv");
    await work.saidAfter(sessionId, 1, "Found a third.");
    expect((await talkOf(dm)).items.at(-1)).toMatchObject({
      text: "Found a third.",
    });
    expect((await talkOf(dm)).items.at(-2)).toMatchObject({
      text: "Found two.",
      sent_files: [{ path: "out/two.csv", state: "preparing" }],
    });
    expect(
      await toldBy(() =>
        createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: world.workspaceId,
          teamId: world.teamId,
          channelId: dm.channelId,
          ts,
          at: new Date(),
        }),
      ),
    ).toEqual([talkWord(dm)]);
    const answer = (await talkOf(dm)).items.at(-1);
    expect(answer).toMatchObject({ kind: "answer", text: null });
    expect(answer).not.toHaveProperty("sent_files");
  });

  test("say that a message written in Slack is deleted as soon as Slack said so", async () => {
    const dm = await world.person();
    const { ts } = await dm.writeInSlack("from Slack");
    await dm.writeInSlack("another");
    const states = async () =>
      (await talkOf(dm)).items.map(
        (item) => item.kind === "message" && item.body_state,
      );
    expect(await states()).toEqual([null, null]);
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      teamId: world.teamId,
      channelId: dm.channelId,
      ts,
      at: new Date(),
    });
    expect(await states()).toEqual(["deleted", null]);
  });

  test("are told of once an answer rests on a post of another channel that Slack deleted", async () => {
    const dm = await world.person({ linked: false });
    const { turnId } = await dm.writeOnWeb("what is new?");
    const post = {
      teamId: world.teamId,
      channelId: "C0OTHER",
      ts: world.nextTs(),
    };
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turnId,
      [{ inputId: null, place: post }],
      [],
    );
    await dm.decided(turnId, "read of it elsewhere");
    const deleted = { workspaceId: world.workspaceId, at: new Date(), ...post };
    const marks = createPostgresSlackSourceMarkStore(db);
    expect(await toldBy(() => marks.markDeleted(deleted))).toEqual([
      talkWord(dm),
    ]);
  });

  test("[보안] keep back the files of a thread whose first message is deleted in Slack", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const first = await dm.writeOnWeb("look into it");
    const { ts } = await dm.mirrored(first.receipt.inputId);
    await dm.askedForWork(first.turnId);
    await work.effects(dm).spawn(first.turnId);
    const [thread] = await work.threadsOf(dm);
    const sessionId = thread?.session_id ?? "";
    const more = await dm.writeOnWeb("and the third?");
    await dm.askedForWork(more.turnId, sessionId);
    await work.effects(dm).route(more.turnId);
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      teamId: world.teamId,
      channelId: dm.channelId,
      ts,
      at: new Date(),
    });
    await ended(sessionId, 2, "Found three.");
    await handedOver(sessionId, 2, "out/three.csv");
    const answer = (await talkOf(dm)).items.find(
      (item) => item.kind === "answer" && item.turn_id === "2",
    );
    expect(answer).toMatchObject({
      text: "Found three.",
      files_withheld: "session_request",
    });
    expect(answer).not.toHaveProperty("sent_files");
  });
});

test("a Slack message of the talk, in no thread, may go to the DM's own tasks, and to none of another DM's; one from the web to any its person alone sees", async () => {
  const dm = await world.person();
  await dm.writeInSlack("so the DM is known");
  const asked = await dm.writeOnWeb("look into it");
  await dm.mirrored(asked.receipt.inputId);
  await dm.askedForWork(asked.turnId);
  await work.effects(dm).spawn(asked.turnId);
  const [thread] = await work.threadsOf(dm);
  const { turnId, topicId } = await dm.writeInSlack("how is it going?");
  const store = createPostgresConversationReadToolStore(db);
  const tasks = async (of = turnId) => {
    const turn = await store.toolTurn(of);
    if (turn === null) throw new Error("no turn");
    const open = await store.openTasks({
      turn,
      viewer: {
        userId: dm.userId,
        apiKeyId: null,
        agentIds: [],
        privateChannels: [],
      },
      limit: 20,
    });
    return open.map((task) => String(task.sessionId));
  };
  expect(await tasks()).toEqual([thread?.session_id ?? "no work"]);
  // The person's Slack account is another one now, and so is its DM.
  await client.query(
    "UPDATE conversation_topics SET slack_channel_id = 'D0OTHER' WHERE id = $1",
    [topicId],
  );
  expect(await tasks()).toEqual([]);

  const onWeb = await dm.writeOnWeb("and now?");
  expect(await tasks(onWeb.turnId)).toEqual([thread?.session_id ?? "no work"]);
  await client.query(
    "UPDATE session_shares SET scope = 'workspace' WHERE session_id = $1",
    [thread?.session_id],
  );
  expect(await tasks(onWeb.turnId)).toEqual([]);
});
