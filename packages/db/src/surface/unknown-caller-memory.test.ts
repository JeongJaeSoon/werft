// What a session may keep in the memory of members after one not known to be
// a member called for work it heard of: still none once that work's content is
// gone, or where it heard of it in the talk.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { keptTurnRequest } from "../conversations/conversation-turn-queue.ts";
import { createPostgresTalkFoldStore } from "../conversations/topic-summaries.ts";
import {
  anyHeardUnknown,
  createWorkReadStoreWith,
  takeWords,
} from "../conversations/work-reads.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { outsiderBefore } from "../sessions/attempt-requesters.ts";
import { memorySince } from "../sessions/memory-turns.ts";
import { cleanedUp, deletionDone } from "../testing/cleaned-sessions.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { deletedBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { createPostgresMentionStore } from "./github-work.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;
const LINKED = 55;
const UNKNOWN = 31;
let number = 100;

/** The comment that called for the session's work: of the turn alone, or noted
 * with where its work is as the pass that takes it does. */
async function calledFor(sessionId: string, writer = UNKNOWN, noted = false) {
  number += 1;
  await createPostgresMentionStore(db).take(
    {
      workspaceId: world.workspaceId,
      repositoryId: "acme/api",
      githubRepositoryId: 77,
      number,
      source: "comment",
      commentId: number,
    } as never,
    { id: writer, login: "mina", isBot: false },
    { at: new Date(), headSha: null, base: null },
  );
  await client.query(
    `UPDATE turns t SET requester_auth = jsonb_build_object(
       'method', 'github_mention', 'mention_id', m.id,
       'root', jsonb_build_object('mention_id', m.id,
         'requester_kind', t.requester_kind, 'requester_id', t.requester_id,
         'requester_auth', t.requester_auth, 'via', '[]'::jsonb))
     FROM github_mentions m WHERE t.session_id = $1 AND m.number = $2`,
    [sessionId, number],
  );
  if (!noted) return;
  await client.query(
    "UPDATE github_mentions SET session_id = $1, turn_sequence = 1 WHERE number = $2",
    [sessionId, number],
  );
}

const linked = (dm: Dm, account = LINKED) =>
  client.query(
    `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
       external_tenant, external_user_id, status, verified_via, verified_at)
     VALUES (gen_random_uuid(), $1, $2, 'github', 'github.com', $3, 'active',
       'oauth', now())`,
    [world.workspaceId, dm.userId, String(account)],
  );

/** A thread of the DM whose work came to something. */
async function thread(dm: Dm, text: string, came = "done") {
  const asked = await work.askedFor(dm, text);
  await work.ended(asked.sessionId, 1, came);
  return asked;
}

const keeps = async (sessionId: string) =>
  !(await outsiderBefore(db, sessionId, null, "for_memory"));
const marks = async (sessionId: string) =>
  (
    await client.query<{ caller_unknown: boolean | null }>(
      "SELECT caller_unknown FROM turns WHERE session_id = $1 ORDER BY sequence",
      [sessionId],
    )
  ).rows.map((row) => row.caller_unknown);

test.each(["cleaned up", "deleted"] as const)(
  "[보안] a thread told of work one not known called for keeps nothing once that work is %s, one opened after that is given none of it does, and the fact alone is left",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const word = `w${randomUUID()}`;
    const first = await thread(dm, "make a form", word);
    await calledFor(first.sessionId);
    const next = await thread(dm, "go on");
    const beside = await thread(dm, "and this");
    expect(await keeps(next.sessionId)).toBe(false);
    if (how === "cleaned up") await cleanedUp(db, first.sessionId);
    else {
      await deletionDone(db, await deletedBy(db, world, owner, first.topicId));
      expect(await rowsHolding(db, word)).toEqual({});
    }
    expect(await keeps(next.sessionId)).toBe(false);
    const { rows } = await client.query(
      `SELECT requester_auth, text_authors, talk_before, caller_unknown
       FROM turns WHERE session_id = $1`,
      [first.sessionId],
    );
    expect(rows).toEqual([
      {
        requester_auth: null,
        text_authors: null,
        talk_before: null,
        caller_unknown: true,
      },
    ]);
    // One opened now is given none of it, nor what came of the threads that were.
    const later = await thread(dm, "and then");
    expect(await keeps(later.sessionId)).toBe(true);
    await cleanedUp(db, next.sessionId);
    expect(await marks(next.sessionId)).toEqual([true]);
    expect(await keeps(beside.sessionId)).toBe(false);
    expect(await keeps(later.sessionId)).toBe(true);
  },
);

