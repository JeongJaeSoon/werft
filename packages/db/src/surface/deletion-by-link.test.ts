import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { insertHiddenConversation } from "../conversations/index.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { putAway, sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import {
  actIn,
  aloneInThread,
  copyOf,
  deletedBy,
  type HidingTopic,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

// A session's link names its own conversation: what went on from another one
// is deleted without that other.

let client: PGlite;
let db: Database;
let world: HidingWorld;
let store: ReturnType<typeof createPostgresConversationHiding>;
let colleague: Caller;
let tick = 0;

const thread = () => {
  tick += 1;
  return `17300000${String(tick).padStart(2, "0")}.000100`;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresConversationHiding(db, "disabled");
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  await db.execute(sql`DELETE FROM hidden_conversations`);
  await markDeletionsReplayed(db, await servedBy(db));
  world = await hidingWorld(db);
  colleague = await person(db, world.workspaceId, "member");
});

const act = (who: Caller = world.admin) => actIn(world, who);
const byId = (id: string) => ({ by: "id", id }) as const;
const preview = (id: string, who?: Caller) =>
  store.preview({ ...act(who), ref: byId(id) });
const cancel = async (hiddenId: string, who?: Caller) =>
  (await store.cancelDeletion({ ...act(who), hiddenId })).outcome;
const restore = async (hiddenId: string, who?: Caller) =>
  (await store.restore({ ...act(who), hiddenId })).outcome;
const book = (id: string, who = world.admin) => deletedBy(db, world, who, id);
const tryBooking = (id: string, who?: Caller) =>
  store.scheduleDeletion({
    ...act(who),
    ref: byId(id),
    reason: "personal_data",
  });

/** The days of the booking are over, and it is carried out. */
async function carriedOut(hiddenId: string) {
  await db.execute(sql`
    UPDATE hidden_conversations SET delete_after = now()
    WHERE id = ${hiddenId}::uuid`);
  const pass = () =>
    createPostgresConversationDeletion(db, "disabled").run((error) => {
      throw error;
    });
  await pass();
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  await pass();
}

