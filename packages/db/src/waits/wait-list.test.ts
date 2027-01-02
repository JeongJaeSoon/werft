import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId, WaitId, WorkspaceId } from "@werft-ai/contracts";
import {
  type Caller,
  InvalidCursorError,
  type WaitListScope,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import { createPostgresWaitReadStore, runWaitWakes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentUsage,
  agentWaits,
  catalogRepositories,
  channelContexts,
  conversations,
  memberships,
  providerRefusals,
  queueMessages,
  receipts,
  sessionShares,
  sessions,
} from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpPlace,
  followUpThread,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { deletedBy, hiddenBy, shareWith } from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { sendInput } from "../testing/sessions.ts";
import { TEST_CONNECTION_ID } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  pushWait,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { createPostgresWaitListStore } from "./wait-list.ts";
import { moveWait } from "./wait-store.ts";

/** The console's list of the waits armed in sessions, and [Turn off]. */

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

const store = () => createPostgresWaitListStore(db);
const scope = (overrides: Partial<WaitListScope> = {}): WaitListScope => ({
  workspaceId: world.workspaceId,
  agentId: world.agentId,
  askedBy: null,
  sessionId: null,
  viewer: viewerOf(world.asker),
  ...overrides,
});
const viewerOf = (who: Caller, privateChannels: string[] = []) => ({
  userId: idOf(who),
  apiKeyId: null,
  agentIds: [world.agentId],
  privateChannels,
});
const page = (
  overrides: Partial<Parameters<ReturnType<typeof store>["page"]>[0]> = {},
) =>
  store().page({
    ...scope(),
    state: "open",
    cursor: undefined,
    limit: 50,
    ...overrides,
  });
const ids = (rows: Awaited<ReturnType<typeof page>>) =>
  rows.map(({ row }) => row.id);

const target = (pullRequestNumber: number) => ({
  kind: "pr_checks" as const,
  repositoryId: "acme/api",
  pullRequestNumber,
});

/** Three waits, each armed a minute after the last. */
async function three(): Promise<[WaitId, WaitId, WaitId]> {
  const armed: WaitId[] = [];
  for (const minutes of [3, 2, 1]) {
    const id = await armedWait(db, world, { target: target(minutes) });
    await db.execute(sql`
      UPDATE agent_waits SET created_at = now() - ${minutes} * interval '1 minute'
      WHERE id = ${id}::uuid`);
    armed.push(id);
  }
  return armed as [WaitId, WaitId, WaitId];
}

const recordEvent = async (id: WaitId, dedupeKey: string) => {
  const event = await createPostgresInboundEventStore(db).record({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    source: "github_read",
    kind: "pr_checks",
    dedupeKey,
    target: { kind: "wait", id },
    originRef: null,
    facts: { failed_count: 1, failed: ["unit"] },
    now: await dbNow(db),
  });
  if (event === null) throw new Error("the event was not recorded");
  return event;
};

const cancel = (id: WaitId, workspaceId = world.workspaceId) =>
  store().cancelAudited(
    { workspaceId, id },
    { principal: world.asker, receiptId: randomUUID() },
  );
const cancelReceipts = () =>
  db.select().from(receipts).where(eq(receipts.operation, "cancel_wait"));

describe("the waits a scope lists", () => {
  test("come newest first, a page after another, the ended apart from the open", async () => {
    const [oldest, middle, newest] = await three();
    await cancel(middle);
    expect(ids(await page())).toEqual([newest, oldest]);
    expect(ids(await page({ state: "ended" }))).toEqual([middle]);
    const [first] = await page({ limit: 1 });
    expect(ids(await page({ cursor: first?.cursor }))).toEqual([oldest]);
    expect(Number(first?.at)).toBeGreaterThan(
      Number((await page()).at(-1)?.at),
    );
    expect(await store().counts(scope())).toEqual({ open: 2, ended: 1 });
    await expect(page({ cursor: "x" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });

  test("are the workspace's, the agent's and the person's it names, and no other's", async () => {
    const id = await armedWait(db, world);
    const asker = world.asker.actor?.userId as UserId;
    const other = randomUUID() as WorkspaceId;
    const mine = { agentId: null, askedBy: asker };
    expect(ids(await page(mine))).toEqual([id]);
    const one = { open: 1, ended: 0 };
    expect(await store().counts(scope(mine))).toEqual(one);
    const elsewhere = await waitSession(db, world);
    const theirs = await armedWait(db, { ...world, sessionId: elsewhere });
    const ofSession = { sessionId: elsewhere };
    expect(ids(await page(ofSession))).toEqual([theirs]);
    expect(await store().counts(scope(ofSession))).toEqual(one);
    const agentOf = (workspaceId: WorkspaceId) =>
      store().agentOfSession(workspaceId, elsewhere);
    expect(await agentOf(world.workspaceId)).toBe(world.agentId);
    expect(await agentOf(other)).toBeNull();
    for (const none of [
      { workspaceId: other },
      { agentId: randomUUID() as AgentId },
      { askedBy: randomUUID() as UserId },
    ]) {
      expect(await page(none)).toEqual([]);
      expect((await store().counts(scope(none))).open).toBe(0);
    }
    expect(await store().find(other, id)).toBeNull();
  });

  describe("in a conversation that is not everyone's", () => {
    /** An open and an ended wait in the session, shared as a DM or channel is. */
    async function twoIn(scopeOf: "private" | "private_channel") {
      const { sessionId, workspaceId } = world;
      const ended = await armedWait(db, world, { target: target(1) });
      await cancel(ended);
      const open = await armedWait(db, world, { target: target(2) });
      await db
        .insert(sessionShares)
        .values({
          sessionId,
          ownerId: workspaceId,
          workspaceId,
          scope: scopeOf,
        })
        .onConflictDoUpdate({
          target: sessionShares.sessionId,
          set: { scope: scopeOf },
        });
      return { open, ended };
    }

    /** What the viewer is told: rows of each state, the counts of both. */
    const told = async (viewer: WaitListScope["viewer"]) => ({
      open: ids(await page({ viewer })),
      ended: ids(await page({ viewer, state: "ended" })),
      counts: await store().counts(scope({ viewer })),
    });
    const NOTHING = { open: [], ended: [], counts: { open: 0, ended: 0 } };

    /** Everyone whose role could open the door: none does. */
    async function others() {
      const inTeam = await person(db, world.workspaceId, "member");
      await joinFixtureTeam(db, world.workspaceId, idOf(inTeam));
      const admin = await person(db, world.workspaceId, "owner");
      const member = await person(db, world.workspaceId, "member");
      return { inTeam, admin, member };
    }

    test("[보안] those of a session closed to guests are told to no guest, and to a member as before", async () => {
      const open = await armedWait(db, world);
      const member = viewerOf(world.asker);
      const guest = { ...member, guest: { publicIn: [], dms: true } };
      const seen = { open: [open], ended: [], counts: { open: 1, ended: 0 } };
      expect(await told(guest)).toEqual(seen);
      await db.update(sessions).set({ closedToGuests: true });
      expect(await told(guest)).toEqual(NOTHING);
      expect(await told(member)).toEqual(seen);
    });

    test("by an agent its asker may not use any more, none, and its session's still", async () => {
      const id = await armedWait(db, world);
      const viewer = viewerOf(world.asker);
      expect((await told(viewer)).open).toEqual([id]);
      await db.insert(agentUsage).values({
        agentId: world.agentId,
        workspaceId: world.workspaceId,
        scope: "private",
      });
      await db
        .update(memberships)
        .set({ role: "member" })
        .where(eq(memberships.userId, idOf(world.asker)));
      expect(await told(viewer)).toEqual(NOTHING);
      const ofSession = { viewer, sessionId: world.sessionId };
      expect(ids(await page(ofSession))).toEqual([id]);
      expect(ids(await page({ viewer, agentId: null }))).toEqual([id]);
    });

    test("a DM's are told to its person alone: no row or count to the agent's team, an owner or a member", async () => {
      const { open, ended } = await twoIn("private");
      expect(await told(viewerOf(world.asker))).toEqual({
        open: [open],
        ended: [ended],
        counts: { open: 1, ended: 1 },
      });
      for (const who of Object.values(await others())) {
        expect(await told(viewerOf(who))).toEqual(NOTHING);
      }
    });

    test("a private channel's are told to its members of now alone: not to one who asked and left, nor to the agent's team or an owner", async () => {
      const { open, ended } = await twoIn("private_channel");
      const channel = randomUUID();
      const { workspaceId, agentId } = world;
      const place = { workspaceId, teamId: "T0WAIT", channelId: "C0WAIT" };
      await db.insert(channelContexts).values({ id: randomUUID(), ...place });
      await db
        .insert(conversations)
        .values({ id: channel, agentId, kind: "channel", ...place });
      await db
        .update(sessions)
        .set({ parentConversationId: channel })
        .where(eq(sessions.id, world.sessionId));
      const { member, ...outside } = await others();
      expect(await told(viewerOf(member, [channel]))).toEqual({
        open: [open],
        ended: [ended],
        counts: { open: 1, ended: 1 },
      });
      for (const who of [world.asker, ...Object.values(outside)]) {
        expect(await told(viewerOf(who))).toEqual(NOTHING);
        expect(await told(viewerOf(who, [randomUUID()]))).toEqual(NOTHING);
      }
    });

    test("the note of a time to look again goes with its line: to who reads the session, and to nobody once it is hidden or deleted", async () => {
      const note = "look at the questions that piled up";
      const dueAt = new Date((await dbNow(db)).getTime() + 3_600_000);
      await armedWait(db, world, { target: { kind: "time", dueAt }, note });
      const { inTeam, admin, member } = await others();
      const everyone = [world.asker, inTeam, admin, member];
      const notes = async (who: Caller) =>
        (await page({ viewer: viewerOf(who), agentId: null })).map(
          ({ row }) => row.note,
        );
      const toldTo = async () =>
        Promise.all(everyone.map(async (who) => (await notes(who)).length));

      await shareWith(db, world.sessionId, { people: [member] });
      expect(await notes(world.asker)).toEqual([note]);
      expect(await notes(member)).toEqual([note]);
      expect(await toldTo()).toEqual([1, 0, 0, 1]);
      expect(await told(viewerOf(inTeam))).toEqual(NOTHING);

      await hiddenBy(db, world, world.asker, world.sessionId);
      expect(await toldTo()).toEqual([0, 0, 0, 0]);
      for (const who of everyone) {
        expect(await told(viewerOf(who))).toEqual(NOTHING);
      }
      await deletedBy(db, world, world.asker, world.sessionId);
      expect(await toldTo()).toEqual([0, 0, 0, 0]);
    });

    test.each(["public_channel", "private_channel"] as const)(
      "one armed in a thread is told to who sees its conversation: %s",
      async (kind) => {
        const conversation = await createPostgresConversationStore(
          db,
        ).findOrCreateConversation({
          kind: "channel",
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          teamId: FOLLOW_UP_TEAM,
          channelId: FOLLOW_UP_CHANNEL,
        });
        const place = { ...world, conversationId: conversation.id };
        await followUpPlace(db, place, { kind, unpublished: true });
        const topicId = await followUpThread(db, place, "1700000000.000100");
        const open = await armedWait(db, world, {
          place: {
            topicId,
            armedTurnId: await followUpTurn(db, place, topicId),
            sourceTs: "1700000000.000100",
          },
        });
        const seen = { open: [open], ended: [], counts: { open: 1, ended: 0 } };
        const { member } = await others();
        const outside = kind === "public_channel" ? seen : NOTHING;
        for (const who of [world.asker, member]) {
          expect(await told(viewerOf(who))).toEqual(outside);
          expect(await told(viewerOf(who, [conversation.id]))).toEqual(seen);
        }
      },
    );

    test("what one who may not see them is told is the same with and without them: rows, cursors and counts", async () => {
      await armedWait(db, {
        ...world,
        sessionId: await waitSession(db, world),
      });
      const viewer = viewerOf((await others()).admin);
      const read = async () => ({
        page: await page({ viewer, limit: 2 }),
        counts: await store().counts(scope({ viewer })),
      });
      const without = await read();
      expect(without.page).toHaveLength(1);
      await twoIn("private");
      expect(await read()).toStrictEqual(without);
    });
  });

  test("a row holds the pull request, who asked, and what came in for it, oldest first", async () => {
    const id = await armedWait(db, world);
    const first = await recordEvent(id, "a");
    await createPostgresInboundEventStore(db).settle(
      world.workspaceId,
      first.id,
      { state: "dropped", reason: "superseded", now: await dbNow(db) },
    );
    const second = await recordEvent(id, "b");
    // Another wait's event stays with that wait.
    const other = await waitSession(db, world);
    const theirs = await armedWait(db, { ...world, sessionId: other });
    await recordEvent(theirs, "c");
    const [listed] = await page({ sessionId: world.sessionId });
    const events = (await page()).map(({ row }) => [row.id, row.events.length]);
    expect(new Map(events as [WaitId, number][])).toEqual(
      new Map([
        [id, 2],
        [theirs, 1],
      ]),
    );
    expect(listed?.row).toMatchObject({
      id,
      place: { sessionId: world.sessionId },
      state: "waiting",
      // The catalog has no such repository, so its id stands in.
      target: {
        kind: "pr_checks",
        repository: "acme/api",
        pullRequestNumber: 412,
        url: null,
      },
      askedBy: { kind: "user", id: world.asker.actor?.userId },
      thread: null,
    });
    expect(listed?.row.events.map((event) => event.id)).toEqual([
      first.id,
      second.id,
    ]);
  });
});

test("a refused connection shows only on a wait whose thing happened and is still to be carried on", async () => {
  const id = await armedWait(db, world);
  const shown = async () => (await page())[0]?.row.connectionRefused;
  const now = await dbNow(db);
  await db.insert(providerRefusals).values({
    connectionId: TEST_CONNECTION_ID,
    model: "",
    status: 401,
    firstRefusedAt: now,
    lastRefusedAt: now,
  });
  expect(await shown()).toBe(false);
  // What a read that saw it happen leaves: nothing more to check.
  await db.update(agentWaits).set({ nextCheckAt: null });
  expect(await shown()).toBe(true);
  await db.delete(providerRefusals);
  expect(await shown()).toBe(false);

  await db.insert(providerRefusals).values({
    connectionId: TEST_CONNECTION_ID,
    model: "",
    status: 401,
    firstRefusedAt: now,
    lastRefusedAt: now,
  });
  await store().cancelAudited(
    { workspaceId: world.workspaceId, id },
    { principal: world.asker, receiptId: randomUUID() },
  );
  const [ended] = await page({ state: "ended" });
  expect(ended?.row.connectionRefused).toBe(false);
});

test("a commit is shown by its sha, with its pull request's link once there is one", async () => {
  await db.insert(catalogRepositories).values({
    id: "acme/web",
    owner: "Acme",
    name: "web",
    branch: "main",
    url: "https://github.com/acme/web.git",
    source: "seed",
  });
  const commitSha = randomBytes(20).toString("hex");
  const shown = async (pullRequestNumber: number | null) => {
    await armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/web",
        pullRequestNumber,
        commitSha,
      },
    });
    return (await page()).map(({ row }) => row.target);
  };
  const target = {
    kind: "pr_checks",
    dueAt: null,
    repository: "Acme/web",
  };
  const alone = {
    ...target,
    commitSha,
    pullRequestNumber: null,
    url: `https://github.com/acme/web/commit/${commitSha}`,
  };
  expect(await shown(null)).toEqual([alone] as never);
  expect(await shown(7)).toEqual(
    expect.arrayContaining([
      alone,
      {
        ...target,
        commitSha,
        pullRequestNumber: 7,
        url: "https://github.com/acme/web/pull/7",
      },
    ]) as never,
  );
});

test("a pull request an earlier version had not opened yet is known by its repository, who asked and the note, waiting or held", async () => {
  await db.insert(catalogRepositories).values({
    id: "acme/api",
    owner: "Acme",
    name: "api",
    branch: "main",
    url: "https://github.com/acme/api.git",
    source: "seed",
  });
  const shown = async () => (await page())[0]?.row;
  const id = await pushWait(db, world);
  const known = {
    target: {
      kind: "pr_checks",
      dueAt: null,
      repository: "Acme/api",
      commitSha: null,
      pullRequestNumber: null,
      url: null,
    },
    askedBy: { kind: "user", id: idOf(world.asker) },
    note: "fix what the checks say",
  };
  expect(await shown()).toMatchObject({ ...known, heldReason: null });
  await moveWait(db, world.workspaceId, id, {
    to: "held",
    reason: "budget",
    now: await dbNow(db),
    nextCheckAt: null,
  });
  expect(await shown()).toMatchObject({ ...known, heldReason: "budget" });
  await db
    .update(agentWaits)
    .set({ pullRequestNumber: 7 })
    .where(eq(agentWaits.id, id));
  expect((await shown())?.target).toMatchObject({
    pullRequestNumber: 7,
    url: "https://github.com/acme/api/pull/7",
  });
});

describe("turning a wait off", () => {
  test("ends it with a receipt, clears its note and drops what had not woken it; a second time changes nothing", async () => {
    const id = await armedWait(db, world);
    await recordEvent(id, "a");
    const off = await cancel(id);
    expect(off).toMatchObject({
      receiptId: expect.any(String),
      wait: {
        state: "ended",
        endReason: "cancelled_by_person",
        note: null,
        events: [{ state: "dropped", reason: "target_ended" }],
      },
    });
    const again = await cancel(id);
    expect(again).toEqual({
      wait: off?.wait,
      receiptId: null,
      turnGoesOn: false,
    } as never);
    expect(await cancelReceipts()).toMatchObject([
      {
        id: off?.receiptId,
        result: {
          wait_id: id,
          session_id: world.sessionId,
          state_before: "waiting",
        },
      },
    ]);
  });

  test("another workspace's stays as it is, with no receipt", async () => {
    const id = await armedWait(db, world);
    expect(await cancel(id, randomUUID() as WorkspaceId)).toBeNull();
    expect(
      await db
        .select({ state: agentWaits.state })
        .from(agentWaits)
        .where(eq(agentWaits.id, id)),
    ).toEqual([{ state: "waiting" }]);
    expect(await cancelReceipts()).toEqual([]);
  });

  /** The checks of the wait's pull request finish, and it wakes the session. */
  async function wakes(id: WaitId) {
    await waitDue(db, id);
    const reads = createPostgresWaitReadStore(db);
    for (const due of await reads.claimDue({ limit: 10, leaseMs: 60_000 })) {
      if (due.id === id) await reads.record(due, checksSeen(["unit"]));
    }
    const { woken } = await runWaitWakes(
      db,
      WAIT_SESSION_BUDGET,
      (_, error) => {
        throw error;
      },
    );
    expect(woken).toBe(1);
  }
  const statuses = async () =>
    (await turnsOf(db, world.sessionId)).map(({ status }) => status);

  test("cancels the turn it woke that has not started, and no turn a person asked for", async () => {
    const id = await armedWait(db, world);
    await wakes(id);
    await sendInput(db, world.asker, world.sessionId, "and the docs");
    expect(await statuses()).toEqual(["completed", "queued", "queued"]);
    expect(await cancel(id)).toMatchObject({ turnGoesOn: false });
    const [, woken, asked] = await turnsOf(db, world.sessionId);
    expect(woken).toMatchObject({
      status: "cancelled",
      terminalReason: "wait_turned_off",
      endedAt: expect.any(Date),
    });
    expect(asked?.status).toBe("queued");
    const left = await db.select().from(queueMessages);
    expect(left.map(({ turnId }) => turnId)).toContain(asked?.id as number);
    expect(left.map(({ turnId }) => turnId)).not.toContain(woken?.id as number);
  });

  test("leaves the turn another wait woke in line", async () => {
    const other = await armedWait(db, world);
    const id = await armedWait(db, world, { target: target(7) });
    await wakes(other);
    expect(await cancel(id)).toMatchObject({ turnGoesOn: false });
    expect(await statuses()).toEqual(["completed", "queued"]);
  });

  test("with the turn it woke still in line, leaves another wait of the session to wake it", async () => {
    const id = await armedWait(db, world);
    const other = await armedWait(db, world, { target: target(7) });
    await wakes(id);
    await cancel(id);
    await wakes(other);
    expect(await statuses()).toEqual(["completed", "cancelled", "queued"]);
  });

  test("leaves the turn it woke at work to its end, and says so", async () => {
    const id = await armedWait(db, world);
    await wakes(id);
    await endTurn(db, world.sessionId, 2, "running");
    expect(await cancel(id)).toMatchObject({
      wait: { state: "ended", endReason: "cancelled_by_person" },
      turnGoesOn: true,
    });
    expect(await statuses()).toEqual(["completed", "running"]);
    expect(await cancel(id)).toMatchObject({
      receiptId: null,
      turnGoesOn: false,
    });
  });
});
