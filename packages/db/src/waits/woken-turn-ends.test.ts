import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitId } from "@werft-ai/contracts";
import type { SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import {
  createPostgresAgentBudgetStore,
  createPostgresTurnInterrupts,
  createPostgresWaitReadStore,
  interruptRevokedTurns,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { idOf } from "../testing/people.ts";
import {
  claimLaunch,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { TEST_CONNECTION_ID, TEST_MODEL } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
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
import { getWait, moveWait } from "./wait-store.ts";

/**
 * A woken turn that ends without its work done, by every reason one can end
 * for: the server wakes the agent a few times at most, however plainly what
 * was waited for happened, and never after a person's stop.
 */

const { events, memberships, providerRefusals, queueMessages, turns } = schema;

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  // The first turn ended with no worker: what it left in line goes with it.
  await db.delete(queueMessages);
}, 60_000);

afterEach(() => client.close());

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

/** The wait's checks finished; where none failed, nothing of them says stop. */
async function readPassed(id: WaitId, failed: readonly string[] = []) {
  await waitDue(db, id);
  const store = createPostgresWaitReadStore(db);
  const due = await store.claimDue({ limit: 10, leaseMs: 120_000 });
  for (const wait of due) await store.record(wait, checksSeen(failed));
}

const waitOf = async (id: WaitId) => {
  const wait = await getWait(db, world.workspaceId, id);
  if (wait === null) throw new Error("the wait is not there");
  return wait;
};
const standsAt = async (id: WaitId) => {
  const { state, heldReason, endReason } = await waitOf(id);
  return [state, heldReason ?? endReason];
};

async function lastTurn() {
  const turn = (await turnsOf(db, world.sessionId)).at(-1);
  if (turn === undefined) throw new Error("the session has no turn");
  return turn;
}

const end = async (
  status: Parameters<typeof endTurn>[3],
  reason: string | null = null,
) => endTurn(db, world.sessionId, (await lastTurn()).sequence, status, reason);

const refusedBy = async (payload: Record<string, unknown>) =>
  db.insert(events).values({
    sessionId: world.sessionId,
    turnId: (await lastTurn()).id,
    type: "error",
    payload: { code: "BUDGET_EXCEEDED", ...payload },
  });

const rearm = async (pullRequestNumber = 412) => {
  const { sequence } = await lastTurn();
  return armedWait(db, world, {
    target: { kind: "pr_checks", repositoryId: "acme/api", pullRequestNumber },
    byWokenTurn: true,
    place: { sessionId: world.sessionId, armedTurnSequence: sequence },
  });
};

const askerLeaves = () =>
  db
    .delete(memberships)
    .where(
      and(
        eq(memberships.workspaceId, world.workspaceId),
        eq(memberships.userId, idOf(world.asker)),
      ),
    );

/** Wakes over and over, each woken turn ending as `ends` has it. */
async function rounds(
  id: WaitId,
  ends: (round: number) => Promise<unknown>,
  failed: (round: number) => readonly string[] = () => [],
) {
  let woken = 0;
  for (let round = 0; round < 8; round += 1) {
    if ((await waitOf(id)).state !== "waiting") break;
    await readPassed(id, failed(round));
    if ((await wake()).woken === 0) break;
    woken += 1;
    await ends(round);
    await wake();
  }
  return woken;
}

describe("how often a woken turn that does nothing is woken again", () => {
  const FAILURES = ["engine_crashed", "launch_failed", "catalog_mismatch"];

  test.each<
    [
      string,
      (round: number) => Promise<unknown>,
      number,
      Awaited<ReturnType<typeof standsAt>>,
    ]
  >([
    [
      "it failed, for the same reason",
      () => end("failed", "engine_crashed"),
      3,
      ["held", "same_failure"],
    ],
    [
      "it failed, each time for another reason",
      (round) => end("failed", FAILURES[round]),
      3,
      ["held", "same_failure"],
    ],
    [
      "nothing prices its model, which no amount raised lets through",
      async () => {
        await refusedBy({ session_limit: "unknown_price_tokens" });
        await end("completed");
      },
      3,
      ["held", "same_failure"],
    ],
    [
      "the session ran into its limit",
      () => end("failed", "budget_exceeded"),
      1,
      ["held", "session_limit"],
    ],
    [
      "it armed the wait again, then failed",
      async () => {
        await rearm();
        await end("failed", "engine_crashed");
      },
      3,
      ["held", "same_failure"],
    ],
    [
      "it armed the wait again, then the budget refused it",
      async () => {
        await rearm();
        await refusedBy({ budget_owner: "agent" });
        await end("completed");
      },
      1,
      ["held", "budget"],
    ],
    [
      "it armed the wait again every other time",
      async (round) => {
        if (round % 2 === 0) await rearm();
        await end("failed", "engine_crashed");
      },
      3,
      ["held", "same_failure"],
    ],
    [
      "the agent's budget refused it",
      async () => {
        await refusedBy({ budget_owner: "agent" });
        await setWaitBudget(db, world, null);
        await end("completed");
      },
      1,
      ["held", "budget"],
    ],
    [
      "the provider refused its connection",
      async () => {
        const now = new Date();
        await db.insert(providerRefusals).values({
          connectionId: TEST_CONNECTION_ID,
          model: "",
          status: 401,
          firstRefusedAt: now,
          lastRefusedAt: now,
        });
        await end("failed", "authentication_failed");
      },
      1,
      ["waiting", null],
    ],
    [
      "a person stopped it",
      () => end("interrupted", "user_interrupt"),
      1,
      ["held", "work_stopped"],
    ],
    [
      "a stop took it back before it ran",
      () => end("cancelled", "stop_requested"),
      1,
      ["held", "work_stopped"],
    ],
    [
      "what became of it is unknown",
      () => end("outcome_unknown"),
      1,
      ["held", "work_stopped"],
    ],
    [
      "it was stopped as its asker's right was revoked",
      async () => {
        await askerLeaves();
        await end("interrupted");
      },
      1,
      ["ended", "asker_gone"],
    ],
    [
      "it was not handed out as its asker's right was revoked",
      async () => {
        await askerLeaves();
        await end("cancelled");
      },
      1,
      ["ended", "asker_gone"],
    ],
  ])("%s", async (_, ends, times, stands) => {
    const id = await armedWait(db, world);
    expect(await rounds(id, ends)).toBe(times);
    expect(await standsAt(id)).toEqual(stands);
    // It stays there, whatever the passes after it look at.
    expect((await wake()).woken).toBe(0);
    expect(await standsAt(id)).toEqual(stands);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1 + times);
  });

  test("the checks failing in a new way each time do not hide it", async () => {
    const id = await armedWait(db, world);
    const woken = await rounds(
      id,
      () => end("failed", "engine_crashed"),
      (round) => [`check ${round}`],
    );
    expect(woken).toBe(3);
    expect(await standsAt(id)).toEqual(["held", "same_failure"]);
  });

  test("a turn that did its work and armed the wait again starts the count over", async () => {
    const id = await armedWait(db, world);
    const woken = await rounds(id, async (round) => {
      await rearm();
      await end(round === 2 ? "completed" : "failed");
    });
    expect(woken).toBe(6);
    expect(await standsAt(id)).toEqual(["held", "same_failure"]);
  });

  test("a wait a woken turn armed beside its own counts that turn's failure", async () => {
    const id = await armedWait(db, world);
    await readPassed(id);
    await wake();
    const beside = await rearm(500);
    await end("failed");
    const now = await dbNow(db);
    await moveWait(db, world.workspaceId, id, {
      to: "ended",
      reason: "done",
      now,
    });
    expect(await rounds(beside, () => end("failed"))).toBe(2);
    expect(await standsAt(beside)).toEqual(["held", "same_failure"]);
  });

  test("a person writing starts it over", async () => {
    const id = await armedWait(db, world);
    expect(await rounds(id, () => end("failed"))).toBe(3);
    await sendInput(db, world.asker, world.sessionId, "try again");
    await end("completed");
    await wake();
    expect((await waitOf(id)).state).toBe("waiting");
    expect(await rounds(id, () => end("failed"))).toBe(3);
  });
});

