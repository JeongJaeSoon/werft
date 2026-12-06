import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { ATTEMPT_STATE_VALUES } from "@werft-ai/contracts";
import type { WorkerFence } from "@werft-ai/platform";
import { and, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  attemptHolds,
  attemptHoldsConditions,
  fencedAttempt,
  fencedSession,
  fenceRejection,
  HOLD_GATES,
  type HoldAttempt,
  type HoldCheck,
  type HoldGate,
  type HoldSession,
  leaseHeld,
  ownedAttempt,
} from "./fence.ts";

const NOW = new Date("2026-12-01T00:00:00.000Z");
// The lease a millisecond before, at and after the instant it is judged.
const LEASES = [new Date(NOW.getTime() - 1), NOW, new Date(NOW.getTime() + 1)];
const GATES = Object.keys(HOLD_GATES) as HoldGate[];
const ENDED: string[] = ["exited", "lost"];

type Pair = { session: HoldSession; attempt: HoldAttempt };

/**
 * Every combination of what the checks read: the session's binding equal to
 * the attempt's and moved on, column by column, each attempt state, and the
 * lease either side of the instant.
 */
function everyPair(): Pair[] {
  const pairs: Pair[] = [];
  for (const executionId of ["execution-1", "execution-2", null]) {
    for (const leaseEpoch of [3, 4]) {
      for (const executionGeneration of [1, 2]) {
        for (const authRevision of [7, 8]) {
          for (const state of ATTEMPT_STATE_VALUES) {
            for (const leaseExpiresAt of LEASES) {
              pairs.push({
                session: {
                  executionId,
                  leaseEpoch,
                  executionGeneration,
                  authRevision,
                },
                attempt: {
                  executionId: "execution-1",
                  leaseEpoch: 3,
                  executionGeneration: 1,
                  authRevision: 7,
                  state,
                  leaseExpiresAt,
                },
              });
            }
          }
        }
      }
    }
  }
  return pairs;
}

const PAIRS = everyPair();

/**
 * The comparison each place held before the gates, as it stood there: true
 * when it took the attempt to hold the session. A query's is its SQL read as
 * JS.
 */
const BEFORE: Record<
  HoldGate,
  (session: HoldSession, attempt: HoldAttempt, at: Date) => boolean
> = {
  asker: (session, attempt, at) =>
    attempt.leaseEpoch === session.leaseEpoch &&
    attempt.executionGeneration === session.executionGeneration &&
    attempt.authRevision === session.authRevision &&
    !ENDED.includes(attempt.state) &&
    attempt.leaseExpiresAt > at,
  egressDenial: (session, attempt, at) =>
    !ENDED.includes(attempt.state) &&
    attempt.leaseExpiresAt > at &&
    session.leaseEpoch === attempt.leaseEpoch &&
    session.executionGeneration === attempt.executionGeneration,
  timedPark: (session, attempt, at) =>
    !ENDED.includes(attempt.state) &&
    attempt.leaseEpoch === session.leaseEpoch &&
    attempt.executionGeneration === session.executionGeneration &&
    attempt.authRevision === session.authRevision &&
    attempt.leaseExpiresAt.getTime() > at.getTime(),
  approvalPark: (session, attempt) =>
    !(
      attempt.leaseEpoch !== session.leaseEpoch ||
      attempt.executionGeneration !== session.executionGeneration ||
      attempt.authRevision !== session.authRevision
    ),
  collection: (session, attempt) =>
    !(
      ENDED.includes(attempt.state) ||
      attempt.leaseEpoch !== session.leaseEpoch ||
      attempt.executionGeneration !== session.executionGeneration ||
      attempt.authRevision !== session.authRevision
    ),
  telemetry: (session, attempt) =>
    !(
      session.leaseEpoch !== attempt.leaseEpoch ||
      session.executionGeneration !== attempt.executionGeneration ||
      session.authRevision !== attempt.authRevision
    ),
  replay: (session, attempt) =>
    session.leaseEpoch === attempt.leaseEpoch &&
    session.executionGeneration === attempt.executionGeneration &&
    session.authRevision === attempt.authRevision,
  reconcile: (session, attempt) =>
    session.executionId === attempt.executionId &&
    session.leaseEpoch === attempt.leaseEpoch,
  pauseDrainer: (session, attempt) =>
    !(attempt.leaseEpoch !== session.leaseEpoch),
};

/** The pairs the gate answers differently from the code it replaced. */
function differingFromBefore(gate: HoldGate) {
  return PAIRS.filter(
    ({ session, attempt }) =>
      attemptHolds(gate, session, attempt, NOW) !==
      BEFORE[gate](session, attempt, NOW),
  );
}

