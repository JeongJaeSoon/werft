import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SESSION_SCOPE_VALUES,
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  unsavedWorkOf,
  type WorkerEvent,
} from "@werft-ai/contracts";
import { type Caller, callerFor, type WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  apiKeys,
  events,
  receipts,
  sessionEndings,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { agentSessionStopParts } from "../surface/channel-stop.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { STOP_REACHES, stoppableThread } from "../testing/emergency-stops.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  deliverTurn,
  finalizeTurn,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { idOf, newWorkspaceAdmin, person } from "../testing/people.ts";
import {
  claimedSession,
  claimLaunch,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  NEW_REQUEST_LINE,
  STOPPED_REQUEST_LINE,
  stoppedUnsavedLine,
} from "./cut-off-input.ts";
import { stopSessionsWork } from "./emergency-stop.ts";
import { unstartedInputLines } from "./unstarted-request.ts";

/*
 * An emergency stop waits for no save. What a session had not saved is given
 * up as it is stopped, so nobody has to choose how to recover it: one that has
 * a save is paused and goes on once it is resumed, one that has none with the
 * next message that comes. Its page, the answer to that message and its agent
 * each hear once of what is gone, and nothing the stop cut runs again by
 * itself.
 */

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let owner: Caller;
/** May write to the session, and no more. */
let writer: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  owner = await newWorkspaceAdmin(db);
  writer = await person(db, owner.ownerId, "member");
  await joinFixtureTeam(db, owner.ownerId, idOf(writer), "member");
});

afterEach(() => client.close());

type Worker = Awaited<ReturnType<typeof claimedSession>>;

async function says(worker: Worker, message: string, principal = owner) {
  const sent = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal,
    sessionId: worker.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: { storageLimitBytes: 1e15 },
  });
  return sent.outcome;
}

const resumes = async (worker: Worker) =>
  (
    await createPostgresSessionControl(db).resumeAtomic({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: (await rowOf(worker)).revision,
      now: new Date(),
    })
  ).outcome;

/** A save of the first turn, and the second handed to the worker. */
async function secondHanded(worker: Worker) {
  await finalizeTurn(gateway, worker, "1", 0);
  await says(worker, "the second request");
  await deliverTurn(gateway, worker);
}

function fenceOf({ principal }: Worker) {
  if (principal.kind !== "session") throw new Error("not a worker");
  const { kind: _, ...fence } = principal;
  return fence;
}

/** A personal API key of the person. */
async function keyOf(caller: Caller): Promise<Caller> {
  const id = crypto.randomUUID();
  await db.insert(apiKeys).values({
    id,
    keyHash: crypto.getRandomValues(new Uint8Array(32)),
    ownerId: caller.ownerId,
    workspaceId: caller.ownerId,
    scopes: [...SESSION_SCOPE_VALUES],
    kind: "personal",
    createdByUserId: idOf(caller),
  });
  return callerFor(
    {
      kind: "api_key",
      id,
      owner_id: caller.ownerId,
      workspace_id: caller.ownerId,
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: idOf(caller), kind: "personal" },
  );
}

/** The worker says why it cannot save. */
async function cannotSave(
  worker: Worker,
  pendingReason:
    | "mirror_error"
    | "transcript_too_large"
    | "transcript_part_too_large",
) {
  await createPostgresWorkerUnitOfWork(db).checkpointStateAtomic({
    fence: fenceOf(worker),
    now: new Date(),
    pendingReason,
  });
}

