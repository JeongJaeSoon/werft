// Each thread of a DM is shown, and told to the agent, with its own work alone:
// the threads of two agents, one with no work, and one that notes its work.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { createPostgresContextFragmentSource } from "./context-fragments.ts";
import { lockedTurnReadDeleted } from "./conversation-turns.ts";
import { createPostgresDmTalkReadStore } from "./dm-talk-reads.ts";
import {
  threadAttachedSession,
  threadWorkAdmission,
  threadWorkGone,
  threadWorkLinkedAt,
  threadWorkOver,
  threadWorkSession,
} from "./session-work.ts";

let client: PGlite;
let db: Database;
let world: World;
let work: ReturnType<typeof dmWork>;

type World = Awaited<ReturnType<typeof dmTalkWorld>>;
type Dm = Awaited<ReturnType<World["person"]>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);
afterAll(() => client.close());

/** One person's DMs with two agents; `work` is each thread's, by its topic. */
async function threads() {
  const other = await dmTalkWorld(db, { workspaceId: world.workspaceId });
  const otherWork = dmWork(db, other);
  const dm = await world.person();
  const beside = await other.person({ userId: dm.userId });
  const linked = await work.linkedThread(dm, "the notes");
  await work.ended(linked.sessionId, 1, "notes written");
  const idle = await dm.writeInSlack("hello", world.nextTs());
  const noted = await work.askedFor(dm, "the invoice");
  await work.ended(noted.sessionId, 1, "invoice checked");
  // The latest of them all.
  const theirs = await otherWork.linkedThread(beside, "the report");
  await otherWork.ended(theirs.sessionId, 1, "report sent");
  return { other, dm, beside, linked, idle, noted, theirs };
}

const own = (of: World, dm: Dm) => ({
  workspaceId: of.workspaceId,
  conversationId: dm.conversationId,
});
const page = { cursor: undefined, limit: 50 };
const talks = () => createPostgresDmTalkReadStore(db);

test("a DM and its list of threads show each thread with its own work, and one that has none with none", async () => {
  const { other, dm, beside, linked, idle, noted, theirs } = await threads();
  const shown = async (of: World, whose: Dm) => {
    const { items } = await talks().threads({ ...own(of, whose), ...page });
    return new Map(items.map(({ id, session }) => [id, session?.id ?? null]));
  };
  expect(await shown(world, dm)).toEqual(
    new Map([
      [linked.topicId, linked.sessionId],
      [idle.topicId, null],
      [noted.topicId, noted.sessionId],
    ] as [ConversationTopicId, never][]),
  );
  expect(await shown(other, beside)).toEqual(
    new Map([[theirs.topicId, theirs.sessionId as never]]),
  );

  const answers = async (of: World, whose: Dm) => {
    const { items } = await talks().talk({ ...own(of, whose), ...page });
    return items.flatMap((item) =>
      item.kind === "answer"
        ? [[item.topic_id, item.session_id, item.text]]
        : [],
    );
  };
  expect(await answers(world, dm)).toEqual([
    [noted.topicId, noted.sessionId, "invoice checked"],
  ]);
  expect(await answers(other, beside)).toEqual([]);
});

/** The DM's threads as a turn of its talk is told of them. */
async function told(of: World, dm: Dm) {
  const { receipt } = await dm.writeOnWeb("how is it going?");
  const { fragments } = await createPostgresContextFragmentSource(db).read(
    {
      kind: "dm",
      workspaceId: of.workspaceId,
      agentId: of.agentId,
      personUserId: dm.userId,
    },
    { topicId: receipt.topicId },
  );
  return new Map(
    fragments.flatMap((each) =>
      each.kind === "talk_thread"
        ? [[each.thread.topicId as string, each.thread.result]]
        : [],
    ),
  );
}

test("a turn of the DM is told of each thread's own work, and of none where there is none", async () => {
  const { other, dm, beside, linked, noted, theirs } = await threads();
  expect(await told(world, dm)).toEqual(
    new Map([
      [linked.topicId, "notes written"],
      [noted.topicId, "invoice checked"],
    ] as [string, string][]),
  );
  expect(await told(other, beside)).toEqual(
    new Map([[theirs.topicId as string, "report sent"]]),
  );
});

test("the assistant's DM shows, and is told of, each thread's own work too", async () => {
  const assistant = await dmTalkWorld(db, { kind: "assistant" });
  const its = dmWork(db, assistant);
  const dm = await assistant.person();
  const linked = await its.linkedThread(dm, "the notes");
  await its.ended(linked.sessionId, 1, "notes written");
  const idle = await dm.writeInSlack("hello", assistant.nextTs());
  const { items } = await talks().threads({ ...own(assistant, dm), ...page });
  expect(
    new Map(items.map(({ id, session }) => [id, session?.id ?? null])),
  ).toEqual(
    new Map([
      [linked.topicId, linked.sessionId],
      [idle.topicId, null],
    ] as [ConversationTopicId, never][]),
  );
  expect(await told(assistant, dm)).toEqual(
    new Map([[linked.topicId as string, "notes written"]]),
  );
});

