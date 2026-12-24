import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { dbNow } from "../db-clock.ts";
import {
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
  setWaitBudget,
  turnsOf,
  type WaitWorld,
  waitDue,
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
  runWaitWakes(db, (_, error) => {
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
  const workspaceRefuses = () => refusedBy({ budget_owner: "workspace" });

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
      "the workspace's budget refused it",
      async () => {
        await workspaceRefuses();
        await end("completed");
      },
      3,
      ["held", "same_failure"],
    ],
    [
      "the session's own limit refused it",
      async () => {
        await refusedBy({ session_limit: "cost" });
        await end("completed");
      },
      3,
      ["held", "same_failure"],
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
      "it armed the wait again, then a budget refused it",
      async () => {
        await rearm();
        await workspaceRefuses();
        await end("completed");
      },
      3,
      ["held", "same_failure"],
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
      "it was taken back before it ran",
      () => end("cancelled"),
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
    expect((await wake()).woken).toBe(0);
    await end("interrupted", "user_interrupt");
    expect((await wake()).woken).toBe(0);
    expect(await standsAt(id)).toEqual(["held", "work_stopped"]);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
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