/** What had run when the stop came, and whether a save held any of it. */
const SCENES: [
  string,
  { saved: boolean; run(worker: Worker): Promise<unknown> },
][] = [
  [
    "never saved, its turn still running",
    { saved: false, run: async () => {} },
  ],
  [
    "never saved, its turn ended",
    { saved: false, run: (worker) => finalizeTurn(gateway, worker, "1", null) },
  ],
  [
    "with a turn that ended after its last save",
    {
      saved: true,
      run: async (worker) => {
        await finalizeTurn(gateway, worker, "1", 0);
        await says(worker, "the second request");
        await deliverTurn(gateway, worker);
        await finalizeTurn(gateway, worker, "2", null);
      },
    },
  ],
  [
    "with a turn running after its last save",
    {
      saved: true,
      run: async (worker) => {
        await finalizeTurn(gateway, worker, "1", 0);
        await says(worker, "the second request");
        await deliverTurn(gateway, worker);
      },
    },
  ],
  [
    "with a turn that ended after its last save and one running",
    {
      saved: true,
      run: async (worker) => {
        await finalizeTurn(gateway, worker, "1", 0);
        await says(worker, "the second request");
        await deliverTurn(gateway, worker);
        await finalizeTurn(gateway, worker, "2", null);
        await says(worker, "the third request");
        await deliverTurn(gateway, worker);
      },
    },
  ],
  ...(["transcript_too_large", "transcript_part_too_large"] as const).map(
    (reason): (typeof SCENES)[number] => [
      `with a turn that ended unsaved for ${reason}`,
      {
        saved: true,
        run: async (worker) => {
          await secondHanded(worker);
          await cannotSave(worker, reason);
          await finalizeTurn(gateway, worker, "2", null);
        },
      },
    ],
  ),
  [
    "with a turn running that is over the transcript limit",
    {
      saved: true,
      run: async (worker) => {
        await secondHanded(worker);
        await cannotSave(worker, "transcript_too_large");
      },
    },
  ],
  [
    "never saved, its first turn over the transcript limit",
    {
      saved: false,
      run: async (worker) => {
        await cannotSave(worker, "transcript_too_large");
        await finalizeTurn(gateway, worker, "1", null);
      },
    },
  ],
  [
    "with a turn whose end its worker did not know",
    {
      saved: true,
      run: async (worker) => {
        await secondHanded(worker);
        await finalizeTurn(gateway, worker, "2", null, "outcome_unknown");
      },
    },
  ],
];

async function working(run: (worker: Worker) => Promise<unknown>) {
  const worker = await claimedSession(db, gateway, owner);
  await deliverTurn(gateway, worker);
  const place = await stoppableThread(db, worker.sessionId);
  await run(worker);
  return { worker, place };
}

async function rowOf(worker: Worker) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, worker.sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

const turnsOf = (worker: Worker) =>
  db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      reason: turns.terminalReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, worker.sessionId))
    .orderBy(turns.sequence);

const dropped = async (worker: Worker) =>
  (
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, worker.sessionId))
  ).flatMap(({ payload }) => unsavedWorkOf(payload) ?? []);

/** What each answer owed to the thread says of the work that is gone. */
const answersSay = async () =>
  new Map(
    (await createPostgresSlackOutboxStore(db).unansweredTurns(100)).map(
      ({ turnId, stoppedUnsaved, wentOnFrom, startedOver }) => [
        turnId,
        { stoppedUnsaved, wentOnFrom, startedOver },
      ],
    ),
  );