test("[보안] a thread told of work whose thread is cleaned up keeps what it may where its caller is a member, or nobody called", async () => {
  const dm = await world.person({ linked: false });
  await linked(dm);
  const asked = await thread(dm, "make a form");
  const called = await thread(dm, "make another");
  await calledFor(called.sessionId, LINKED);
  const next = await thread(dm, "go on");
  for (const one of [asked, called]) {
    await cleanedUp(db, one.sessionId);
    expect(await marks(one.sessionId)).toEqual([null]);
  }
  expect(await keeps(next.sessionId)).toBe(true);
  await cleanedUp(db, next.sessionId);
  expect(await marks(next.sessionId)).toEqual([null]);
});

test("[보안] who called for the work of a thread cleaned up is read from the thread's comments, whichever of its turns they go on for now", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId, UNKNOWN, true);
  const next = await thread(dm, "go on");
  await cleanedUp(db, first.sessionId);
  await client.query(
    "UPDATE turns SET caller_unknown = NULL WHERE session_id = $1",
    [first.sessionId],
  );
  expect(await keeps(next.sessionId)).toBe(false);
  await client.query(
    "UPDATE github_mentions SET turn_sequence = 2 WHERE session_id = $1",
    [first.sessionId],
  );
  expect(await keeps(next.sessionId)).toBe(false);
  // A comment taken after the thread was told of the work did not call for it.
  await client.query(
    "UPDATE github_mentions SET received_at = now() + interval '1 hour' WHERE session_id = $1",
    [first.sessionId],
  );
  expect(await keeps(next.sessionId)).toBe(true);
});

test("[보안] of work a comment called for, a later turn of its thread that nobody called for is not", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId, UNKNOWN, true);
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*) AS n FROM turns t JOIN github_mentions m
       ON m.session_id = t.session_id WHERE t.session_id = $1`,
    [first.sessionId],
  );
  expect(Number(rows[0]?.n)).toBe(1);
  await client.query(
    "UPDATE turns SET requester_auth = NULL WHERE session_id = $1",
    [first.sessionId],
  );
  await client.query(
    "UPDATE github_mentions SET turn_sequence = 2 WHERE session_id = $1",
    [first.sessionId],
  );
  const next = await thread(dm, "go on");
  expect(await keeps(next.sessionId)).toBe(true);
});

test("[보안] one whose GitHub account is linked and whom Slack has not confirmed to be a member counts as not known, before and after the thread is cleaned up", async () => {
  const dm = await world.person({ linked: false });
  const caller = await world.person({ linked: true });
  const account = 7002;
  await linked(caller, account);
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId, account);
  const next = await thread(dm, "go on");
  expect(await keeps(next.sessionId)).toBe(false);
  await cleanedUp(db, first.sessionId);
  expect(await marks(first.sessionId)).toEqual([true]);
  expect(await keeps(next.sessionId)).toBe(false);
});

test("[보안] work handed on and called for by one not known keeps the giver from memory once it is cleaned up", async () => {
  const dm = await world.person({ linked: false });
  const giver = await thread(dm, "have it made");
  const receiver = await thread(
    await world.person({ linked: false }),
    "make it",
  );
  await calledFor(receiver.sessionId);
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
       receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
       asked_by_user_id, person_wrote_at, state, receiver_session_id, opened_at,
       ended_at, end_reason, end_told_at)
     VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 1, 'k', $5, now(), 'ended', $4,
       now(), now(), 'done', now())`,
    [
      world.workspaceId,
      world.agentId,
      giver.sessionId,
      receiver.sessionId,
      dm.userId,
    ],
  );
  await client.exec("SET session_replication_role = origin");
  // Told of it as it goes on.
  await work.saidInThread(dm, giver.sessionId, "what came of it?");
  await client.query(
    "UPDATE turns SET attempt_id = 'a2' WHERE session_id = $1 AND sequence = 2",
    [giver.sessionId],
  );
  expect(await keeps(giver.sessionId)).toBe(false);
  await cleanedUp(db, receiver.sessionId);
  expect(await marks(receiver.sessionId)).toEqual([true]);
  expect(await keeps(giver.sessionId)).toBe(false);
});

