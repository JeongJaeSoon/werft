import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { unsavedWorkOf } from "@werft-ai/contracts";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  receipts,
  sessionEndings,
  sessions,
  turns,
} from "../schema.ts";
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
import { stoppedUnsavedLine } from "./cut-off-input.ts";

/*
 * An emergency stop waits for no save. What a session had not saved is given
 * up as it is stopped, so nobody has to choose how to recover it: one that has
 * a save is paused and goes on once it is resumed, one that has none with a
 * person's next message. Its page, the answer to that message and its agent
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
      // What the stop cut off is not handed over as a request again.
      const cut = cutOff.at(-1);
      if (cut?.reason === "emergency_stopped") {
        const asked = [
          "first input",
          "the second request",
          "the third request",
        ];
        expect(input?.message).not.toContain(asked[cut.sequence - 1] ?? "?");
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

test.each([
  [
    "a save the person must decide about",
    { checkpointPendingReason: "mirror_error" },
  ],
  ["a restart someone asked for", { contextRestartRequestedAt: new Date() }],
])("the stop gives nothing up of a session with %s", async (_, set) => {
  const { worker, place } = await working(async (at) => {
    await finalizeTurn(gateway, at, "1", 0);
    await says(at, "the second request");
    await deliverTurn(gateway, at);
    await finalizeTurn(gateway, at, "2", null);
    await db.update(sessions).set(set).where(eq(sessions.id, at.sessionId));
  });
  await place.stop("agent");
  expect(await dropped(worker)).toEqual([]);
  expect((await rowOf(worker)).unsavedTurnSequence).toBeNull();
});