describe("a woken turn a budget or limit refused, though the read said it would go", () => {
  const raiseBudget = async (costUsd: number) => {
    const set = await createPostgresAgentBudgetStore(db).set({
      principal: world.asker,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      limit: { costUsd },
      receiptId: randomUUID(),
    });
    expect(set.outcome).toBe("set");
  };
  const raiseLimit = async (costUsd: number) => {
    const saved = await saveSessionLimit(db, world, costUsd);
    expect(saved.changed).toBe(true);
  };
  const REFUSALS = [
    ["the agent's month", { budget_owner: "agent" }, "budget", raiseBudget],
    // A session begun before every call was charged to its agent alone.
    [
      "a budget no longer kept",
      { budget_owner: "team" },
      "budget",
      raiseBudget,
    ],
    [
      "the session's limit",
      { session_limit: "spend" },
      "session_limit",
      raiseLimit,
    ],
  ] as const;

  const refused = async (payload: Record<string, unknown>) => {
    await refusedBy(payload);
    await end("completed");
  };

  test.each(REFUSALS)(
    "%s: refused five times, with the checks failing the same way, it stays open and each raise wakes it once, with no one writing",
    async (_, payload, reason, raise) => {
      const id = await armedWait(db, world);
      for (let raised = 1; raised <= 5; raised += 1) {
        await readPassed(id, ["lint"]);
        expect((await wake()).woken).toBe(1);
        await refused(payload);
        expect(await wake()).toMatchObject({ held: 1, waiting: 0 });
        expect(await standsAt(id)).toEqual(["held", reason]);
        expect(await wake()).toMatchObject({ woken: 0, waiting: 0 });
        await raise(50 + raised);
        expect(await wake()).toMatchObject({ waiting: 1 });
      }
      await readPassed(id, ["lint"]);
      expect((await wake()).woken).toBe(1);
      await end("completed");
      expect((await wake()).ended).toBe(1);
      expect((await waitOf(id)).endReason).toBe("done");
    },
  );

  test.each(REFUSALS)(
    "%s: never raised, it ends on its date and wakes nothing",
    async (_, payload) => {
      const id = await armedWait(db, world);
      await readPassed(id);
      await wake();
      await refused(payload);
      await wake();
      await waitPastEnd(db, id);
      expect(await wake()).toMatchObject({ ended: 1, woken: 0 });
      expect((await waitOf(id)).endReason).toBe("expired");
      expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
    },
  );

  test.each(REFUSALS)(
    "%s: raised while the turn it refused still ran, it goes on all the same",
    async (_, payload, reason, raise) => {
      const id = await armedWait(db, world);
      await readPassed(id);
      await wake();
      await refusedBy(payload);
      await raise(51);
      await end("completed");
      await wake();
      expect(await standsAt(id)).toEqual(["held", reason]);
      expect(await wake()).toMatchObject({ waiting: 1 });
    },
  );

  test.each([
    ["before", ["refused", "failed", "failed", "failed"]],
    ["among", ["failed", "refused", "refused", "failed", "failed"]],
  ] as const)(
    "refusals %s failures are not counted: the third failure stops it",
    async (_, ends) => {
      const id = await armedWait(db, world);
      let costUsd = 50;
      for (const how of ends) {
        await readPassed(id);
        expect((await wake()).woken).toBe(1);
        if (how === "failed") await end("failed", "engine_crashed");
        else await refused({ session_limit: "spend" });
        await wake();
        if (how === "refused") {
          costUsd += 1;
          await raiseLimit(costUsd);
          await wake();
        }
      }
      await readPassed(id);
      expect(await wake()).toMatchObject({ woken: 0, held: 1 });
      expect(await standsAt(id)).toEqual(["held", "same_failure"]);
    },
  );

  test("one that armed the wait again is held once for it, and goes on once raised, each time", async () => {
    const id = await armedWait(db, world);
    await readPassed(id);
    await wake();
    for (const costUsd of [51, 52]) {
      await rearm();
      await refused({ session_limit: "spend" });
      await readPassed(id);
      expect(await wake()).toMatchObject({ held: 1 });
      await raiseLimit(costUsd);
      expect(await wake()).toMatchObject({ waiting: 1 });
      await readPassed(id);
      expect(await wake()).toMatchObject({ woken: 1 });
    }
  });
});

