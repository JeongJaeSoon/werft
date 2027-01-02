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
  type AppendEventsRequest,
  BACKGROUND_TASKS_STOPPED_SUBTYPE,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_WORKER_DRAINED_REASON,
  WORKER_CHANGE_REASON,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { pendingRequests, permissionGrants, turns } from "./schema.ts";
import {
  NEW_WORKER_LINE,
  stoppedBackgroundLine,
} from "./sessions/cut-off-input.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import {
  BY_ROUTINE,
  type Running,
  sessionAtWork,
} from "./testing/session-at-work.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A turn cut for a pause or a worker that leaves goes on by itself once it is
 * saved. One a person stopped does not, whichever came first.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const {
  answers,
  asks,
  ends,
  goes,
  handed,
  nextWorker,
  queued,
  running,
  sends,
} = sessionAtWork(() => ({ db, gateway, owner }));

const interrupts = async (
  worker: Running,
  idempotencyKey: string = randomUUID(),
  principal: Caller = owner,
) => {
  const result = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal,
    sessionId: worker.sessionId,
    idempotencyKey,
    payloadHash: idempotencyKey,
    targetTurnId: worker.turnId,
  });
  expect(result.outcome).toBe("accepted");
};

/** Every place a turn is stopped from, as each asks the store. */
const STOPS = {
  "the console": (worker: Running) => interrupts(worker),
  "an API key": (worker: Running) => {
    const { actor: _, ...key } = owner;
    return interrupts(worker, randomUUID(), key);
  },
  Slack: async (worker: Running) => {
    const idempotencyKey = randomUUID();
    const { outcome } = await createPostgresSessionStops(db).cancelQueued({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey,
    });
    expect(outcome).toBe("cancelled");
    await interrupts(worker, idempotencyKey);
  },
};
const PLACES = Object.keys(STOPS) as (keyof typeof STOPS)[];

/** What the session would still do by itself, and with which leave. */
async function left(worker: Running) {
  return {
    queued: await queued(worker.sessionId),
    unsettled: await db.$count(
      pendingRequests,
      and(
        eq(pendingRequests.sessionId, worker.sessionId),
        isNull(pendingRequests.settledAt),
      ),
    ),
    grants: await db.$count(
      permissionGrants,
      eq(permissionGrants.sessionId, worker.sessionId),
    ),
  };
}
const NOTHING = { queued: [], unsettled: 0, grants: 0 };

describe.each(PLACES)("stopped from %s", (place) => {
  const stop = STOPS[place];

  test("a turn cut as it waits for an answer does not go on, stopped before the save", async () => {
    const worker = await running();
    await asks(worker);
    await stop(worker);
    await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
    expect(await left(worker)).toEqual(NOTHING);
  });

  test("a turn cut as it waits for an answer does not go on, stopped after the save", async () => {
    const worker = await running();
    await asks(worker);
    await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
    await stop(worker);
    expect(await left(worker)).toEqual(NOTHING);
  });

  test("what was allowed is not used once the turn is stopped before the save", async () => {
    const worker = await running();
    await answers(worker, await asks(worker), "allow");
    await asks(worker);
    await stop(worker);
    await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
    expect(await left(worker)).toEqual(NOTHING);
  });

  test("what was allowed is not used once the turn is stopped after the save, though it was to go on by then", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
    await answers(worker, requestId, "allow");
    expect((await left(worker)).queued).toHaveLength(1);
    await stop(worker);
    expect(await left(worker)).toEqual(NOTHING);
    await goes["with no word"](worker);
    expect(await queued(worker.sessionId)).toEqual([]);
  });

  test("what was allowed is not used once the turn is stopped, though the worker that goes on has come for it", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
    await goes["with no word"](worker);
    await answers(worker, requestId, "allow");
    const next = await nextWorker(worker.sessionId);
    await stop(worker);
    expect(await left(worker)).toEqual(NOTHING);
    expect(await handed(next)).toBeNull();
  });

  test.each(["before", "after"] as const)(
    "a turn cut between two steps for a worker that leaves does not go on, stopped %s the save",
    async (when) => {
      const worker = await running();
      if (when === "before") await stop(worker);
      await ends(worker, TURN_WORKER_DRAINED_REASON);
      if (when === "after") {
        expect(await queued(worker.sessionId)).toHaveLength(1);
        await stop(worker);
      }
      expect(await queued(worker.sessionId)).toEqual([]);
    },
  );

  test("one already going on is the turn that is stopped", async () => {
    const worker = await running();
    await ends(worker, TURN_WORKER_DRAINED_REASON);
    await goes["with no word"](worker);
    const next = await nextWorker(worker.sessionId);
    const input = await handed(next);
    if (!input) throw new Error("the cut turn did not go on");
    await stop(worker);
    const { control } = await gateway.pendingControl(next.principal, {
      ...next.scope,
      turn_id: input.turn_id,
      answers_after: 0,
      settled: [],
    });
    expect(control).toMatchObject({
      kind: "interrupt",
      target_turn_id: input.turn_id,
    });
  });
});