describe("attemptHolds answers as the comparison it replaced, for every pair", () => {
  test("asker: the attempt a pending request's answer goes back to", () => {
    expect(differingFromBefore("asker")).toEqual([]);
  });

  test("egressDenial: the attempt an egress refusal is recorded for, and its auth revision, which the comparison it replaced left unread", () => {
    const passedOnAnotherAuth = PAIRS.filter(
      ({ session, attempt }) =>
        BEFORE.egressDenial(session, attempt, NOW) &&
        session.authRevision !== attempt.authRevision,
    );
    expect(passedOnAnotherAuth.length).toBeGreaterThan(0);
    expect(differingFromBefore("egressDenial")).toEqual(passedOnAnotherAuth);
  });

  test("timedPark: the attempt whose open turn a timed park takes over", () => {
    expect(differingFromBefore("timedPark")).toEqual([]);
  });

  test("approvalPark: the attempt an exit parks, state and lease unread", () => {
    expect(differingFromBefore("approvalPark")).toEqual([]);
  });

  test("collection: an attempt whose checkpoint directory is kept, lease unread", () => {
    expect(differingFromBefore("collection")).toEqual([]);
  });

  test("telemetry: the attempt a telemetry credential speaks for, state and lease judged apart", () => {
    expect(differingFromBefore("telemetry")).toEqual([]);
  });

  test("replay: the binding a retried claim is handed back, state and lease unread", () => {
    expect(differingFromBefore("replay")).toEqual([]);
  });

  test("reconcile: the attempt the sweeps fence, execution and epoch only", () => {
    expect(differingFromBefore("reconcile")).toEqual([]);
  });

  test("pauseDrainer: the attempt a resume lets carry on, epoch only before its lease", () => {
    expect(differingFromBefore("pauseDrainer")).toEqual([]);
  });

  test("the table is covered: every gate has the comparison it replaced", () => {
    expect(Object.keys(BEFORE).sort()).toEqual([...GATES].sort());
  });
});

describe("hold gates", () => {
  test("leaseHeld holds until the instant the lease ends, not at it", () => {
    // What resume's drainer check held: gone once the lease is at or past now.
    for (const leaseExpiresAt of LEASES) {
      expect({
        leaseExpiresAt,
        held: leaseHeld({ leaseExpiresAt }, NOW),
      }).toEqual({
        leaseExpiresAt,
        held: !(leaseExpiresAt.getTime() <= NOW.getTime()),
      });
    }
  });

  test("every gate compares the lease epoch", () => {
    for (const gate of GATES) {
      const checks: readonly HoldCheck[] = HOLD_GATES[gate];
      expect({ gate, epoch: checks.includes("epoch") }).toEqual({
        gate,
        epoch: true,
      });
    }
  });

  test("a gate that judges the lease cannot be asked without the instant", () => {
    const [pair] = PAIRS;
    if (pair === undefined) throw new Error("no pairs");
    const withoutInstant = () =>
      // @ts-expect-error a timed park judges the lease
      attemptHolds("timedPark", pair.session, pair.attempt);
    expect(withoutInstant).toThrow();
    // A gate that reads only the rows takes nothing else.
    expect(attemptHolds("replay", pair.session, pair.attempt)).toBe(
      BEFORE.replay(pair.session, pair.attempt, NOW),
    );
  });
});

