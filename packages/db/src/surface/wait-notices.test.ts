import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAgentBudgetStore,
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  linkedAccounts,
  memberships,
  sessionLinks,
  slackOutbox,
  turns,
} from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  armedWait,
  askedPush,
  checksSeen,
  endTurn,
  setWaitBudget,
  turnsOf,
  type WaitWorld,
  waitDue,
  waitPastEnd,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { cancelWait, getWait } from "../waits/index.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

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
    ({ body }) => ({
      text: (body as { text: string }).text.replaceAll(DAY_TOKEN, "DAY"),
      calls: (body as { mention_user_ids?: string[] }).mention_user_ids ?? [],
    }),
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
  runWaitWakes(db, (_, error) => {
    throw error;
  });

async function read(id: WaitId, seen = checksSeen()) {
  await waitDue(db, id);
  const store = createPostgresWaitReadStore(db);
  const [due] = await store.claimDue({ limit: 1, leaseMs: 120_000 });
  if (due === undefined) throw new Error("the wait is not due");
  await store.record(due, seen);
}

async function endLast(status: "completed" | "interrupted") {
  const last = (await turnsOf(db, world.sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await endTurn(db, world.sessionId, last.sequence, status);
  return last.sequence;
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
  "The agent's budget for this month ran short, so work on PR #412 has stopped. It carries on if the budget opens again before DAY. Ask the agent's admin to raise its monthly budget.";
const HELD_FAILURE =
  "The same failure came three times in a row, so work on PR #412 has stopped. Write in this thread and it carries on, until DAY.";
const EXPIRED =
  "CI did not finish on PR #412 by DAY, so I've stopped waiting. Tell me if I should wait longer.";
const ASKER_GONE =
  "The person who asked can no longer give this agent work, so work on PR #412 won't carry on.";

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
      limit: { costUsd: 10, tokens: null },
      receiptId: randomUUID(),
      managerRoles: ["admin"],
      agentAdmins: false,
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
      `<@${ASKER}> Work had been stopped since DAY for lack of budget, and the end date, DAY, has passed, so I've stopped waiting on PR #412. If you still need it, ask the agent's admin to raise its monthly budget, then tell me to carry on.`,
      `<@${ASKER}> ${HELD_FAILURE}`,
      unfinished,
      unfinished,
    ]);
  });

  test("a pull request never opened by the end date is told as that, not as checks that did not finish", async () => {
    const { intentId, branch } = await askedPush(db, world.sessionId);
    const id = await armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: null,
        push: { intentId, branch },
      },
    });
    await waitPastEnd(db, id);
    await wake();
    expect((await lines()).map(({ text }) => text)).toEqual([
      `<@${ASKER}> The pull request was not opened by DAY, so I've stopped waiting. Tell me if I should wait longer.`,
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