/** Which of the sessions, and of the conversation's turns, are deleted. */
async function erased(copy: string, { sessionId, turnId }: HidingTopic) {
  const purged = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT session_id::text AS id FROM session_cleanups
      WHERE state IN ('purging', 'purged')`),
  ).map(({ id }) => id);
  const turn = rowsOf(
    await db.execute(
      sql`SELECT 1 FROM conversation_turns WHERE id = ${turnId}::uuid`,
    ),
  );
  return {
    copy: purged.includes(copy),
    original: purged.includes(sessionId) || turn.length === 0,
  };
}

/** Every hiding with the sessions it holds, in `of` or here. */
const hidings = async (of: Database = db) =>
  rowsOf(
    await of.execute(sql`
      SELECT hc.state, array_agg(hs.session_id::text ORDER BY hs.session_id)
        AS sessions
      FROM hidden_conversations hc
      LEFT JOIN hidden_sessions hs ON hs.hidden_id = hc.id
      GROUP BY hc.id ORDER BY 2`),
  );

const hidden = async (...ids: string[]) =>
  Promise.all(ids.map(async (id) => (await sessionHidingOf(db, id)) !== null));

/** A conversation, a copy of it and the hiding that took both. */
const TOGETHER = {
  "a 1:1 its person hid": async () => {
    const original = await hidingDm(db, world);
    const copy = await copyOf(
      db,
      world,
      original.sessionId,
      world.member,
      original.conversationId,
    );
    await hiddenBy(db, world, world.member, original.sessionId);
    return { original, copy };
  },
  "a thread an owner hid": async () => {
    const original = await hidingThread(db, world, thread());
    const copy = await copyOf(db, world, original.sessionId, world.admin);
    await hiddenBy(db, world, world.admin, original.sessionId);
    return { original, copy };
  },
  "a 1:1 an earlier release hid with another person's copy": async () => {
    const original = await hidingDm(db, world);
    const theirs = await hidingDm(db, world, colleague);
    const copy = await copyOf(
      db,
      world,
      original.sessionId,
      colleague,
      theirs.conversationId,
    );
    const hiddenId = randomUUID();
    await insertHiddenConversation(db, {
      id: hiddenId,
      workspaceId: world.workspaceId,
      sessionId: original.sessionId,
      topicId: original.topicId,
      thread: null,
      reason: "sensitive",
      userId: idOf(world.primaryOwner),
      saw: false,
      at: new Date(Date.now() - 24 * 60 * 60_000),
    });
    await putAway(db, {
      cause: "person_hid",
      hiddenId,
      sessions: [
        { sessionId: original.sessionId, relation: "own" },
        { sessionId: copy, relation: "copy" },
      ],
    });
    return { original, copy };
  },
} as const;
const HOW = Object.keys(TOGETHER) as (keyof typeof TOGETHER)[];

describe("what went on from a conversation hidden with it", () => {
  test.each(HOW)(
    "%s: is deleted by its link, and nothing else",
    async (how) => {
      const { original, copy } = await TOGETHER[how]();
      const before = await hidings();
      expect(before).toHaveLength(1);
      expect(await preview(copy)).toMatchObject({
        outcome: "found",
        hiddenWithAnother: true,
        rights: { delete: null },
      });
      const booked = await book(copy);
      expect(await hidings()).toHaveLength(2);
      expect(await hidings()).toContainEqual(before[0]);
      await carriedOut(booked);
      expect(await erased(copy, original)).toEqual({
        copy: true,
        original: false,
      });
      expect(await hidden(original.sessionId)).toEqual([true]);
    },
  );

  test("stays hidden once its deletion is called off", async () => {
    const { original, copy } = await TOGETHER["a thread an owner hid"]();
    const booked = await book(copy);
    expect(await cancel(booked)).toBe("done");
    expect(await hidden(original.sessionId, copy)).toEqual([true, true]);
  });

  test("is found as itself, and said to be hidden only to who may act on it", async () => {
    const { original, copy } = await TOGETHER["a thread an owner hid"]();
    expect(await preview(copy)).toMatchObject({
      hiddenWithAnother: true,
      conversation: {
        sessionId: copy,
        place: { threadTs: null },
        sessions: [{ id: copy }],
      },
    });
    await book(original.sessionId);
    await shareWith(db, copy, { people: [colleague] });
    expect(await preview(copy, world.primaryOwner)).toEqual({
      outcome: "found",
      rights: {
        hide: "unseen",
        delete: "owner_in_share",
        writtenReason: false,
      },
      hiddenWithAnother: false,
      conversation: null,
    });
  });

  test("is not deleted twice: a deletion that has begun takes it along", async () => {
    const original = await hidingThread(db, world, thread());
    const copy = await copyOf(db, world, original.sessionId, world.admin);
    const booked = await book(original.sessionId);
    await db.execute(sql`
      UPDATE hidden_conversations SET state = 'deleting', delete_after = now()
      WHERE id = ${booked}::uuid`);
    expect(await preview(copy)).toEqual({ outcome: "not_found" });
    expect(await tryBooking(copy)).toMatchObject({ outcome: "wrong_state" });
  });
});

describe("a conversation whose copy was deleted on its own before", () => {
  test("has its own deletion called off", async () => {
    const original = await hidingDm(db, world);
    const theirs = await hidingDm(db, world, colleague);
    const copy = await copyOf(
      db,
      world,
      original.sessionId,
      colleague,
      theirs.conversationId,
    );
    const first = await book(copy);
    const second = await book(original.sessionId);
    expect(second).not.toBe(first);
    await carriedOut(first);
    expect(await erased(copy, original)).toEqual({
      copy: true,
      original: false,
    });
    expect(await cancel(second)).toBe("done");
    expect(await restore(second, world.member)).toBe("done");
    expect(await hidden(original.sessionId)).toEqual([false]);
  });

  test("is brought back, a thread too", async () => {
    const original = await hidingThread(db, world, thread());
    const theirs = await hidingDm(db, world, colleague);
    const copy = await copyOf(
      db,
      world,
      original.sessionId,
      colleague,
      theirs.conversationId,
    );
    const first = await book(copy);
    const second = await book(original.sessionId);
    await carriedOut(first);
    expect(await cancel(second)).toBe("done");
    expect(await restore(second)).toBe("done");
    expect(await hidden(original.sessionId)).toEqual([false]);
  });
});

describe("a database restored from a backup made before", () => {
  /** A 1:1 with a copy of its person's and one of a colleague's. */
  async function talkWithCopies() {
    const original = await hidingDm(db, world);
    const theirs = await hidingDm(db, world, colleague);
    return {
      original,
      own: await copyOf(
        db,
        world,
        original.sessionId,
        world.member,
        original.conversationId,
      ),
      another: await copyOf(
        db,
        world,
        original.sessionId,
        colleague,
        theirs.conversationId,
      ),
    };
  }

  /** What is hidden there once the recorded deletions are applied. */
  async function replayed(
    backup: Awaited<ReturnType<PGlite["dumpDataDir"]>>,
    { store: records }: ReturnType<typeof deletionBucket>,
  ) {
    const old = await PGlite.create({ loadDataDir: backup });
    try {
      const back = drizzle(old, { schema }) as unknown as Database;
      const refused: string[] = [];
      await applyDeletionRecords(
        back,
        records,
        await records.list(),
        (_, why) => void refused.push(why),
      );
      expect(refused).toEqual([]);
      return await hidings(back);
    } finally {
      await old.close();
    }
  }

  test.each(["called off", "then brought back", "then the copy too"] as const)(
    "has what a deletion took as it is here: %s",
    async (until) => {
      const bucket = deletionBucket();
      const recorded = createPostgresConversationHiding(db, bucket.store);
      const { original } = await talkWithCopies();
      const backup = await client.dumpDataDir("none");
      const hiddenId = await deletedBy(
        db,
        world,
        world.admin,
        original.sessionId,
        bucket.store,
      );
      const done = { outcome: "done" } as const;
      expect(await recorded.cancelDeletion({ ...act(), hiddenId })).toEqual(
        done,
      );
      // The colleague's copy is theirs to bring back, and no more with it.
      expect(await hidings()).toHaveLength(2);
      if (until !== "called off") {
        expect(
          await recorded.restore({ ...act(world.member), hiddenId }),
        ).toEqual(done);
      }
      if (until === "then the copy too") {
        const { items } = await recorded.list({
          ...act(colleague),
          cursor: undefined,
          limit: 9,
        });
        expect(items).toHaveLength(1);
        expect(
          await recorded.restore({
            ...act(colleague),
            hiddenId: items[0]?.id ?? "",
          }),
        ).toEqual(done);
      }
      expect(await replayed(backup, bucket)).toEqual(await hidings());
    },
    60_000,
  );

  test("hides what a booking gathered besides what was hidden before it", async () => {
    const bucket = deletionBucket();
    const { original, own, another } = await talkWithCopies();
    const backup = await client.dumpDataDir("none");
    await hiddenBy(db, world, world.member, original.sessionId, bucket.store);
    expect(await hidden(own, another)).toEqual([true, false]);
    await deletedBy(db, world, world.admin, original.sessionId, bucket.store);
    expect(await hidden(another)).toEqual([true]);
    const there = await replayed(backup, bucket);
    expect(there).toHaveLength(1);
    expect(there).toMatchObject([
      { sessions: [original.sessionId, own, another].sort() },
    ]);
  }, 60_000);

  test("has what is left hidden though a copy was deleted before", async () => {
    const bucket = deletionBucket();
    const { original, another } = await talkWithCopies();
    const backup = await client.dumpDataDir("none");
    const first = await deletedBy(
      db,
      world,
      world.admin,
      another,
      bucket.store,
    );
    const second = await deletedBy(
      db,
      world,
      world.admin,
      original.sessionId,
      bucket.store,
    );
    await carriedOut(first);
    expect(
      await createPostgresConversationHiding(db, bucket.store).cancelDeletion({
        ...act(),
        hiddenId: second,
      }),
    ).toEqual({ outcome: "done" });
    const there = await replayed(backup, bucket);
    const holding = there.filter((hiding) =>
      JSON.stringify(hiding).includes(original.sessionId),
    );
    expect(holding).toMatchObject([{ state: "hidden" }]);
  }, 60_000);
});

describe("a session shown to people chosen for it, no owner among them", () => {
  const shared = async (...people: Caller[]) => {
    const id = await openedSession(db, world, world.member, null);
    await shareWith(db, id, { people });
    return id;
  };

  test("is as it was before once its deletion is called off, by whoever booked it", async () => {
    const id = await shared(colleague);
    expect(await preview(id)).toMatchObject({
      rights: { hide: "unseen", delete: null, writtenReason: false },
      conversation: null,
    });
    const booked = await book(id);
    expect(await hidden(id)).toEqual([true]);
    expect(await store.find({ ...act(), hiddenId: booked })).toMatchObject({
      hiddenByUserId: null,
      returnsWhenCalledOff: true,
      conversation: null,
    });
    expect(await cancel(booked)).toBe("done");
    expect(await hidden(id)).toEqual([false]);
    expect(await hidings()).toEqual([]);
  });

  test("stays hidden where an earlier release had hidden it", async () => {
    const id = await shared(colleague);
    const hiddenId = randomUUID();
    await insertHiddenConversation(db, {
      id: hiddenId,
      workspaceId: world.workspaceId,
      sessionId: id,
      topicId: null,
      thread: null,
      reason: "sensitive",
      userId: idOf(world.admin),
      saw: false,
      at: new Date(Date.now() - 24 * 60 * 60_000),
    });
    await putAway(db, {
      cause: "person_hid",
      hiddenId,
      sessions: [{ sessionId: id, relation: "own" }],
    });
    expect(await book(id)).toBe(hiddenId);
    expect(await cancel(hiddenId)).toBe("done");
    expect(await hidden(id)).toEqual([true]);
  });

  test("counts an owner who is one no more, or was deactivated, as none", async () => {
    const [former, away, gone] = [
      await person(db, world.workspaceId, "owner"),
      await person(db, world.workspaceId, "owner"),
      await person(db, world.workspaceId, "owner"),
    ];
    const id = await shared(former, away, gone);
    const refusal = async () => {
      const found = await preview(id);
      return found.outcome === "found" ? found.rights.delete : found.outcome;
    };
    expect(await refusal()).toBe("owner_in_share");
    await db.execute(sql`
      UPDATE memberships SET role = 'member'
      WHERE user_id = ${idOf(former)}::uuid`);
    expect(await refusal()).toBe("owner_in_share");
    await db.execute(sql`
      UPDATE memberships SET disabled_at = now()
      WHERE user_id = ${idOf(away)}::uuid`);
    expect(await refusal()).toBe("owner_in_share");
    await db.execute(sql`
      UPDATE users SET disabled_at = now()
      WHERE id = ${idOf(gone)}::uuid`);
    expect(await refusal()).toBeNull();
  });

  test("counts the owner whose session it is", async () => {
    const id = await openedSession(db, world, world.primaryOwner, null);
    await shareWith(db, id, { people: [colleague] });
    expect(await preview(id)).toMatchObject({
      rights: { hide: "unseen", delete: "owner_in_share" },
    });
  });
});

describe("a session its person alone sees, opened from a channel's thread", () => {
  test("is the thread's to who is in the private channel now, though nothing else is of that thread", async () => {
    world = await hidingWorld(db, "private_channel");
    const { conversationId } = await hidingThread(db, world, thread());
    const mine = await aloneInThread(db, world, world.admin, thread());
    const hides = async (privateChannels: string[]) => {
      const found = await store.preview({
        ...act(),
        viewer: { ...act().viewer, privateChannels },
        ref: byId(mine),
      });
      return found.outcome === "found" ? found.rights.hide : found.outcome;
    };
    expect(await hides([])).toBe("unseen");
    expect(await hides([conversationId])).toBeNull();
  });

  test("is deleted with the whole thread and every session opened there", async () => {
    const ts = thread();
    const original = await hidingThread(db, world, ts);
    const mine = await aloneInThread(db, world, colleague, ts);
    const theirs = await aloneInThread(db, world, world.member, ts);
    const beside = await hidingThread(db, world, thread());
    const booked = await book(mine);
    expect(
      await hidden(mine, theirs, original.sessionId, beside.sessionId),
    ).toEqual([true, true, true, false]);
    await carriedOut(booked);
    expect(await erased(mine, original)).toEqual({
      copy: true,
      original: true,
    });
    expect(await erased(theirs, beside)).toEqual({
      copy: true,
      original: false,
    });
  });
});
