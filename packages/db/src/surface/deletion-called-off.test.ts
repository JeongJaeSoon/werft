import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationId } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { putOffHiddenDeletions } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  actIn,
  copyOf,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

// Calling a deletion off leaves the conversation as it was before it was
// booked, and the permissions of that time say who sees it. A closed team's
// talk is in team-talk-hiding.test.ts.

let client: PGlite;
let db: Database;
let world: HidingWorld;
let store: ReturnType<typeof createPostgresConversationHiding>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresConversationHiding(db, "disabled", async () => "none");
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await hidingWorld(db);
});

/**
 * A conversation with who reads it, who may hide it, and a way for the reader
 * to lose the right to read it.
 */
type Scene = {
  sessionId: string;
  reader: Caller;
  hider: Caller;
  /** The private channels people are in. */
  present: Map<Caller, ConversationId[]>;
  lose: () => Promise<unknown>;
};
const KINDS: Record<string, () => Promise<Scene>> = {
  "a 1:1": async () => {
    const { sessionId } = await hidingDm(db, world);
    const { member } = world;
    return {
      sessionId,
      reader: member,
      hider: member,
      present: new Map(),
      // Nobody else ever reads it: it is theirs to lose by no act.
      lose: async () => {},
    };
  },
  "a team's session": async () => {
    const sessionId = await openedSession(db, world, world.member, null);
    const reader = await person(db, world.workspaceId, "member");
    await joinFixtureTeam(db, world.workspaceId, idOf(reader), "member");
    return {
      sessionId,
      reader,
      hider: world.admin,
      present: new Map(),
      lose: async () => {
        // A team keeps somebody.
        await joinFixtureTeam(db, world.workspaceId, idOf(world.admin));
        await db.execute(sql`DELETE FROM member_team_members
          WHERE user_id = ${idOf(reader)}::uuid`);
      },
    };
  },
  "a private channel's thread": async () => {
    world = await hidingWorld(db, "private_channel");
    const { sessionId, conversationId } = await hidingThread(
      db,
      world,
      "1740000000.000100",
    );
    const { member, primaryOwner } = world;
    const present = new Map([
      [member, [conversationId]],
      [primaryOwner, [conversationId]],
    ]);
    return {
      sessionId,
      reader: member,
      hider: primaryOwner,
      present,
      lose: async () => present.delete(member),
    };
  },
  "a shared session": async () => {
    const sessionId = await openedSession(db, world, world.member, null);
    const reader = await person(db, world.workspaceId, "member");
    const { admin } = world;
    await shareWith(db, sessionId, { people: [reader, admin] });
    return {
      sessionId,
      reader,
      hider: admin,
      present: new Map(),
      lose: () =>
        db.execute(sql`DELETE FROM session_share_targets
          WHERE session_id = ${sessionId}::uuid
            AND user_id = ${idOf(reader)}::uuid`),
    };
  },
};

const act = ({ present }: Scene, who: Caller) => {
  const acting = actIn(world, who);
  const privateChannels = present.get(who) ?? [];
  return { ...acting, viewer: { ...acting.viewer, privateChannels } };
};
const ref = ({ sessionId }: Scene) => ({ by: "id", id: sessionId }) as const;
const reads = (scene: Scene, who: Caller) =>
  store.sessionsSeen({ ...act(scene, who), ref: ref(scene) });
const isHidden = async (id: string) => (await sessionHidingOf(db, id)) !== null;

async function book(scene: Scene, by: Caller): Promise<string> {
  const booked = await store.scheduleDeletion({
    ...act(scene, by),
    ref: ref(scene),
    reason: "personal_data",
  });
  if (booked.outcome !== "hidden") throw new Error(JSON.stringify(booked));
  return booked.hiddenId;
}
const cancel = async (scene: Scene, by: Caller, hiddenId: string) =>
  (await store.cancelDeletion({ ...act(scene, by), hiddenId })).outcome;

describe.each(Object.keys(KINDS))("%s whose deletion is called off", (kind) => {
  const scene = () => (KINDS[kind] as () => Promise<Scene>)();

  test("is read again at once by who read it, and called off by an owner who sees nothing of it", async () => {
    const s = await scene();
    expect(await reads(s, s.reader)).toEqual([s.sessionId]);
    const hiddenId = await book(s, world.admin);
    expect(await isHidden(s.sessionId)).toBe(true);
    const row = await store.find({ ...act(s, world.admin), hiddenId });
    expect(row?.returnsWhenCalledOff).toBe(true);
    expect(await cancel(s, world.admin, hiddenId)).toBe("done");
    expect(await reads(s, s.reader)).toEqual([s.sessionId]);
    expect(await store.find({ ...act(s, world.admin), hiddenId })).toBeNull();
    const unseen = kind === "a 1:1" || kind === "a private channel's thread";
    expect(await reads(s, world.admin)).toEqual(unseen ? [] : [s.sessionId]);
  });

  test("stays hidden where it was hidden before, but for what its booking took along", async () => {
    const s = await scene();
    const hidden = await store.hide({ ...act(s, s.hider), ref: ref(s) });
    // Made from the checkpoint since, so the hiding does not hold it.
    const later = await copyOf(db, world, s.sessionId, world.member);
    const hiddenId = await book(s, world.admin);
    expect(hidden).toEqual({ outcome: "hidden", hiddenId });
    expect(await isHidden(later)).toBe(true);
    const told = (id: string) =>
      store.toldOf({ ...act(s, world.member), ref: { by: "id", id } });
    expect((await told(later)).hidden?.returnsWhenCalledOff).toBe(true);
    const row = await store.find({ ...act(s, world.admin), hiddenId });
    expect(row?.returnsWhenCalledOff).toBe(false);
    expect(await cancel(s, world.admin, hiddenId)).toBe("done");
    expect(await isHidden(s.sessionId)).toBe(true);
    expect(await isHidden(later)).toBe(false);
    const restored = { ...act(s, s.hider), hiddenId };
    expect(await store.restore(restored)).toEqual({ outcome: "done" });
    expect(await reads(s, s.reader)).toContain(s.sessionId);
  });
});