/** One of the agent's team, writing in its talk with the team. */
async function onTeam() {
  const { userId } = await world.person({ linked: false });
  await joinFixtureTeam(db, world.workspaceId, userId, "member");
  return (await world.inTeamTalk(userId)) as unknown as Dm;
}

const reads = () =>
  createWorkReadStoreWith(db, slackSessionPlaceParticipation as never);

/** The talk's turn looks work up, and is given what it came to. */
const looksUp = async (turnId: ConversationTurnId, sessionId: string) =>
  expect(
    await reads().keepForTurn(turnId, [
      { id: sessionId, channels: [], sources: [] },
    ] as never),
  ).toBe(true);

/** What a turn of the talk that starts anew is given. */
async function givenTo(dm: Dm, turnId: ConversationTurnId) {
  const { rows } = await client.query<{ topic_id: ConversationTopicId }>(
    "SELECT topic_id FROM conversation_turns WHERE id = $1",
    [turnId],
  );
  const context = await createPostgresTopicTurnContexts(
    db,
    async () => "internal",
  ).assemble(
    {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId: dm.conversationId,
      topicId: rows[0]?.topic_id as ConversationTopicId,
    },
    {
      instructions: "",
      turnId,
      current: {
        inputId: null,
        body: "x",
        sources: [],
        receivedAt: new Date(),
      },
    },
  );
  if (context.outcome !== "assembled") throw new Error(context.outcome);
  return context.text;
}

/** Work one not known called for, three later threads of the DM past it. */
async function pastWork(dm: Dm, word: string) {
  const first = await work.askedFor(dm, "make a form");
  const others = [];
  for (const n of [1, 2, 3]) others.push(await work.askedFor(dm, `other ${n}`));
  await work.ended(first.sessionId, 1, word);
  await calledFor(first.sessionId);
  for (const { sessionId } of others) await work.ended(sessionId, 1, "done");
  return first;
}

const firstTurn = async (sessionId: string) =>
  (
    await client.query<{ message: string; talk: unknown }>(
      "SELECT message, talk_before AS talk FROM turns WHERE session_id = $1 AND sequence = 1",
      [sessionId],
    )
  ).rows[0];

/** A thread a turn of the talk opens with `draft`, after `before` in it. */
async function opened(
  dm: Dm,
  draft: { goal: string; doneWhen: string },
  before: (turnId: ConversationTurnId) => Promise<unknown>,
  askedBack?: string,
) {
  const { receipt, turnId } = await dm.writeOnWeb(
    askedBack === undefined ? "go on" : `go on\n\n${askedBack}`,
  );
  await before(turnId);
  await dm.askedForWork(turnId);
  await client.query(
    "UPDATE conversation_turns SET task_draft = $2 WHERE id = $1",
    [turnId, JSON.stringify({ ...draft, repository: null })],
  );
  if (askedBack !== undefined) {
    const at = (
      (await keptTurnRequest(db, world.secretKey, turnId)) ?? ""
    ).indexOf(askedBack);
    await client.query(
      "UPDATE conversation_turns SET slack_subject = $2 WHERE id = $1",
      [
        turnId,
        JSON.stringify({
          parts: {
            words: at,
            posts: [{ own: true, at, end: at + askedBack.length }],
          },
        }),
      ],
    );
  }
  return {
    turnId,
    open: async () => {
      await work.effects(dm).spawn(turnId);
      const made = (await work.threadsOf(dm)).find(
        (each) => each.message_id === receipt.inputId,
      );
      if (made === undefined) throw new Error("no thread");
      await work.ended(made.session_id, 1, "did");
      return made.session_id;
    },
  };
}

