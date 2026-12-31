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
  type CheckpointBlockReason,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  INTERRUPT_RECEIPT_DEADLINE_MS,
  type WorkerFence,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkerUnitOfWork,
  expireOverdueInterrupts,
} from "../index.ts";
import * as schema from "../schema.ts";
import { controlIntents, turns } from "../schema.ts";
import { moveToChannel } from "../testing/channel-session.ts";
import { finalizeTurn, testWorkerGateway } from "../testing/gateway.ts";
import { newWorkspaceAdmin, person } from "../testing/people.ts";
import {
  type Running,
  sessionAtWork,
  type Worker,
} from "../testing/session-at-work.ts";
import { receiptRow, sendInput } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";
import {
  backgroundStoppedByPersonLine,
  NEW_WORKER_LINE,
} from "./cut-off-input.ts";
import { expression, sessionAlias, workEndMark } from "./index.ts";

// A turn that ended with work still running behind it, and a person who stops
// that work: from the press until the worker runs none of it.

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
  gateway = testWorkerGateway(db, sampleAppSessionCatalog());
});

const { goes, nextWorker, noOneSends, running, setAside } = sessionAtWork(
  () => ({ db, gateway, owner }),
);

const work = () => createPostgresWorkerUnitOfWork(db);
const fenceOf = ({ scope }: Worker): WorkerFence => ({
  sessionId: scope.session_id,
  attemptId: scope.attempt_id,
  leaseEpoch: scope.lease_epoch,
  executionGeneration: scope.execution_generation,
  authRevision: scope.auth_revision,
});

const cannotSave = (worker: Worker, pendingReason: CheckpointBlockReason) =>
  work().checkpointStateAtomic({
    fence: fenceOf(worker),
    now: new Date(),
    pendingReason,
  });