describe.each([...STOP_REACHES])("an emergency stop of the %s", (reach) => {
  test.each(SCENES)(
    "a session %s goes on, once resumed where it has a save, and each hears once what is gone",
    async (_, { saved, run }) => {
      const { worker, place } = await working(run);
      await place.stop(reach);

      expect(await rowOf(worker)).toMatchObject(
        saved
          ? { admissionState: "pausing", pauseReason: "emergency_stopped" }
          : { admissionState: "active", pauseReason: null },
      );
      const pauses = await db
        .select()
        .from(receipts)
        .where(eq(receipts.operation, "pause"));
      expect(pauses.length).toBe(saved ? 1 : 0);
      expect(await says(worker, "while it holds")).toBe("emergency_stopped");
      const cutOff = await turnsOf(worker);
      expect(cutOff.filter(({ status }) => status === "running")).toEqual([]);
      await confirmExecutionGone(db, worker.executionId);
      await place.turnOn(reach);

      // Turning it on starts nothing, and nothing waits for a decision.
      expect(await rowOf(worker)).toMatchObject({
        admissionState: saved ? "paused" : "active",
        status: "idle",
        pauseReason: saved ? "emergency_stopped" : null,
        checkpointRevision: saved ? 0 : null,
      });
      expect(await turnsOf(worker)).toEqual(cutOff);
      const told = [
        {
          savedAt: saved ? expect.any(String) : null,
          leftFor: "emergency_stopped",
        },
      ];
      expect(await dropped(worker)).toMatchObject(told);

      if (saved) {
        // Nobody's words go on with it before that.
        for (const by of [writer, owner]) {
          expect(await says(worker, "before the resume", by)).toBe("rejected");
        }
        expect((await rowOf(worker)).admissionState).toBe("paused");
        expect(await turnsOf(worker)).toEqual(cutOff);
        expect(await resumes(worker)).toBe("accepted");
      } else {
        expect(await says(worker, "go on now", writer)).toBe("accepted");
      }
      const next = await claimLaunch(db, gateway, worker.sessionId);
      if (saved) {
        await gateway.ready(next.worker.principal, {
          ...next.worker.scope,
          restored_revision: 0,
        });
        expect(await turnsOf(worker)).toEqual(cutOff);
        expect(await says(worker, "go on now", writer)).toBe("accepted");
      }
      expect(next.claimed.restore?.revision).toBe(saved ? 0 : undefined);
      const { input } = await gateway.nextInput(
        next.worker.principal,
        next.worker.scope,
      );
      const first = cutOff.length + 1;
      expect(input?.turn_id).toBe(String(first));
      expect(input?.message).toContain(stoppedUnsavedLine(saved));
      expect(input?.message).toContain("go on now");
      // What the stop cut off is told of, and is not to be taken up unasked.
      const cut = cutOff.at(-1);
      if (cut?.reason === "emergency_stopped") {
        const asked = [
          "first input",
          "the second request",
          "the third request",
        ];
        const [told = "", ...rest] = (input?.message ?? "").split(
          "The new request:",
        );
        expect(told).toContain(STOPPED_REQUEST_LINE);
        expect(told).toContain(asked[cut.sequence - 1] ?? "?");
        expect(rest).toEqual(["\n\ngo on now"]);
      }
      await finalizeTurn(gateway, next.worker, String(first), saved ? 1 : 0);

      await says(worker, "and more");
      const { input: later } = await gateway.nextInput(
        next.worker.principal,
        next.worker.scope,
      );
      expect(later?.turn_id).toBe(String(first + 1));
      expect(later?.message).toBe("and more");
      await finalizeTurn(
        gateway,
        next.worker,
        String(first + 1),
        saved ? 2 : 1,
      );

      const said = await answersSay();
      expect(said.get(first)).toEqual({
        stoppedUnsaved: { savedAt: saved ? expect.any(Date) : null },
        wentOnFrom: undefined,
        startedOver: undefined,
      });
      expect(said.get(first + 1)).toEqual({
        stoppedUnsaved: undefined,
        wentOnFrom: undefined,
        startedOver: undefined,
      });
      expect(await dropped(worker)).toMatchObject(told);
      expect((await turnsOf(worker)).slice(0, cutOff.length)).toEqual(cutOff);
    },
  );

  test("a session whose last save holds what ran tells of nothing gone", async () => {
    const { worker, place } = await working((at) =>
      finalizeTurn(gateway, at, "1", 0),
    );
    await place.stop(reach);
    await confirmExecutionGone(db, worker.executionId);
    await place.turnOn(reach);
    expect(await rowOf(worker)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
      unsavedTurnSequence: null,
    });
    expect(await dropped(worker)).toEqual([]);
    expect(await db.select().from(sessionEndings)).toEqual([]);
  });

  test("the end of a background command starts nothing in a session never saved", async () => {
    const { worker, place } = await working((at) =>
      finalizeTurn(gateway, at, "1", null),
    );
    const commandEnds = () =>
      createPostgresWorkerUnitOfWork(db).commitEventsAtomic({
        fence: fenceOf(worker),
        turnId: null,
        now: new Date(),
        events: [
          {
            event: "assistant",
            data: { type: "assistant", message: { content: [] } },
            source_sequence: 1,
            occurred_at: new Date().toISOString(),
          } as WorkerEvent,
        ],
      });
    await place.stop(reach);
    const cutOff = await turnsOf(worker);
    expect((await commandEnds()).outcome).toBe("stale_epoch");
    await confirmExecutionGone(db, worker.executionId);
    await place.turnOn(reach);
    expect((await commandEnds()).outcome).toBe("stale_epoch");
    expect(await turnsOf(worker)).toEqual(cutOff);
    expect(await rowOf(worker)).toMatchObject({
      status: "idle",
      executionId: null,
    });
    expect(await db.select().from(unassignedSessions)).toEqual([]);
  });

  test("a request that waited, which the stop took back, is told to the next beside the one it cut off", async () => {
    const { worker, place } = await working((at) =>
      says(at, "and the summary", writer),
    );
    await place.stop(reach);
    await confirmExecutionGone(db, worker.executionId);
    await place.turnOn(reach);
    expect(await turnsOf(worker)).toMatchObject([
      { status: "failed", reason: "emergency_stopped" },
      { status: "cancelled", reason: "terminated" },
    ]);
    // As the console sends it.
    await db.update(turns).set({ sentByPerson: true });
    expect(await says(worker, "go on now", writer)).toBe("accepted");
    const next = await claimLaunch(db, gateway, worker.sessionId);
    const { input } = await gateway.nextInput(
      next.worker.principal,
      next.worker.scope,
    );
    expect(input?.message).toContain(
      `${STOPPED_REQUEST_LINE}\n\nfirst input\n\n`,
    );
    const [toldOfOne] = unstartedInputLines(
      "this whole session was stopped, by an emergency stop or by someone who runs it",
    );
    expect(input?.message).toEndWith(
      `${toldOfOne}\n\nand the summary\n\n${NEW_REQUEST_LINE}\n\ngo on now`,
    );
  });

  test("a key that may write takes a session never saved on, with what was sent before the stop and nothing of what was refused", async () => {
    const { worker, place } = await working(async () => {});
    const key = await keyOf(writer);
    const stranger = await keyOf(await newWorkspaceAdmin(db));
    await place.stop(reach);
    expect(await says(worker, "while it holds", key)).toBe("emergency_stopped");
    await confirmExecutionGone(db, worker.executionId);
    await place.turnOn(reach);
    expect(await says(worker, "not theirs", stranger)).not.toBe("accepted");
    expect(await says(worker, "go on now", key)).toBe("accepted");
    const next = await claimLaunch(db, gateway, worker.sessionId);
    const { input } = await gateway.nextInput(
      next.worker.principal,
      next.worker.scope,
    );
    expect(input?.message).toContain(
      `${STOPPED_REQUEST_LINE}\n\nfirst input\n\n`,
    );
    expect(input?.message).toEndWith("The new request:\n\ngo on now");
    for (const gone of ["while it holds", "not theirs"]) {
      expect(input?.message).not.toContain(gone);
    }
  });
});

