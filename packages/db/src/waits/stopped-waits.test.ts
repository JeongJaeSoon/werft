import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  UserId,
  WaitEndReason,
  WaitHeldReason,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import { createPostgresStoppedWaitStore, runWaitWakes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentUsage,
  memberships,
  sessionLinks,
  sessionShares,
  sessions,
} from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  armedWait,
  askedPush,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitPastEnd,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { moveWait } from "./wait-store.ts";

/** The stops a person's inbox lists: of waits no Slack thread tells them of. */

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresStoppedWaitStore(db);

const listOf = (
  who: Caller = world.asker,
  overrides: Partial<Parameters<ReturnType<typeof store>["list"]>[0]> = {},
) =>
  store().list({
    workspaceId: world.workspaceId,
    askedBy: idOf(who) as UserId,
    viewer: {
      userId: idOf(who),
      apiKeyId: null,
      agentIds: [world.agentId],
      privateChannels: [],
    },
    limit: 100,
    ...overrides,
  });
const ids = async (...args: Parameters<typeof listOf>) =>
  (await listOf(...args)).map(({ id }) => id);

const see = (id: WaitId, who = world.asker, workspaceId = world.workspaceId) =>
  store().markSeen({ workspaceId, askedBy: idOf(who) as UserId, id });

const waitOn = (pullRequestNumber: number) =>
  armedWait(db, world, {
    target: { kind: "pr_checks", repositoryId: "acme/api", pullRequestNumber },
  });

const secondsAgo = async (seconds: number) =>
  new Date((await dbNow(db)).getTime() - seconds * 1000);

async function hold(id: WaitId, reason: WaitHeldReason, ago = 0) {
  const now = await secondsAgo(ago);
  const move = { to: "held", reason, now, nextCheckAt: null } as const;
  await moveWait(db, world.workspaceId, id, move);
}
async function end(id: WaitId, reason: WaitEndReason, ago = 0) {
  const now = await secondsAgo(ago);
  await moveWait(db, world.workspaceId, id, { to: "ended", reason, now });
}

test("the stops are listed with what stopped, longest stopped first; no other hold or end is", async () => {
  await db
    .update(sessions)
    .set({ title: "Fix the build" })
    .where(eq(sessions.id, world.sessionId));
  const [
    open,
    failing,
    short,
    late,
    gone,
    paused,
    done,
    closed,
    off,
    told,
    over,
    stopped,
  ] = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(waitOn));
  await hold(failing as WaitId, "same_failure", 40);
  await hold(short as WaitId, "budget", 30);
  await hold(over as WaitId, "session_limit", 25);
  await end(late as WaitId, "expired", 20);
  await end(gone as WaitId, "asker_gone", 10);
  await end(told as WaitId, "needs_person", 5);
  await hold(paused as WaitId, "work_stopped");
  await hold(stopped as WaitId, "emergency_stopped");
  await end(done as WaitId, "done");
  await end(closed as WaitId, "place_gone");
  await end(off as WaitId, "cancelled_by_person");
  expect(open).toBeString();
  const listed = await listOf();
  expect(listed.map(({ id, reason }) => [id, reason])).toEqual([
    [failing, "same_failure"],
    [short, "budget"],
    [over, "session_limit"],
    [late, "expired"],
    [gone, "asker_gone"],
    [told, "needs_person"],
  ] as never);
  expect(listed[0]).toMatchObject({
    sessionId: world.sessionId,
    sessionTitle: "Fix the build",
    agentId: world.agentId,
    agentName: expect.any(String),
    // The catalog has no such repository, so its id stands in.
    repository: "acme/api",
    pullRequestNumber: 2,
    stoppedAt: expect.any(Date),
  });
  expect(await ids(world.asker, { limit: 1 })).toEqual([failing as WaitId]);
});

// Keeps the inbox from naming an agent the session list does not name.
test("one no person asked for is listed once its date passes only with something left undone", async () => {
  const past = async (note: string | null) => {
    const id = await armedWait(db, world, {
      target: {
        kind: "pr_review",
        repositoryId: "acme/api",
        pullRequestNumber: note === null ? 21 : 22,
      },
      followsReviews: true,
      note,
    });
    await waitPastEnd(db, id);
    return id;
  };
  await past(null);
  const asked = await past("translate the review");
  const { ended } = await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
  expect(ended).toBe(2);
  expect(await ids()).toEqual([asked]);
});

test("a stop of an agent the asker may no longer use is told without its name or id", async () => {
  await hold(await waitOn(1), "budget");
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, idOf(world.asker)));
  await db
    .insert(agentUsage)
    .values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      scope: "private",
    })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "private" },
    });
  expect(await listOf()).toMatchObject([{ agentId: null, agentName: null }]);
});