const saves = (worker: Running) =>
  work().commitCheckpointAtomic({
    fence: fenceOf(worker),
    now: new Date(),
    turnId: worker.turnId,
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${worker.sessionId}/0`,
      manifest_sha256: "c".repeat(64),
    },
  });

/** Its turn ended, and left work running. */
async function leftRunning(): Promise<Running> {
  const worker = await running();
  await finalizeTurn(gateway, worker, worker.turnId, null);
  await cannotSave(worker, "background_writer");
  return worker;
}

async function stops(
  worker: Running,
  principal = owner,
  as: { ofRestart?: true; ofMessage?: true } = {},
) {
  const result = await createPostgresTurnInterrupts(db).interruptAtomic({
    ...as,
    principal,
    sessionId: worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    targetTurnId: worker.turnId,
  });
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  return result.response;
}

const shown = async ({ sessionId }: Worker) =>
  (await createPostgresSessionReader(db).getSession(owner.ownerId, sessionId))
    ?.background_work;
const polls = async (worker: Worker) => {
  const { input, stop_background, stopped_by_person } = await gateway.nextInput(
    worker.principal,
    worker.scope,
  );
  return { input: input?.message, stop_background, stopped_by_person };
};
const settled = async (receiptId: string) => {
  const { status, result } = await receiptRow(db, receiptId);
  return { status, result };
};
/** The stops were asked for this long ago. */
const askedAgo = (ms: number) =>
  db
    .update(controlIntents)
    .set({ issuedAt: new Date(Date.now() - ms) })
    .where(eq(controlIntents.kind, "interrupt"));

/** The reconciler's pass over interrupts nothing has settled. */
const expires = () =>
  expireOverdueInterrupts(db, {
    now: new Date(),
    deadlineMs: INTERRUPT_RECEIPT_DEADLINE_MS,
    limit: 10,
  });

const TOLD = {
  input: undefined,
  stop_background: true,
  stopped_by_person: true,
} as const;
const NOTHING = {
  input: undefined,
  stop_background: undefined,
  stopped_by_person: undefined,
};
const STOPPED = {
  status: "succeeded" as const,
  result: { turn_id: "1", terminal: "completed", no_op: false },
};

test("a waiting worker is told at once, and the stop is one only when the work is seen to have ended", async () => {
  const worker = await leftRunning();
  const pending = () =>
    work().nextInputPending({
      fence: fenceOf(worker),
      budget: { costUsd: 1_000, tokens: null },
    });
  expect(await shown(worker)).toEqual({ turn_id: "1", stopping: false });
  expect(await pending()).toBe(false);
  expect(await polls(worker)).toEqual(NOTHING);

  const { receipt_id, receipt_status } = await stops(worker);
  expect(receipt_status).toBe("accepted");
  expect(await pending()).toBe(true);
  expect(await polls(worker)).toEqual(TOLD);
  // Not stopped yet, whatever it was told.
  await cannotSave(worker, "background_writer");
  expect(await shown(worker)).toEqual({ turn_id: "1", stopping: true });
  expect(await settled(receipt_id)).toEqual({
    status: "accepted",
    result: null,
  });

  await saves(worker);
  expect(await settled(receipt_id)).toEqual(STOPPED);
  expect(await shown(worker)).toBeNull();
  expect(await polls(worker)).toEqual(NOTHING);
});

test("the session's waiting worker and open screens hear when work runs behind the turn, is to stop, and no longer runs", async () => {
  const worker = await running();
  await finalizeTurn(gateway, worker, worker.turnId, null);
  let heard = 0;
  const stop = await client.listen("session_events", (payload) => {
    if (payload === worker.sessionId) heard += 1;
  });
  await cannotSave(worker, "background_writer");
  await cannotSave(worker, "background_writer");
  expect(heard).toBe(1);
  await stops(worker);
  expect(heard).toBe(2);
  await cannotSave(worker, "publish_failed");
  expect(heard).toBe(3);
  await cannotSave(worker, "background_writer");
  expect(heard).toBe(4);
  await saves(worker);
  expect(heard).toBeGreaterThan(4);
  await stop();
});

describe("what the next words tell the agent of work a person had stopped", () => {
  const next = async (worker: Worker) => {
    await sendInput(db, owner, worker.sessionId, "why did it stop?");
    return (await polls(worker)).input;
  };

  test("that a person stopped it, ahead of anything else that may read as why", async () => {
    const worker = await leftRunning();
    await stops(worker);
    await saves(worker);
    expect(await next(worker)).toBe(
      `${backgroundStoppedByPersonLine([])}\n\nwhy did it stop?`,
    );
  });

  test("the same in a new worker, whose machine is not why", async () => {
    const worker = await leftRunning();
    await stops(worker);
    await saves(worker);
    await goes["with no word"](worker);
    await sendInput(db, owner, worker.sessionId, "why did it stop?");
    const { input } = await polls(await nextWorker(worker.sessionId));
    expect(input).toStartWith(
      `${backgroundStoppedByPersonLine([])}\n\n${NEW_WORKER_LINE}`,
    );
  });

  test("that it is not known to have stopped, once the worker is told no longer", async () => {
    const worker = await leftRunning();
    await stops(worker);
    await askedAgo(121_000);
    // The turn it was asked of had ended by then.
    await db
      .update(turns)
      .set({ endedAt: new Date(Date.now() - 122_000) })
      .where(eq(turns.sessionId, worker.sessionId));
    expect(await next(worker)).toContain(
      `${backgroundStoppedByPersonLine([], false)}\n\n`,
    );
  });

  test("nothing of a stop that came once the work had ended", async () => {
    const worker = await leftRunning();
    await saves(worker);
    await stops(worker);
    expect(await next(worker)).toBe("why did it stop?");
  });
});

test.each([{ ofRestart: true }, { ofMessage: true }] as const)(
  "a stop that is a step of something else (%p) leaves the work alone",
  async (as) => {
    const worker = await leftRunning();
    expect((await stops(worker, owner, as)).receipt_status).toBe("succeeded");
    expect(await shown(worker)).toEqual({ turn_id: "1", stopping: false });
  },
);

test("the work stands stopped where it stopped it, and done where it came once that had ended", async () => {
  const session = sessionAlias("sessions");
  const stands = async ({ sessionId }: Worker) =>
    (
      await db
        .select({
          mark: sql<string>`${workEndMark(session, expression(sql`${session}.id`))}`,
        })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId))
    )[0]?.mark;
  const worker = await leftRunning();
  await stops(worker);
  await saves(worker);
  expect(await stands(worker)).toBe("idle:1:cut");

  const over = await leftRunning();
  await saves(over);
  await stops(over);
  expect(await stands(over)).toBe("idle:1");

  const unheard = await leftRunning();
  await stops(unheard);
  await askedAgo(121_000);
  await expires();
  // Since its turn ended, as every stop of what that left is.
  await askedAgo(0);
  await saves(unheard);
  expect(await stands(unheard)).toBe("idle:1");
});

test("after it only a person's word takes the session on", async () => {
  const worker = await leftRunning();
  await stops(worker);
  await saves(worker);
  await noOneSends(worker.sessionId, "the build finished");
  expect(await setAside(worker.sessionId)).toEqual(["the build finished"]);
  expect((await polls(worker)).input).toBeUndefined();
  await sendInput(db, owner, worker.sessionId, "go on");
  expect((await polls(worker)).input).toContain("go on");
});

test.each([
  [
    "a save that failed for another reason",
    (worker: Running) => cannotSave(worker, "publish_failed"),
  ],
  ["its worker's exit", (worker: Running) => goes["with no word"](worker)],
])("the work is known to have ended by %s too", async (_by, ends) => {
  const worker = await leftRunning();
  const { receipt_id } = await stops(worker);
  await ends(worker);
  expect(await settled(receipt_id)).toEqual(STOPPED);
  expect(await shown(worker)).toBeNull();
});

test("pressed twice, both are answered; pressed once it has ended, it did nothing", async () => {
  const worker = await leftRunning();
  const pressed = [await stops(worker), await stops(worker)];
  await saves(worker);
  for (const { receipt_id } of pressed) {
    expect(await settled(receipt_id)).toEqual(STOPPED);
  }
  const { receipt_id, receipt_status } = await stops(worker);
  expect(receipt_status).toBe("succeeded");
  expect((await settled(receipt_id)).result).toMatchObject({ no_op: true });
  expect(await polls(worker)).toEqual(NOTHING);
});

test("a stop of the session's work names the turn that left it, once no turn is open; a restart, an archived channel and one message taken back name none", async () => {
  const stops = createPostgresSessionStops(db);
  const stop = (
    worker: Running,
    as: Partial<Parameters<typeof stops.cancelQueued>[0]> = {},
  ) =>
    stops.cancelQueued({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: randomUUID(),
      ...as,
    });
  const worker = await leftRunning();
  expect(await stop(worker)).toMatchObject({ runningTurnId: worker.turnId });
  await saves(worker);
  expect(await stop(worker)).toMatchObject({ runningTurnId: null });
  for (const as of [
    { restart: true },
    { archived: { bySlackUserId: "U0ADA" } },
    { turn: "1" },
  ] as const) {
    expect(await stop(await leftRunning(), as)).toMatchObject({
      runningTurnId: null,
    });
  }
});

test("a turn that is not the last names nothing to stop", async () => {
  const worker = await leftRunning();
  await sendInput(db, owner, worker.sessionId, "again");
  const second = await gateway.nextInput(worker.principal, worker.scope);
  await finalizeTurn(gateway, worker, second.input?.turn_id as string, null);
  await cannotSave(worker, "background_writer");

  const { receipt_id, receipt_status } = await stops(worker);
  expect(receipt_status).toBe("succeeded");
  expect((await settled(receipt_id)).result).toMatchObject({ no_op: true });
  expect(await shown(worker)).toEqual({ turn_id: "2", stopping: false });
  expect(await polls(worker)).toEqual(NOTHING);
});

test("a stop seen while its worker is still told is one, past an interrupt's own deadline too", async () => {
  const worker = await leftRunning();
  const { receipt_id } = await stops(worker);
  await askedAgo(INTERRUPT_RECEIPT_DEADLINE_MS + 20_000);
  await expires();
  expect(await shown(worker)).toEqual({ turn_id: "1", stopping: true });
  await saves(worker);
  expect(await settled(receipt_id)).toEqual(STOPPED);
});

test("what a person says meanwhile waits for the stop, and no longer than two minutes", async () => {
  const worker = await leftRunning();
  await stops(worker);
  await sendInput(db, owner, worker.sessionId, "go on");
  expect(await polls(worker)).toEqual(TOLD);
  await askedAgo(121_000);
  expect((await polls(worker)).input).toContain("go on");
});

test("work that goes on is shown as running again, and its end later is no stop", async () => {
  const worker = await leftRunning();
  const { receipt_id } = await stops(worker);
  await askedAgo(121_000);
  expect(await polls(worker)).toEqual(NOTHING);
  expect(await shown(worker)).toEqual({ turn_id: "1", stopping: false });
  await expires();
  await saves(worker);
  expect(await settled(receipt_id)).toEqual({
    status: "unknown",
    result: null,
  });
});

describe("who may stop it", () => {
  test("whoever may stop a turn at work stops what it left running, from the thread as from the console", async () => {
    const from = async (at: Promise<Running>) => {
      const worker = await at;
      await moveToChannel(db, worker.sessionId, "public_channel");
      const member = await person(db, owner.ownerId, "member");
      const stopped = await createPostgresSessionStops(db).cancelQueued({
        principal: member,
        sessionId: worker.sessionId,
        idempotencyKey: randomUUID(),
      });
      return { worker, member, stopped };
    };
    const names = { outcome: "cancelled", runningTurnId: "1", turnAlone: true };
    expect((await from(running())).stopped).toMatchObject(names);
    const left = await from(leftRunning());
    expect(left.stopped).toMatchObject(names);
    expect(await stops(left.worker, left.member)).toMatchObject({
      receipt_status: "accepted",
    });
  });

  test.each([
    ["a turn at work", () => running()],
    ["what it left running", () => leftRunning()],
  ])(
    "someone who does not see the session does not stop %s",
    async (_of, at) => {
      const worker = await at();
      const stranger = await person(db, owner.ownerId, "member");
      await expect(stops(worker, stranger)).rejects.toThrow("not_found");
      expect(await polls(worker)).toMatchObject({ stop_background: undefined });
    },
  );
});
