import { beforeAll, describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionStops } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type LifecycleStep,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { expression, sessionAlias } from "./session-fragments.ts";
import { stoppedWork } from "./stopped-work.ts";
import { closedReasonMark } from "./turn-projections.ts";
import { personStopMark, sessionHoldMark } from "./work-standing.ts";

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
        ${closedReasonMark(session)} AS closed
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

test("a session with a saved answer that waits on a decision reads recovery, a person's stop or not", async () => {
  const answered = [...RUNS, "turn_ended", "input", "input_taken"] as const;
  for (const steps of [
    [...answered, ...FAILS],
    [...answered, "stop", ...FAILS],
  ] as const) {
    expect(await readAfter(steps)).toMatchObject({
      admission: "recovery_required",
      hold: "recovery:2",
      work: null,
    });
  }
});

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