test.each([
  ["this session's", {}, []],
  ["another session's", { session_id: randomUUID() }, ["go on"]],
] as const)(
  "of a turn that goes on from %s turn of the number that is stopped",
  async (_, origin, stays) => {
    const worker = await running();
    await ends(worker);
    await sends(worker.sessionId, "go on", {
      requesterAuth: {
        ...BY_ROUTINE.requesterAuth,
        carried_from: {
          turn: worker.turnId,
          reason: "continuation",
          ...origin,
        },
      },
    });
    await interrupts(worker);
    expect(await queued(worker.sessionId)).toEqual([...stays]);
  },
);

test("a turn cut as it waits for an answer goes on told what its worker stopped to save it", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
  await gateway.appendEvents(worker.principal, {
    ...worker.scope,
    events: [
      {
        source_sequence: 1,
        occurred_at: new Date().toISOString(),
        event: "system",
        data: {
          type: "system",
          subtype: BACKGROUND_TASKS_STOPPED_SUBTYPE,
          commands: ["server"],
          reason: WORKER_CHANGE_REASON,
        },
      },
    ],
  } as AppendEventsRequest);
  await goes["with no word"](worker);
  await answers(worker, requestId, "allow");
  const input = await handed(await nextWorker(worker.sessionId));
  expect(input?.message).toStartWith(
    `${NEW_WORKER_LINE}\n\n${stoppedBackgroundLine(["server"], true)}\n\n`,
  );
});

describe("of two calls a turn waits on, one denied and one allowed", () => {
  /** What is left of it, and whether each call may still run. */
  async function outcome(
    worker: Running,
    { denied, allowed }: { denied: string; allowed: string },
  ) {
    const rows = await db
      .select({
        id: pendingRequests.requestId,
        reason: pendingRequests.settledReason,
        settled: pendingRequests.settledAt,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, worker.sessionId));
    const of = (id: string) => rows.find((row) => row.id === id);
    const [turn] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    return {
      turn: turn?.status,
      denied: of(denied)?.reason,
      allowed: of(allowed)?.reason,
      settled: rows.every((row) => row.settled !== null),
      ...(await left(worker)),
    };
  }

  test("ends the same, answered before the save, after it, or one on each side", async () => {
    const seen = [];
    for (const saved of ["last", "between", "first"] as const) {
      for (const order of ["allow first", "deny first"] as const) {
        const worker = await running();
        const asked = {
          denied: await asks(worker),
          allowed: await asks(worker),
        };
        const save = () => ends(worker, TURN_INPUT_WAIT_PARKED_REASON);
        const steps = [
          () => answers(worker, asked.allowed, "allow"),
          () => answers(worker, asked.denied, "deny"),
        ];
        if (order === "deny first") steps.reverse();
        if (saved === "first") await save();
        const codes = [];
        for (const [at, step] of steps.entries()) {
          codes.push(
            await step().then(
              () => "accepted",
              (error: { code?: string }) => error.code ?? "thrown",
            ),
          );
          if (at === 0 && saved === "between") await save();
        }
        if (saved === "last") await save();
        seen.push({ saved, order, codes, ...(await outcome(worker, asked)) });
      }
    }
    const [one, ...others] = seen.map(
      ({ saved: _, order: __, codes: ___, ...rest }) => rest,
    );
    for (const other of others) expect(other).toEqual(one as typeof other);
    expect(one).toMatchObject({ turn: "interrupted", ...NOTHING });
  }, 30_000);
});
