// What a session may keep in the memory of members after one not known to be
// a member called for work it heard of: still none once that work's content is
// gone, or where it heard of it in the talk.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { outsiderBefore } from "../sessions/attempt-requesters.ts";
import { cleanedUp, deletionDone } from "../testing/cleaned-sessions.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { deletedBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { createPostgresMentionStore } from "./github-work.ts";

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

const linked = (dm: Dm) =>
  client.query(
    `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
       external_tenant, external_user_id, status, verified_via, verified_at)
     VALUES (gen_random_uuid(), $1, $2, 'github', 'github.com', $3, 'active',
       'oauth', now())`,
    [world.workspaceId, dm.userId, String(LINKED)],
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
  "[보안] a thread told of work one not known called for keeps nothing once that work is %s, nor does one opened after, and the fact alone is left",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const word = `w${randomUUID()}`;
    const first = await thread(dm, "make a form", word);
    await calledFor(first.sessionId);
    const next = await thread(dm, "go on");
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
    const later = await thread(dm, "and then");
    expect(await keeps(later.sessionId)).toBe(false);
    // Nor once the one between them is cleaned up too.
    await cleanedUp(db, next.sessionId);
    expect(await marks(next.sessionId)).toEqual([true]);
    expect(await keeps(later.sessionId)).toBe(false);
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

test("[보안] of a thread cleaned up with nothing kept of its caller, the comment itself says who called", async () => {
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

/** What the agent says in the talk itself, to a message there. */
async function answered(dm: Dm, words: string) {
  const { turnId } = await dm.writeOnWeb("how did the form go?");
  await dm.decided(turnId, words);
}

test.each(["DM", "team"] as const)(
  "[보안] a thread that heard in the %s talk what the agent said after one not known had called for a thread of it keeps nothing, and one that heard only what was said before does",
  async (kind) => {
    const dm =
      kind === "DM" ? await world.person({ linked: false }) : await onTeam();
    const word = `w${randomUUID()}`;
    await answered(dm, "no form yet");
    const first = await work.askedFor(dm, "make a form");
    const others = [];
    for (const n of [1, 2, 3])
      others.push(await work.askedFor(dm, `other ${n}`));
    await work.ended(first.sessionId, 1, word);
    await calledFor(first.sessionId);
    for (const { sessionId } of others) await work.ended(sessionId, 1, "done");
    const before = await thread(dm, "go on");
    const talkOf = async (sessionId: string) =>
      (
        await client.query<{ talk: { text: string; heard_until?: string } }>(
          "SELECT talk_before AS talk FROM turns WHERE session_id = $1 AND sequence = 1",
          [sessionId],
        )
      ).rows[0]?.talk;
    expect((await talkOf(before.sessionId))?.text).toContain("no form yet");
    expect(JSON.stringify(await talkOf(before.sessionId))).not.toContain(
      first.sessionId,
    );
    expect(await keeps(before.sessionId)).toBe(true);

    await answered(dm, `It came to: ${word}`);
    const next = await thread(dm, "go on");
    const talk = await talkOf(next.sessionId);
    expect(talk?.text).toContain(word);
    expect(JSON.stringify(talk)).not.toContain(first.sessionId);
    expect(await keeps(next.sessionId)).toBe(false);
    // Nor once either is cleaned up, and as the one it heard of goes first.
    await cleanedUp(db, first.sessionId);
    expect(await keeps(next.sessionId)).toBe(false);
    await cleanedUp(db, next.sessionId);
    expect(await marks(next.sessionId)).toEqual([true]);
  },
);

test("[보안] a talk in which nobody unknown called for work leaves the threads that hear it what they may keep", async () => {
  const dm = await world.person({ linked: false });
  const other = await world.person({ linked: false });
  await calledFor((await thread(other, "make a form")).sessionId);
  await thread(dm, "make a form");
  await answered(dm, "it is made");
  const next = await thread(dm, "go on");
  expect(await keeps(next.sessionId)).toBe(true);
});