describe("a session past its limit when what it waited for happens", () => {
  const spend = (costUsd: number) =>
    db
      .update(schema.sessions)
      .set({ costUsd })
      .where(eq(schema.sessions.id, world.sessionId));

  test.each([
    ["with nothing in line", false],
    ["with a person's turn in line, which will not start either", true],
  ])(
    "%s, no turn is queued: held until the limit is over what it spent",
    async (_, inLine) => {
      const id = await armedWait(db, world);
      await readPassed(id);
      await spend(50);
      if (inLine) {
        await sendInput(db, world.asker, world.sessionId, "how is it going?");
      }
      const before = (await turnsOf(db, world.sessionId)).length;
      expect(await wake()).toMatchObject({ held: 1, woken: 0 });
      expect(await standsAt(id)).toEqual(["held", "session_limit"]);
      // Saved, and still not over what it spent.
      await saveSessionLimit(db, world, 49);
      expect(await wake()).toMatchObject({ waiting: 0 });
      const raised = (budget: SessionBudget) =>
        runWaitWakes(db, budget, (_, error) => {
          throw error;
        });
      expect(await raised({ costUsd: 60, tokens: null })).toMatchObject({
        waiting: 1,
      });
      expect(await turnsOf(db, world.sessionId)).toHaveLength(before);
    },
  );

  test("its token limit holds it as its cost limit does", async () => {
    const id = await armedWait(db, world);
    await readPassed(id);
    await db.update(schema.sessions).set({ providerTokens: 1000 });
    await runWaitWakes(db, { costUsd: 50, tokens: 1000 }, (_, error) => {
      throw error;
    });
    expect(await standsAt(id)).toEqual(["held", "session_limit"]);
  });
});

