// A conversation whose work was moved to a code channel, hidden and deleted:
// the thread it came from and the channel are one conversation, and the
// channel in Slack is touched only once the deletion is over.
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
  type CodeChannelId,
  type ConversationId,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import type { Caller, HidingRef } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  allowCodeChannels,
  askToMove,
  begunWork,
  linkIn,
  moveWork,
  type Work,
} from "../testing/code-channel-hiding.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import {
  actIn,
  besideAgent,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";
import { linkMovable } from "./code-channel-links.ts";
import { createPostgresCodeChannelStore } from "./code-channels.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { endHiddenPost } from "./hidden-threads.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";

const LEASE = 60_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let app: { appId: string; teamId: string };
let tick = 0;

const run = (statement: SQL) => db.execute(statement);
const one = async <T>(statement: SQL) => rowsOf<T>(await run(statement))[0];
const store = () => createPostgresCodeChannelStore(db);
const hiding = () => createPostgresConversationHiding(db, "disabled");

const thread = () => {
  tick += 1;
  return `17200000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  // A pass takes every workspace's, so an earlier test's would be counted.
  await run(sql`DELETE FROM code_channels`);
  await run(sql`DELETE FROM hidden_conversations`);
  world = await hidingWorld(db);
  await allowCodeChannels(db, world);
  const made = await one<{ app_id: string }>(sql`
    SELECT app_id FROM slack_installations
    WHERE id = ${world.installationId}::uuid`);
  app = { appId: made?.app_id ?? "", teamId: HIDING_TEAM };
});

const begun = () => begunWork(db, world, thread());
const ask = (work: Work) => askToMove(db, world, work);

async function asked(work: Work): Promise<CodeChannelId> {
  const answer = await ask(work);
  if (answer.outcome !== "asked") throw new Error(JSON.stringify(answer));
  return answer.id;
}

type Moved = Work & { id: CodeChannelId; channel: string };

async function moved(): Promise<Moved> {
  const work = await begun();
  const channel = `C0CODE${tick}`;
  return { ...work, channel, id: await moveWork(db, world, work, channel) };
}

const byId = (id: string): HidingRef => ({ by: "id", id });

async function hide(ref: HidingRef): Promise<string> {
  const done = await hiding().hide({
    ...actIn(world, world.primaryOwner),
    ref,
    reason: "sensitive",
    keep: [],
  });
  if (done.outcome !== "hidden") throw new Error(done.outcome);
  return done.hiddenId;
}

const restore = async (hiddenId: string) =>
  expect(
    await hiding().restore({ ...actIn(world, world.primaryOwner), hiddenId }),
  ).toEqual({ outcome: "done" });

/** The hiding a post there finds, by whichever agent hears it. */
const hiddenAt = (channelId: string, threadTs: string, of = world) =>
  createPostgresBoundReplyStore(db).hiddenByAdmin({
    installationId: of.installationId,
    channelId,
    threadTs,
  });

const channelRow = (id: CodeChannelId) =>
  one<{ state: string; refusal: string | null; archived: boolean }>(sql`
    SELECT state, refusal, archived_at IS NOT NULL AS archived
    FROM code_channels WHERE id = ${id}::uuid`);

const openLink = async (work: Work) =>
  one<{ channel: string; thread: string }>(sql`
    SELECT channel_id AS channel, thread_id AS thread FROM session_links
    WHERE session_id = ${work.sessionId}::uuid AND closed_at IS NULL`);

const closeWork = (work: Work) =>
  run(sql`
    UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
    WHERE session_id = ${work.sessionId}::uuid AND closed_at IS NULL`);

/** Whatever a pass over the code channels would do now, by its step. */
async function toDo() {
  const [toOpen, toTell, ended, toEnd, toShut, tabs] = [
    await store().toOpen(10, 0),
    await store().toTell(10),
    await store().markEnded(),
    await store().toEnd(10, 0),
    await store().toShut(10, 0),
    await store().pullRequestsToShow(10),
  ];
  return {
    toOpen: toOpen.length,
    toTell: toTell.length,
    ended,
    toEnd: toEnd.length,
    toShut: toShut.length,
    tabs: tabs.length,
  };
}
const NOTHING = {
  toOpen: 0,
  toTell: 0,
  ended: 0,
  toEnd: 0,
  toShut: 0,
  tabs: 0,
};

/** Another agent called in the code channel, and what it began there. */
async function calledIn(work: Moved) {
  const beside = await besideAgent(db, world);
  const threadTs = thread();
  const topic = await hidingThread(
    db,
    beside,
    threadTs,
    world.member,
    work.channel,
  );
  return { beside, ...topic, threadTs };
}

describe("hidden from either place", () => {
  test.each([
    ["the session", (work: Moved) => byId(work.sessionId)],
    [
      "a message of the thread",
      (work: Moved): HidingRef => ({
        by: "slack",
        channelId: HIDING_CHANNEL,
        ts: work.threadTs,
        threadTs: null,
      }),
    ],
    [
      "any message of the code channel",
      (work: Moved): HidingRef => ({
        by: "slack",
        channelId: work.channel,
        ts: "1790000000.000900",
        threadTs: null,
      }),
    ],
    [
      "what another agent talked of there",
      (_: Moved, other: HidingTopic) => byId(other.topicId),
    ],
    [
      "a session another agent began there",
      (_: Moved, other: HidingTopic) => byId(other.sessionId),
    ],
  ] as const)(
    "%s: both are hidden, with every session of the two",
    async (_name, refOf) => {
      const work = await moved();
      const other = await calledIn(work);
      const kept = await moved();
      const hiddenId = await hide(refOf(work, other));
      expect(
        await one(sql`
        SELECT slack_channel_id AS channel, slack_thread_ts AS thread
        FROM hidden_conversations WHERE id = ${hiddenId}::uuid`),
      ).toEqual({ channel: HIDING_CHANNEL, thread: work.threadTs });
      for (const session of [work.sessionId, other.sessionId]) {
        expect(await sessionHidingOf(db, session)).not.toBeNull();
      }
      expect(await hiddenAt(HIDING_CHANNEL, work.threadTs)).toEqual({
        id: hiddenId,
        inCodeChannel: false,
      });
      for (const at of ["1790000000.000900", other.threadTs]) {
        for (const of of [world, other.beside]) {
          expect(await hiddenAt(work.channel, at, of)).toEqual({
            id: hiddenId,
            inCodeChannel: true,
          });
        }
      }
      // Another thread's work, its code channel too, is as it was.
      expect(await sessionHidingOf(db, kept.sessionId)).toBeNull();
      expect(await hiddenAt(HIDING_CHANNEL, kept.threadTs)).toBeNull();
      expect(await hiddenAt(kept.channel, "1790000000.000900")).toBeNull();
    },
  );

  test("what another agent was still to do there ends", async () => {
    const work = await moved();
    const other = await calledIn(work);
    await run(sql`
      UPDATE conversation_turns SET state = 'running', ended_at = NULL,
        decision = NULL, answer_text = NULL WHERE id = ${other.turnId}::uuid`);
    await run(sql`
      INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
        conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
        source_ts, due_at, note, state)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${other.beside.agentId}::uuid, ${other.conversationId}::uuid,
        ${other.topicId}::uuid, ${other.turnId}::uuid, 'slack_user', 'U0A',
        ${other.threadTs}, now() + interval '9 days', 'note', 'pending')`);
    await run(sql`
      INSERT INTO agent_waits (id, workspace_id, agent_id, topic_id,
        armed_turn_id, source_ts, target_kind, repository_id,
        pull_request_number, note, state, asked_by_kind, asked_by_id,
        expires_at)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${other.beside.agentId}::uuid, ${other.topicId}::uuid,
        ${other.turnId}::uuid, ${other.threadTs}, 'pr_merged', 'acme/app', 7,
        'note', 'waiting', 'user', ${idOf(world.member)},
        now() + interval '9 days')`);
    await hide(byId(work.sessionId));
    expect(
      await one(sql`
        SELECT (SELECT state FROM conversation_turns
            WHERE id = ${other.turnId}::uuid) AS turn,
          (SELECT state FROM conversation_follow_ups
            WHERE topic_id = ${other.topicId}::uuid) AS follow_up,
          (SELECT state FROM agent_waits
            WHERE topic_id = ${other.topicId}::uuid) AS wait`),
    ).toEqual({ turn: "no_decision", follow_up: "cancelled", wait: "ended" });
  });

  test("an agent that reads the code channel is given none of it", async () => {
    const work = await moved();
    const withheld = async () =>
      (
        await createPostgresConversationReadToolStore(db).withheldAmong(
          world.workspaceId,
          [
            {
              teamId: HIDING_TEAM,
              channelId: work.channel,
              ts: "1790000000.000900",
            },
          ],
        )
      ).length;
    expect(await withheld()).toBe(0);
    await hide(byId(work.sessionId));
    expect(await withheld()).toBe(1);
  });

  test("a post to the code channel that names no session does not go", async () => {
    const work = await moved();
    const id = await outboxRow(work.channel, "x");
    expect(await endHiddenPost(db, id)).toBe(false);
    await hide(byId(work.sessionId));
    const after = await outboxRow(work.channel, "x");
    expect(await endHiddenPost(db, after)).toBe(true);
  });

  test.each([
    ["the code channel", "the thread it came from"],
    ["the thread it came from", "the code channel"],
  ] as const)(
    "a request to hide it asked in %s is taken back in %s, once",
    async (askedIn, takenBackIn) => {
      const work = await moved();
      const by = {
        workspaceId: world.workspaceId,
        userId: idOf(world.member),
      };
      const refIn = (place: typeof askedIn | typeof takenBackIn): HidingRef => {
        const [channelId, threadTs] =
          place === "the code channel"
            ? [work.channel, SLACK_CHANNEL_THREAD_TS]
            : [HIDING_CHANNEL, work.threadTs];
        return { by: "slack", channelId, ts: threadTs, threadTs };
      };
      const asked = await hiding().ask({
        ...by,
        ref: refIn(askedIn),
        reason: null,
        requestId: randomUUID(),
      });
      const waiting = async () =>
        (await hiding().requests(world.workspaceId)).map(({ id }) => id);
      expect(await waiting()).toEqual([asked?.id ?? ""]);
      const takeBack = () =>
        hiding().withdrawAt({ ...by, ref: refIn(takenBackIn) });
      expect(await takeBack()).toBe("withdrawn");
      expect(await waiting()).toEqual([]);
      expect(await takeBack()).toBe("cancelled");
    },
  );
});

/** The conversation at `ref` as the primary owner is shown it before a hide. */
async function shownTo(of: HidingWorld, ref: HidingRef) {
  const got = await hiding().preview({ ...actIn(of, of.primaryOwner), ref });
  if (got.outcome !== "found") throw new Error(got.outcome);
  return got.conversation;
}

const statusOf = (sessionId: string) =>
  one(sql`SELECT status FROM sessions WHERE id = ${sessionId}::uuid`);

describe.each(["thread", "code channel"] as const)(
  "a session made in the %s as the conversation is hidden",
  (where) => {
    /** One another agent began there, its link not holding it yet. */
    async function unlinked() {
      const work = await moved();
      const beside = await besideAgent(db, world);
      const link = await linkIn(db, beside, {
        ...(where === "thread"
          ? { channelId: HIDING_CHANNEL, threadTs: work.threadTs }
          : { channelId: work.channel, threadTs: thread() }),
        sessionId: null,
      });
      const sessionId = await openedSession(db, beside, world.member, null);
      return { work, link, sessionId };
    }

    test("and linked after is hidden with it, and stopped", async () => {
      const { work, link, sessionId } = await unlinked();
      const queued = await statusOf(sessionId);
      const hiddenId = await hide(byId(work.sessionId));
      expect(await statusOf(sessionId)).toEqual(queued);
      await createPostgresSessionLinkStore(db).attachSession(link, sessionId);
      expect(await sessionHidingOf(db, sessionId)).toBe(hiddenId);
      expect(await statusOf(sessionId)).not.toEqual(queued);
      expect(await statusOf(sessionId)).toEqual(await statusOf(work.sessionId));
    });

    test("and not linked by then is found by what made it, and stopped", async () => {
      const { work, link, sessionId } = await unlinked();
      const receipt = randomUUID();
      await run(sql`
        INSERT INTO receipts (id, owner_id, operation, target_ref, status,
          result)
        VALUES (${receipt}::uuid, ${world.workspaceId}, 'create_session',
          '{}'::jsonb, 'succeeded',
          jsonb_build_object('session_id', ${sessionId}::text))`);
      await run(sql`
        INSERT INTO idempotency_keys (principal, operation, resource, key,
          payload_hash, receipt_id)
        VALUES (${world.workspaceId}, 'create_session', 'sessions', ${link},
          'hash', ${receipt}::uuid)`);
      const hiddenId = await hide(byId(work.sessionId));
      expect(await sessionHidingOf(db, sessionId)).toBe(hiddenId);
      expect(await statusOf(sessionId)).toEqual(await statusOf(work.sessionId));
    });
  },
);

test("another agent's session linked in the code channel, or its person's own there, is hidden too", async () => {
  const work = await moved();
  const beside = await besideAgent(db, world);
  const [linked, own] = [
    await openedSession(db, beside, world.member, null),
    await openedSession(db, beside, world.member, null),
  ];
  const at = { channelId: work.channel, threadTs: thread() };
  await linkIn(db, beside, { ...at, sessionId: linked });
  await run(sql`
    INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id,
      installation_id, channel_id, thread_ts, requester_user_id, post_mode)
    VALUES (${own}::uuid, ${world.workspaceId}::uuid,
      ${beside.agentId}::uuid, ${beside.installationId}::uuid,
      ${at.channelId}, ${at.threadTs}, ${idOf(world.member)}::uuid,
      'review')`);
  const hiddenId = await hide(byId(work.sessionId));
  for (const id of [linked, own]) {
    expect(await sessionHidingOf(db, id)).toBe(hiddenId);
  }
});

test("two agents' code channels of one thread are hidden and deleted as one, another thread's and another workspace's kept", async () => {
  const work = await moved();
  const beside = await besideAgent(db, world);
  await allowCodeChannels(db, beside);
  const second = await begunWork(db, beside, work.threadTs);
  await moveWork(db, beside, second, "C0TWO");
  const near = await begun();
  const elsewhere = await hidingWorld(db);
  const same = await hidingThread(
    db,
    elsewhere,
    thread(),
    elsewhere.member,
    work.channel,
  );
  const word = randomUUID();
  await run(sql`
    UPDATE conversation_turns SET answer_text = ${word}
    WHERE id IN (${near.turnId}::uuid, ${same.turnId}::uuid)`);
  const hiddenId = await hide({
    by: "slack",
    channelId: "C0TWO",
    ts: "1790000000.000900",
    threadTs: null,
  });
  for (const { sessionId } of [work, second]) {
    expect(await sessionHidingOf(db, sessionId)).toBe(hiddenId);
  }
  for (const { sessionId } of [near, same]) {
    expect(await sessionHidingOf(db, sessionId)).toBeNull();
  }
  await deleted(hiddenId);
  expect((await toDo()).toShut).toBe(2);
  expect(
    await one(sql`
      SELECT count(*)::int AS n FROM conversation_turns
      WHERE answer_text = ${word}`),
  ).toEqual({ n: 2 });
});

describe("work in a code channel", () => {
  const movable = async (link: string) =>
    (
      await one<{ may: boolean }>(
        sql`SELECT ${linkMovable(sql`${link}::uuid`)} AS may`,
      )
    )?.may;

  test("begun there is not moved to another; what was moved there is said to be there", async () => {
    const work = await moved();
    const beside = await besideAgent(db, world);
    await allowCodeChannels(db, beside);
    const other = await begunWork(db, beside, thread(), work.channel);
    expect(await movable(other.link)).toBe(false);
    expect(await askToMove(db, beside, other)).toEqual({ outcome: "nested" });
    expect(await ask(work)).toEqual({
      outcome: "there",
      channelId: work.channel,
    });
    // Nor by the agent whose work was moved there.
    const again = await begunWork(db, world, thread(), work.channel);
    expect(await ask(again)).toEqual({ outcome: "nested" });
    // Back in a thread of the channel it may.
    const outside = await begunWork(db, beside, thread());
    expect(await movable(outside.link)).toBe(true);
    expect((await askToMove(db, beside, outside)).outcome).toBe("asked");
  });

  test("a channel with the id of another workspace's code channel, or another Slack team's, is none", async () => {
    const work = await moved();
    const elsewhere = await hidingWorld(db);
    const beside = await besideAgent(db, world);
    await run(sql`
      UPDATE slack_installations SET team_id = 'T0OTHER'
      WHERE id = ${beside.installationId}::uuid`);
    for (const of of [elsewhere, beside]) {
      await allowCodeChannels(db, of);
      const link = await linkIn(db, of, {
        channelId: work.channel,
        threadTs: thread(),
        sessionId: await openedSession(db, of, of.member, null),
      });
      expect(await movable(link)).toBe(true);
    }
  });
});

describe("work a private channel moved to a private code channel", () => {
  /** The work, another agent's in the code channel, and who reads them. */
  async function privately() {
    world = await hidingWorld(db, "private_channel");
    await allowCodeChannels(db, world);
    const work = await begun();
    const channel = `C0PRIV${tick}`;
    const id = await moveWork(db, world, work, channel, true);
    const other = await calledIn({ ...work, id, channel });
    await run(sql`
      UPDATE surface_bindings SET external_surface_id = ${channel},
        surface_kind = 'private_channel'
      WHERE id = ${other.beside.bindingId}::uuid`);
    const there = await one<{ id: ConversationId }>(sql`
      SELECT conversation_id AS id FROM code_channels
      WHERE id = ${id}::uuid`);
    const act = actIn(world, world.admin);
    const readerIn = (...privateChannels: ConversationId[]) => ({
      ...act,
      viewer: { ...act.viewer, privateChannels },
    });
    const inCode = [other.conversationId, there?.id as ConversationId] as const;
    return {
      work,
      other,
      channel,
      inCodeChannel: readerIn(...inCode),
      inOrigin: readerIn(work.conversationId),
      inBoth: readerIn(work.conversationId, ...inCode),
    };
  }

  test("an owner in the code channel alone hides it and is told nothing of where it came from", async () => {
    const { work, other, channel, inCodeChannel } = await privately();
    const nothing = (of: unknown) => {
      const said = JSON.stringify(of);
      for (const word of [
        HIDING_CHANNEL,
        work.threadTs,
        work.topicId,
        work.sessionId,
        idOf(world.member),
      ]) {
        expect(said).not.toContain(word);
      }
    };
    for (const ref of [
      byId(other.sessionId),
      byId(other.topicId),
      {
        by: "slack",
        channelId: channel,
        ts: "1790000000.000900",
        threadTs: null,
      },
    ] satisfies HidingRef[]) {
      expect(await hiding().preview({ ...inCodeChannel, ref })).toEqual({
        outcome: "found",
        conversation: null,
      });
    }
    const done = await hiding().hide({
      ...inCodeChannel,
      ref: byId(other.sessionId),
      reason: "sensitive",
      keep: [],
    });
    nothing(done);
    if (done.outcome !== "hidden") throw new Error(done.outcome);
    const { hiddenId } = done;
    expect(await sessionHidingOf(db, work.sessionId)).toBe(hiddenId);
    const found = await hiding().find({ ...inCodeChannel, hiddenId });
    expect(found).toMatchObject({ id: hiddenId, conversation: null });
    nothing(found);
    const listed = await hiding().list({
      ...inCodeChannel,
      cursor: undefined,
      limit: 5,
    });
    expect(listed.items).toHaveLength(1);
    nothing(listed);
    // Not theirs to bring back, as they cannot see all that would be.
    expect(await hiding().restore({ ...inCodeChannel, hiddenId })).toEqual({
      outcome: "primary_owner_only",
    });
  });

  test("whoever is in the channel it came from is shown it, and of the code channel what they may see", async () => {
    const { work, other, inOrigin, inBoth } = await privately();
    const shown = async (reader: typeof inOrigin) => {
      const got = await hiding().preview({
        ...reader,
        ref: byId(other.sessionId),
      });
      const of = got.outcome === "found" ? got.conversation : null;
      return [
        of?.place.channelId,
        of?.topicId,
        of?.sessions.map((session) => session.id),
      ];
    };
    expect(await shown(inOrigin)).toEqual([HIDING_CHANNEL, work.topicId, []]);
    expect(await shown(inBoth)).toEqual([
      HIDING_CHANNEL,
      work.topicId,
      [work.sessionId, other.sessionId],
    ]);
  });
});

test("only who began the thread may ask for the hide, told in the code channel that it is the thread's", async () => {
  const work = await moved();
  const other = await calledIn(work);
  const caller = await person(db, world.workspaceId, "member");
  await run(sql`
    UPDATE conversation_turns SET requester_id = ${idOf(caller)}
    WHERE id = ${other.turnId}::uuid`);
  await run(sql`
    UPDATE sessions SET created_by_user_id = ${idOf(caller)}::uuid
    WHERE id = ${other.sessionId}::uuid`);
  const told = async (who: Caller, ref: HidingRef) => {
    const { workspaceId, userId, viewer } = actIn(world, who);
    const { mayAsk, inCodeChannel } = await hiding().toldOf({
      workspaceId,
      userId,
      viewer,
      ref,
    });
    return { mayAsk, inCodeChannel };
  };
  const at = (channelId: string, threadTs: string): HidingRef => ({
    by: "slack",
    channelId,
    ts: threadTs,
    threadTs,
  });
  const places = [
    [at(work.channel, other.threadTs), true],
    [at(work.channel, SLACK_CHANNEL_THREAD_TS), true],
    [byId(other.sessionId), false],
    [at(HIDING_CHANNEL, work.threadTs), false],
  ] as const;
  for (const [ref, inCodeChannel] of places) {
    expect(await told(caller, ref)).toEqual({ mayAsk: false, inCodeChannel });
    expect(await told(world.member, ref)).toEqual({
      mayAsk: true,
      inCodeChannel,
    });
  }
  // Where nobody spoke first in the thread, who asked for the work did.
  await run(sql`
    DELETE FROM conversation_turn_sessions
    WHERE turn_id = ${work.turnId}::uuid`);
  await run(sql`
    DELETE FROM conversation_turns WHERE id = ${work.turnId}::uuid`);
  expect((await told(caller, byId(other.sessionId))).mayAsk).toBe(false);
  expect((await told(world.member, byId(work.sessionId))).mayAsk).toBe(true);
});

test.each(["thread", "code channel"] as const)(
  "a routine made in the %s is among what stays",
  async (where) => {
    const work = await moved();
    const other = await calledIn(work);
    const [at, agentId] =
      where === "thread"
        ? [work, world.agentId]
        : [other, other.beside.agentId];
    const routine = randomUUID();
    await run(sql`
      INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
        schedule, time_zone, installation_id, channel_id, state)
      VALUES (${routine}::uuid, ${world.workspaceId}::uuid, ${agentId}::uuid,
        'n', 'i', '{"kind":"daily","time":"09:00"}', 'Asia/Seoul',
        ${world.installationId}::uuid, ${HIDING_CHANNEL}, 'on')`);
    await run(sql`
      INSERT INTO routine_proposals (id, workspace_id, agent_id,
        conversation_id, topic_id, turn_id, installation_id, channel_id,
        draft, state, expires_at, routine_id, started_by_user_id, started_at)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${agentId}::uuid, ${at.conversationId}::uuid, ${at.topicId}::uuid,
        ${at.turnId}::uuid, ${world.installationId}::uuid, ${HIDING_CHANNEL},
        '{}'::jsonb, 'started', now() + interval '1 day', ${routine}::uuid,
        ${idOf(world.member)}::uuid, now())`);
    const shown = await shownTo(world, byId(work.sessionId));
    expect(shown?.routines.map(({ id }) => id)).toEqual([routine]);
  },
);

test("a line the channel's summary has of the code channel is among what stays", async () => {
  const work = await moved();
  const summarized = async () =>
    (await shownTo(world, byId(work.sessionId)))?.summarized;
  expect(await summarized()).toBe(false);
  await saidIn(work, randomUUID());
  expect(await summarized()).toBe(true);
});

describe("another workspace", () => {
  /** One with a thread of the same id, whose agent may open code channels. */
  async function elsewhereWith(work: Work) {
    const elsewhere = await hidingWorld(db);
    await allowCodeChannels(db, elsewhere);
    return {
      elsewhere,
      twin: await begunWork(db, elsewhere, work.threadTs),
    };
  }

  test("with a channel of the code channel's id keeps all of its own, as does another Slack team", async () => {
    const work = await moved();
    const mine = world;
    const { elsewhere, twin } = await elsewhereWith(work);
    const word = randomUUID();
    world = elsewhere;
    await saidIn({ ...work, ...twin }, word);
    const row = await outboxRow(work.channel, "x");
    world = mine;
    const theirs = rowsOf<{ id: string }>(
      await run(sql`
        SELECT id::text AS id FROM sessions
        WHERE workspace_id = ${elsewhere.workspaceId}::uuid`),
    );
    const said = await one<{ id: string }>(sql`
      SELECT id::text AS id FROM conversation_topics
      WHERE workspace_id = ${elsewhere.workspaceId}::uuid
        AND slack_channel_id = ${work.channel}`);
    const shown = await shownTo(elsewhere, byId(said?.id ?? ""));
    expect(shown?.place.channelId).toBe(work.channel);

    const before = await rowsHolding(db, word);
    const hiddenId = await hide(byId(work.sessionId));
    for (const { id } of theirs) {
      expect(await sessionHidingOf(db, id)).toBeNull();
    }
    const at = "1790000000.000900";
    expect(await hiddenAt(work.channel, at, elsewhere)).toBeNull();
    const withheld = async (workspaceId: string, teamId: string) =>
      (
        await createPostgresConversationReadToolStore(db).withheldAmong(
          workspaceId,
          [{ teamId, channelId: work.channel, ts: at }],
        )
      ).length;
    expect(await withheld(mine.workspaceId, HIDING_TEAM)).toBe(1);
    expect(await withheld(elsewhere.workspaceId, HIDING_TEAM)).toBe(0);
    expect(await withheld(mine.workspaceId, "T0OTHER")).toBe(0);
    expect(await endHiddenPost(db, row)).toBe(false);
    await deleted(hiddenId);
    expect(await rowsHolding(db, word)).toEqual(before);
  });

  test("whose work of the same thread id has a code channel keeps it, and its id is no code channel here", async () => {
    const work = await moved();
    const { elsewhere, twin } = await elsewhereWith(work);
    await moveWork(db, elsewhere, twin, "C0TWIN");
    const beside = await besideAgent(db, world);
    const threadTs = thread();
    const own = await hidingThread(
      db,
      beside,
      threadTs,
      world.member,
      "C0TWIN",
    );
    for (const ref of [
      byId(own.topicId),
      { by: "slack", channelId: "C0TWIN", ts: threadTs, threadTs: null },
    ] satisfies HidingRef[]) {
      expect((await shownTo(world, ref))?.place.channelId).toBe("C0TWIN");
    }
    // One made there is no part of the other's thread, hidden or not.
    const link = await linkIn(db, beside, {
      channelId: "C0TWIN",
      threadTs: thread(),
      sessionId: null,
    });
    await hide(byId(work.sessionId));
    const late = await openedSession(db, beside, world.member, null);
    await createPostgresSessionLinkStore(db).attachSession(link, late);
    for (const id of [twin.sessionId, own.sessionId, late]) {
      expect(await sessionHidingOf(db, id)).toBeNull();
    }
    expect(await hiddenAt("C0TWIN", "1790000000.000900", elsewhere)).toBeNull();
  });
});

/** A row of Werft's own to the channel: it says no session. */
async function outboxRow(channel: string, text: string, status = "pending") {
  const id = randomUUID();
  await run(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
    SELECT ${id}::uuid, ${world.workspaceId}::uuid, ${world.agentId}::uuid,
      a.id, ${world.installationId}::uuid, 'failure_notice', ${channel},
      ${SLACK_CHANNEL_THREAD_TS}, ${JSON.stringify({ text })}::jsonb,
      ${randomUUID()}, ${status}
    FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  return id;
}

describe("while it is hidden", () => {
  test("nothing is done with the channel or said of it, though the work closes meanwhile", async () => {
    const work = await moved();
    await hide(byId(work.sessionId));
    await closeWork(work);
    expect(await toDo()).toEqual(NOTHING);
    expect(await channelRow(work.id)).toMatchObject({ state: "open" });
  });

  test("a channel whose end was still to be told waits", async () => {
    const work = await moved();
    await closeWork(work);
    expect(await store().markEnded()).toBe(1);
    const hiddenId = await hide(byId(work.sessionId));
    expect(await toDo()).toEqual(NOTHING);
    await restore(hiddenId);
    expect(await toDo()).toEqual({ ...NOTHING, toEnd: 1 });
  });

  test("a channel moved to and not told of yet is told of once it is back", async () => {
    const work = await moved();
    await run(sql`
      UPDATE code_channels SET told_at = NULL WHERE id = ${work.id}::uuid`);
    const hiddenId = await hide(byId(work.sessionId));
    expect(await toDo()).toEqual(NOTHING);
    await restore(hiddenId);
    expect(await toDo()).toEqual({ ...NOTHING, toTell: 1 });
  });

  test("its pull request is shown there once it is back", async () => {
    const work = await moved();
    await run(sql`
      INSERT INTO pull_requests (session_id, url, repository_id, number)
      VALUES (${work.sessionId}::uuid, 'https://github.com/acme/app/pull/7',
        'acme/app', 7)`);
    await run(sql`
      INSERT INTO session_outcomes (id, owner_id, session_id, type, url, state,
        state_changed_at)
      VALUES (gen_random_uuid(), ${world.workspaceId},
        ${work.sessionId}::uuid, 'github_pull_request',
        'https://github.com/acme/app/pull/7', 'open', now())`);
    const hiddenId = await hide(byId(work.sessionId));
    expect(await toDo()).toEqual(NOTHING);
    await restore(hiddenId);
    expect(await toDo()).toEqual({ ...NOTHING, tabs: 1 });
  });

  test("a channel is neither asked for nor opened, and one Slack was opening waits", async () => {
    const work = await begun();
    const id = await asked(work);
    const other = await begun();
    const hiddenId = await hide(byId(work.sessionId));
    await hide(byId(other.sessionId));
    expect(await ask(other)).toEqual({ outcome: "refused", reason: "ended" });
    expect(await toDo()).toEqual(NOTHING);
    // Slack answered as it was hidden.
    await store().opened(id, "C0LATE");
    const at = { originPrivate: false, isPrivate: false };
    expect(await store().move(id, at)).toBe("hidden");
    expect(await openLink(work)).toMatchObject({ channel: HIDING_CHANNEL });
    await restore(hiddenId);
    expect(await toDo()).toEqual({ ...NOTHING, toOpen: 1 });
    expect(await store().move(id, at)).toBe("moved");
  });

  test("a post in the thread is not taken to the channel, and either place is told apart from one that is over", async () => {
    const work = await moved();
    const linked = () => store().movedLink(app, HIDING_CHANNEL, work.threadTs);
    expect(await linked()).not.toBeNull();
    const hiddenId = await hide(byId(work.sessionId));
    expect(await linked()).toBeNull();
    expect(await store().channelOf(app, work.channel)).toMatchObject({
      hidden: true,
    });
    await restore(hiddenId);
    expect(await linked()).not.toBeNull();
    expect(await store().channelOf(app, work.channel)).toMatchObject({
      open: true,
      hidden: false,
    });
  });
});

describe("brought back", () => {
  test("the work goes on in its code channel", async () => {
    const work = await moved();
    await restore(await hide(byId(work.sessionId)));
    expect(await toDo()).toEqual(NOTHING);
    expect(await channelRow(work.id)).toMatchObject({ state: "open" });
    expect(await openLink(work)).toEqual({
      channel: work.channel,
      thread: SLACK_CHANNEL_THREAD_TS,
    });
  });

  test("where a person archived the channel meanwhile it stays so, and the work goes on in its thread", async () => {
    const work = await moved();
    const hiddenId = await hide(byId(work.sessionId));
    expect(
      await store().returnToThread(app, work.channel, new Date()),
    ).toMatchObject({ sessionId: work.sessionId });
    expect(await toDo()).toEqual(NOTHING);
    await restore(hiddenId);
    expect(await channelRow(work.id)).toMatchObject({
      state: "returned",
      archived: true,
    });
    expect(await openLink(work)).toEqual({
      channel: HIDING_CHANNEL,
      thread: work.threadTs,
    });
    // The thread is told, and no step opens or archives anything.
    expect(await toDo()).toEqual({ ...NOTHING, toTell: 1 });
  });
});

/** Books it and lets its days go by. */
async function due(hiddenId: string) {
  await run(sql`
    UPDATE hidden_conversations SET state = 'delete_scheduled',
      delete_reason = 'personal_data', delete_after = now()
    WHERE id = ${hiddenId}::uuid`);
}
const deletionPass = () =>
  createPostgresConversationDeletion(db, "disabled").run((error) => {
    throw error;
  });
async function purgeSessions() {
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
}
/** Deleted for good, with whatever Slack will say of the channel to come. */
async function deleted(hiddenId: string) {
  await due(hiddenId);
  expect(await deletionPass()).toMatchObject({ waiting: 1 });
  await purgeSessions();
  expect(await deletionPass()).toMatchObject({ finished: 1 });
  expect(
    await one(sql`
      SELECT state FROM hidden_conversations WHERE id = ${hiddenId}::uuid`),
  ).toEqual({ state: "deleted" });
}

describe("deleted for good", () => {
  test("the channel is archived when the deletion is over, and not a step before", async () => {
    const work = await moved();
    const hiddenId = await hide(byId(work.sessionId));
    await due(hiddenId);
    expect(await toDo()).toEqual(NOTHING);
    await deletionPass();
    expect(await toDo()).toEqual(NOTHING);
    await purgeSessions();
    expect(await toDo()).toEqual(NOTHING);
    await deletionPass();
    // Nothing is told of its end, which is the deletion's.
    expect(await toDo()).toEqual({ ...NOTHING, toShut: 1 });
    expect(await store().toShut(10, LEASE)).toMatchObject([
      { id: work.id, channelId: work.channel, workspaceId: world.workspaceId },
    ]);
    // Held by that pass.
    expect(await store().toShut(10, LEASE)).toEqual([]);
    await store().shut(work.id);
    await run(sql`UPDATE code_channels SET next_attempt_at = now()`);
    expect(await toDo()).toEqual(NOTHING);
    expect(await channelRow(work.id)).toMatchObject({
      state: "archived",
      archived: true,
    });
    expect(await failures()).toEqual([]);
  });

  test("where Slack never archives it the conversation is deleted all the same, and that alone is on record", async () => {
    const work = await moved();
    await deleted(await hide(byId(work.sessionId)));
    const [row] = await store().toShut(10, LEASE);
    expect(row?.attempts).toBe(1);
    await store().retry(work.id, 0);
    expect((await store().toShut(10, LEASE))[0]?.attempts).toBe(2);
    await store().shut(work.id, "restricted_action");
    await run(sql`UPDATE code_channels SET next_attempt_at = now()`);
    expect(await toDo()).toEqual(NOTHING);
    // Not said to be archived.
    expect(await channelRow(work.id)).toMatchObject({ archived: false });
    const told = await failures();
    expect(told).toEqual([
      {
        status: "failed",
        session: work.sessionId,
        result: { code_channel_id: work.id, reason: "restricted_action" },
      },
    ]);
    expect(JSON.stringify(told)).not.toContain(work.channel);
    // A second word of the same failure adds none.
    await store().shut(work.id, "restricted_action");
    expect(await failures()).toHaveLength(1);
  });

  test("a channel already archived is asked nothing more, and one not opened yet never is", async () => {
    const returned = await moved();
    const first = await hide(byId(returned.sessionId));
    await store().returnToThread(app, returned.channel, new Date());
    await deleted(first);
    const work = await begun();
    const id = await asked(work);
    await deleted(await hide(byId(work.sessionId)));
    expect(await toDo()).toEqual(NOTHING);
    expect(await channelRow(id)).toMatchObject({
      state: "refused",
      refusal: "ended",
    });
  });

  test("one Slack had opened and no work moved to is archived too", async () => {
    const work = await begun();
    const id = await asked(work);
    await store().opened(id, "C0LATE");
    await deleted(await hide(byId(work.sessionId)));
    expect(await toDo()).toEqual({ ...NOTHING, toShut: 1 });
    await store().shut(id);
    expect(await channelRow(id)).toMatchObject({
      state: "refused",
      refusal: "ended",
      archived: true,
    });
  });

  test("no table holds a word said in the code channel, and another's is as it was", async () => {
    const [word, keptWord] = [randomUUID(), randomUUID()];
    const [work, kept] = [await moved(), await moved()];
    for (const [at, text] of [
      [work, word],
      [kept, keptWord],
    ] as const) {
      await saidIn(at, text);
    }
    const before = await rowsHolding(db, keptWord);
    expect(Object.keys(await rowsHolding(db, word)).sort()).toEqual(
      Object.keys(before).sort(),
    );
    expect(Object.keys(before).sort()).toEqual([
      "channel_summary_lines.text",
      "conversation_inputs.body",
      "conversation_judgments.refs",
      "conversation_turns.answer_text",
      "slack_inbound_events.payload",
      "slack_outbox.body",
      "slack_post_authors.files",
    ]);
    await deleted(await hide(byId(work.sessionId)));
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, keptWord)).toEqual(before);
  });

  test("the judgments of the thread go, and the others of its channel stay", async () => {
    const work = await moved();
    const [inCode, other] = [
      await hidingThread(db, world, thread(), world.member, work.channel),
      await hidingThread(db, world, thread()),
    ];
    // The same time in the code channel and in another thread of the first.
    const both = "1755000000.000100";
    for (const [{ topicId }, channel] of [
      [inCode, work.channel],
      [other, HIDING_CHANNEL],
    ] as const) {
      await run(sql`
        INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
          seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
          requester_id, body, buffer_expires_at)
        VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, ${topicId}::uuid, 50, ${HIDING_TEAM},
          ${channel}, ${both}, 'slack_user', 'U0A', 'hi',
          now() + interval '1 day')`);
    }
    const turn = await one<{ id: string; conversation_id: string }>(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id,
        ended_at, decision, answer_text)
      SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id, id,
        'm2', 'decided', 'user', ${randomUUID()}, now(), 'reply', 'hi'
      FROM conversation_topics
      WHERE workspace_id = ${world.workspaceId}::uuid
        AND slack_thread_ts = ${work.threadTs}
      RETURNING id::text, conversation_id::text`);
    if (turn === undefined) throw new Error("no topic");
    const judged = async (
      refs: string[],
      [outcome, decision, reason]: [string, string | null, string],
      turnId: string | null = null,
    ) => {
      const id = randomUUID();
      await run(sql`
        INSERT INTO conversation_judgments (id, workspace_id, agent_id,
          slack_team_id, slack_channel_id, conversation_id, grade, refs,
          prompt_version, outcome, decision, reason, judged_at, turn_id,
          target_ts)
        VALUES (${id}::uuid, ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, ${HIDING_TEAM}, ${HIDING_CHANNEL},
          ${turn.conversation_id}::uuid, 'buffer_m1',
          ${`{${refs.join(",")}}`}::text[], 1, ${outcome}, ${decision},
          ${reason}, now(), ${turnId}::uuid, ${turnId && refs[0]})`);
      return id;
    };
    const quiet: [string, string, string] = ["judged", "quiet", "out_of_scope"];
    const ids = {
      ofTheThread: await judged([work.threadTs], quiet),
      ofAnother: await judged([both], quiet),
      ofNoMessage: await judged([], ["voided", null, "voided_by_delete"]),
      answeredInTheThread: await judged(
        [work.threadTs, "1756000000.000100"],
        ["judged", "speak", "needs_agent"],
        turn.id,
      ),
    };
    await deleted(await hide(byId(work.sessionId)));
    const left = rowsOf<{ id: string }>(
      await run(sql`
        SELECT id::text FROM conversation_judgments
        WHERE workspace_id = ${world.workspaceId}::uuid`),
    ).map(({ id }) => id);
    expect(
      Object.fromEntries(
        Object.entries(ids).map(([name, id]) => [name, left.includes(id)]),
      ),
    ).toEqual({
      ofTheThread: false,
      ofAnother: true,
      ofNoMessage: true,
      answeredInTheThread: false,
    });
  });
});

