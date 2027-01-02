// What a session may keep in the memory of members after one not known to be
// a member called for work it heard of: still none once that work's content is
// gone, or where it heard of it in the talk.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentId,
  type ConversationTopicId,
  type ConversationTurnId,
  type HandoffId,
  parseSessionId,
  type TaskProposalId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type ConversationRoutineDraft,
  conversationStatusTool,
  createScheduledWorkTool,
  createTurnPeople,
  routineRunCaller,
  sessionStatusPart,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { keptTurnRequest } from "../conversations/conversation-turn-queue.ts";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import { createPostgresTalkFoldStore } from "../conversations/topic-summaries.ts";
import {
  anyHeardUnknown,
  createWorkReadStoreWith,
  takeWords,
} from "../conversations/work-reads.ts";
import { NO_CREDENTIAL_ROUTES } from "../extensions/api-connections/requests.ts";
import {
  createPostgresHandoffStore,
  createPostgresSessionUnitOfWork,
  createPostgresWerftStatusStore,
  openWaitsOf,
  sessionStatusReads,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import {
  createPostgresRoutineProposalStarts,
  openRoutineProposal,
} from "../routines/routine-proposal-starts.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { outsiderBefore } from "../sessions/attempt-requesters.ts";
import { memoryOfNext, memorySince } from "../sessions/memory-turns.ts";
import { cleanedUp, deletionDone } from "../testing/cleaned-sessions.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { followUpTurn } from "../testing/follow-ups.ts";
import {
  deliverTurn,
  finishTurn,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { deletedBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { reminderComes, setsReminder } from "../testing/reminders.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimLaunch, sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { setWaitBudget, waitWorld } from "../testing/waits.ts";
import { createPostgresMentionStore } from "./github-work.ts";
import {
  createPostgresScheduledWork,
  lookBackStoppedKey,
} from "./scheduled-work.ts";
import { slackSessionInputParticipation } from "./session-input-participation.ts";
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
async function calledFor(
  sessionId: string,
  writer = UNKNOWN,
  noted = false,
  sequence = 1,
) {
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
     FROM github_mentions m WHERE t.session_id = $1 AND m.number = $2
       AND t.sequence = $3`,
    [sessionId, number, sequence],
  );
  if (!noted) return;
  await client.query(
    "UPDATE github_mentions SET session_id = $1, turn_sequence = $3 WHERE number = $2",
    [sessionId, number, sequence],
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

/** The session `giver` handed work on, and is told what `receiver` did of it. */
async function handedOn(dm: Dm, giver: string, receiver: string) {
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
       receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
       asked_by_user_id, person_wrote_at, state, receiver_session_id, opened_at,
       ended_at, end_reason, end_told_at)
     VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 1, 'k', $5, now(), 'ended', $4,
       now(), now(), 'done', now())`,
    [world.workspaceId, world.agentId, giver, receiver, dm.userId],
  );
  await client.exec("SET session_replication_role = origin");
}

test("[보안] work handed on and called for by one not known keeps the giver from memory once it is cleaned up", async () => {
  const dm = await world.person({ linked: false });
  const giver = await thread(dm, "have it made");
  const receiver = await thread(
    await world.person({ linked: false }),
    "make it",
  );
  await calledFor(receiver.sessionId);
  await handedOn(dm, giver.sessionId, receiver.sessionId);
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
  const back = await thread(other, "another task");
  await takeWords(
    db,
    { sessionId: back.sessionId },
    { sessions: [plain.sessionId] },
  );
  expect(await marks(back.sessionId)).toEqual([null]);
  await takeWords(
    db,
    { sessionId: back.sessionId },
    { sessions: [first.sessionId] },
  );
  expect(await marks(back.sessionId)).toEqual([true]);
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

const memoryOn = (on: boolean) =>
  client.query("UPDATE agents SET memory_access = $2 WHERE id = $1", [
    world.agentId,
    on ? "read_write" : "off",
  ]);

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

/** A turn of the session's runs, looks work up, and ends. */
async function looksUpAtWork(sessionId: string, sequence: number, of: string) {
  const attempt = `a-${sessionId}-${sequence}`;
  await client.query(
    `UPDATE turns SET status = 'running', attempt_id = $3, started_at = now()
     WHERE session_id = $1 AND sequence = $2`,
    [sessionId, sequence, attempt],
  );
  expect(
    await reads().keepForSession(
      { sessionId, attemptId: attempt, sequence } as never,
      [{ id: of, channels: [], sources: [] }] as never,
    ),
  ).toBe(true);
}

/** A new session that goes on from `from`, its first turn in line. */
async function goesOnFrom(dm: Dm, from: string) {
  const { rows } = await client.query<Record<string, string>>(
    "SELECT owner_id, agent_release_id, model FROM sessions WHERE id = $1",
    [from],
  );
  const taken = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: { ...work.effects(dm).caller, ownerId: rows[0]?.owner_id },
    agentReleaseId: rows[0]?.agent_release_id,
    model: rows[0]?.model,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    carry: {
      sessionId: from,
      turns: [
        {
          turn: 1,
          asked: "asked",
          askedBy: "S",
          answered: "did",
          answerLost: false,
        },
      ],
    },
    repository: "none",
    message: "go on",
    shareScope: "private",
    limits: { storageLimitBytes: 1e15 },
  } as never);
  if (taken.outcome !== "accepted") throw new Error(taken.outcome);
  return taken.response.session_id;
}

/** The same, its first turn over. */
async function goneOnFrom(dm: Dm, from: string) {
  const sessionId = await goesOnFrom(dm, from);
  await work.ended(sessionId, 1, "did");
  return sessionId;
}

/** A save of the session, of turn `turn` where it names one. */
const checkpointed = (sessionId: string, revision: number, turn?: number) =>
  client.query(
    `INSERT INTO checkpoints (session_id, revision, manifest_ref,
       manifest_sha256, turn_id)
     VALUES ($1, $2::int, 'm-' || $2::int, 'sha',
       (SELECT id FROM turns WHERE session_id = $1 AND sequence = $3))`,
    [sessionId, revision, turn ?? null],
  );

/** Makes the session a fork of `from` as it was at `revision`. */
const forked = (sessionId: string, from: string, revision: number) =>
  client.query(
    `UPDATE sessions SET forked_from_session_id = $2,
       forked_from_revision = $3 WHERE id = $1`,
    [sessionId, from, revision],
  );

/** A session that is a fork of `from` as it was at `revision`. */
async function forkOf(from: string, revision: number) {
  const { sessionId } = await thread(
    await world.person({ linked: false }),
    "a fork",
  );
  await forked(sessionId, from, revision);
  return sessionId;
}

test.each(["there", "cleaned up", "deleted"] as const)(
  "[보안] a session that goes on from one that heard of such work, or is a fork of it, keeps nothing, with the earlier one %s",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const first = await pastWork(dm, "made");
    const heard = await work.askedFor(dm, "go on");
    const plain = await thread(dm, "and this");
    await looksUpAtWork(heard.sessionId, 1, first.sessionId);
    await work.ended(heard.sessionId, 1, "it came to made");
    for (const { sessionId } of [heard, plain])
      await checkpointed(sessionId, 1);
    const on = await goneOnFrom(dm, heard.sessionId);
    const from = {
      heard: [on, await goneOnFrom(dm, on), await forkOf(heard.sessionId, 1)],
      plain: [
        await goneOnFrom(dm, plain.sessionId),
        await forkOf(plain.sessionId, 1),
      ],
    };
    for (const one of how === "there" ? [] : [first, heard, plain]) {
      if (how === "cleaned up") await cleanedUp(db, one.sessionId);
      else {
        await deletionDone(db, await deletedBy(db, world, owner, one.topicId));
      }
    }
    expect(await Promise.all(from.heard.map(keeps))).toEqual([
      false,
      false,
      false,
    ]);
    expect(await Promise.all(from.plain.map(keeps))).toEqual([true, true]);
  },
);

test("[보안] a fork has heard what its session had by the checkpoint it is of", async () => {
  const dm = await world.person({ linked: false });
  const first = await pastWork(dm, "made");
  const { sessionId } = await thread(dm, "go on");
  await checkpointed(sessionId, 1);
  await work.saidInThread(dm, sessionId, "how did the form go?");
  await looksUpAtWork(sessionId, 2, first.sessionId);
  await work.ended(sessionId, 2, "it came to made");
  await checkpointed(sessionId, 2);
  expect(await keeps(await forkOf(sessionId, 1))).toBe(true);
  expect(await keeps(await forkOf(sessionId, 2))).toBe(false);
});

test("[보안] which turns a fork has heard goes by their numbers, whatever the clocks say", async () => {
  const dm = await world.person({ linked: false });
  const first = await pastWork(dm, "made");
  const { sessionId } = await thread(dm, "go on");
  await checkpointed(sessionId, 1, 1);
  await work.saidInThread(dm, sessionId, "how did the form go?");
  await looksUpAtWork(sessionId, 2, first.sessionId);
  await work.ended(sessionId, 2, "it came to made");
  await checkpointed(sessionId, 2, 2);
  for (const ahead of ["1 hour", "-1 hour"]) {
    await client.query(
      "UPDATE turns SET started_at = now() + $2::interval WHERE session_id = $1",
      [sessionId, ahead],
    );
    expect(await keeps(await forkOf(sessionId, 1))).toBe(true);
    expect(await keeps(await forkOf(sessionId, 2))).toBe(false);
  }
});

test("[보안] a fork has heard what came back of work its session handed on by the turn its checkpoint is of", async () => {
  const dm = await world.person({ linked: false });
  const giver = await thread(dm, "have it made");
  const receiver = await thread(
    await world.person({ linked: false }),
    "make it",
  );
  await calledFor(receiver.sessionId);
  await handedOn(dm, giver.sessionId, receiver.sessionId);
  await work.saidInThread(dm, giver.sessionId, "what came of it?");
  await work.ended(giver.sessionId, 2, "it came to made");
  for (const turn of [1, 2]) await checkpointed(giver.sessionId, turn, turn);
  // Saved where the clock is behind.
  await client.query(
    "UPDATE checkpoints SET committed_at = now() - interval '1 hour' WHERE session_id = $1",
    [giver.sessionId],
  );
  expect(await keeps(await forkOf(giver.sessionId, 1))).toBe(true);
  expect(await keeps(await forkOf(giver.sessionId, 2))).toBe(false);
});

test.each(["generated", "derived", "user"] as const)(
  "[보안] in the list of a talk's threads, the %s title of one that heard of such work is told only where a person gave it",
  async (source) => {
    const dm = await world.person({ linked: false });
    const titles = [`t${randomUUID()}`, `t${randomUUID()}`];
    const free = await thread(dm, "make a list");
    const first = await thread(dm, "make a form");
    await calledFor(first.sessionId);
    const heard = await thread(dm, "go on");
    for (const [n, { sessionId }] of [heard, free].entries()) {
      await client.query(
        "UPDATE sessions SET title = $2, title_source = $3 WHERE id = $1",
        [sessionId, titles[n], source],
      );
    }
    const { turnId } = await dm.writeOnWeb("hello");
    const given = await givenTo(dm, turnId);
    expect(given.includes(titles[0] as string)).toBe(source === "user");
    expect(given).toContain(titles[1] as string);
    // The list is told of no such work, so the turn goes on as it would.
    expect(await anyHeardUnknown(db, [turnId])).toBe(false);
  },
);

test("[보안] what a session reads while it runs is kept on the turn that runs, and what it is sent on the turn that takes it", async () => {
  const dm = await world.person({ linked: false });
  const first = await pastWork(dm, "made");
  const twoTurns = async () => {
    const { sessionId } = await thread(dm, "go on");
    await work.saidInThread(dm, sessionId, "and more");
    await client.query(
      `UPDATE turns SET status = 'running', attempt_id = 'a1', ended_at = NULL
       WHERE session_id = $1 AND sequence = 1`,
      [sessionId],
    );
    return sessionId;
  };
  const reading = await twoTurns();
  await reads().keepForSession(
    { sessionId: reading, attemptId: "a1", sequence: 1 } as never,
    [{ id: first.sessionId, channels: [], sources: [] }] as never,
  );
  expect(await marks(reading)).toEqual([true, null]);
  const sent = await twoTurns();
  await slackSessionInputParticipation.takeWords(db, sent, {
    sessions: [first.sessionId],
  });
  expect(await marks(sent)).toEqual([null, true]);
});

/**
 * A running session asks what it waits for, where `by` noted it; of a turn of
 * its thread's talk, one that had `heard` of such work or not.
 */
async function askedItsWaits(
  by: "a turn" | "itself",
  {
    heard = false,
    note = "say what it came to" as string | null,
    over = false,
  },
) {
  const at = await waitWorld(db);
  const { workspaceId, agentId, sessionId } = at;
  const { linkId } = await fixtureSessionThread(db, sessionId);
  // As a thread's own work names it.
  await client.query(
    "UPDATE session_links SET surface_ref = 'C1:100.1' WHERE id = $1",
    [linkId],
  );
  const thread = { teamId: "T1", channelId: "C1" };
  const talks = createPostgresConversationStore(db);
  const talk = await talks.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    ...thread,
  });
  const topic = await talks.findOrCreateThreadTopic(talk.id, {
    ...thread,
    threadTs: "100.1",
  });
  const turnId = await followUpTurn(
    db,
    { ...at, conversationId: talk.id },
    topic.id,
  );
  if (heard) {
    await client.query(
      "UPDATE conversation_turns SET caller_unknown = true WHERE id = $1",
      [turnId],
    );
  }
  const attemptId = randomUUID();
  await client.query(
    `UPDATE turns SET status = 'running', ended_at = NULL, attempt_id = $2
     WHERE session_id = $1`,
    [sessionId, attemptId],
  );
  const own = by === "itself";
  await client.query(
    `INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
       armed_turn_sequence, topic_id, armed_turn_id, source_ts, target_kind,
       repository_id, pull_request_number, note, state, asked_by_kind,
       asked_by_id, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'pr_merged', 'gone',
       7, $8, 'waiting', 'slack_user', 'U0ASKER', now() + interval '1 day')`,
    [
      workspaceId,
      agentId,
      ...(own
        ? [sessionId, 1, null, null, null]
        : [null, null, topic.id, turnId, "100.2"]),
      note,
    ],
  );
  const part = sessionStatusPart({
    version: "test",
    consoleOrigin: null,
    authorization: {} as never,
    store: createPostgresWerftStatusStore(db, {
      routesOf: async () => NO_CREDENTIAL_ROUTES,
      minReleaseAgeDays: async () => 7,
      waits: (ask) => openWaitsOf(db, ask),
      session: sessionStatusReads(db),
    }),
    reads: {
      ...reads(),
      callingTurn: async () => ({
        workspaceId,
        agentId,
        sequence: 1,
        audiences: [],
        elsewhere: [],
        askers: [],
        spoken: true,
        handed: false,
      }),
    },
    readers: { settle: async () => {} },
  });
  const answer = await part.tools?.[0]?.call({ about: "waits" }, {
    sessionId,
    attemptId: over ? randomUUID() : attemptId,
    requestId: "r",
  } as never);
  await client.query("DELETE FROM agent_waits WHERE agent_id = $1", [agentId]);
  const said = JSON.stringify(answer);
  return {
    told: said.includes("say what it came to"),
    waits: said.includes("pr_merged"),
    marks: await marks(sessionId),
    keeps: await keeps(sessionId),
  };
}