test("a session that stopped before a worker was handed anything tells of nothing gone", async () => {
  const worker = await claimedSession(db, gateway, owner);
  const place = await stoppableThread(db, worker.sessionId);
  await place.stop("agent");
  await confirmExecutionGone(db, worker.executionId);
  await place.turnOn("agent");
  expect(await dropped(worker)).toEqual([]);
  expect(await says(worker, "go on now")).toBe("accepted");
});

test("a session whose save is not to be trusted is left for a person to start over", async () => {
  const { worker, place } = await working(async (at) => {
    await secondHanded(at);
    await cannotSave(at, "mirror_error");
    await finalizeTurn(gateway, at, "2", null, "failed");
  });
  await place.stop("agent");
  await confirmExecutionGone(db, worker.executionId);
  await place.turnOn("agent");
  expect(await dropped(worker)).toEqual([]);
  expect(await rowOf(worker)).toMatchObject({
    admissionState: "recovery_required",
    checkpointPendingReason: "mirror_error",
    unsavedTurnSequence: null,
  });
});

describe.each([...STOP_REACHES])(
  "an emergency stop of the %s pauses",
  (reach) => {
    /** Stopped and on again, it takes nobody's words until it is resumed. */
    async function heldUntilResumed(
      worker: Worker,
      place: Awaited<ReturnType<typeof working>>["place"],
    ) {
      await place.stop(reach);
      const { executionId } = await rowOf(worker);
      if (executionId !== null) await confirmExecutionGone(db, executionId);
      await place.turnOn(reach);
      expect(await rowOf(worker)).toMatchObject({
        admissionState: "paused",
        pauseReason: "emergency_stopped",
      });
      for (const by of [writer, owner]) {
        expect(await says(worker, "before the resume", by)).toBe("rejected");
      }
      expect(await resumes(worker)).toBe("accepted");
      return claimLaunch(db, gateway, worker.sessionId, {
        egress_start_bind: true,
        workspace_restore: true,
      });
    }

    test("a session someone asked to start over, which starts over once resumed", async () => {
      const { worker, place } = await working(async (at) => {
        await secondHanded(at);
        await finalizeTurn(gateway, at, "2", null);
        await createPostgresSessionStops(db).cancelQueued({
          principal: owner,
          sessionId: at.sessionId,
          idempotencyKey: "start over",
          restart: true,
        });
      });
      const next = await heldUntilResumed(worker, place);
      expect(next.claimed.restore).toBeNull();
      await gateway.ready(next.worker.principal, {
        ...next.worker.scope,
        restored_revision: null,
      });
      expect(await says(worker, "go on now", writer)).toBe("accepted");
      expect(await dropped(worker)).toHaveLength(1);
    });

    test("a session all saved, whose worker then said it can save no more", async () => {
      const { worker, place } = await working(async (at) => {
        await finalizeTurn(gateway, at, "1", 0);
        await cannotSave(at, "transcript_too_large");
      });
      const next = await heldUntilResumed(worker, place);
      await gateway.ready(next.worker.principal, {
        ...next.worker.scope,
        restored_revision: 0,
      });
      expect(await says(worker, "go on now", writer)).toBe("accepted");
      expect(await dropped(worker)).toEqual([]);
    });

    test("a session on the save before its last, of which it tells nothing new", async () => {
      const { worker, place } = await working(async (at) => {
        await secondHanded(at);
        await finalizeTurn(gateway, at, "2", 1);
        await says(at, "the third request");
        await confirmExecutionGone(db, at.executionId);
        // The next worker could not open the last save.
        await claimLaunch(db, gateway, at.sessionId);
        await db
          .update(sessions)
          .set({ checkpointFallbackRevision: 0 })
          .where(eq(sessions.id, at.sessionId));
      });
      const next = await heldUntilResumed(worker, place);
      await gateway.ready(next.worker.principal, {
        ...next.worker.scope,
        restored_revision: next.claimed.restore?.revision ?? null,
      });
      expect(await says(worker, "go on now", writer)).toBe("accepted");
      expect(await dropped(worker)).toEqual([]);
    });
  },
);