test.each(["goal", "doneWhen", "askedBack"] as const)(
  "[보안] a thread whose %s a turn wrote that had looked up work one not known called for keeps nothing, and its person's words alone keep what they may",
  async (where) => {
    const dm = await world.person({ linked: false });
    const word = `w${randomUUID()}`;
    const first = await pastWork(dm, word);
    const draft = {
      goal: where === "goal" ? `go on from ${word}` : "go on",
      doneWhen: where === "doneWhen" ? `${word} is used` : "done",
    };
    const open = async (before: Parameters<typeof opened>[2]) =>
      opened(dm, draft, before, where === "askedBack" ? `${word}?` : undefined);
    const unread = await open(async (turnId) =>
      expect(await givenTo(dm, turnId)).not.toContain(word),
    );
    expect(await keeps(await unread.open())).toBe(true);

    const looked = await open((turnId) => looksUp(turnId, first.sessionId));
    const next = await looked.open();
    const turn = await firstTurn(next);
    expect(turn?.message).toContain(word);
    expect(JSON.stringify(turn?.talk)).not.toContain(first.sessionId);
    expect(await marks(next)).toEqual([true]);
    expect(await keeps(next)).toBe(false);
    await cleanedUp(db, first.sessionId);
    expect(await keeps(next)).toBe(false);

    const alone = await open((turnId) => looksUp(turnId, next));
    // Not known what it held: nothing of the agent's goes with the message.
    await client.query(
      "UPDATE conversation_turns SET told = NULL WHERE id = $1",
      [alone.turnId],
    );
    const words = await alone.open();
    if (where !== "askedBack") {
      expect((await firstTurn(words))?.message).not.toContain(word);
    }
    expect(await marks(words)).toEqual([null]);
    expect(await keeps(words)).toBe(true);
  },
);

test.each(["DM", "team"] as const)(
  "[보안] in the %s talk, an answer given after looking such work up is told to no later turn, thread or summary of it",
  async (kind) => {
    const dm =
      kind === "DM" ? await world.person({ linked: false }) : await onTeam();
    const word = `w${randomUUID()}`;
    const first = await thread(dm, "make a form", word);
    await calledFor(first.sessionId);
    const asked = await dm.writeOnWeb("how did the form go?");
    await looksUp(asked.turnId, first.sessionId);
    await dm.decided(asked.turnId, `It came to: ${word}`);

    const later = await dm.writeOnWeb("and then?");
    const given = await givenTo(dm, later.turnId);
    expect(given).toContain("how did the form go?");
    expect(given).toContain("your answer is not given here");
    expect(given).not.toContain(word);
    // Nor does the engine's session that said it go on.
    const { topicId } = later.receipt;
    expect(
      await createPostgresConversationReadToolStore(db).previousTurn({
        workspaceId: world.workspaceId,
        topicId,
        turnId: later.turnId,
      }),
    ).toMatchObject({ turnId: asked.turnId, overflow: true });
    await dm.decided(later.turnId, "That is all.");
    const { messages } = await createPostgresTalkFoldStore(db).read(
      topicId,
      50,
    );
    expect(JSON.stringify(messages)).toContain("That is all.");
    expect(JSON.stringify(messages)).not.toContain(word);

    await cleanedUp(db, first.sessionId);
    const next = await thread(dm, "go on");
    expect(JSON.stringify((await firstTurn(next.sessionId))?.talk)).toContain(
      "some of those answers could not be given to you",
    );
    expect(JSON.stringify(await firstTurn(next.sessionId))).not.toContain(word);
    expect(await keeps(next.sessionId)).toBe(true);
  },
);

test("[보안] a talk's turn is told that a thread's result is left out, and what came of a thread nobody unknown called for", async () => {
  const dm = await world.person({ linked: false });
  const word = `w${randomUUID()}`;
  await thread(dm, "make a list", "the list is made");
  await calledFor((await thread(dm, "make a form", word)).sessionId);
  await thread(dm, "go on", "went on");
  const { turnId } = await dm.writeOnWeb("hello");
  const given = await givenTo(dm, turnId);
  expect(given).toContain("last result: the list is made");
  expect(given.split("its last result is not given here")).toHaveLength(3);
  expect(given).not.toContain(word);
  expect(given).not.toContain("went on");
});

test("[보안] in a thread of its own, what a turn says after an earlier one there looked such work up counts as having heard of it", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId);
  const ts = world.nextTs();
  const before = await dm.writeInSlack("what is new?", ts);
  const asked = await dm.writeInSlack("how did it go?", ts);
  await looksUp(asked.turnId, first.sessionId);
  const later = await dm.writeInSlack("and then?", ts);
  const heard = ({ turnId }: { turnId: string }) =>
    anyHeardUnknown(db, [turnId]);
  expect(await heard(before)).toBe(false);
  expect(await heard(asked)).toBe(true);
  expect(await heard(later)).toBe(true);
});