describe("[보안] a session told what its thread's talk waits for, in the words it noted", () => {
  const TOLD = { told: true, waits: true };

  test("has heard what the turn that wrote them had, and is told nothing where that cannot be kept", async () => {
    expect(await askedItsWaits("a turn", { heard: true })).toEqual({
      ...TOLD,
      marks: [true],
      keeps: false,
    });
    const over = await askedItsWaits("a turn", { heard: true, over: true });
    expect(over).toMatchObject({ told: false, waits: false });
  });

  test("keeps what it may where that turn heard of no such work, where nothing was noted, and where the words are its own", async () => {
    const kept = { marks: [null], keeps: true };
    expect(await askedItsWaits("a turn", {})).toEqual({ ...TOLD, ...kept });
    expect(await askedItsWaits("a turn", { heard: true, note: null })).toEqual({
      told: false,
      waits: true,
      ...kept,
    });
    expect(await askedItsWaits("itself", {})).toEqual({ ...TOLD, ...kept });
  });
});

describe("[보안] a turn of the talk has heard of such work", () => {
  const markOf = async (turnId: string) =>
    (
      await client.query<{ caller_unknown: boolean | null }>(
        "SELECT caller_unknown FROM conversation_turns WHERE id = $1",
        [turnId],
      )
    ).rows[0]?.caller_unknown;
  /** The mark of a turn told of work in `way`: one not called for, then one called for. */
  async function marksBy(
    way: (turnId: ConversationTurnId, sessionId: string) => Promise<unknown>,
  ) {
    const dm = await world.person({ linked: false });
    const plain = await thread(dm, "make a list");
    const called = await pastWork(dm, "made");
    const found = [];
    for (const { sessionId } of [plain, called]) {
      const { turnId } = await dm.writeOnWeb("how did it go?");
      await way(turnId, sessionId);
      found.push(await markOf(turnId));
    }
    return found;
  }

  test("where it reads the work handed on in it", async () => {
    const giver = await thread(await world.person({ linked: false }), "ask");
    const store = createPostgresHandoffStore(
      db,
      () => {},
      () => {},
    );
    const told = marksBy(async (turnId, sessionId) => {
      const id = randomUUID() as HandoffId;
      await client.exec("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
           receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
           asked_by_user_id, person_wrote_at, state, receiver_session_id,
           opened_at, ended_at, end_reason, end_told_at)
         VALUES ($1, $2, $3, gen_random_uuid(), $4, 1, gen_random_uuid()::text,
           gen_random_uuid(), now(), 'ended', $5,
           now(), now(), 'done', now())`,
        [id, world.workspaceId, world.agentId, giver.sessionId, sessionId],
      );
      await client.exec("SET session_replication_role = origin");
      await store.toldOf({ turnId }, [id]);
    });
    expect(await told).toEqual([null, true]);
  });

  const posted = async (sessionId: string) => {
    const ts = world.nextTs();
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, session_id, body,
         dedupe_key, sources_turn, status, slack_ts)
       VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 'thread_post',
         'C0WORK', $5, $4, '{"text":"x"}', gen_random_uuid()::text, 1, 'sent',
         $5)`,
      [world.workspaceId, world.agentId, world.installationId, sessionId, ts],
    );
    await client.exec("SET session_replication_role = origin");
    return { teamId: world.teamId, channelId: "C0WORK", ts };
  };
  const tools = () => createPostgresConversationReadToolStore(db);

  test("where it reads a post of that work, or what a turn said of it", async () => {
    expect(
      await marksBy(async (turnId, sessionId) =>
        tools().addDirectSources(
          turnId,
          [{ inputId: null, place: await posted(sessionId) }],
          [],
        ),
      ),
    ).toEqual([null, true]);
    const other = await world.person({ linked: false });
    expect(
      await marksBy(async (turnId, sessionId) => {
        const said = await other.writeOnWeb("how did it go?");
        await looksUp(said.turnId, sessionId);
        await tools().addDirectSources(turnId, [], [], false, [said.turnId]);
      }),
    ).toEqual([null, true]);
  });

  test("where it is told of a post of that work", async () => {
    expect(
      await marksBy(async (turnId, sessionId) =>
        tools().keepUpdatesTold(turnId, { posts: [await posted(sessionId)] }),
      ),
    ).toEqual([null, true]);
  });

  const heldTurn = async (turnId: ConversationTurnId) => {
    const turn = await tools().toolTurn(turnId);
    if (turn === null) throw new Error("the turn is over");
    return turn;
  };

  /** `get_status` in the turn, as of a thread whose task is the session. */
  async function statusOf(
    turnId: ConversationTurnId,
    sessionId: string,
    about: "waits" | "approvals",
  ) {
    const door = async () => "member" as const;
    const tool = conversationStatusTool({
      version: "test",
      consoleOrigin: null,
      authorization: {
        privateChannelsOf: async () => ({
          agentIds: [],
          conversationIds: [],
          pending: false,
        }),
      } as never,
      store: createPostgresWerftStatusStore(db, {
        routesOf: async () => NO_CREDENTIAL_ROUTES,
        minReleaseAgeDays: async () => 7,
        waits: (ask) => openWaitsOf(db, ask),
        session: sessionStatusReads(db),
      }),
      turns: {
        ...tools(),
        threadTask: async () => ({ sessionId }) as never,
      },
      people: createTurnPeople({
        store: tools(),
        door: { membership: door, slackMembership: door },
      }),
      reads: { ...reads(), openTo: async () => true },
      readers: { settle: async () => {} },
    });
    const turn = await heldTurn(turnId);
    return JSON.stringify(await tool.call({ about }, { turn, requestId: "r" }));
  }

  test("where it is told what that work waits for, in the words it noted", async () => {
    expect(
      await marksBy(async (turnId, sessionId) => {
        await client.query(
          `INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
             armed_turn_sequence, target_kind, repository_id,
             pull_request_number, note, state, asked_by_kind, asked_by_id,
             expires_at)
           VALUES (gen_random_uuid(), $1, $2, $3, 1, 'pr_merged', 'gone', 7,
             'say what it came to', 'waiting', 'slack_user', 'U0ASKER',
             now() + interval '1 day')`,
          [world.workspaceId, world.agentId, sessionId],
        );
        expect(await statusOf(turnId, sessionId, "waits")).toContain(
          "say what it came to",
        );
        await client.query("DELETE FROM agent_waits WHERE session_id = $1", [
          sessionId,
        ]);
      }),
    ).toEqual([null, true]);
  });

  test("where it is told the question that work asks", async () => {
    expect(
      await marksBy(async (turnId, sessionId) => {
        const attemptId = randomUUID();
        await client.query(
          `UPDATE turns SET status = 'running', ended_at = NULL,
             attempt_id = $2 WHERE session_id = $1`,
          [sessionId, attemptId],
        );
        const later = new Date(Date.now() + 3_600_000);
        await db.insert(schema.attempts).values({
          id: attemptId,
          sessionId: parseSessionId(sessionId),
          executionId: randomUUID(),
          leaseEpoch: 0,
          executionGeneration: 0,
          authRevision: 0,
          state: "running",
          leaseExpiresAt: later,
        });
        const [asking] = await db
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(eq(schema.turns.sessionId, parseSessionId(sessionId)));
        const questions = [{ question: "It came to 4. Go on?", options: [] }];
        await db.insert(schema.pendingRequests).values({
          requestId: `req_${randomUUID()}`,
          sessionId: parseSessionId(sessionId),
          turnId: asking?.id as number,
          attemptId,
          kind: "question",
          payload: { kind: "question", questions },
          inputHash: "a".repeat(64),
          expiresAt: later,
        });
        expect(await statusOf(turnId, sessionId, "approvals")).toContain(
          "It came to 4. Go on?",
        );
      }),
    ).toEqual([null, true]);
  });

  /** A time a turn of another's talk set, after it looked the work up. */
  async function setByTurn(sessionId: string) {
    const other = await world.person({ linked: false });
    const { turnId } = await other.writeOnWeb("remind me of it");
    await looksUp(turnId, sessionId);
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
         conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
         source_ts, due_at, note, state)
       SELECT $1, workspace_id, agent_id, conversation_id, topic_id, id,
         'user', $3, $4, now() + interval '1 day', 'say what it came to',
         'pending'
       FROM conversation_turns WHERE id = $2`,
      [id, turnId, other.userId, world.nextTs()],
    );
    return id;
  }

  test("where it is told, in a list, what a turn that heard of it set for a later time", async () => {
    expect(
      await marksBy(async (turnId, sessionId) => {
        const id = await setByTurn(sessionId);
        const { tool } = createScheduledWorkTool({
          store: tools(),
          workOf: () =>
            createPostgresScheduledWork(db).lookBacks(
              world.workspaceId,
              world.agentId,
              id,
            ),
          askerOf: async () => ({
            standing: "confirmed",
            shown: async () => ({ ids: new Set([id]), unread: false }),
            asked: () => false,
          }),
          timeZoneOf: async () => "Asia/Seoul",
          channelName: async () => null,
          ofAssistant: async () => false,
          consoleOrigin: null,
        } as never);
        const turn = await heldTurn(turnId);
        const told = await tool.call({ action: "list" }, {
          turn,
          requestId: "r",
        } as never);
        expect(JSON.stringify(told)).toContain("say what it came to");
      }),
    ).toEqual([null, true]);
  });

  test.each(["asked to stop", "stopped"] as const)(
    "where it reads the line of such a time that was %s",
    async (how) => {
      expect(
        await marksBy(async (turnId, sessionId) => {
          const id = await setByTurn(sessionId);
          const ts = world.nextTs();
          const stopped = how === "stopped";
          await client.exec("SET session_replication_role = replica");
          await client.query(
            `INSERT INTO slack_outbox (id, workspace_id, agent_id,
               slack_app_id, installation_id, kind, channel_id, thread_ts, body,
               dedupe_key, status, slack_ts)
             VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3,
               'routine_notice', 'C0WORK', $4, $5, $6, 'sent', $4)`,
            [
              world.workspaceId,
              world.agentId,
              world.installationId,
              ts,
              JSON.stringify(stopped ? {} : { stop_follow_up_id: id }),
              stopped ? lookBackStoppedKey(id) : randomUUID(),
            ],
          );
          await client.exec("SET session_replication_role = origin");
          const place = { teamId: world.teamId, channelId: "C0WORK", ts };
          await tools().addDirectSources(
            turnId,
            [{ inputId: null, place }],
            [],
          );
        }),
      ).toEqual([null, true]);
    },
  );
});

/** The session is the one started from a proposal of turn `turnId` of the talk. */
async function startedFrom(
  dm: Dm,
  turnId: ConversationTurnId,
  sessionId: string,
) {
  const proposalId = randomUUID() as TaskProposalId;
  await client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
       topic_id, turn_id, source_ts, draft, state, started_by_user_id,
       started_at, expires_at)
     SELECT $1, workspace_id, agent_id, conversation_id, topic_id, id, $3,
       '{}', 'started', $4, now(), now() + interval '1 day'
     FROM conversation_turns WHERE id = $2`,
    [proposalId, turnId, world.nextTs(), dm.userId],
  );
  expect(
    await createPostgresTaskProposalStore(db).recordSession({
      proposalId,
      agentId: world.agentId,
      sessionId: parseSessionId(sessionId),
    }),
  ).toBe(true);
  // The proposal may be gone by the time it is asked.
  await client.query("DELETE FROM task_proposals WHERE id = $1", [proposalId]);
}

test("[보안] a task started from a proposal keeps nothing where the turn that proposed it had heard of such work, which is kept on the turn the proposal opened", async () => {
  const dm = await world.person({ linked: false });
  const first = await pastWork(dm, "made");
  const other = await world.person({ linked: false });
  const marksOf = async (looked: boolean, meanwhile: boolean) => {
    const { turnId } = await dm.writeOnWeb("what next?");
    if (looked) await looksUp(turnId, first.sessionId);
    const { sessionId } = await work.askedFor(other, "the task");
    if (meanwhile) await work.saidInThread(other, sessionId, "and one more");
    await startedFrom(dm, turnId, sessionId);
    const found = await marks(sessionId);
    await work.ended(sessionId, 1, "did");
    expect(await keeps(sessionId)).toBe(!looked);
    return found;
  };
  expect(await marksOf(false, true)).toEqual([null, null]);
  expect(await marksOf(true, false)).toEqual([true]);
  expect(await marksOf(true, true)).toEqual([true, null]);
});

/** A turn that ran ends, with the memory it was handed kept on it. */
async function endedAsHanded(sessionId: string, sequence: number) {
  const { access, read, write } = await memorySince(
    db,
    sessionId,
    sequence,
    slackSessionPlaceParticipation as never,
  );
  await work.ended(sessionId, sequence, "did");
  await client.query(
    `UPDATE turns SET memory_access = $3, memory_folder_ids = $4::uuid[],
       memory_write_folder_id = $5 WHERE session_id = $1 AND sequence = $2`,
    [sessionId, sequence, access, read.map(({ id }) => id), write?.id],
  );
}

describe("[보안] a turn that ends before it starts", () => {
  const readers = slackSessionPlaceParticipation as never;
  beforeAll(() => memoryOn(true));
  afterAll(() => memoryOn(false));

  const ENDS = {
    "stopped by a person": ["cancelled", "stop_requested"],
    "failed to start": ["failed", "launch_failed"],
  } as const;
  /** The session's turn in line ends so, as what ends one writes it. */
  async function unstarted(
    sessionId: string,
    [status, reason]: readonly [string, string],
  ) {
    await client.query(
      `UPDATE turns SET status = $2, ended_at = now(), terminal_reason = $3,
         sent_by_person = true
       WHERE session_id = $1 AND status = 'queued'`,
      [sessionId, status, reason],
    );
    await client.query("DELETE FROM queue_messages WHERE session_id = $1", [
      sessionId,
    ]);
  }

  /** The person writes three times and a worker takes each: may it write then? */
  async function threeMore(dm: Dm, sessionId: string) {
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const said = (n: number) =>
      work.saidInThread(dm, sessionId, `message ${n}`);
    await said(1);
    const may = [
      (await memoryOfNext(db, sessionId, readers)).access === "read_write",
    ];
    const { worker } = await claimLaunch(db, gateway, sessionId);
    await finishTurn(
      gateway,
      worker,
      await deliverTurn(gateway, worker),
      false,
    );
    for (const n of [2, 3]) {
      await said(n);
      may.push(
        (await memoryOfNext(db, sessionId, readers)).access === "read_write",
      );
      await finishTurn(
        gateway,
        worker,
        await deliverTurn(gateway, worker),
        false,
      );
    }
    return may;
  }

  /** What may be written of a session made in `way`, after such a turn. */
  async function after(
    way: "goes on" | "fork" | "proposal" | "new thread" | "later turn",
    heard: boolean,
    end: readonly [string, string],
  ) {
    const dm = await world.person({ linked: false });
    const other = await world.person({ linked: false });
    const first = await pastWork(dm, "made");
    if (way === "new thread") {
      const earlier = await thread(other, "make a form");
      if (heard) await calledFor(earlier.sessionId);
    }
    const from = await work.askedFor(dm, "go on");
    if (heard) await looksUpAtWork(from.sessionId, 1, first.sessionId);
    await endedAsHanded(from.sessionId, 1);
    const by = way === "goes on" || way === "fork" ? dm : other;
    const sessionId =
      way === "goes on"
        ? await goesOnFrom(by, from.sessionId)
        : (await work.askedFor(by, "the task")).sessionId;
    if (way === "fork") {
      await checkpointed(from.sessionId, 1, 1);
      await forked(sessionId, from.sessionId, 1);
    } else if (way === "proposal") {
      const { turnId } = await dm.writeOnWeb("what next?");
      if (heard) await looksUp(turnId, first.sessionId);
      await startedFrom(dm, turnId, sessionId);
    } else if (way === "later turn") {
      await endedAsHanded(sessionId, 1);
      await work.saidInThread(other, sessionId, "see what was asked");
      if (heard) await calledFor(sessionId, UNKNOWN, true, 2);
    }
    await unstarted(sessionId, end);
    const may = await threeMore(by, sessionId);
    const on = await goneOnFrom(by, sessionId);
    return { may, goneOn: await keeps(on) };
  }

  describe.each(Object.entries(ENDS))("%s", (_, end) => {
    test.each([
      "goes on",
      "fork",
      "proposal",
      "new thread",
      "later turn",
    ] as const)(
      "leaves what it held with every turn after it, and with a session that goes on from there: %s",
      async (way) => {
        expect(await after(way, true, end)).toEqual({
          may: [false, false, false],
          goneOn: false,
        });
        expect(await after(way, false, end)).toEqual({
          may: [true, true, true],
          goneOn: true,
        });
      },
      30_000,
    );
  });

  test.each(Object.entries(ENDS))(
    "leaves what it held with the turn that is given it, before that is handed out and after, with another such turn in between: %s",
    async (_, end) => {
      /** What the third is to be given, and was. */
      const third = async (heardIn: number | null) => {
        const dm = await world.person({ linked: false });
        const { sessionId } = await work.askedFor(dm, "make a form");
        for (const sequence of [1, 2]) {
          if (heardIn === sequence) {
            await calledFor(sessionId, UNKNOWN, true, sequence);
          }
          await unstarted(sessionId, end);
          await work.saidInThread(dm, sessionId, "go on");
        }
        const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
        const before = await memoryOfNext(db, sessionId, readers);
        const { worker } = await claimLaunch(db, gateway, sessionId);
        await deliverTurn(gateway, worker);
        const since = await memorySince(db, sessionId, 3, readers);
        return [before.access, since.access];
      };
      expect(await third(null)).toEqual(["read_write", "read_write"]);
      for (const sequence of [1, 2]) {
        const [before, since] = await third(sequence);
        expect(since).not.toBe("read_write");
        expect(before).toBe(since);
      }
    },
  );

  test("leaves what its session began with, though its own request was taken back, and that stays so once the session is cleaned up", async () => {
    const dm = await world.person({ linked: false });
    const first = await thread(dm, "make a form");
    await calledFor(first.sessionId);
    const { sessionId } = await work.askedFor(dm, "go on");
    await unstarted(sessionId, ["cancelled", "permission_revoked"]);
    for (const sequence of [2, 3]) {
      await work.saidInThread(dm, sessionId, "go on");
      const { access } = await memoryOfNext(db, sessionId, readers);
      expect(access).toBe("read_only");
      await endedAsHanded(sessionId, sequence);
      await client.query("DELETE FROM queue_messages WHERE session_id = $1", [
        sessionId,
      ]);
    }
    const on = await goneOnFrom(dm, sessionId);
    for (const one of [first.sessionId, sessionId]) await cleanedUp(db, one);
    expect(await marks(sessionId)).toEqual([null, true, null]);
    expect(await keeps(on)).toBe(false);
  });

  test("leaves nothing of a request of one not known that was taken back", async () => {
    const dm = await world.person({ linked: false });
    const { sessionId } = await work.askedFor(dm, "make a list");
    await endedAsHanded(sessionId, 1);
    await work.saidInThread(dm, sessionId, "see what was asked");
    await calledFor(sessionId, UNKNOWN, true, 2);
    await unstarted(sessionId, ["cancelled", "permission_revoked"]);
    expect(await threeMore(dm, sessionId)).toEqual([true, true, true]);
    await checkpointed(sessionId, 1, 3);
    expect(await keeps(await forkOf(sessionId, 1))).toBe(true);
  });
});

describe("[보안] a time a session set for itself", () => {
  beforeAll(async () => {
    await memoryOn(true);
    await setWaitBudget(
      db,
      {
        workspaceId: world.workspaceId as WorkspaceId,
        agentId: world.agentId as AgentId,
      },
      10,
    );
  });
  afterAll(() => memoryOn(false));

  test.each(["there", "cleaned up", "deleted"] as const)(
    "wakes a turn that writes no memory, and what the person says after it is written only where the turn that set it may write, with the work heard of %s by then",
    async (how) => {
      const owner = await person(db, world.workspaceId, "owner");
      const woken = async (heard: boolean) => {
        const dm = await world.person();
        await db.insert(schema.slackPeopleKinds).values({
          installationId: world.installationId,
          slackUserId: `U${dm.userId.slice(0, 8).toUpperCase()}`,
          kind: "member",
          seenAt: new Date(),
        });
        await dm.signIn();
        const first = await thread(dm, "make a form");
        if (heard) await calledFor(first.sessionId);
        const asked = await work.askedFor(dm, "remind me of it in an hour");
        const sessionId = parseSessionId(asked.sessionId);
        const wait = await setsReminder(db, sessionId, 1, 60);
        await endedAsHanded(sessionId, 1);
        if (how === "cleaned up") await cleanedUp(db, first.sessionId);
        else if (how === "deleted") {
          await deletionDone(
            db,
            await deletedBy(db, world, owner, first.topicId),
          );
        }
        const turn = await reminderComes(db, sessionId, wait);
        const accessOf = async (sequence: number) =>
          (
            await memorySince(
              db,
              sessionId,
              sequence,
              slackSessionPlaceParticipation as never,
            )
          ).access;
        const atItsTime = await accessOf(turn);
        await endedAsHanded(sessionId, turn);
        await work.saidInThread(dm, sessionId, "remember that it is sent");
        return [atItsTime, await accessOf(turn + 1)];
      };
      expect(await woken(true)).toEqual(["off", "read_only"]);
      expect(await woken(false)).toEqual(["read_only", "read_write"]);
    },
  );
});

test("a routine a member started from its proposal runs what the proposal said, and keeps what it may", async () => {
  const dm = await world.person({ linked: false });
  const first = await pastWork(dm, "made");
  const { turnId, receipt } = await dm.writeOnWeb("do that each morning");
  await looksUp(turnId, first.sessionId);
  const draft = {
    name: "each morning",
    instructions: "Make the form, and say what it came to.",
    schedule: { kind: "daily", time: "09:00" },
    timeZone: "Asia/Seoul",
    runTokenMax: null,
  } as never as ConversationRoutineDraft;
  await joinFixtureTeam(db, world.workspaceId, dm.userId, "member");
  const proposalId = await openRoutineProposal(db, {
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    conversationId: dm.conversationId,
    topicId: receipt.topicId,
    turnId,
    installationId: world.installationId,
    channelId: dm.channelId,
    threadTs: null,
    draft,
    foundBySearch: null,
    nowMs: Date.now(),
    openForMs: 60_000,
  });
  const starts = createPostgresRoutineProposalStarts(db);
  expect(
    (await starts.startable(world.workspaceId, proposalId))?.draft,
  ).toEqual(draft);
  expect(
    await starts.start({
      workspaceId: world.workspaceId,
      proposalId,
      createdByUserId: dm.userId,
      teamChangedAt: null,
      schedule: draft.schedule as never,
      timeZone: draft.timeZone as never,
      nextRunAt: Date.now(),
      audit: {
        principal: { ownerId: world.workspaceId },
        receiptId: randomUUID(),
      },
    }),
  ).toBe("started");
  const { rows } = await client.query<{ routine_id: string }>(
    "SELECT routine_id FROM routine_proposals WHERE id = $1",
    [proposalId],
  );
  const routine = await createPostgresRoutineStore(db).find(
    world.workspaceId,
    rows[0]?.routine_id as string,
  );
  if (routine?.talk !== null) throw new Error("no routine");
  expect(routine.instructions).toBe(draft.instructions);
  const { session_id: sessionId } = await work.createSession(
    routineRunCaller(
      routine,
      { bindingId: randomUUID(), channelKind: null, ceiling: {} } as never,
      randomUUID(),
    ),
    {
      idempotencyKey: randomUUID(),
      body: { message: routine.instructions },
    } as never,
  );
  await work.ended(sessionId, 1, "did");
  expect(await marks(sessionId)).toEqual([null]);
  expect(await keeps(sessionId)).toBe(true);
});