test("a stop that comes again, with nothing run since, gives nothing up again", async () => {
  const { worker, place } = await working(async () => {});
  for (const reach of STOP_REACHES) await place.stop(reach);
  await confirmExecutionGone(db, worker.executionId);
  for (const reach of STOP_REACHES) await place.turnOn(reach);
  await place.stop("agent");
  await place.turnOn("agent");
  expect(await dropped(worker)).toHaveLength(1);
  expect(await db.select().from(sessionEndings)).toHaveLength(1);
});

describe.each([
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
] as const)("a stop for %s", (cause) => {
  const stops = (worker: Worker) =>
    db.transaction((tx) =>
      stopSessionsWork(
        tx as unknown as Database,
        [worker.sessionId],
        { now: new Date(), attempt: 0, cause },
        agentSessionStopParts,
      ),
    );

  test("gives nothing up as an emergency stop does", async () => {
    const { worker } = await working(async () => {});
    await stops(worker);
    expect(await dropped(worker)).toEqual([]);
    expect(await db.select().from(sessionEndings)).toEqual([]);
  });

  test("pauses no session whose worker did not know how its turn ended", async () => {
    const { worker } = await working(async (at) => {
      await secondHanded(at);
      await finalizeTurn(gateway, at, "2", null, "outcome_unknown");
    });
    const waits = { admissionState: "recovery_required", pauseReason: null };
    expect(await rowOf(worker)).toMatchObject(waits);
    await stops(worker);
    expect(await rowOf(worker)).toMatchObject(waits);
    expect(await dropped(worker)).toEqual([]);
  });
});
