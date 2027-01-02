import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_NOTICE_MESSAGES, type WaitId } from "@werft-ai/contracts";
import { guestUse } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresAgentBudgetStore,
  createPostgresSessionStops,
  createPostgresWaitArmStore,
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  linkedAccounts,
  memberships,
  providerRefusals,
  sessionLinks,
  slackChannelMemberCache,
  slackOutbox,
  slackPeopleKinds,
  slackPeopleReads,
  surfaceBindings,
  turns,
} from "../schema.ts";
import { expression, sessionAlias } from "../sessions/session-fragments.ts";
import { closedReasonMark } from "../sessions/work-standing.ts";
import { rowsOf } from "../statement-rows.ts";
import { allowGuests } from "../testing/linked-slack.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import { TEST_CONNECTION_ID } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  pushWait,
  saveSessionLimit,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitPastEnd,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import {
  cancelWait,
  getWait,
  moveWait,
  type WaitMove,
} from "../waits/index.ts";
import { readByMembersOnly } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { slackIdOfWaitAsker } from "./wait-notices.ts";

/**
 * What the thread of a waiting session hears: whom each line calls, which of
 * them a muted thread takes, and that each is said once.
 */

const ASKER = "U0ASKER";
const DAY_TOKEN = /<!date\^\d+\^\{date_short\}\|[\d-]+ UTC>/g;

let client: PGlite;
let db: Database;
let world: WaitWorld;
let linkId: string;

const link = (userId: string, externalUserId: string) =>
  db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId,
    provider: "slack",
    externalTenant: "T1",
    externalUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  ({ linkId } = await fixtureSessionThread(db, world.sessionId));
  await link(idOf(world.asker), ASKER);
}, 60_000);

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

const mute = () =>
  db
    .update(sessionLinks)
    .set({ muted: true })
    .where(eq(sessionLinks.id, linkId));

/** The thread's lines in order, each day in them as `DAY`. */
const lines = async () =>
  (await db.select().from(slackOutbox).orderBy(asc(slackOutbox.createdAt))).map(
    ({ body }) => {
      const { for_members } = body as { for_members?: string };
      return {
        text: (body as { text: string }).text.replaceAll(DAY_TOKEN, "DAY"),
        calls: (body as { mention_user_ids?: string[] }).mention_user_ids ?? [],
        ...(for_members !== undefined && {
          forMembers: for_members.replaceAll(DAY_TOKEN, "DAY"),
        }),
      };
    },
  );

/** What the sender would post now. */
const posted = async () =>
  (
    await createPostgresSlackOutboxStore(db).claim({
      limit: 10,
      leaseMs: 60_000,
    })
  ).map(({ body }) => body.text.replaceAll(DAY_TOKEN, "DAY"));

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

async function read(id: WaitId, seen = checksSeen()) {
  await waitDue(db, id);
  const store = createPostgresWaitReadStore(db);
  const [due] = await store.claimDue({ limit: 1, leaseMs: 120_000 });
  if (due === undefined) throw new Error("the wait is not due");
  await store.record(due, seen);
}

