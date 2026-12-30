import { beforeAll, describe, expect, test } from "bun:test";
import type {
  AdmissionState,
  SessionState,
  SessionStatus,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import {
  events,
  pendingRequests,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { createPostgresSlackThreadStatusStore } from "../surface/slack-thread-status.ts";
import {
  type LifecycleSession,
  type LifecycleStep,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { settleStaleStatuses } from "./session-events.ts";

/**
 * What a session reads as, on every way it is read. That each event leaves
 * the status its turns say is admission-machine.test.ts's.
 */

let lifecycle: Awaited<ReturnType<typeof sessionLifecycle>>;
let db: Database;
beforeAll(async () => {
  lifecycle = await sessionLifecycle(await migratedPGlite());
  db = lifecycle.db;
}, 60_000);

const RUNS = ["worker_claimed", "input_taken"] as const;

const turnsOf = async (sessionId: string) =>
  (
    await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence))
  ).map(({ status }) => status);

async function ask({ sessionId, worker }: LifecycleSession) {
  const [turn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  if (!turn || !worker) throw new Error("no turn asks");
  await db.insert(pendingRequests).values({
    sessionId,
    requestId: crypto.randomUUID(),
    turnId: turn.id,
    attemptId: worker.scope.attempt_id,
    kind: "question",
    payload: {},
    inputHash: "asked",
    expiresAt: new Date(Date.now() + 3_600_000),
  });
}

describe("a session reads the same in its detail, a list and its Slack thread", () => {
  test.each([
    ["waits to run", [], "queued", "queued", ["queued"]],
    ["runs", RUNS, "running", "running", ["running"]],
    ["asks a person", [...RUNS, "asks"], "needs_input", "needs_input", null],
    ["ended its turn", [...RUNS, "turn_ended"], "idle", "idle", ["completed"]],
    [
      "had its turn stopped by a person",
      [...RUNS, "turn_interrupted"],
      "idle",
      "idle",
      ["interrupted"],
    ],
    [
      "had its input taken back before it ran",
      ["stop"],
      "idle",
      "idle",
      ["cancelled"],
    ],
    [
      "failed its last turn",
      [...RUNS, "turn_failed"],
      "failed",
      "needs_look",
      ["failed"],
    ],
    [
      "was written to after a failed turn",
      [...RUNS, "turn_failed", "input"],
      "queued",
      "queued",
      ["failed", "queued"],
    ],
    [
      "was ended by a person",
      [...RUNS, "turn_failed", "terminate", "worker_gone"],
      "stopped",
      "ended",
      ["failed"],
    ],
    [
      "waits on a recovery decision",
      [...RUNS, "turn_unknown", "worker_gone"],
      "failed",
      "needs_look",
      ["outcome_unknown"],
    ],
  ] as [
    string,
    (LifecycleStep | "asks")[],
    SessionStatus,
    SessionState,
    string[] | null,
  ][])("one that %s", async (_name, steps, status, state, ended) => {
    const session = await lifecycle.reach(
      db,
      steps.filter((step) => step !== "asks"),
    );
    if (steps.includes("asks")) await ask(session);
    const { sessionId } = session;
    const { ownerId } = await lifecycle.rowOf(db, sessionId);
    const reader = createPostgresSessionReader(db);
    const listedAs = async (only: SessionStatus) =>
      (
        await reader.listSessions(
          ownerId,
          { limit: 100, status: only },
          {
            userId: lifecycle.principal.actor?.userId ?? null,
            apiKeyId: null,
            agentIds: [lifecycle.agentId],
          },
        )
      ).items.find((item) => item.id === sessionId);
    const facts =
      await createPostgresSlackThreadStatusStore(db).facts(sessionId);
    const detail = await reader.getSession(ownerId, sessionId);
    const listed = await listedAs(status);
    expect([detail?.status, listed?.status]).toEqual([status, status]);
    expect([detail?.state, listed?.state, facts?.state]).toEqual([
      state,
      state,
      state,
    ]);
    // How the last turn ended is that turn's to say, whatever the session is.
    if (ended !== null) expect(await turnsOf(sessionId)).toEqual(ended);
  });
});

const onError = (_sessionId: string, error: unknown) => {
  throw error;
};

test("a session whose status cannot be settled is named, and the others are settled", async () => {
  await settleStaleStatuses(db, { limit: 1_000, dryRun: false, onError });
  const ids = await Promise.all(
    [0, 1, 2].map(async () => (await lifecycle.reach(db, [])).sessionId),
  );
  await db
    .update(sessions)
    .set({ status: "idle" })
    .where(inArray(sessions.id, ids));
  const [stuck] = await settleStaleStatuses(db, {
    limit: 1_000,
    dryRun: true,
    onError,
  });
  if (stuck === undefined) throw new Error("nothing is stale");
  // Its event cannot be written; which is the first the pass comes to.
  await db.execute(
    sql.raw(`ALTER TABLE events ADD CONSTRAINT one_stuck
      CHECK (session_id <> '${stuck}' OR type <> 'status') NOT VALID`),
  );
  const failed: string[] = [];
  try {
    const settled = await settleStaleStatuses(db, {
      limit: 1_000,
      dryRun: false,
      onError: (sessionId) => failed.push(sessionId),
    });
    expect(failed).toEqual([stuck]);
    expect(settled.sort()).toEqual(ids.filter((id) => id !== stuck).sort());
  } finally {
    await db.execute(sql.raw("ALTER TABLE events DROP CONSTRAINT one_stuck"));
  }
});

test("rows an older release left are set right once, and no other row is touched", async () => {
  const left = async (
    steps: LifecycleStep[],
    status: SessionStatus,
    admissionState: AdmissionState = "active",
  ) => {
    const { sessionId } = await lifecycle.reach(db, steps);
    await db
      .update(sessions)
      .set({ status, admissionState })
      .where(eq(sessions.id, sessionId));
    return sessionId;
  };
  // Whatever the tests above left.
  await settleStaleStatuses(db, { limit: 1_000, dryRun: false, onError });
  const stale = [
    // Stopped by a person, then waiting for input.
    [await left([...RUNS, "turn_interrupted"], "stopped"), "idle"],
    // Written to while it read as stopped, or as idle.
    [await left([...RUNS, "turn_interrupted", "input"], "stopped"), "queued"],
    [await left([], "idle"), "queued"],
    // Its input taken back, a worker still asked for.
    [await left([], "queued"), "idle"],
  ] as const;
  const takenBack = stale[3][0];
  await db
    .update(turns)
    .set({ status: "cancelled" })
    .where(eq(turns.sessionId, takenBack));
  const right = [
    await left([], "queued"),
    await left([...RUNS, "turn_failed"], "failed"),
    // Its model left the list: what waits runs with the next message.
    await left([], "failed"),
    await left([...RUNS, "turn_interrupted"], "stopped", "paused"),
  ];
  const before = await db
    .select()
    .from(sessions)
    .where(inArray(sessions.id, right));

  const ids = stale.map(([id]) => id).sort();
  const pass = (dryRun: boolean) =>
    settleStaleStatuses(db, { limit: 1_000, dryRun, onError });
  expect((await pass(true)).sort()).toEqual(ids);
  expect((await pass(false)).sort()).toEqual(ids);
  for (const [id, status] of stale) {
    expect((await lifecycle.rowOf(db, id)).status).toBe(status);
    const told = await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, id))
      .orderBy(asc(events.id));
    expect(told.at(-1)?.payload).toMatchObject({ phase: status });
  }
  expect(
    await db
      .select()
      .from(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, takenBack)),
  ).toEqual([]);
  expect(await pass(false)).toEqual([]);
  expect(
    await db.select().from(sessions).where(inArray(sessions.id, right)),
  ).toEqual(before);
});