test("only the person who asked is told, in their workspace and of a session they still see", async () => {
  const id = await waitOn(1);
  await hold(id, "same_failure");
  const admin = await person(db, world.workspaceId, "owner");
  expect(await ids(admin)).toEqual([]);
  const other = randomUUID() as WorkspaceId;
  expect(await ids(world.asker, { workspaceId: other })).toEqual([]);
  expect(await ids()).toEqual([id]);
  // A private channel the person is no longer in.
  const { sessionId, workspaceId } = world;
  const scope = "private_channel" as const;
  await db
    .insert(sessionShares)
    .values({ sessionId, ownerId: workspaceId, workspaceId, scope })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });
  expect(await ids()).toEqual([]);
});

test("a wait whose session has a Slack thread is told there and not here, a muted or closed one too", async () => {
  const id = await waitOn(1);
  await hold(id, "same_failure");
  const { linkId } = await fixtureSessionThread(db, world.sessionId);
  const link = eq(sessionLinks.id, linkId);
  expect(await ids()).toEqual([]);
  // A thread that only mirrors the session, or is another's, takes no line of it.
  await db.update(sessionLinks).set({ role: "mirror" }).where(link);
  expect(await ids()).toEqual([id]);
  await db
    .update(sessionLinks)
    .set({ role: "primary", sessionId: await waitSession(db, world) })
    .where(link);
  expect(await ids()).toEqual([id]);
  await db.update(sessionLinks).set({ sessionId: world.sessionId }).where(link);
  await db
    .update(sessionLinks)
    .set({ muted: true, closedAt: new Date(), closedReason: "completed" })
    .where(link);
  expect(await ids()).toEqual([]);
  // One the bot lost takes no line, so the inbox tells instead.
  await db.update(sessionLinks).set({ revokedAt: new Date() }).where(link);
  expect(await ids()).toEqual([id]);
  await db.update(sessionLinks).set({ revokedAt: null }).where(link);
  await db.execute(
    sql`UPDATE slack_installations SET status = 'revoked', revoked_at = now()`,
  );
  expect(await ids()).toEqual([id]);
});

test("opening it takes it out, for the person who asked alone; a later stop lists it again", async () => {
  const id = await waitOn(1);
  await hold(id, "budget");
  const admin = await person(db, world.workspaceId, "owner");
  expect(await see(id, admin)).toBe(false);
  expect(await see(id, world.asker, randomUUID() as WorkspaceId)).toBe(false);
  expect(await see(randomUUID() as WaitId)).toBe(false);
  expect(await ids()).toEqual([id]);
  expect(await see(id)).toBe(true);
  expect(await ids()).toEqual([]);
  await end(id, "expired", -1);
  expect(await ids()).toEqual([id]);
});

test("a held one that goes on, and an ended one armed again on the same pull request, leave the list", async () => {
  const held = await waitOn(1);
  await hold(held, "budget");
  await moveWait(db, world.workspaceId, held, {
    to: "waiting",
    nextCheckAt: null,
  });
  expect(await ids()).toEqual([]);

  const [late, failing] = [await waitOn(2), await waitOn(3)];
  await end(late, "expired", 10);
  await hold(failing, "same_failure");
  // Armed on another pull request, or from another session: neither is over.
  await waitOn(4);
  const kind = "pr_merged" as const;
  await armedWait(db, world, {
    target: { kind, repositoryId: "acme/web", pullRequestNumber: 2 },
  });
  const elsewhere = { ...world, sessionId: await waitSession(db, world) };
  await armedWait(db, elsewhere, {
    target: { kind, repositoryId: "acme/api", pullRequestNumber: 2 },
  });
  expect(await ids()).toEqual([late, failing]);
  for (const pullRequestNumber of [2, 3]) {
    await armedWait(db, world, {
      target: {
        kind: "pr_merged",
        repositoryId: "acme/api",
        pullRequestNumber,
      },
    });
  }
  // The one held is open still and waits for a person, whatever else is armed.
  expect(await ids()).toEqual([failing]);
});

test("a time that passed is listed until the session sets another", async () => {
  const target = { kind: "time", dueAt: await secondsAgo(60) } as const;
  const missed = await armedWait(db, world, { target });
  await end(missed, "expired", 10);
  // One on a pull request is no other time.
  await waitOn(1);
  expect(await ids()).toEqual([missed]);
  await armedWait(db, world, { target });
  expect(await ids()).toEqual([]);
});

test("one whose pull request never opened is listed with no number, until its branch is waited on again", async () => {
  const waitOnPush = async (branch?: string) => {
    const push = await askedPush(db, world.sessionId, { branch });
    return armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: null,
        push,
      },
    });
  };
  const late = await waitOnPush();
  await end(late, "expired", 10);
  expect(await listOf()).toMatchObject([{ id: late, pullRequestNumber: null }]);
  await waitOnPush(`agent/${world.sessionId}-docs`);
  expect(await ids()).toEqual([late]);
  await sendInput(db, world.asker, world.sessionId, "push it again");
  const { branch } = await askedPush(db, world.sessionId, { turn: 2 });
  await armedWait(db, world, {
    target: {
      kind: "pr_review",
      repositoryId: "acme/api",
      pullRequestNumber: 7,
      push: { intentId: randomUUID(), branch },
    },
  });
  expect(await ids()).toEqual([]);
});
