import { beforeAll, describe, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { setWorkspaceStopped } from "../access-control/workspace-stop.ts";
import { createSessionUnitOfWorkWithoutSurface } from "../index.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import { agents, sessions, turns } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { withoutLastTurn } from "../testing/last-turn.ts";
import {
  type LifecycleSession,
  type LifecycleStep,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { availableActions } from "./available-actions.ts";
import {
  CUT_OFF_INPUT_LINE,
  OUTSIDE_UNKNOWN_LINE,
  START_OVER_LINE,
  WENT_ON_LINE,
} from "./cut-off-input.ts";
import { markCutTurnRetrySince } from "./cut-turn-retry-since.ts";
import { continuesFromSave } from "./cut-turn-wait.ts";

/**
 * A session that stopped before it answered anything goes on with a person's
 * next message, in a new context: what stopped is not run again, and whoever
 * takes the message is told what is not known of the earlier attempt.
 */

let lifecycle: Awaited<ReturnType<typeof sessionLifecycle>>;
beforeAll(async () => {
  lifecycle = await sessionLifecycle(await migratedPGlite());
}, 60_000);

const RUNS = ["worker_claimed", "input_taken"] as const;
const DIES = ["worker_claimed", "worker_gone"] as const;
const FAILED = [...RUNS, "turn_failed", "worker_gone"] as const;
const UNKNOWN = [...RUNS, "turn_unknown", "worker_gone"] as const;
const REVOKED = [
  ...RUNS,
  "turn_interrupted",
  "execution_revoked",
  "worker_gone",
] as const;
const NOT_STARTED = [...DIES, ...DIES, ...DIES] as const;

const inScene = (
  steps: readonly LifecycleStep[],
  work: (tx: Database, session: LifecycleSession) => Promise<void>,
) =>
  lifecycle.undone(lifecycle.db, async (tx) => {
    // Every turn below is one whose reach outside is on record.
    await markCutTurnRetrySince(tx);
    await work(tx, await lifecycle.reach(tx, steps));
  });

/** Runs steps none of which is refused. */
async function then(
  tx: Database,
  session: LifecycleSession,
  ...steps: LifecycleStep[]
): Promise<LifecycleSession> {
  let now = session;
  for (const step of steps) {
    const fired = await lifecycle.fire(tx, step, now);
    expect(fired.observed?.refused).toBeNull();
    now = fired.session;
  }
  return now;
}

const turnsOf = async (tx: Database, { sessionId }: LifecycleSession) =>
  (
    await tx
      .select({ status: turns.status, message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence))
  ).map(({ status, message }) => `${status}: ${message}`);

const stateOf = async (tx: Database, session: LifecycleSession) => {
  const row = await lifecycle.rowOf(tx, session.sessionId);
  return {
    admission: row.admissionState,
    turns: await turnsOf(tx, session),
    ...(await availableActions(tx, row, 0, await continuesFromSave(tx, row))),
  };
};

/** The input a new worker is handed next, and that worker in the turn. */
async function handedOver(tx: Database, session: LifecycleSession) {
  const now = await then(tx, session, "worker_claimed");
  if (!now.worker) throw new Error("no worker");
  const { input } = await testWorkerGateway(
    tx,
    sampleAppCatalog([TEST_MODEL]),
  ).nextInput(now.worker.principal, now.worker.scope);
  return { text: withoutLastTurn(input?.message ?? ""), session: now };
}

const says = (text: string, message: string) => ({
  startsOver: text.startsWith(START_OVER_LINE),
  outsideUnknown: text.includes(OUTSIDE_UNKNOWN_LINE),
  asks: text.endsWith(message),
});

/** Has the running turn of the session reach outside. */
const reachesOutside = (tx: Database, { sessionId }: LifecycleSession) =>
  tx
    .update(turns)
    .set({ forwardAllowedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));

describe.each([
  ["not_started", NOT_STARTED, "cancelled"],
  ["outcome_unknown", UNKNOWN, "cancelled"],
  ["failed", FAILED, "failed"],
] as const)("stopped before its first answer: %s", (reason, steps, left) => {
  test("nothing runs until a person's next message, and then that message alone does", () =>
    inScene(steps, async (tx, session) => {
      const stopped = await stateOf(tx, session);
      expect(stopped).toMatchObject({
        admission: "recovery_required",
        available_actions: ["message", "terminate", "start_fresh"],
        stopped_before_answer: { reason, turn_id: "1", outside_unknown: false },
      });
      expect(stopped.turns).toHaveLength(1);
      expect(
        (await lifecycle.fire(tx, "worker_claimed", session)).observed,
      ).toBeNull();

      const after = await then(tx, session, "input");
      expect(await stateOf(tx, after)).toMatchObject({
        admission: "active",
        turns: [`${left}: first input`, "queued: more"],
        stopped_before_answer: null,
      });
      const { text } = await handedOver(tx, after);
      expect(says(text, "more")).toEqual({
        startsOver: true,
        outsideUnknown: false,
        asks: true,
      });
      // What it says of the one left behind is for reading alone.
      expect(text).toContain(`${CUT_OFF_INPUT_LINE}\n\nfirst input`);
    }));
});

test("a session left stopped, its interrupted turn never saved, says so and waits for a start_fresh", () =>
  inScene(REVOKED, async (tx, session) => {
    await tx
      .update(sessions)
      .set({ checkpointRevision: null })
      .where(eq(sessions.id, session.sessionId));
    const stopped = await stateOf(tx, session);
    expect(stopped).toMatchObject({
      admission: "stopped",
      stopped_before_answer: { reason: "interrupted", outside_unknown: false },
    });
    expect(stopped.available_actions).toContain("start_fresh");
    expect(stopped.available_actions).not.toContain("message");
  }));

test.each(["failed", "interrupted"] as const)(
  "a session with a saved answer keeps that context when its last turn %s: it goes on from there with the next message, and that turn is not run again",
  (status) =>
    inScene(
      [...RUNS, "turn_ended", "input", "input_taken", "turn_failed"],
      async (tx, ran) => {
        // Set by hand: what interrupts a turn saves it as well.
        await tx
          .update(turns)
          .set({ status })
          .where(
            and(eq(turns.sessionId, ran.sessionId), eq(turns.sequence, 2)),
          );
        const session = await then(tx, ran, "worker_gone");
        const context = async () => {
          const row = await lifecycle.rowOf(tx, session.sessionId);
          return {
            saved: row.checkpointRevision,
            resetTurn: row.contextResetTurnSequence,
            resetCheckpoint: row.contextResetCheckpointRevision,
          };
        };
        const before = await stateOf(tx, session);
        expect(before).toMatchObject({
          admission: "active",
          stopped_before_answer: null,
          turns: ["completed: first input", `${status}: more`],
        });
        expect(before.available_actions).toContain("message");
        const next = await handedOver(tx, await then(tx, session, "input"));
        expect(next.text).toStartWith(WENT_ON_LINE);
        expect(next.text).toEndWith("more");
        expect(await turnsOf(tx, session)).toEqual([
          "completed: first input",
          `${status}: more`,
          "running: more",
        ]);
        expect(await context()).toEqual({
          saved: 0,
          resetTurn: null,
          resetCheckpoint: null,
        });
      },
    ),
);

describe.each([
  ["failed", ["turn_failed", "worker_gone"]],
  ["outcome unknown", ["turn_unknown", "worker_gone"]],
] as const)("a first turn that reached outside, %s", (_, ends) => {
  test("whoever takes the next message is told to look first, until one is answered", () =>
    inScene(RUNS, async (tx, session) => {
      await reachesOutside(tx, session);
      const stopped = await then(tx, session, ...ends);
      expect((await stateOf(tx, stopped)).stopped_before_answer).toMatchObject({
        outside_unknown: true,
      });
      const next = await handedOver(tx, await then(tx, stopped, "input"));
      expect(says(next.text, "more")).toEqual({
        startsOver: true,
        outsideUnknown: true,
        asks: true,
      });
      const answered = await then(tx, next.session, "turn_ended", "input");
      const later = await testWorkerGateway(
        tx,
        sampleAppCatalog([TEST_MODEL]),
      ).nextInput(
        answered.worker?.principal as never,
        answered.worker?.scope as never,
      );
      expect(later.input?.message).toBe("more");
    }));
});

test("input that waited behind the stopped turn goes first once a person writes, and is told to look first too", () =>
  inScene([...RUNS, "input"], async (tx, session) => {
    await reachesOutside(tx, session);
    const stopped = await then(tx, session, "turn_unknown", "worker_gone");
    expect(await stateOf(tx, stopped)).toMatchObject({
      admission: "recovery_required",
      turns: ["outcome_unknown: first input", "queued: more"],
    });
    const wrote = await then(tx, stopped, "input");
    expect(await turnsOf(tx, wrote)).toEqual([
      "cancelled: first input",
      "queued: more",
      "queued: more",
    ]);
    const first = await handedOver(tx, wrote);
    expect(await turnsOf(tx, wrote)).toEqual([
      "cancelled: first input",
      "running: more",
      "queued: more",
    ]);
    expect(says(first.text, "more")).toEqual({
      startsOver: true,
      outsideUnknown: true,
      asks: true,
    });
  }));

test("a message written before the failed turn's worker went away starts the session over when it does", () =>
  inScene(
    [...RUNS, "turn_failed", "input", "worker_gone"],
    async (tx, session) => {
      expect(await stateOf(tx, session)).toMatchObject({
        admission: "active",
        turns: ["failed: first input", "queued: more"],
      });
      const { text } = await handedOver(tx, session);
      expect(says(text, "more").startsOver).toBe(true);
    },
  ));

describe("a stopped session that its next message does not start over", () => {
  const append = (
    tx: Database,
    { sessionId }: LifecycleSession,
    over: { unknownCaller?: true; storageLimitBytes?: number },
  ) => {
    const { principal } = lifecycle;
    if (!principal.actor) throw new Error("the caller names no one");
    const { webSessionId: _, ...actor } = principal.actor;
    return createSessionUnitOfWorkWithoutSurface(tx).appendInputAtomic({
      principal: over.unknownCaller ? { ...principal, actor } : principal,
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "more",
      limits: { storageLimitBytes: over.storageLimitBytes ?? 1e15 },
    });
  };

  test("an input no person is known to have written is refused, and it stays as it was", () =>
    inScene(FAILED, async (tx, session) => {
      const before = await stateOf(tx, session);
      expect(await append(tx, session, { unknownCaller: true })).toMatchObject({
        outcome: "rejected",
        admissionState: "recovery_required",
      });
      expect(await stateOf(tx, session)).toEqual(before);
    }));

  test("a person's message refused for another reason leaves it as it was", () =>
    inScene(FAILED, async (tx, session) => {
      const before = await stateOf(tx, session);
      const refused = await append(tx, session, { storageLimitBytes: 0 });
      expect(refused.outcome).not.toBe("accepted");
      expect(await stateOf(tx, session)).toEqual(before);
    }));

  // Set by hand: the acts that set these move the admission along with them,
  // and that would answer first.
  const HELD: Record<
    string,
    (tx: Database, row: typeof sessions.$inferSelect) => Promise<unknown>
  > = {
    "a deleted source": (tx, { id }) => set(tx, id, { sourceDeletedAt: at() }),
    "a revoked execution": (tx, { id }) =>
      set(tx, id, { executionRevokedAt: at(), executionRevokedReason: "test" }),
    "an owner's end": (tx, { id }) =>
      set(tx, id, { adminStop: { at: at().toISOString(), reason: "test" } }),
    "a wait for a new owner": (tx, { id }) =>
      set(tx, id, { takeoverRequiredAt: at() }),
    "a deleted agent": (tx) =>
      tx
        .update(agents)
        .set({ status: "archived" })
        .where(eq(agents.id, lifecycle.agentId)),
    "a budget of 0": (tx, { workspaceId }) =>
      saveBudgetLimit(
        tx,
        workspaceId ?? "",
        { kind: "agent", agentId: lifecycle.agentId },
        { costUsd: 0 },
      ),
    "a stopped workspace": (tx, { workspaceId }) =>
      setWorkspaceStopped(tx, workspaceId ?? "", true),
  };
  const at = () => new Date();
  const set = (
    tx: Database,
    id: string,
    columns: Partial<typeof sessions.$inferInsert>,
  ) => tx.update(sessions).set(columns).where(eq(sessions.id, id));

  test.each(Object.keys(HELD))(
    "%s holds it: no message is offered, and one sent is refused",
    (name) =>
      inScene(FAILED, async (tx, session) => {
        await HELD[name]?.(tx, await lifecycle.rowOf(tx, session.sessionId));
        const before = await stateOf(tx, session);
        expect(before.available_actions).not.toContain("message");
        expect((await append(tx, session, {})).outcome).not.toBe("accepted");
        expect(await stateOf(tx, session)).toEqual(before);
      }),
  );
});
