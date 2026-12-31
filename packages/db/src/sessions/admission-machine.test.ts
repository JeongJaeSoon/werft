import { beforeAll, expect, test } from "bun:test";
import {
  type AdmissionState,
  isCutOffTurnReason,
  type SessionAction,
  type SessionDetail,
} from "@werft-ai/contracts";
import {
  ADMISSION_EVENTS,
  ADMISSION_MOVES,
  type AdmissionEvent,
  type AdmissionMove,
  admissionMove,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  type LifecycleStep,
  type Observed,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { availableActions } from "./available-actions.ts";
import { continuesFromSave } from "./cut-turn-wait.ts";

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
  ["older_terminate"],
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
  [...RUNS, "close", "turn_unknown"],
  [...RUNS, "input", "interrupt", "worker_gone", "abandon"],
  [...RUNS, "terminate"],
  [...RUNS, "older_terminate"],
  [...RUNS, "older_terminate", "recovery_close"],
  [...RUNS, "execution_revoked"],
  [...RUNS, "turn_unknown"],
  [...RUNS, "turn_unknown", "worker_gone"],
  [...RUNS, "input", "turn_unknown", "worker_gone"],
  [...RUNS, "turn_failed", "worker_gone"],
  [...DIES, ...DIES, ...DIES],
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
  [...SAVED, "older_terminate"],
  [...SAVED, "execution_revoked"],
  [...SAVED, "execution_revoked", "worker_gone"],
  [...SAVED, "worker_released"],
  [...SAVED, "lease_expired", "close"],
  IDLE,
  [...IDLE, "pause"],
  [...IDLE, "input", "pause"],
  [...IDLE, "input", ...DIES, ...DIES, "worker_claimed"],
  [...IDLE, "input", ...DIES, ...DIES, ...DIES],
  [...RESUMING, "worker_claimed"],
  [...RESUMING, ...DIES, ...DIES, "worker_claimed"],
  [...RESUMING, ...DIES, ...DIES, ...DIES],
  [...RESUMING, "worker_claimed", "restore_mismatch"],
  [...RUNS_AGAIN, "interrupt"],
  [...RUNS_AGAIN, "turn_unknown"],
  [...RUNS_AGAIN, "turn_unknown", "worker_gone"],
  // Cut off with a push nobody saw the end of: it waits at its last save.
  [...RUNS_AGAIN, "push_sent"],
  [...RUNS_AGAIN, "push_sent", "worker_gone"],
  [...RUNS_AGAIN, "push_sent", "turn_unknown"],
  [...RUNS_AGAIN, "push_sent", "turn_unknown", "worker_gone"],
  [...RUNS_AGAIN, "push_sent", "turn_unknown", "worker_gone", "input"],
  [...RUNS_AGAIN, "push_sent", "turn_unknown_saved", "worker_gone"],
  // Settled by a person, whose wait's row stays, and then failed to resume.
  [
    ...RUNS_AGAIN,
    ...(["push_sent", "turn_unknown_saved", "worker_gone"] as const),
    ...(["confirm_completed", "resume", "pause", "resume"] as const),
    ...DIES,
    ...DIES,
    ...DIES,
  ],
  [...RUNS_AGAIN, "interrupt", "pause"],
  [...RUNS_AGAIN, "turn_failed", "pause"],
  [...RUNS_AGAIN, "turn_failed", "input", "input_taken", "push_sent", "pause"],
  // Stopped by an earlier release: the next message takes it on all the same.
  [...RUNS_AGAIN, "turn_failed", "worker_gone", "older_gap"],
  // With no save to go on from, or none it may, it stops as before.
  [...RUNS, "interrupt"],
  [...RUNS, "turn_failed", "input", "input_taken", "pause"],
  [...RUNS_AGAIN, "restart", "turn_unknown", "worker_gone"],
  [...RUNS_AGAIN, "turn_unknown_saved", "worker_gone"],
  [...RUNS_AGAIN, "turn_failed", "restart", "pause"],
  [...RUNS_AGAIN, "turn_failed", "input", "input_taken", "pause"],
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

/** The step that asks for each action the session detail may offer. */
const ACTIONS: Partial<Record<LifecycleStep, SessionAction>> = {
  input: "message",
  pause: "pause",
  resume: "resume",
  restart: "restart",
  terminate: "terminate",
  abandon: "abandon",
  retry_restore: "retry_restore",
  start_fresh: "start_fresh",
};

/** Where an action would be taken and is still not offered. */
const LEFT_OUT: Partial<
  Record<
    SessionAction,
    (from: AdmissionState, offered: Pick<SessionDetail, Stopped>) => boolean
  >
> = {
  // It only drops what waits: nothing a person would restart runs there.
  restart: (from) => ["pausing", "resuming", "stopping"].includes(from),
  // Such a session has one way on, or goes on with the next message.
  abandon: (_, { stopped_before_answer: stopped, available_actions: offers }) =>
    stopped !== null || offers?.includes("message") === true,
};
type Stopped = "stopped_before_answer" | "available_actions";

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

/** What a session that takes input reads as, by its turns alone. */
const statusOf = (turns: Observed["standing"]["turns"]) => {
  const has = (status: string) => turns.some((turn) => turn.status === status);
  if (has("running")) return "running";
  if (has("queued")) return "queued";
  const last = turns.filter((turn) => turn.status !== "cancelled").at(-1);
  return last?.status === "failed" && !isCutOffTurnReason(last.reason)
    ? "failed"
    : "idle";
};

let lifecycle: Awaited<ReturnType<typeof sessionLifecycle>>;
beforeAll(async () => {
  lifecycle = await sessionLifecycle(await migratedPGlite());
});

/** The cases of the table the scenes met. */
const met = new Map<string, Set<unknown>>();

test.each(
  SCENES.map((scene) => [scene.join(", ") || "a session just made", scene]),
)("every event does what the table says: %s", async (_, scene) => {
  const wrong: unknown[] = [];
  await lifecycle.undone(lifecycle.db, async (tx) => {
    const session = await lifecycle.reach(tx, scene);
    const row = await lifecycle.rowOf(tx, session.sessionId);
    const { admissionState: from } = row;
    const facts = await lifecycle.factsOf(tx, session);
    const goesOn = await continuesFromSave(tx, row);
    const offered = await availableActions(tx, row, 0, goesOn);
    // The console draws no button of a session either of these speaks for.
    if (
      offered.available_actions?.includes("retry_restore") &&
      (goesOn !== null || offered.stopped_before_answer !== null)
    ) {
      wrong.push({ scene, got: "retry_restore, which the console hides" });
    }
    for (const [step, event] of STEPS) {
      const { observed } = await lifecycle.undone(tx, (inner) =>
        lifecycle.fire(inner, step, session),
      );
      const action = ACTIONS[step];
      const taken = observed !== null && observed.refused === null;
      // Each action the session detail offers is taken, and none that a
      // person would look for is left out where it would be.
      if (
        action !== undefined &&
        offered.available_actions?.includes(action) !== taken &&
        !(taken && LEFT_OUT[action]?.(from, offered))
      ) {
        wrong.push({ where: [...scene, step].join(", "), from, taken });
      }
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
      const { status, said, turns, workerWanted } = observed.standing;
      const reads = statusOf(turns);
      if (
        observed.to === "active" &&
        (status !== reads ||
          // A session just made has told its stream nothing yet.
          (said ?? reads) !== reads ||
          (workerWanted && reads !== "queued"))
      ) {
        wrong.push({ where, cell, reads, standing: observed.standing });
      }
      // Whether its work went through is a person's to say, but for one that
      // goes on from its save with their next message.
      if (
        observed.to === "recovery_required" &&
        (status === "idle") !== observed.standing.waitsAtSave
      ) {
        wrong.push({ where, cell, got: "idle before a person decided" });
      }
      if (observed.wokeForTurn !== observed.turnEnded) {
        wrong.push({ where, cell, got: "woke", wakes: observed.wokeForTurn });
      }
    }
  });
  expect(wrong).toEqual([]);
});

test("the scenes above meet every case of the table", () => {
  const unmet = Object.entries(ADMISSION_MOVES).flatMap(([state, cells]) =>
    Object.entries(cells).flatMap(([event, cases]) =>
      (cases ?? [])
        .filter((move) => !met.get(`${state} ${event}`)?.has(move))
        .map((move) => ({ state, event, move })),
    ),
  );
  expect(unmet).toEqual([]);
});