/** The worker takes the session's next turn. */
async function handOut() {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, world.sessionId);
  return gateway.nextInput(worker.principal, worker.scope);
}

describe("a person's stop", () => {
  const passed = async () => {
    const id = await armedWait(db, world);
    await readPassed(id);
    return id;
  };

  test("their next message taken back before it ran does not hide it", async () => {
    for (const reason of ["stop_requested", "queue_cancelled", null]) {
      world = { ...world, sessionId: await waitSession(db, world) };
      const id = await passed();
      await sendInput(db, world.asker, world.sessionId, "do this");
      await end("interrupted", "user_interrupt");
      await sendInput(db, world.asker, world.sessionId, "and that");
      await end("cancelled", reason);
      expect((await wake()).woken).toBe(0);
      expect(await standsAt(id)).toEqual(["held", "work_stopped"]);
    }
  });

  test("emptying the line is one, a message a person took back is not", async () => {
    for (const [reason, woken] of [
      ["stop_requested", 0],
      [null, 1],
    ] as const) {
      world = { ...world, sessionId: await waitSession(db, world) };
      await passed();
      await sendInput(db, world.asker, world.sessionId, "do this");
      await end("cancelled", reason);
      expect((await wake()).woken).toBe(woken);
    }
  });

  test("asked for while their turn runs, no woken turn lines up behind it, before or after", async () => {
    const id = await passed();
    await sendInput(db, world.asker, world.sessionId, "do this");
    expect((await handOut()).input).not.toBeNull();
    expect((await wake()).woken).toBe(0);
    const stopped = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: world.asker,
      sessionId: world.sessionId,
      targetTurnId: "2",
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
    });
    expect(stopped.outcome).toBe("accepted");
    // It is kept for their next words.
    expect((await wake()).woken).toBe(1);
    await endTurn(db, world.sessionId, 2, "interrupted", "user_interrupt");
    expect((await wake()).woken).toBe(0);
    expect(await standsAt(id)).toEqual(["waking", null]);
    const inLine = (await turnsOf(db, world.sessionId)).filter(
      ({ status }) => status === "queued",
    );
    expect(inLine).toEqual([]);
  });

  /** The woken turn cut off with someone's message in line behind it. */
  const cutOffWithOneInLine = async () => {
    const id = await passed();
    expect((await wake()).woken).toBe(1);
    const woken = (await lastTurn()).sequence;
    await sendInput(db, world.asker, world.sessionId, "and this");
    await endTurn(db, world.sessionId, woken, "interrupted", "user_interrupt");
    return id;
  };

  test("holds no wait and says nothing of one while another message is in line", async () => {
    const id = await cutOffWithOneInLine();
    expect(await wake()).toMatchObject({ held: 0, waiting: 0 });
    expect(await standsAt(id)).toEqual(["waking", null]);
    await end("completed");
    expect(await wake()).toMatchObject({ held: 0, waiting: 1 });
    expect(await standsAt(id)).toEqual(["waiting", null]);
    expect((await waitOf(id)).toldAt).toBeNull();
    await readPassed(id);
    expect((await wake()).woken).toBe(1);
  });

  test("of the message in line too holds the wait", async () => {
    const id = await cutOffWithOneInLine();
    await end("interrupted", "user_interrupt");
    expect((await wake()).held).toBe(1);
    expect(await standsAt(id)).toEqual(["held", "work_stopped"]);
  });

  test("a turn that goes on by itself has the wait judged once it ended", async () => {
    const id = await passed();
    await sendInput(db, world.asker, world.sessionId, "do this");
    expect(await wake()).toMatchObject({ woken: 0, held: 0 });
    expect(await standsAt(id)).toEqual(["waiting", null]);
    await end("completed");
    expect((await wake()).woken).toBe(1);
  });
});