describe("the SQL forms", () => {
  let client: PGlite;
  beforeAll(() => {
    client = new PGlite();
  });
  afterAll(() => client.close());

  /** `condition` over stand-ins for the two tables, one row pair per `at`. */
  async function answered(
    condition: SQL,
    rows: { session: object; attempt: object }[],
  ): Promise<boolean[]> {
    const standIn = (side: "session" | "attempt") =>
      JSON.stringify(rows.map((row, at) => ({ at, ...row[side] })));
    // IS TRUE: a comparison with a NULL column matches no row, as in a WHERE.
    const result = await drizzle(client).execute<{ holds: boolean }>(sql`
      SELECT (${condition}) IS TRUE AS holds
      FROM jsonb_to_recordset(${standIn("attempt")}::jsonb) AS attempts (
        at int,
        id text,
        session_id text,
        execution_id text,
        lease_epoch int,
        execution_generation int,
        auth_revision int,
        state text,
        lease_expires_at timestamptz
      )
      JOIN jsonb_to_recordset(${standIn("session")}::jsonb) AS sessions (
        at int,
        id text,
        execution_id text,
        lease_epoch int,
        execution_generation int,
        auth_revision int
      ) ON sessions.at = attempts.at
      ORDER BY attempts.at`);
    expect(result.rows).toHaveLength(rows.length);
    return result.rows.map((row) => row.holds);
  }

  const columnsOf = ({ session, attempt }: Pair) => ({
    session: {
      execution_id: session.executionId,
      lease_epoch: session.leaseEpoch,
      execution_generation: session.executionGeneration,
      auth_revision: session.authRevision,
    },
    attempt: {
      execution_id: attempt.executionId,
      lease_epoch: attempt.leaseEpoch,
      execution_generation: attempt.executionGeneration,
      auth_revision: attempt.authRevision,
      state: attempt.state,
      lease_expires_at: attempt.leaseExpiresAt,
    },
  });

  test("each gate's condition holds for exactly the pairs attemptHolds accepts", async () => {
    for (const gate of GATES) {
      const holds = await answered(
        and(...attemptHoldsConditions(gate, NOW)) as SQL,
        PAIRS.map(columnsOf),
      );
      const differing = PAIRS.filter(
        ({ session, attempt }, at) =>
          holds[at] !== attemptHolds(gate, session, attempt, NOW),
      );
      expect({ gate, differing }).toEqual({ gate, differing: [] });
    }
  });

  const fence: WorkerFence = {
    sessionId: "00000000-0000-4000-8000-000000000001",
    attemptId: "attempt-1",
    leaseEpoch: 3,
    executionGeneration: 1,
    authRevision: 7,
  };

  /** Both rows equal to the fence and moved on, column by column. */
  function everyFencedRow() {
    const rows: {
      session: Parameters<typeof fenceRejection>[0]["session"];
      attempt: Parameters<typeof fenceRejection>[0]["attempt"] & {
        leaseExpiresAt: Date;
      };
    }[] = [];
    const moved = (value: number) => [value, value + 1];
    for (const sessionEpoch of moved(fence.leaseEpoch)) {
      for (const sessionGeneration of moved(fence.executionGeneration)) {
        for (const sessionAuth of moved(fence.authRevision)) {
          for (const attemptEpoch of moved(fence.leaseEpoch)) {
            for (const attemptGeneration of moved(fence.executionGeneration)) {
              for (const attemptAuth of moved(fence.authRevision)) {
                for (const state of ATTEMPT_STATE_VALUES) {
                  for (const leaseExpiresAt of LEASES) {
                    rows.push({
                      session: {
                        leaseEpoch: sessionEpoch,
                        executionGeneration: sessionGeneration,
                        authRevision: sessionAuth,
                      },
                      attempt: {
                        leaseEpoch: attemptEpoch,
                        executionGeneration: attemptGeneration,
                        authRevision: attemptAuth,
                        state,
                        leaseExpiresAt,
                      },
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
    return rows;
  }

  const fencedColumns = (row: ReturnType<typeof everyFencedRow>[number]) => ({
    session: {
      id: fence.sessionId,
      lease_epoch: row.session.leaseEpoch,
      execution_generation: row.session.executionGeneration,
      auth_revision: row.session.authRevision,
    },
    attempt: {
      id: fence.attemptId,
      session_id: fence.sessionId,
      lease_epoch: row.attempt.leaseEpoch,
      execution_generation: row.attempt.executionGeneration,
      auth_revision: row.attempt.authRevision,
      state: row.attempt.state,
      lease_expires_at: row.attempt.leaseExpiresAt,
    },
  });

  test("fencedSession and fencedAttempt hold for exactly the rows fenceRejection passes", async () => {
    const rows = everyFencedRow();
    const holds = await answered(
      sql`${fencedSession(fence)} AND ${fencedAttempt(fence, NOW)}`,
      rows.map(fencedColumns),
    );
    const differing = rows.filter(
      (row, at) =>
        holds[at] !==
        (fenceRejection(row, fence, leaseHeld(row.attempt, NOW)) === null),
    );
    expect(differing).toEqual([]);
  });

  test("fencedSession and ownedAttempt hold for exactly the rows fenceRejection does not call stale", async () => {
    const rows = everyFencedRow();
    const holds = await answered(
      sql`${fencedSession(fence)} AND ${ownedAttempt(fence)}`,
      rows.map(fencedColumns),
    );
    const differing = rows.filter(
      (row, at) =>
        holds[at] !==
        (fenceRejection(row, fence, leaseHeld(row.attempt, NOW))?.outcome !==
          "stale_epoch"),
    );
    expect(differing).toEqual([]);
  });
});