test("[보안] work that looks such work up itself keeps nothing from then on", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId);
  const other = await world.person({ linked: false });
  const asked = await work.askedFor(other, "how did the form go?");
  await client.query(
    "UPDATE turns SET status = 'running', attempt_id = 'a1', started_at = now() WHERE session_id = $1",
    [asked.sessionId],
  );
  expect(await keeps(asked.sessionId)).toBe(true);
  expect(
    await reads().keepForSession(
      { sessionId: asked.sessionId, attemptId: "a1", sequence: 1 } as never,
      [{ id: first.sessionId, channels: [], sources: [] }] as never,
    ),
  ).toBe(true);
  expect(await keeps(asked.sessionId)).toBe(false);
});

test("[보안] who takes the words of such work, or of a turn that heard of it, has heard of it: a turn of the talk, and a session that takes that turn's", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId);
  const { turnId } = await dm.writeOnWeb("go on");
  const other = await world.person({ linked: false });
  const plain = await thread(other, "other");
  const { sessionId } = await thread(other, "a task");
  // The work itself says so for what comes back to a session.
  await takeWords(db, { sessionId }, { sessions: [first.sessionId] });
  await takeWords(db, { sessionId }, { sessions: [], turns: [turnId] });
  await takeWords(db, { turnId }, { sessions: [plain.sessionId] });
  expect(await anyHeardUnknown(db, [turnId])).toBe(false);
  expect(await marks(sessionId)).toEqual([null]);
  await takeWords(db, { turnId }, { sessions: [first.sessionId] });
  expect(await anyHeardUnknown(db, [turnId])).toBe(true);
  await takeWords(db, { sessionId }, { sessions: [], turns: [turnId] });
  expect(await marks(sessionId)).toEqual([true]);
  expect(await keeps(sessionId)).toBe(false);
});

const memoryOf = (sessionId: string) =>
  memorySince(db, sessionId, 1, slackSessionPlaceParticipation as never);

test.each(["there", "cleaned up", "deleted"] as const)(
  "[보안] 24 threads opened one after another end the limit, with the one the work was called for in %s",
  async (how) => {
    await client.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [world.agentId],
    );
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const first = await thread(dm, "make a form");
    await calledFor(first.sessionId);
    const kept: string[] = [];
    for (let n = 1; n <= 24; n += 1) {
      if (n === 2 && how === "cleaned up") await cleanedUp(db, first.sessionId);
      if (n === 2 && how === "deleted") {
        await deletionDone(
          db,
          await deletedBy(db, world, owner, first.topicId),
        );
      }
      if (n % 5 === 0) {
        const { turnId } = await dm.writeOnWeb("hello");
        await dm.decided(turnId, "hello");
      }
      const { sessionId } = await thread(dm, `another ${n}`);
      const { access, saving } = await memoryOf(sessionId);
      expect(access === "read_write").toBe(await keeps(sessionId));
      kept.push(`${access} ${saving}`);
    }
    // Where a thread opened next would begin with it too, none is offered.
    const off = how === "there" ? 3 : 1;
    expect(kept.slice(0, off)).toEqual(
      how === "there"
        ? ["off nowhere", "off nowhere", "off new_thread"]
        : ["off nowhere"],
    );
    expect(new Set(kept.slice(off))).toEqual(new Set(["read_write here"]));
    await client.query(
      "UPDATE agents SET memory_access = 'off' WHERE id = $1",
      [world.agentId],
    );
  },
  60_000,
);

test("[보안] a thread opened by a turn that looked up a thread kept from memory is given its work, and is kept from it too", async () => {
  const dm = await world.person({ linked: false });
  const first = await thread(dm, "make a form");
  await calledFor(first.sessionId);
  const second = await thread(dm, "go on", "went on");
  await cleanedUp(db, first.sessionId);
  const draft = { goal: "go on", doneWhen: "done" };
  const unread = await opened(dm, draft, async () => {});
  const free = await unread.open();
  const talk = JSON.stringify((await firstTurn(free))?.talk);
  expect(talk).not.toContain("went on");
  expect(talk).toContain("the result of some of that work");
  expect(await keeps(free)).toBe(true);
  const looked = await opened(dm, draft, (turnId) =>
    looksUp(turnId, second.sessionId),
  );
  const next = await looked.open();
  expect(JSON.stringify((await firstTurn(next))?.talk)).toContain("went on");
  expect(await keeps(next)).toBe(false);
});