async function endLast(status: "completed" | "interrupted" | "failed") {
  const last = (await turnsOf(db, world.sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await endTurn(db, world.sessionId, last.sequence, status);
  return last.sequence;
}

/** The person asked in a channel known to hold members alone. */
async function membersAlone(kind: "member" | "guest" | null = "member") {
  const [at] = await db
    .select()
    .from(sessionLinks)
    .where(eq(sessionLinks.id, linkId));
  if (at === undefined) throw new Error("no thread");
  const { installationId, channelId } = at;
  const [account] = await db.select().from(linkedAccounts);
  if (account === undefined) throw new Error("the asker has no account");
  guestUse.open = true;
  await allowGuests(db, world.workspaceId, true);
  await db.update(turns).set({
    requesterAuth: {
      method: "slack_link",
      installation_id: installationId,
      linked_account_id: account.id,
      linked_account_revision: account.revision,
      ...(kind === null ? {} : { slack_user_kind: kind }),
    } as never,
  });
  const seenAt = new Date();
  await db
    .update(surfaceBindings)
    .set({ externalShared: false, externalSharedAt: seenAt });
  await db
    .insert(slackPeopleKinds)
    .values({ installationId, slackUserId: ASKER, kind: "member", seenAt });
  await db.insert(slackPeopleReads).values({ installationId, readAt: seenAt });
  await db.insert(slackChannelMemberCache).values({
    installationId,
    channelId,
    memberIds: [ASKER],
    fetchedAt: seenAt,
  });
}

/** Has the model refused to the turn the wait last woke. */
const refuseLast = async (refused: Record<string, unknown>) =>
  db.insert(events).values({
    sessionId: world.sessionId,
    turnId: (await turnsOf(db, world.sessionId)).at(-1)?.id as number,
    type: "error",
    payload: { code: "BUDGET_EXCEEDED", ...refused },
  });

const BUDGET_REFUSAL = { budget_owner: "agent" };
const LIMIT_REFUSAL = { session_limit: "spend" };
const PRICE_REFUSAL = { session_limit: "unknown_price_tokens" };

/** Woken once, the turn refused the model so: held at once. */
async function refusedOnce(id: WaitId, refusal: Record<string, unknown>) {
  await read(id);
  expect((await wake()).woken).toBe(1);
  await refuseLast(refusal);
  await endLast("completed");
  expect((await wake()).held).toBe(1);
}

/** Woken three times, each turn refused the model so, or failing for null. */
async function refusedThrice(
  id: WaitId,
  refusals: readonly (Record<string, unknown> | null)[],
) {
  for (const refusal of refusals) {
    await read(id);
    expect((await wake()).woken).toBe(1);
    if (refusal !== null) await refuseLast(refusal);
    await endLast("failed");
    await wake();
  }
  await read(id);
  expect((await wake()).held).toBe(1);
}

/** Wakes the agent on failing checks, three times over. */
async function failThrice(id: WaitId) {
  for (const _ of [1, 2, 3]) {
    await read(id, checksSeen(["lint"]));
    if ((await wake()).held === 1) return;
    const sequence = await endLast("completed");
    await armedWait(db, world, {
      byWokenTurn: true,
      place: { sessionId: world.sessionId, armedTurnSequence: sequence },
    });
  }
  throw new Error("the wait was never held");
}

const HELD_BUDGET =
  "The agent's budget for this month ran short, so work on PR #412 has stopped. It carries on if the budget opens again before DAY. Ask a workspace owner to raise its monthly budget.";
const HELD_LIMIT =
  "The session reached its limit, so work on PR #412 has stopped. It carries on if the limit is raised before DAY. Ask a workspace owner to raise the session limit.";
const HELD_FAILURE =
  "The same failure came three times in a row, so work on PR #412 has stopped. Write in this thread and it carries on, until DAY.";
const EXPIRED =
  "CI did not finish on PR #412 by DAY, so I've stopped waiting. Tell me if I should wait longer.";
const ASKER_GONE =
  "The person who asked can no longer use this agent or session, so work on PR #412 won't carry on.";

/** Each stop, and what its thread hears. */
const STOPS: Record<string, [() => Promise<void>, string]> = {
  "the same failure three times": [
    async () => failThrice(await armedWait(db, world)),
    HELD_FAILURE,
  ],
  "the budget": [
    async () => {
      const id = await armedWait(db, world);
      await setWaitBudget(db, world, null);
      await read(id);
      await wake();
    },
    HELD_BUDGET,
  ],
  "the end date": [
    async () => {
      const id = await armedWait(db, world);
      await waitPastEnd(db, id);
      await wake();
    },
    EXPIRED,
  ],
  "an asker with no right left": [
    async () => {
      const id = await armedWait(db, world);
      await read(id);
      await db
        .delete(memberships)
        .where(
          and(
            eq(memberships.workspaceId, world.workspaceId),
            eq(memberships.userId, idOf(world.asker)),
          ),
        );
      await wake();
    },
    ASKER_GONE,
  ],
};

describe("a wait that goes no further", () => {
  test.each(Object.keys(STOPS))(
    "%s: one line calling the person who asked, muted or not",
    async (name) => {
      const [stop, text] = STOPS[name] as (typeof STOPS)[string];
      await mute();
      await stop();
      await wake();
      const called = `<@${ASKER}> ${text}`;
      expect(await lines()).toEqual([{ text: called, calls: [ASKER] }]);
      expect(await posted()).toEqual([called]);
      const [wait] = await db.select().from(schema.agentWaits);
      expect(wait?.toldAt).not.toBeNull();
    },
  );

  describe("whose woken turns were refused the model", () => {
    const COUNTS = "so work on PR #412 could not carry on and has stopped.";
    const UNTOLD = SLACK_NOTICE_MESSAGES.en.budgetUntold;

    test.each([
      ["the agent's month", BUDGET_REFUSAL, HELD_BUDGET],
      ["the session's limit", LIMIT_REFUSAL, HELD_LIMIT],
    ])(
      "once, by %s: the line says when it goes on by itself",
      async (_, refusal, text) => {
        await membersAlone();
        await refusedOnce(await armedWait(db, world), refusal);
        expect(await lines()).toEqual([
          { text: `<@${ASKER}> ${text}`, calls: [ASKER] },
        ]);
      },
    );

    test.each([
      [
        "for a price nobody knows",
        Array(3).fill(PRICE_REFUSAL),
        `The model's price is not known, ${COUNTS}`,
      ],
      [
        "twice, and failing once",
        [PRICE_REFUSAL, PRICE_REFUSAL, null],
        "At times a budget or limit was reached, and at times it failed for another reason.",
      ],
    ])("%s, the line says that and no amount", async (_, refusals, text) => {
      await membersAlone();
      await refusedThrice(await armedWait(db, world), refusals);
      const [line, ...more] = await lines();
      expect(more).toEqual([]);
      expect(line?.calls).toEqual([ASKER]);
      expect(line?.text).toContain(text);
      expect(line?.text).toContain("call me again in this thread");
      expect(line?.text).not.toContain("same failure");
      expect(line?.text).not.toContain("$");
    });

    test("where who reads the channel is not known, it says so all the same: no one is known to be an outsider", async () => {
      await membersAlone();
      await db.delete(slackChannelMemberCache);
      await refusedOnce(await armedWait(db, world), LIMIT_REFUSAL);
      expect((await lines())[0]?.text).toContain(HELD_LIMIT);
    });

    test("the session's limit raised, it says so with no call; never raised, its end says why", async () => {
      await membersAlone();
      const id = await armedWait(db, world);
      await refusedOnce(id, LIMIT_REFUSAL);
      await saveSessionLimit(db, world, 51);
      expect((await wake()).waiting).toBe(1);
      await refusedOnce(id, LIMIT_REFUSAL);
      await waitPastEnd(db, id);
      expect((await wake()).ended).toBe(1);
      const held = { text: `<@${ASKER}> ${HELD_LIMIT}`, calls: [ASKER] };
      expect(await lines()).toEqual([
        held,
        {
          text: "This stopped on DAY when the session reached its limit. The limit was raised on DAY, so work carries on.",
          calls: [],
        },
        held,
        {
          text: `<@${ASKER}> Work had been stopped since DAY as the session reached its limit, and the end date, DAY, has passed, so I've stopped waiting on PR #412. If you still need it, ask a workspace owner to raise the session limit, then tell me to carry on.`,
          calls: [ASKER],
        },
      ]);
    });

    test("three failures alone are the same failure, as before", async () => {
      await membersAlone();
      await refusedThrice(await armedWait(db, world), [null, null, null]);
      expect((await lines()).map(({ text }) => text)).toEqual([
        `<@${ASKER}> ${HELD_FAILURE}`,
      ]);
    });

    test.each([
      ["is shared", { externalShared: true }],
      ["was never heard to be shared or not", { externalSharedAt: null }],
      [
        "is one the agent has left",
        { status: "revoked", revokedAt: new Date() },
      ],
    ] as const)(
      "a channel that %s is told no more than a call the budget refuses there",
      async (_, set) => {
        await membersAlone();
        await db.update(surfaceBindings).set(set);
        await refusedOnce(await armedWait(db, world), BUDGET_REFUSAL);
        // Nor of the session's limit, as it goes on and at its end.
        world = { ...world, sessionId: await waitSession(db, world) };
        await db.update(sessionLinks).set({ sessionId: world.sessionId });
        const id = await armedWait(db, world);
        await refusedOnce(id, LIMIT_REFUSAL);
        await saveSessionLimit(db, world, 51);
        expect((await wake()).waiting).toBe(1);
        await refusedOnce(id, LIMIT_REFUSAL);
        await waitPastEnd(db, id);
        await wake();
        expect((await lines()).map(({ text }) => text)).toEqual([
          ...Array(3).fill(`<@${ASKER}> ${UNTOLD}`),
          `<@${ASKER}> The end date, DAY, has passed, so work on PR #412 won't carry on. Tell me to carry on if you still need it.`,
        ]);
      },
    );
  });

  describe("in a session someone not known to be a member took part in", () => {
    const firstAskedBy = (kind: "guest" | "external" | "member") =>
      db
        .update(turns)
        .set({
          attemptId: randomUUID(),
          requesterAuth: {
            method: "slack_link",
            installation_id: randomUUID(),
            linked_account_id: randomUUID(),
            linked_account_revision: 1,
            slack_user_kind: kind,
          } as never,
        })
        .where(
          and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)),
        );

    /** A guest's turn, and a member's after it that arms the wait. */
    async function afterGuest(kind: "guest" | "external" = "guest") {
      await sendInput(db, world.asker, world.sessionId, "wait for it");
      await endTurn(db, world.sessionId, 2, "completed");
      await firstAskedBy(kind);
      return armedWait(db, world, {
        place: { sessionId: world.sessionId, armedTurnSequence: 2 },
      });
    }
    const TOLD = `<@${ASKER}> CI has finished on PR #412. Write here and I'll carry on.`;

    test("what came ends the wait and is told to whoever armed it, once, muted or not; no turn is started", async () => {
      const id = await afterGuest();
      await mute();
      await read(id);
      expect(await wake()).toMatchObject({ woken: 0, ended: 1 });
      await wake();
      expect(await lines()).toEqual([{ text: TOLD, calls: [ASKER] }]);
      expect(await posted()).toEqual([TOLD]);
      expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
      const wait = await getWait(db, world.workspaceId, id);
      expect([wait?.state, wait?.endReason]).toEqual(["ended", "needs_person"]);
      const events = await db.select().from(schema.inboundEvents);
      expect(events.map(({ state, reason }) => [state, reason])).toEqual([
        ["dropped", "needs_person"],
      ]);
    });

    test.each([
      ["merged", { merged: true }, "PR #412 was merged."],
      ["closed", { merged: false }, "PR #412 was closed without being merged."],
    ])("a pull request %s is told as that", async (_, facts, text) => {
      const id = await afterGuest("external");
      await db
        .update(schema.agentWaits)
        .set({ targetKind: "pr_merged" })
        .where(eq(schema.agentWaits.id, id));
      await read(id, {
        ...checksSeen(),
        seen: { kind: "pr_merged", pullRequestNumber: 412 },
        facts,
      });
      await wake();
      expect((await lines()).map((line) => line.text)).toEqual([
        `<@${ASKER}> ${text} Write here and I'll carry on.`,
      ]);
    });

    test("a push an update ended is told as one not known to have gone through", async () => {
      await read(await afterGuest(), {
        ...checksSeen(),
        facts: { push_failure: "server_updated" },
      });
      await wake();
      expect((await lines()).map((line) => line.text)).toEqual([
        `<@${ASKER}> I can't tell whether the push for PR #412 went through. Write here and I'll carry on.`,
      ]);
    });

    test("a review is told as that", async () => {
      const id = await afterGuest();
      await db
        .update(schema.agentWaits)
        .set({ targetKind: "pr_review" })
        .where(eq(schema.agentWaits.id, id));
      await read(id, {
        ...checksSeen(),
        seen: { kind: "pr_review", reviewId: "7" },
        facts: { author: "mina", review_state: "APPROVED" },
      });
      await wake();
      expect((await lines()).map((line) => line.text)).toEqual([
        `<@${ASKER}> PR #412 got a review. Write here and I'll carry on.`,
      ]);
    });

    test("it is told over the budget and over a stopped session, and a budget opening again says nothing of carrying on", async () => {
      const id = await afterGuest();
      await firstAskedBy("member");
      await setWaitBudget(db, world, null);
      await read(id);
      expect((await wake()).held).toBe(1);
      const told = (await lines()).length;
      await firstAskedBy("guest");
      await setWaitBudget(db, world, 10);
      await waitDue(db, id);
      await wake();
      await read(id);
      await setWaitBudget(db, world, null);
      await endTurn(db, world.sessionId, 2, "interrupted");
      await wake();
      expect((await lines()).slice(told).map(({ text }) => text)).toEqual([
        TOLD,
      ]);
    });
  });

  test("work that stopped calls them too, and a muted thread does not take it", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await wake();
    await endLast("interrupted");
    await wake();
    const called = `<@${ASKER}> The task is stopped, so work on PR #412 could not carry on. It does once the task goes on again, until DAY.`;
    expect(await lines()).toEqual([{ text: called, calls: [ASKER] }]);
    await mute();
    expect(await posted()).toEqual([]);
    await db.update(sessionLinks).set({ muted: false });
    expect(await posted()).toEqual([called]);
  });

  test("the budget opening again says so with no call; still short, nothing", async () => {
    const id = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    await read(id);
    await wake();
    await waitDue(db, id);
    await wake();
    expect(await lines()).toHaveLength(1);
    const set = await createPostgresAgentBudgetStore(db).set({
      principal: world.asker,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      limit: { costUsd: 10 },
      receiptId: randomUUID(),
    });
    expect(set.outcome).toBe("set");
    await wake();
    expect((await lines()).slice(1)).toEqual([
      {
        text: "This stopped on DAY for lack of budget. The budget opened again on DAY, so work carries on.",
        calls: [],
      },
    ]);
  });

  test("an end date says what the wait was doing till then", async () => {
    const budget = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    await read(budget);
    await wake();
    await waitPastEnd(db, budget);
    await wake();
    await setWaitBudget(db, world, 10);
    const failing = await armedWait(db, world);
    await failThrice(failing);
    await waitPastEnd(db, failing);
    await wake();
    // Its checks came in and nothing was judged before the end.
    const seen = await armedWait(db, world);
    await read(seen);
    await waitPastEnd(db, seen);
    await wake();
    const unfinished = `<@${ASKER}> The end date, DAY, has passed, so work on PR #412 won't carry on. Tell me to carry on if you still need it.`;
    expect((await lines()).map(({ text }) => text)).toEqual([
      `<@${ASKER}> ${HELD_BUDGET}`,
      `<@${ASKER}> Work had been stopped since DAY for lack of budget, and the end date, DAY, has passed, so I've stopped waiting on PR #412. If you still need it, ask a workspace owner to raise its monthly budget, then tell me to carry on.`,
      `<@${ASKER}> ${HELD_FAILURE}`,
      unfinished,
      unfinished,
    ]);
  });

  describe("with its connection refused", () => {
    const UNFINISHED = `<@${ASKER}> The end date, DAY, has passed, so work on PR #412 won't carry on. Tell me to carry on if you still need it.`;
    const CONNECTION = `<@${ASKER}> Work on PR #412 could not carry on because of a problem with the model connection, and the end date, DAY, has passed, so I've stopped waiting. If you still need it, let a workspace owner know, then tell me to carry on.`;

    /** Its checks came in, its connection is refused, and its end date passed. */
    async function endRefused(
      seen = true,
      armedTurnSequence = 1,
      judgedBefore = true,
    ) {
      const now = new Date();
      await db.insert(providerRefusals).values({
        connectionId: TEST_CONNECTION_ID,
        model: "",
        status: 401,
        firstRefusedAt: now,
        lastRefusedAt: now,
      });
      const id = await armedWait(db, world, {
        place: { sessionId: world.sessionId, armedTurnSequence },
      });
      if (seen) await read(id);
      if (judgedBefore) {
        await wake();
        expect(await lines()).toEqual([]);
      }
      await waitPastEnd(db, id);
      await wake();
      return heard();
    }

    /** The lines as the thread reads them, sent now. */
    async function heard() {
      const [at] = await db
        .select()
        .from(sessionLinks)
        .where(eq(sessionLinks.id, linkId));
      if (at === undefined) throw new Error("no thread");
      const members = await readByMembersOnly(db, at);
      return (await lines()).map(({ text, forMembers }) => {
        // A channel's row names it only in the line its readers are asked for.
        if (!at.channelId.startsWith("D")) expect(text).not.toBe(CONNECTION);
        return members ? (forMembers ?? text) : text;
      });
    }

    test("where members alone read it, the end names the connection, once", async () => {
      await membersAlone();
      expect(await endRefused()).toEqual([CONNECTION]);
      await wake();
      expect(await lines()).toHaveLength(1);
    });

    test("who asked is read of the turn that armed it, not of another turn or session", async () => {
      const other = await waitSession(db, world);
      for (const sessionId of [other, world.sessionId]) {
        await sendInput(db, world.asker, sessionId, "go on");
        await endTurn(db, sessionId, 2, "completed");
      }
      await membersAlone(null);
      await db
        .update(turns)
        .set({
          requesterAuth: sql`${turns.requesterAuth} || '{"slack_user_kind": "member"}'::jsonb`,
        })
        .where(
          and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 2)),
        );
      expect(await endRefused(true, 2)).toEqual([CONNECTION]);
    });

    test("a wait its stopped session held ends for that, not for the connection", async () => {
      await membersAlone();
      const id = await armedWait(db, world);
      await read(id);
      await endLast("interrupted");
      expect((await wake()).held).toBe(1);
      const told = (await lines()).length;
      await db.insert(providerRefusals).values({
        connectionId: TEST_CONNECTION_ID,
        model: "",
        status: 401,
        firstRefusedAt: new Date(),
        lastRefusedAt: new Date(),
      });
      await waitPastEnd(db, id);
      await wake();
      expect((await lines()).slice(told).map(({ text }) => text)).toEqual([
        UNFINISHED,
      ]);
    });

    test("a wait nothing came in for ends as any other does", async () => {
      await membersAlone();
      expect(await endRefused(false)).toEqual([`<@${ASKER}> ${EXPIRED}`]);
    });

    test("in a one-to-one conversation, which has no list of members, a member is told", async () => {
      await membersAlone();
      await db.update(sessionLinks).set({ channelId: "D1" });
      await db.delete(slackChannelMemberCache);
      expect(await endRefused()).toEqual([CONNECTION]);
    });

    test.each([
      ["a guest asked", () => membersAlone("guest")],
      ["who asked is of no kind known", () => membersAlone(null)],
      ["the channel was never read", async () => {}],
      [
        "it is shared with another company",
        async () => {
          await membersAlone();
          await db.update(surfaceBindings).set({ externalShared: true });
        },
      ],
      [
        "its sharing was never heard",
        async () => {
          await membersAlone();
          await db.update(surfaceBindings).set({ externalSharedAt: null });
        },
      ],
      [
        "the agent has left it",
        async () => {
          await membersAlone();
          await db
            .update(surfaceBindings)
            .set({ status: "revoked", revokedAt: new Date() });
        },
      ],
      [
        "a guest is a member of it",
        async () => {
          await membersAlone();
          await db
            .update(slackChannelMemberCache)
            .set({ memberIds: [ASKER, "U0GUEST"] });
        },
      ],
      [
        "who asked is known for a guest since",
        async () => {
          await membersAlone();
          await db.update(slackPeopleKinds).set({ kind: "guest" });
          await db.update(sessionLinks).set({ channelId: "D1" });
        },
      ],
    ] as const)(
      "where not members alone read it (%s), the end says nothing of the connection",
      async (why, place) => {
        await place();
        // Judged first at its end: what came for a guest is told at once.
        expect(await endRefused(true, 1, false)).toEqual([UNFINISHED]);
        const [line] = await lines();
        // Who is in the channel is asked as the line is sent, the rest here.
        expect(line?.forMembers).toBe(
          why === "a guest is a member of it" ? CONNECTION : undefined,
        );
      },
    );
  });

  test("a pull request never opened by the end date is told as that, not as checks that did not finish", async () => {
    const id = await pushWait(db, world);
    await waitPastEnd(db, id);
    await wake();
    expect((await lines()).map(({ text }) => text)).toEqual([
      `<@${ASKER}> The pull request was not opened by DAY, so I've stopped waiting. Tell me if I should wait longer.`,
    ]);
  });

  test("a commit with no pull request, waited on till the end date, is told by its checks, not as one never opened", async () => {
    const commitSha = randomBytes(20).toString("hex");
    const id = await armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: null,
        commitSha,
      },
    });
    await waitPastEnd(db, id);
    await wake();
    expect((await lines()).map(({ text }) => text)).toEqual([
      `<@${ASKER}> CI did not finish on commit ${commitSha.slice(0, 7)} by DAY, so I've stopped waiting. Tell me if I should wait longer.`,
    ]);
  });

  test("whoever asked is called, not who started the session; with no linked account, no one", async () => {
    const other = await person(db, world.workspaceId, "member");
    const askedBy = { kind: "user" as const, id: idOf(other) };
    await armedWait(db, world, { askedBy });
    await db.execute(sql`UPDATE agent_waits SET
      created_at = now() - interval '2 days', expires_at = now() - interval '1 day'`);
    await wake();
    await link(idOf(other), "U0OTHER");
    await armedWait(db, world, { askedBy });
    await db.execute(sql`UPDATE agent_waits SET
      created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
      WHERE state <> 'ended'`);
    await wake();
    expect(await lines()).toEqual([
      { text: EXPIRED, calls: [] },
      { text: `<@U0OTHER> ${EXPIRED}`, calls: ["U0OTHER"] },
    ]);
  });

  test("a session with no thread stops the same, told nowhere", async () => {
    await db.delete(sessionLinks);
    const id = await armedWait(db, world);
    await waitPastEnd(db, id);
    expect(await wake()).toMatchObject({ ended: 1 });
    expect(await lines()).toEqual([]);
  });
});