/** What went on record of code channels that could not be archived. */
const failures = async () =>
  rowsOf(
    await run(sql`
      SELECT status, target_ref ->> 'session_id' AS session, result
      FROM receipts WHERE operation = 'archive_deleted_code_channel'
        AND owner_id = ${world.workspaceId}`),
  );

/** `word` wherever what is said in the code channel is kept. */
async function saidIn(work: Moved, word: string) {
  const other = await calledIn(work);
  const own = sql`${world.workspaceId}::uuid, ${other.beside.agentId}::uuid`;
  const place = sql`${HIDING_TEAM}, ${work.channel}`;
  await run(sql`
    UPDATE conversation_turns SET answer_text = ${word}
    WHERE id = ${other.turnId}::uuid`);
  await run(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
      seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
      requester_id, body, buffer_expires_at)
    VALUES (gen_random_uuid(), ${own}, ${other.topicId}::uuid, 1, ${place},
      ${other.threadTs}, 'slack_user', 'U0A', ${word},
      now() + interval '1 day')`);
  await outboxRow(work.channel, word, "sent");
  await run(sql`
    INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts,
      author_kind, author_id, files)
    VALUES (${world.workspaceId}::uuid, ${place}, '1790000000.000900',
      'slack_user', 'U0A',
      ${JSON.stringify([{ id: "F0A", name: `${word}.pdf` }])}::jsonb)`);
  await run(sql`
    INSERT INTO slack_inbound_events (id, workspace_id, agent_id,
      slack_app_id, team_id, app_id, event_id, event_type, status, payload,
      conversation_key)
    SELECT gen_random_uuid(), ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, a.id, ${HIDING_TEAM}, a.app_id, ${randomUUID()},
      'message', 'failed', ${JSON.stringify({ text: word })}::jsonb,
      a.id::text || ${`:${work.channel}:1790000000.000900`}
    FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  await run(sql`
    INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      slack_team_id, slack_channel_id, conversation_id, grade, refs,
      prompt_version, outcome, decision, reason, judged_at)
    VALUES (gen_random_uuid(), ${own}, ${place},
      ${other.conversationId}::uuid, 'buffer_m1', ${`{${word}}`}::text[], 1,
      'judged', 'quiet', 'out_of_scope', now())`);
  await run(sql`
    INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
    VALUES (${world.workspaceId}::uuid, ${place}, 1)`);
  await run(sql`
    INSERT INTO channel_summary_versions (workspace_id, team_id, channel_id,
      version) VALUES (${world.workspaceId}::uuid, ${place}, 1)`);
  const line = randomUUID();
  await run(sql`
    INSERT INTO channel_summary_lines (id, workspace_id, team_id, channel_id,
      origin_id, text, written_by_agent_id, from_version)
    VALUES (${line}::uuid, ${world.workspaceId}::uuid, ${place},
      ${line}::uuid, ${word}, ${other.beside.agentId}::uuid, 1)`);
  await run(sql`
    INSERT INTO channel_summary_line_sources (line_id, input_id, workspace_id,
      team_id, channel_id, ts, thread_ts, speaker_kind, speaker_id)
    VALUES (${line}::uuid, gen_random_uuid(), ${world.workspaceId}::uuid,
      ${place}, '1790000000.000900', NULL, 'slack_user', 'U0A')`);
}
