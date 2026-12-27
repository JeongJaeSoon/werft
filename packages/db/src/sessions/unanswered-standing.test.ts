import { beforeAll, describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionStops, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type LifecycleStep,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { holdForLostCheckpoints } from "./lost-checkpoints.ts";
import { messageStartsOver } from "./recovery-control.ts";
import { expression, sessionAlias } from "./session-fragments.ts";
import { stoppedWork } from "./stopped-work.ts";
import {
  closedReasonMark,
  personStopMark,
  sessionHoldMark,
} from "./work-standing.ts";

/** What a session that gave no answer yet reads as where its work is told. */

let lifecycle: Awaited<ReturnType<typeof sessionLifecycle>>;
beforeAll(async () => {
  lifecycle = await sessionLifecycle(await migratedPGlite());
}, 60_000);

const RUNS = ["worker_claimed", "input_taken"] as const;
const FAILS = ["turn_failed", "worker_gone"] as const;

const session = sessionAlias("s");
const id = expression(sql`s.id`);

const readAfter = async (steps: readonly LifecycleStep[]) => {
  let read: Awaited<ReturnType<typeof standing>> | undefined;
  await lifecycle.undone(lifecycle.db, async (tx) => {
    const { sessionId } = await lifecycle.reach(tx, steps);
    // The steps share a transaction, whose time is from before the turns.
    await tx
      .update(sessionStops)
      .set({ createdAt: sql`clock_timestamp()` })
      .where(eq(sessionStops.sessionId, sessionId));
    read = await standing(tx, sessionId);
  });
  if (read === undefined) throw new Error("not read");
  return read;
};

async function standing(tx: Database, sessionId: string) {
  const [marks] = rowsOf<{
    admission: string;
    hold: string | null;
    stop: string | null;
    closed: string;
  }>(
    await tx.execute(sql`
      SELECT s.admission_state AS admission,
        ${sessionHoldMark(session, id)} AS hold,
        ${personStopMark(id)} AS stop,
        ${closedReasonMark(session, id)} AS closed
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  );
  return { ...marks, work: await stoppedWork(tx, sessionId) };
}

describe("a session that waits on a person before its first answer", () => {
  test("reads halted, and any reply goes on with it", async () => {
    expect(await readAfter([...RUNS, ...FAILS])).toMatchObject({
      admission: "recovery_required",
      hold: "halted:1",
      stop: null,
      work: null,
    });
  });

  test("reads stopped after a person's stop, and goes on once the agent is asked", async () => {
    expect(await readAfter([...RUNS, "stop", ...FAILS])).toMatchObject({
      admission: "recovery_required",
      hold: null,
      stop: expect.stringMatching(/^stopped:1:\d+$/),
      work: { admission: "stopped", byPerson: true, turns: 1 },
    });
  });
});

const ANSWERS = [...RUNS, "turn_ended", "input", "input_taken"] as const;
// Cut off with a push nobody could confirm: it waits at its save.
const WAITS = [...ANSWERS, "push_sent", "worker_gone"] as const;
const AFRESH = [...WAITS, "start_fresh", "input", ...RUNS] as const;

test("a session with a saved answer that waits on a decision reads recovery, a person's stop or not", async () => {
  for (const steps of [
    WAITS,
    [...ANSWERS, "push_sent", "stop", "worker_gone"],
  ] as const) {
    expect(await readAfter(steps)).toMatchObject({
      admission: "recovery_required",
      hold: "recovery:2",
      work: null,
    });
  }
});

test("a session that goes on from its saved answer is held by nothing", async () => {
  for (const steps of [
    [...ANSWERS, ...FAILS],
    [...ANSWERS, "turn_unknown", "worker_gone"],
  ] as const) {
    expect(await readAfter(steps)).toMatchObject({
      admission: "active",
      hold: null,
      work: null,
    });
  }
});

// [steps, whether the store then loses the checkpoints, whether it waits]
test.each<[string, readonly LifecycleStep[], boolean, boolean]>([
  ["failed", [...RUNS, ...FAILS], false, false],
  ["unknown", [...RUNS, "turn_unknown", "worker_gone"], false, false],
  ["answered, cut off with a push", WAITS, false, true],
  [
    "answered, unknown with a push",
    [...ANSWERS, "push_sent", "turn_unknown", "worker_gone"],
    false,
    true,
  ],
  ["answered, lost", [...RUNS, "turn_ended"], true, true],
  ["answered, failed, lost", [...ANSWERS, ...FAILS], true, false],
  [
    "answered, unknown, lost",
    [...ANSWERS, "turn_unknown", "worker_gone"],
    true,
    true,
  ],
  ["afresh, failed", [...AFRESH, ...FAILS], false, false],
  ["afresh, unknown", [...AFRESH, "turn_unknown", "worker_gone"], false, false],
  [
    "afresh, failed, unknown",
    [
      ...AFRESH,
      "turn_failed",
      "input",
      "input_taken",
      "turn_unknown",
      "worker_gone",
    ],
    false,
    true,
  ],
  ["afresh, answered, lost", [...AFRESH, "turn_ended"], true, true],
])(
  "a session that waits on a person reads recovery just when its next message does not start it over: %s",
  async (_, steps, lost, waits) => {
    const read = await lifecycle.undone(lifecycle.db, async (tx) => {
      const { sessionId } = await lifecycle.reach(tx, steps);
      if (lost) {
        const [row] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.id, sessionId));
        if (!row) throw new Error("no session");
        await holdForLostCheckpoints(tx, row, new Date());
        // The worker went with it, as far as this reads.
        await tx
          .update(sessions)
          .set({ executionId: null })
          .where(eq(sessions.id, sessionId));
      }
      const { admission, hold } = await standing(tx, sessionId);
      return {
        admission,
        waits: hold?.startsWith("recovery:"),
        startsOver: (await messageStartsOver(tx, sessionId)) !== null,
      };
    });
    expect(read).toEqual({
      admission: "recovery_required",
      waits,
      startsOver: !waits,
    });
  },
);

test("an answer from before a fresh start is none of the context whose first turn was never handed over", async () => {
  const read = await lifecycle.undone(lifecycle.db, async (tx) => {
    const { sessionId } = await lifecycle.reach(tx, [
      ...RUNS,
      "turn_ended",
      "input",
    ]);
    // As a start_fresh after the answer leaves it, held before a worker came.
    await tx
      .update(sessions)
      .set({
        admissionState: "recovery_required",
        executionId: null,
        contextResetTurnSequence: 1,
        contextResetCheckpointRevision: sessions.checkpointRevision,
      })
      .where(eq(sessions.id, sessionId));
    return {
      hold: (await standing(tx, sessionId)).hold,
      left: (await messageStartsOver(tx, sessionId))?.plan.stopped?.reason,
    };
  });
  expect(read).toEqual({ hold: "halted:2", left: "not_started" });
});

test.each([
  [
    "its worker was revoked",
    { executionRevokedAt: new Date(), executionRevokedReason: "test" },
  ],
  ["an admin ended it", { adminStop: { at: "", reason: "" } }],
] as const)(
  "a session before its first answer reads recovery when %s",
  async (_, stop) => {
    const read = await lifecycle.undone(lifecycle.db, async (tx) => {
      const { sessionId } = await lifecycle.reach(tx, [...RUNS, ...FAILS]);
      await tx.update(sessions).set(stop).where(eq(sessions.id, sessionId));
      return {
        hold: (await standing(tx, sessionId)).hold,
        startsOver: await messageStartsOver(tx, sessionId),
      };
    });
    expect(read).toEqual({ hold: "recovery:1", startsOver: null });
  },
);

test.each([
  ["before its last turn was done", [...RUNS, ...FAILS], ":cancelled"],
  ["after its answer", [...RUNS, "turn_ended"], ""],
] as const)(
  "a session a person ended %s is closed%s",
  async (_, steps, closed) => {
    expect(await readAfter([...steps, "terminate"])).toMatchObject({
      admission: "closed",
      closed,
    });
  },
);

test.each([
  ["before its first answer", [...RUNS], ":cancelled"],
  [
    "with a message still queued",
    [...RUNS, "turn_ended", "input"],
    ":cancelled",
  ],
  ["once its work was done", [...RUNS, "turn_ended"], ""],
  ["at work again after it was done", [...ANSWERS], ":cancelled"],
  ["once the work asked for again was done", [...ANSWERS, "turn_ended"], ""],
] as const)("a task cancelled %s is closed%s", async (_, steps, closed) => {
  const read = await lifecycle.undone(lifecycle.db, async (tx) => {
    const { sessionId } = await lifecycle.reach(tx, steps);
    await tx
      .update(sessions)
      .set({ admissionState: "closed", taskClosedReason: "cancelled" })
      .where(eq(sessions.id, sessionId));
    return (await standing(tx, sessionId)).closed;
  });
  expect(read).toBe(closed);
});