test("what is written in a thread goes to its own work", async () => {
  const { dm, linked, idle, theirs } = await threads();
  const { items } = await talks().threads({ ...own(world, dm), ...page });
  // The composer of a thread sends to the session the thread is shown with.
  const shown = items.find(({ id }) => id === linked.topicId)?.session?.id;
  if (shown === undefined) throw new Error("no session");
  await work.saidInThread(dm, shown, "and the summary");
  const heardBy = rowsOf<{ session_id: string }>(
    await db.execute(sql`
      SELECT session_id FROM turns WHERE message = 'and the summary'
        AND session_id IN (${linked.sessionId}::uuid, ${theirs.sessionId}::uuid)`),
  );
  expect(heardBy).toEqual([{ session_id: linked.sessionId }]);
  // A message moved to a thread goes where this says.
  const workOf = (topicId: ConversationTopicId) =>
    talks().workOf({ ...own(world, dm), topicId });
  expect(await workOf(linked.topicId)).toBe(linked.sessionId as never);
  expect(await workOf(idle.topicId)).toBeNull();
});

test("[보안] a thread whose work came of a message since deleted is not told, nor written down as read: the turn gives its answer", async () => {
  const { dm, linked, noted } = await threads();
  const post = {
    teamId: world.teamId,
    channelId: "C0ELSEWHERE",
    ts: world.nextTs(),
  };
  // Its first request was asked by the post; a later turn only carries it.
  const { channelId, teamId, ts } = post;
  const place = { team_id: teamId, channel_id: channelId, ts };
  await db.execute(sql`
    UPDATE turns SET sources = ${JSON.stringify({
      direct: [],
      inherited: [place],
    })}::jsonb
    WHERE session_id = ${linked.sessionId}::uuid AND sequence = 1`);
  expect([...(await told(world, dm)).keys()]).toContain(linked.topicId);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    ...post,
    workspaceId: world.workspaceId,
    at: new Date(),
  });
  expect([...(await told(world, dm)).keys()]).toEqual([noted.topicId]);

  const { turnId } = await dm.writeOnWeb("what is left to do?");
  await dm.decided(turnId, "the invoice is checked");
  const read = await db.transaction((tx) => lockedTurnReadDeleted(tx, turnId));
  expect(read?.deleted).toBe(false);
  expect(JSON.stringify(read?.sources)).not.toContain(ts);
});

// Whatever a caller names its own table, the thread it asks about is its own.
test.each(["l", "s", "tp", "i", "sa", "dl", "ended", "asked", "th"])(
  "the work of a thread is the one the caller names, from a table it calls %s",
  async (name) => {
    const { linked, idle, theirs } = await threads();
    const at = sql.raw(name);
    const agent = sql`${at}.agent_id`;
    const topic = sql`${at}.id`;
    const read = async (what: SQL) =>
      new Map(
        rowsOf<{ id: string; is: unknown }>(
          await db.execute(sql`
            SELECT ${topic} AS id, ${what} AS is
            FROM conversation_topics ${at} WHERE ${topic} IN (
              ${linked.topicId}::uuid, ${idle.topicId}::uuid,
              ${theirs.topicId}::uuid)`),
        ).map((row) => [row.id, row.is]),
      );
    const sessions = new Map<string, unknown>([
      [linked.topicId, linked.sessionId],
      [idle.topicId, null],
      [theirs.topicId, theirs.sessionId],
    ]);
    const long = sql`${at}.created_at + interval '1 day'`;
    expect(await read(threadWorkSession(agent, topic))).toEqual(sessions);
    expect(await read(threadWorkSession(agent, topic, long))).toEqual(sessions);
    expect(await read(threadAttachedSession(agent, topic))).toEqual(sessions);
    const before = sql`${at}.created_at - interval '1 day'`;
    expect([
      ...(await read(threadWorkSession(agent, topic, before))).values(),
    ]).toEqual([null, null, null]);
    const of = (value: unknown) =>
      new Map(
        [...sessions].map(([id, has]) => [id, has === null ? null : value]),
      );
    expect(await read(threadWorkAdmission(agent, topic))).toEqual(of("active"));
    expect(await read(threadWorkOver(agent, topic))).toEqual(of(false));
    expect(
      await read(sql`${threadWorkLinkedAt(agent, topic)} IS NOT NULL`),
    ).toEqual(new Map([...sessions].map(([id, has]) => [id, has !== null])));
    // Detached since the time the caller names, or before it.
    await db.execute(sql`
      UPDATE session_links SET revoked_at = now()
      WHERE session_id = ${linked.sessionId}::uuid`);
    const since = sql`${at}.created_at - interval '1 hour'`;
    const gone = async (from: SQL) => {
      const all = await read(threadWorkGone(agent, topic, from));
      return [all.get(linked.topicId), all.get(idle.topicId)];
    };
    expect(await gone(since)).toEqual([true, null]);
    expect(await gone(long)).toEqual([false, null]);
  },
);
