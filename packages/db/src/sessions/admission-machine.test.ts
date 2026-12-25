import { expect, test } from "bun:test";
import type { AdmissionState } from "@werft-ai/contracts";
import {
  ADMISSION_EVENTS,
  ADMISSION_MOVES,
  type AdmissionEvent,
  type AdmissionMove,
  admissionMove,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  type LifecycleStep,
  type Observed,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";

const RUNS = ["worker_claimed", "input_taken"] as const;
const SAVED = [...RUNS, "turn_ended"] as const;
const IDLE = [...SAVED, "worker_gone"] as const;
/** The second turn of a session whose first one is saved. */
const RUNS_AGAIN = [...IDLE, "input", ...RUNS] as const;
const RESUMING = [...IDLE, "pause", "resume"] as const;
const DIES = ["worker_claimed", "worker_gone"] as const;

/** From these alone, every case of the table is one event away. */
const SCENES: readonly (readonly LifecycleStep[])[] = [
  [],
  ["terminate"],
  ["worker_claimed", "worker_released"],
  [...DIES, ...DIES, "worker_claimed"],
  RUNS,
  [...RUNS, "lease_expired"],
  [...RUNS, "pause"],
  [...RUNS, "pause", "interrupt"],
  [...RUNS, "pause", "turn_failed"],
  [...RUNS, "pause", "worker_released"],
  [...RUNS, "input", "pause", "turn_ended"],
  [...RUNS, "input", "pause", "turn_ended", "worker_gone", "resume"],
  [...RUNS, "close"],
  [...RUNS, "close", "turn_failed"],
  [...RUNS, "input", "close", "turn_ended"],
  [...RUNS, "input", "close", "worker_gone", "abandon"],
  [...RUNS, "terminate"],
  [...RUNS, "terminate", "recovery_close"],
  [...RUNS, "turn_unknown"],
  [...RUNS, "turn_unknown", "terminate"],
  [...RUNS, "turn_unknown", "recovery_close"],
  [...RUNS, "turn_failed"],
  [...RUNS, "turn_failed", "restart"],
  [...RUNS, "turn_failed", "restart", "input"],
  [...RUNS, "turn_failed", "restart", "close"],
  [...RUNS, "turn_failed", "worker_gone", "start_fresh"],
  [...SAVED, "pause"],
  [...SAVED, "close"],
  [...SAVED, "terminate"],
  [...SAVED, "terminate", "worker_gone"],
  [...SAVED, "worker_released"],
  [...SAVED, "lease_expired", "close"],
  IDLE,
  [...IDLE, "pause"],
  [...IDLE, "input", "pause"],
  [...IDLE, "input", ...DIES, ...DIES, ...DIES],
  [...RESUMING, "worker_claimed"],
  [...RESUMING, ...DIES, ...DIES, "worker_claimed"],
  [...RUNS_AGAIN, "interrupt"],
  [...RUNS_AGAIN, "turn_unknown", "worker_gone"],
  [...RUNS_AGAIN, "turn_unknown_saved", "worker_gone"],
  [...RUNS_AGAIN, "turn_failed", "restart", "pause"],
  [...RUNS_AGAIN, "turn_failed", "worker_released"],
  // Work left unsaved is no gap: the next worker goes on, and it can be closed.
  [...RUNS, "turn_failed", "worker_released_unsaved"],
  [...RUNS, "turn_failed", "worker_released_unsaved", "worker_gone"],
  [...RUNS_AGAIN, "turn_failed", "worker_released_unsaved"],
  [...RUNS_AGAIN, "turn_failed", "worker_released_unsaved", "worker_gone"],
];

/** The table's event, and the ways a turn ends or a worker goes that it does not tell apart. */
const STEPS: readonly [LifecycleStep, AdmissionEvent][] = [
  ...ADMISSION_EVENTS.map((event) => [event, event] as const),
  ["turn_failed", "turn_ended"],
  ["turn_interrupted", "turn_ended"],
  ["turn_unknown_saved", "turn_unknown"],
  ["worker_released_unsaved", "worker_released"],
].map(([step, event]) => [step as LifecycleStep, event as AdmissionEvent]);

const expected = (from: AdmissionState, move: AdmissionMove | null) => {
  if (move === null) return "cannot happen";
  return "refused" in move
    ? { to: from, refused: move.refused, receipts: [], told: [] }
    : {
        to: move.to,
        refused: null,
        receipts: [...(move.receipts ?? [])].sort(),
        told: move.told ? [move.told] : [],
      };
};
const seen = ({ to, refused, receipts, told }: Observed) => ({
  to,
  refused,
  receipts,
  told,
});

test("every event on every state does what the table says, and every case of the table is met", async () => {
  const lifecycle = sessionLifecycle(
    await migratedPGlite(),
    testCaller(crypto.randomUUID()),
  );
  const wrong: unknown[] = [];
  const met = new Map<string, Set<unknown>>();

  for (const scene of SCENES) {
    await lifecycle.undone(lifecycle.db, async (tx) => {
      const session = await lifecycle.reach(tx, scene);
      const { admissionState: from } = await lifecycle.rowOf(
        tx,
        session.sessionId,
      );
      const facts = await lifecycle.factsOf(tx, session);
      for (const [step, event] of STEPS) {
        const { observed } = await lifecycle.undone(tx, (inner) =>
          lifecycle.fire(inner, step, session),
        );
        if (observed === null) continue;
        const move = admissionMove(from, event, facts);
        const cell = `${from} ${event}`;
        met.set(cell, (met.get(cell) ?? new Set()).add(move));

        const where = [...scene, step].join(", ");
        const want = expected(from, move);
        if (!Bun.deepEquals(seen(observed), want)) {
          wrong.push({ where, cell, want, got: seen(observed) });
        }
        if (observed.openInterrupt) {
          wrong.push({ where, cell, got: "an interrupt outlives its turn" });
        }
        // A start_fresh runs the unknown turn again, and wakes nobody for it.
        const wakes = observed.turnEnded && event !== "start_fresh";
        if (observed.wokeForTurn !== wakes) {
          wrong.push({ where, cell, got: "woke", wakes: observed.wokeForTurn });
        }
      }
    });
  }

  expect(wrong).toEqual([]);
  const unmet = Object.entries(ADMISSION_MOVES).flatMap(([state, cells]) =>
    Object.entries(cells).flatMap(([event, cases]) =>
      (cases ?? [])
        .filter((move) => !met.get(`${state} ${event}`)?.has(move))
        .map((move) => ({ state, event, move })),
    ),
  );
  expect(unmet).toEqual([]);
}, 60_000);