describe("a turn that carries on the request of someone who may not ask any more", () => {
  /** The woken turn, or the same as a push follow-up's. */
  const carried = async (method: string) => {
    const id = await armedWait(db, world);
    await readPassed(id);
    expect((await wake()).woken).toBe(1);
    if (method === "push_decision") {
      await db
        .update(turns)
        .set({
          requesterAuth: sql`${turns.requesterAuth} - 'wait_id'
            || ${JSON.stringify({
              method,
              push_request_id: randomUUID(),
              decision: "approved",
            })}::jsonb`,
        })
        .where(eq(turns.id, (await lastTurn()).id));
    }
    return id;
  };

  test.each(["wait", "push_decision"])(
    "%s: is not handed out",
    async (method) => {
      await carried(method);
      await askerLeaves();
      expect((await handOut()).input).toBeNull();
      expect((await lastTurn()).status).toBe("cancelled");
    },
  );

  test.each(["wait", "push_decision"])(
    "%s: is stopped where it runs, and is not while they may ask",
    async (method) => {
      await carried(method);
      expect((await handOut()).input).not.toBeNull();
      expect(await interruptRevokedTurns(db)).toBe(0);
      await askerLeaves();
      expect(await interruptRevokedTurns(db)).toBe(1);
      expect(await interruptRevokedTurns(db)).toBe(0);
    },
  );
});

test("a turn that carries on a routine's run is not judged as a person's", async () => {
  const id = await armedWait(db, world);
  await readPassed(id);
  await wake();
  expect((await handOut()).input).not.toBeNull();
  await db
    .update(turns)
    .set({
      requesterAuth: sql`jsonb_set(${turns.requesterAuth}, '{root}', ${JSON.stringify(
        {
          requester_kind: "routine",
          requester_id: randomUUID(),
          requester_auth: null,
          via: [],
        },
      )}::jsonb)`,
    })
    .where(eq(turns.id, (await lastTurn()).id));
  expect(await interruptRevokedTurns(db)).toBe(0);
});

test("one wait that cannot be claimed leaves the others due with it", async () => {
  const broken = await armedWait(db, world);
  const other = { ...world, sessionId: await waitSession(db, world) };
  const fine = await armedWait(db, other);
  await db.delete(turns).where(eq(turns.sessionId, world.sessionId));
  const failed: WaitId[] = [];
  const store = createPostgresWaitReadStore(db, (id) => failed.push(id));
  const due = await store.claimDue({ limit: 10, leaseMs: 120_000 });
  expect(due.map(({ id }) => id)).toEqual([fine]);
  expect(failed).toEqual([broken]);
});