/** What moves the day of a booked deletion, once less than a day is left. */
const PUT_OFF: Record<string, (hiddenId: string) => Promise<unknown>> = {
  "the primary owner changes": () =>
    db.execute(sql`
      UPDATE workspaces SET primary_owner_user_id = ${idOf(world.admin)}::uuid
      WHERE id = ${world.workspaceId}::uuid`),
  "the database starts again": async (hiddenId) =>
    putOffHiddenDeletions(db, [hiddenId], await dbNow(db)),
};

describe.each(Object.keys(PUT_OFF))("put off as %s", (why) => {
  test.each(
    Object.keys(KINDS).flatMap((kind) => [
      [kind, "booked now"] as const,
      [kind, "booked by an earlier release"] as const,
    ]),
  )("the deletion of %s, %s, is called off to how it was", async (kind, by) => {
    for (const before of ["in sight", "hidden"]) {
      world = await hidingWorld(db);
      const s = await (KINDS[kind] as () => Promise<Scene>)();
      if (before === "hidden") {
        await store.hide({ ...act(s, s.hider), ref: ref(s) });
      }
      const hiddenId = await book(s, world.admin);
      if (by !== "booked now") {
        await db.execute(sql`
            UPDATE hidden_conversations SET deletion_hid = NULL
            WHERE id = ${hiddenId}::uuid`);
      }
      // All but three hours of its days go by.
      const due = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
      await db.execute(sql`
          UPDATE hidden_conversations SET delete_after = ${due}::timestamptz
          WHERE id = ${hiddenId}::uuid`);
      await db.execute(sql`
          UPDATE receipts SET result
            = result || jsonb_build_object('delete_after', ${due}::text)
          WHERE result ->> 'hidden_id' = ${hiddenId}`);
      await PUT_OFF[why]?.(hiddenId);
      const row = await store.find({ ...act(s, world.admin), hiddenId });
      expect(Number(row?.deleteAfter)).toBeGreaterThan(Date.parse(due));
      expect(await cancel(s, world.admin, hiddenId)).toBe("done");
      expect([before, await isHidden(s.sessionId)]).toEqual([
        before,
        before === "hidden",
      ]);
    }
  });
});

test.each(Object.keys(KINDS).filter((kind) => kind !== "a 1:1"))(
  "[보안] %s is not shown to who lost the right to read it while its deletion was booked",
  async (kind) => {
    const s = await (KINDS[kind] as () => Promise<Scene>)();
    const hiddenId = await book(s, world.admin);
    await s.lose();
    expect(await cancel(s, world.admin, hiddenId)).toBe("done");
    expect(await isHidden(s.sessionId)).toBe(false);
    expect(await reads(s, s.reader)).toEqual([]);
  },
);

test("a session hidden with a conversation and booked by itself stays hidden once that conversation is brought back without it", async () => {
  const dm = await hidingDm(db, world);
  const theirs = await copyOf(db, world, dm.sessionId, world.admin);
  const { member, admin } = world;
  const of = (who: Caller, id: string) => ({
    ...actIn(world, who),
    ref: { by: "id", id } as const,
  });
  const hidden = await store.hide(of(member, dm.sessionId));
  if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
  // As an earlier release hid it: with every session that went on from it.
  await db.execute(sql`
    INSERT INTO hidden_sessions (session_id, hidden_id, relation)
    VALUES (${theirs}::uuid, ${hidden.hiddenId}::uuid, 'copy')`);
  const booked = await store.scheduleDeletion({
    ...of(admin, theirs),
    reason: "personal_data",
  });
  if (booked.outcome !== "hidden") throw new Error(booked.outcome);
  const restored = { ...actIn(world, member), hiddenId: hidden.hiddenId };
  expect(await store.restore(restored)).toEqual({ outcome: "done" });
  const { hiddenId } = booked;
  const done = { outcome: "done" } as const;
  expect(
    await store.cancelDeletion({ ...actIn(world, admin), hiddenId }),
  ).toEqual(done);
  expect(await isHidden(theirs)).toBe(true);
  expect(await isHidden(dm.sessionId)).toBe(false);
  expect(await store.restore({ ...actIn(world, admin), hiddenId })).toEqual(
    done,
  );
});