describe("a wait armed", () => {
  const arm = async (until: Date | null = null) => {
    const attemptId = randomUUID();
    await db.update(turns).set({ status: "running", attemptId });
    const outcome = await createPostgresWaitArmStore(db).arm(
      { sessionId: world.sessionId, attemptId },
      {
        id: randomUUID() as WaitId,
        target: {
          kind: "pr_checks",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
        reading: { againInMs: 60_000, baseline: {} },
        note: "fix what the checks say",
        until,
      },
    );
    expect(outcome.outcome).toBe("armed");
  };

  test("says what it waits for and names itself for [Turn off], again only for a new end date", async () => {
    const until = new Date(Date.now() + 3 * 86_400_000);
    await arm(until);
    await arm(until);
    const [line, ...more] = await db.select().from(slackOutbox);
    expect(more).toEqual([]);
    const [wait] = await db.select().from(schema.agentWaits);
    expect(line?.body).toMatchObject({ wait_id: wait?.id as WaitId });
    expect(await lines()).toEqual([
      {
        text: "I'll carry on once CI finishes on PR #412. I'll wait until DAY.",
        calls: [],
      },
    ]);
    await arm(new Date(until.getTime() + 86_400_000));
    expect(await lines()).toHaveLength(2);
  });

  test("says nothing in a muted thread", async () => {
    await mute();
    await arm();
    expect(await lines()).toEqual([]);
  });

  test("for a time, says that time once for each, and names its own row for [Turn off]", async () => {
    const attemptId = randomUUID();
    await db.update(turns).set({ status: "running", attemptId });
    const call = { sessionId: world.sessionId, attemptId };
    const ids = [randomUUID(), randomUUID()] as WaitId[];
    for (const id of ids) {
      const outcome = await createPostgresWaitArmStore(db).armTime(
        call,
        { id, at: { afterMinutes: 180 }, note: "look again" },
        async () => "Asia/Seoul",
      );
      expect(outcome.outcome).toBe("armed");
    }
    const told = await db
      .select()
      .from(slackOutbox)
      .orderBy(asc(slackOutbox.createdAt));
    expect(
      told.map(({ body }) => (body as { wait_id?: string }).wait_id),
    ).toEqual(ids);
    for (const { text } of await lines()) {
      expect(text).toMatch(/^I'll look at this again on <!date\^/);
    }
  });

  /** Moves the armed wait along. */
  const move = async (to: WaitMove) => {
    const [wait] = await db.select().from(schema.agentWaits);
    const moved = await moveWait(db, world.workspaceId, wait?.id as WaitId, to);
    expect(moved?.state).toBe(to.to);
  };
  /** The wait's line, armed and posted. */
  async function postedLine() {
    await arm();
    const store = createPostgresSlackOutboxStore(db);
    const [line] = await store.claim({ limit: 1, leaseMs: 60_000 });
    if (line === undefined || store.cards === undefined) throw new Error();
    await store.beginSend(line);
    await store.settle(line, { status: "sent", slackTs: "900.000200" });
    return store.cards;
  }

  test("owes its line one redraw once it ended, and hands on why", async () => {
    const cards = await postedLine();
    await move({ to: "ended", reason: "needs_person", now: new Date() });
    expect(await cards.markDue()).toBe(1);
    const [card] = await cards.claim({
      limit: 5,
      leaseMs: 60_000,
      graceMs: 0,
    });
    if (card === undefined) throw new Error("no line to redraw");
    expect(await cards.wait(card)).toEqual({
      kind: "pr_checks",
      pullRequestNumber: 412,
      endReason: "needs_person",
      expiresAt: expect.any(Date),
      canTurnOn: false,
      repliesOff: false,
      stopped: false,
      heldForWords: false,
    });
    await cards.beginSend(card, 0);
    await cards.finish(card, {
      rendered: "done",
      uncertainRev: card.uncertainRev,
      windowMs: 0,
    });
    expect(await cards.markDue()).toBe(0);
  });

  test("leaves its line and [Turn off] while it is waking or held", async () => {
    const cards = await postedLine();
    const now = new Date();
    await move({ to: "waking", now });
    expect(await cards.markDue()).toBe(0);
    await move({ to: "held", reason: "budget", now, nextCheckAt: null });
    expect(await cards.markDue()).toBe(0);
  });

  test("owes its line one redraw when an emergency stop holds the wait, and one when it goes on", async () => {
    const cards = await postedLine();
    const now = new Date();
    const redrawn = async (rendered: "waitStopped" | "open" | "done") => {
      expect(await cards.markDue()).toBe(1);
      const [card] = await cards.claim({
        limit: 5,
        leaseMs: 60_000,
        graceMs: 0,
      });
      if (card === undefined) throw new Error("no line to redraw");
      const wait = await cards.wait(card);
      await cards.beginSend(card, 0);
      await cards.finish(card, {
        rendered,
        uncertainRev: card.uncertainRev,
        windowMs: 0,
      });
      expect(await cards.markDue()).toBe(0);
      return { was: card.rendered, wait };
    };
    await move({
      to: "held",
      reason: "emergency_stopped",
      now,
      nextCheckAt: null,
    });
    expect(await redrawn("waitStopped")).toMatchObject({
      wait: { endReason: null, stopped: true },
    });
    await move({ to: "waiting", nextCheckAt: now });
    expect(await redrawn("open")).toMatchObject({
      was: "waitStopped",
      wait: { endReason: null, stopped: false },
    });
    await move({ to: "ended", reason: "done", now });
    expect(await redrawn("done")).toMatchObject({
      wait: { endReason: "done" },
    });
  });

  describe("for the session's own pull request", () => {
    const list = () => createPostgresWaitListStore(db);
    const waits = () =>
      db
        .select()
        .from(schema.agentWaits)
        .orderBy(asc(schema.agentWaits.createdAt));
    const audit = () => ({ principal: world.asker, receiptId: randomUUID() });
    /** It is opened and followed, and its line posted unless `sent` is not. */
    async function followed(sent = true) {
      const attemptId = randomUUID();
      await db.update(turns).set({ status: "running", attemptId });
      await createPostgresPullRequests(db).savePullRequest({
        ownerId: world.workspaceId,
        sessionId: world.sessionId,
        actor: world.asker as never,
        repositoryId: "acme/api",
        number: 412,
        url: "https://github.com/acme/api/pull/412",
        title: "Retry failed payments",
        head: "fix/412",
        base: "main",
        created: true,
        githubRepositoryId: 77,
        follow: true,
      });
      await createPostgresWaitArmStore(db).followReviews(
        { sessionId: world.sessionId, attemptId },
        {
          id: randomUUID() as WaitId,
          repositoryId: "acme/api",
          pullRequestNumber: 412,
          againInMs: 60_000,
        },
      );
      if (sent) await post();
      const [wait] = await waits();
      return { workspaceId: world.workspaceId, id: wait?.id as WaitId };
    }
    async function post() {
      const store = createPostgresSlackOutboxStore(db);
      const [line] = await store.claim({ limit: 1, leaseMs: 60_000 });
      if (line === undefined) throw new Error("no line to post");
      await store.beginSend(line);
      await store.settle(line, { status: "sent", slackTs: "900.000200" });
    }
    /** The one redraw owed, drawn as `rendered`. */
    async function redrawn(rendered: "waitOff" | "waitOffHeld" | "done") {
      const { cards } = createPostgresSlackOutboxStore(db);
      if (cards === undefined) throw new Error("no cards");
      expect(await cards.markDue()).toBe(1);
      const [card] = await cards.claim({
        limit: 5,
        leaseMs: 60_000,
        graceMs: 0,
      });
      if (card === undefined) throw new Error("no line to redraw");
      const wait = await cards.wait(card);
      await cards.beginSend(card, 0);
      await cards.finish(card, {
        rendered,
        uncertainRev: card.uncertainRev,
        windowMs: 0,
      });
      expect(await cards.markDue()).toBe(0);
      return { was: card.rendered, canTurnOn: wait?.canTurnOn };
    }

    test("owes one redraw once turned off, and one once it is on again, which a line of its own says", async () => {
      const wait = await followed();
      await list().cancelAudited(wait, audit());
      expect(await redrawn("waitOff")).toMatchObject({ canTurnOn: true });
      await list().turnOnAudited(wait, audit());
      const [, on] = await waits();
      const told = (await db.select().from(slackOutbox)).map(
        ({ body }) => (body as { wait_id?: string }).wait_id,
      );
      expect(new Set(told)).toEqual(new Set([wait.id, on?.id]));
      expect(await redrawn("done")).toEqual({
        was: "waitOff",
        canTurnOn: false,
      });
    });

    test.each(["merged", "closed"] as const)(
      "owes one redraw once the pull request is read as %s, while it is off",
      async (state) => {
        const wait = await followed();
        await list().cancelAudited(wait, audit());
        await redrawn("waitOff");
        await db.update(schema.sessionOutcomes).set({ state });
        expect(await redrawn("done")).toEqual({
          was: "waitOff",
          canTurnOn: false,
        });
      },
    );

    test("loses its [Turn on] while a review someone asked for is waited for, and has it again once that is over", async () => {
      const wait = await followed();
      await list().cancelAudited(wait, audit());
      await redrawn("waitOff");
      const asked = await armedWait(db, world, {
        target: {
          kind: "pr_review",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
      });
      expect(await redrawn("waitOffHeld")).toMatchObject({ canTurnOn: false });
      await db
        .update(schema.agentWaits)
        .set({
          state: "ended",
          endReason: "done",
          endedAt: new Date(),
          nextCheckAt: null,
          note: null,
        })
        .where(eq(schema.agentWaits.id, asked));
      expect(await redrawn("waitOff")).toEqual({
        was: "waitOffHeld",
        canTurnOn: true,
      });
    });

    test("owes one redraw once the pull request is over, while it is off", async () => {
      const wait = await followed();
      await list().cancelAudited(wait, audit());
      await redrawn("waitOff");
      await db
        .update(schema.githubWork)
        .set({ endedAt: new Date(), endReason: "merged" });
      expect(await redrawn("done")).toEqual({
        was: "waitOff",
        canTurnOn: false,
      });
    });

    test("is not posted where it was turned off before that", async () => {
      await list().cancelAudited(await followed(false), audit());
      expect(await posted()).toEqual([]);
    });
  });

  test("a line not posted before its wait ended is not posted", async () => {
    await arm();
    await move({ to: "ended", reason: "cancelled_by_agent", now: new Date() });
    expect(await posted()).toEqual([]);
  });
});

describe("the reply of a turn a wait woke", () => {
  /** The woken turn's reply as it is owed, once `during` ran and it ended. */
  async function replyAfter(during: (id: WaitId) => Promise<void>) {
    const id = await armedWait(db, world);
    await read(id);
    await wake();
    await during(id);
    const turnId = await endLast("completed");
    const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(10);
    const reply = owed.find((turn) => turn.turnId === turnId);
    return { calls: reply?.requesterSlackUserId, endsWait: reply?.endsWait };
  }
  const armAgain = async (sequence = 2) => {
    await armedWait(db, world, {
      byWokenTurn: true,
      place: { sessionId: world.sessionId, armedTurnSequence: sequence },
    });
  };

  test("is the result for the person who asked when it arms nothing more", async () => {
    expect(await replyAfter(async () => {})).toEqual({
      calls: ASKER,
      endsWait: true,
    });
  });

  test("is a step on the way when it armed another wait, unless it took that back", async () => {
    expect((await replyAfter(() => armAgain())).endsWait).toBe(false);
    const wait = (await db.select().from(schema.agentWaits))[0];
    await cancelWait(
      db,
      world.workspaceId,
      wait?.id as WaitId,
      "agent",
      new Date(),
    );
    const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(10);
    expect(owed.find((turn) => turn.turnId === 2)?.endsWait).toBe(true);
  });

  test("is no result when the budget refused a call of it: the wait goes on", async () => {
    const { endsWait } = await replyAfter(async () => {
      const last = (await turnsOf(db, world.sessionId)).at(-1);
      await db.insert(events).values({
        sessionId: world.sessionId,
        turnId: last?.id as number,
        type: "error",
        payload: { code: "BUDGET_EXCEEDED", budget_owner: "agent" },
      });
    });
    expect(endsWait).toBe(false);
  });

  test("a person's own turn ends no wait, whatever is armed", async () => {
    await db.execute(
      sql`UPDATE session_links SET created_at = now() - interval '1 day'`,
    );
    const store = createPostgresSlackOutboxStore(db);
    const ends = async () =>
      (await store.unansweredTurns(10)).map(({ endsWait }) => endsWait);
    expect(await ends()).toEqual([false]);
    await armedWait(db, world);
    expect(await ends()).toEqual([false]);
  });

  test("is told by its own wait: not by another person's of the session, nor by one another session armed", async () => {
    const other = await person(db, world.workspaceId, "member");
    await link(idOf(other), "U0OTHER");
    const reply = await replyAfter(async () => {
      await armedWait(db, world, {
        askedBy: { kind: "user", id: idOf(other) },
        target: {
          kind: "pr_merged",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
      });
      const sessionId = await waitSession(db, world);
      await sendInput(db, world.asker, sessionId, "wait for it too");
      await armedWait(db, world, {
        place: { sessionId, armedTurnSequence: 2 },
      });
    });
    expect(reply).toEqual({ calls: ASKER, endsWait: true });
  });

  test("calls no one when a Slack user with no Werft account asked", async () => {
    const reply = await replyAfter(async () => {
      await db
        .update(schema.agentWaits)
        .set({ askedByKind: "slack_user", askedById: "U0GUEST" });
    });
    expect(reply).toEqual({ calls: null, endsWait: true });
  });

  test("the wait is done once its last turn ended, and the thread hears only the reply", async () => {
    let id: WaitId | undefined;
    await replyAfter(async (armed) => {
      id = armed;
    });
    await wake();
    const wait = await getWait(db, world.workspaceId, id as WaitId);
    expect(wait?.endReason).toBe("done");
    expect(await lines()).toEqual([]);
  });
});

/** How the closed work reads where it is told: empty for work that was done. */
const closedAs = async () => {
  const [row] = rowsOf<{ mark: string }>(
    await db.execute(sql`
      SELECT ${closedReasonMark(sessionAlias("s"), expression(sql`s.id`))} AS mark
      FROM sessions s WHERE s.id = ${world.sessionId}::uuid`),
  );
  return row?.mark;
};

test("work a person stopped while it only waited, cancelled afterwards, is not done", async () => {
  await armedWait(db, world);
  await endTurn(db, world.sessionId, 1, "completed");
  const stop = await createPostgresSessionStops(db).cancelQueued({
    principal: world.asker,
    sessionId: world.sessionId,
    idempotencyKey: randomUUID(),
  });
  expect(stop).toMatchObject({ outcome: "cancelled", waits: 1 });
  await db
    .update(schema.sessions)
    .set({ admissionState: "closed", taskClosedReason: "cancelled" })
    .where(eq(schema.sessions.id, world.sessionId));
  expect(await closedAs()).toBe(":cancelled");
});

test("work cancelled while it waits is not done, whether the wait has ended yet or not; it is once nothing is waited for", async () => {
  const id = await armedWait(db, world);
  await endTurn(db, world.sessionId, 1, "completed");
  await db
    .update(schema.sessions)
    .set({ admissionState: "closed", taskClosedReason: "cancelled" })
    .where(eq(schema.sessions.id, world.sessionId));
  expect(await closedAs()).toBe(":cancelled");
  const endedAs = async (reason: "place_gone" | "done") => {
    await db
      .update(schema.agentWaits)
      .set({
        state: "ended",
        endReason: reason,
        endedAt: new Date(),
        note: null,
        nextCheckAt: null,
      })
      .where(eq(schema.agentWaits.id, id));
    return closedAs();
  };
  expect(await endedAs("place_gone")).toBe(":cancelled");
  expect(await endedAs("done")).toBe("");
});

test("the person a wait is for is found in Slack by the agent's own app", async () => {
  const of = (askedBy: { kind: "user" | "slack_user"; id: string }) =>
    slackIdOfWaitAsker(db, {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      askedBy,
    });
  expect(await of({ kind: "user", id: idOf(world.asker) })).toBe(ASKER);
  expect(await of({ kind: "user", id: randomUUID() })).toBeNull();
  expect(await of({ kind: "slack_user", id: "U0GUEST" })).toBe("U0GUEST");
});
