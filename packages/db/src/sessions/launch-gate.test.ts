import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { budgetExceeded, type SessionBudget } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { sessions } from "../schema.ts";
import {
  LAUNCH_GATES,
  type LaunchCheck,
  type LaunchFacts,
  type LaunchGate,
  launchable,
  launchRefusal,
} from "./launch-gate.ts";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const BUDGETS: SessionBudget[] = [
  { costUsd: 5, tokens: null },
  { costUsd: 5, tokens: 1_000 },
];
const GATES = Object.keys(LAUNCH_GATES) as LaunchGate[];

/**
 * Every combination of what the checks read: each admission state, each
 * nullable column null and set, and spend at and either side of the budget.
 */
function everySession(restoreRetryAts: (Date | null)[]): LaunchFacts[] {
  const rows: LaunchFacts[] = [];
  for (const workspaceReclaimId of [null, "claim-1"]) {
    for (const podId of [null, "execution-1"]) {
      for (const admissionState of sessions.admissionState.enumValues) {
        for (const executionRevokedAt of [null, NOW]) {
          for (const sourceDeletedAt of [null, NOW]) {
            for (const takeoverRequiredAt of [null, NOW]) {
              for (const costUsd of [4.999999, 5, 5.000001]) {
                for (const providerTokens of [999, 1_000, 1_001]) {
                  for (const restoreRetryAt of restoreRetryAts) {
                    rows.push({
                      podId,
                      admissionState,
                      executionRevokedAt,
                      sourceDeletedAt,
                      takeoverRequiredAt,
                      costUsd,
                      providerTokens,
                      restoreRetryAt,
                      workspaceReclaimId,
                    });
                  }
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

// The backoff a millisecond before, at and after the instant it is judged.
const SESSIONS = everySession([
  null,
  new Date(NOW.getTime() - 1),
  NOW,
  new Date(NOW.getTime() + 1),
]);

const LAUNCHABLE: string[] = ["active", "resuming"];
// withinBudget, as the queries held it.
const withinBudgetSql = (session: LaunchFacts, budget: SessionBudget) =>
  session.costUsd < budget.costUsd &&
  (budget.tokens === null || session.providerTokens < budget.tokens);
// restoreRetryDue, as the queries held it.
const restoreRetryDueSql = (session: LaunchFacts, now: Date) =>
  session.restoreRetryAt === null || session.restoreRetryAt <= now;
// Added with the gates: an active session set aside gives up its workspace,
// and nothing is launched onto one being removed.
const notReclaiming = (session: LaunchFacts) =>
  session.workspaceReclaimId === null;

/**
 * The condition each place held before the gates, as it stood there: true
 * when it let the session through. A query's is its SQL read as JS.
 */
const BEFORE: Record<
  LaunchGate,
  (session: LaunchFacts, budget: SessionBudget, now: Date) => boolean
> = {
  queue: (session, budget, now) =>
    LAUNCHABLE.includes(session.admissionState) &&
    session.executionRevokedAt === null &&
    session.sourceDeletedAt === null &&
    session.takeoverRequiredAt === null &&
    withinBudgetSql(session, budget) &&
    restoreRetryDueSql(session, now) &&
    notReclaiming(session),
  reserve: (session, budget, now) => {
    if (
      !LAUNCHABLE.includes(session.admissionState) ||
      session.executionRevokedAt !== null ||
      session.sourceDeletedAt !== null ||
      session.takeoverRequiredAt !== null ||
      (session.restoreRetryAt !== null && session.restoreRetryAt > now)
    ) {
      return false;
    }
    if (budgetExceeded(session, budget)) {
      return false;
    }
    return notReclaiming(session);
  },
  claimCandidate: (session, budget, now) =>
    session.podId === null &&
    LAUNCHABLE.includes(session.admissionState) &&
    session.executionRevokedAt === null &&
    session.sourceDeletedAt === null &&
    session.takeoverRequiredAt === null &&
    withinBudgetSql(session, budget) &&
    restoreRetryDueSql(session, now),
  claimLocked: (session, _budget, now) =>
    !(
      session.podId !== null ||
      !LAUNCHABLE.includes(session.admissionState) ||
      session.executionRevokedAt !== null ||
      session.sourceDeletedAt !== null ||
      session.takeoverRequiredAt !== null ||
      (session.restoreRetryAt !== null && session.restoreRetryAt > now)
    ),
  catalogGiveUp: (session, budget) =>
    !(
      session.podId !== null ||
      !LAUNCHABLE.includes(session.admissionState) ||
      budgetExceeded(session, budget)
    ),
  replay: (session) =>
    LAUNCHABLE.includes(session.admissionState) &&
    session.executionRevokedAt === null,
  bind: (session) =>
    session.podId === null && LAUNCHABLE.includes(session.admissionState),
  holdIncompatible: (session) => LAUNCHABLE.includes(session.admissionState),
};

/**
 * Whether the place read the database clock for this session before the
 * gates: only the two that judged the backoff in JS did, and only once every
 * condition written before it had passed and there was a backoff to judge.
 */
const READ_CLOCK_BEFORE: Partial<
  Record<LaunchGate, (session: LaunchFacts) => boolean>
> = {
  reserve: (session) =>
    LAUNCHABLE.includes(session.admissionState) &&
    session.executionRevokedAt === null &&
    session.sourceDeletedAt === null &&
    session.takeoverRequiredAt === null &&
    session.restoreRetryAt !== null,
  claimLocked: (session) =>
    session.podId === null &&
    LAUNCHABLE.includes(session.admissionState) &&
    session.executionRevokedAt === null &&
    session.sourceDeletedAt === null &&
    session.takeoverRequiredAt === null &&
    session.restoreRetryAt !== null,
};

async function judged(
  gate: LaunchGate,
  session: LaunchFacts,
  budget: SessionBudget,
  now: Date,
) {
  let clockReads = 0;
  const refusal = await launchRefusal(gate, session, {
    budget,
    now: async () => {
      clockReads += 1;
      return now;
    },
  });
  return { refusal, clockReads };
}

/** The sessions the gate answers differently from the code it replaced. */
async function differingFromBefore(gate: LaunchGate) {
  const differing: unknown[] = [];
  for (const budget of BUDGETS) {
    for (const session of SESSIONS) {
      const { refusal, clockReads } = await judged(gate, session, budget, NOW);
      const before = {
        through: BEFORE[gate](session, budget, NOW),
        clockReads: READ_CLOCK_BEFORE[gate]?.(session) ? 1 : 0,
      };
      const after = {
        through: refusal === null,
        // A gate no JS place uses had no clock read to keep.
        clockReads: READ_CLOCK_BEFORE[gate] ? clockReads : 0,
      };
      if (after.through !== before.through) {
        differing.push({ budget, session, before, after });
      } else if (after.clockReads !== before.clockReads) {
        differing.push({ budget, session, before, after });
      }
    }
  }
  return differing;
}

describe("launchRefusal answers as the condition it replaced, for every session", () => {
  test("queue: the scheduler's launch queue", async () => {
    expect(await differingFromBefore("queue")).toEqual([]);
  });

  test("reserve: a reservation under the session's lock, clock reads included", async () => {
    expect(await differingFromBefore("reserve")).toEqual([]);
  });

  test("claimCandidate: the session a claim picks", async () => {
    expect(await differingFromBefore("claimCandidate")).toEqual([]);
  });

  test("claimLocked: the picked session under its lock, and its budget, which the condition it replaced left unread; the clock is read as before, and not at all for a spent session", async () => {
    const differing: unknown[] = [];
    for (const budget of BUDGETS) {
      for (const session of SESSIONS) {
        const spent = budgetExceeded(session, budget);
        const expected = {
          through: BEFORE.claimLocked(session, budget, NOW) && !spent,
          clockReads:
            READ_CLOCK_BEFORE.claimLocked?.(session) && !spent ? 1 : 0,
        };
        const { refusal, clockReads } = await judged(
          "claimLocked",
          session,
          budget,
          NOW,
        );
        const got = { through: refusal === null, clockReads };
        if (
          got.through !== expected.through ||
          got.clockReads !== expected.clockReads
        ) {
          differing.push({ budget, session, expected, got });
        }
      }
    }
    expect(differing).toEqual([]);
  });

  test("catalogGiveUp: a reserved session the catalog dropped, and the takeover and backoff the condition it replaced left unread; revocation and source stay unread, and the clock is read only for a backoff left to judge", async () => {
    const differing: unknown[] = [];
    for (const budget of BUDGETS) {
      for (const session of SESSIONS) {
        const judgedBefore =
          BEFORE.catalogGiveUp(session, budget, NOW) &&
          session.takeoverRequiredAt === null;
        const expected = {
          through: judgedBefore && restoreRetryDueSql(session, NOW),
          clockReads: judgedBefore && session.restoreRetryAt !== null ? 1 : 0,
        };
        const { refusal, clockReads } = await judged(
          "catalogGiveUp",
          session,
          budget,
          NOW,
        );
        const got = { through: refusal === null, clockReads };
        if (
          got.through !== expected.through ||
          got.clockReads !== expected.clockReads
        ) {
          differing.push({ budget, session, expected, got });
        }
      }
    }
    expect(differing).toEqual([]);
  });

  test("catalogGiveUp refuses as a claim's pick does on the takeover and the backoff: a session waiting for either is not given up on", async () => {
    const waiting = {
      podId: null,
      admissionState: "active",
      executionRevokedAt: null,
      sourceDeletedAt: null,
      costUsd: 0,
      providerTokens: 0,
      workspaceReclaimId: null,
    } as const;
    const budget = { costUsd: 5, tokens: null };
    const takeover = {
      ...waiting,
      takeoverRequiredAt: NOW,
      restoreRetryAt: null,
    };
    const backoff = {
      ...waiting,
      takeoverRequiredAt: null,
      restoreRetryAt: new Date(NOW.getTime() + 1),
    };
    expect((await judged("catalogGiveUp", takeover, budget, NOW)).refusal).toBe(
      "no_takeover",
    );
    expect(
      (await judged("claimCandidate", takeover, budget, NOW)).refusal,
    ).toBe("no_takeover");
    expect((await judged("catalogGiveUp", backoff, budget, NOW)).refusal).toBe(
      "restore_due",
    );
    expect((await judged("claimCandidate", backoff, budget, NOW)).refusal).toBe(
      "restore_due",
    );
  });

  test("replay: a claim asked for again, admission and revocation only", async () => {
    expect(await differingFromBefore("replay")).toEqual([]);
  });

  test("bind: the write that binds, unbound and admission only", async () => {
    expect(await differingFromBefore("bind")).toEqual([]);
  });

  test("holdIncompatible: a checkpoint held before launch, admission only", async () => {
    expect(await differingFromBefore("holdIncompatible")).toEqual([]);
  });

  test("the table is covered: every gate has the condition it replaced", () => {
    expect(Object.keys(BEFORE).sort()).toEqual([...GATES].sort());
  });
});

describe("launch gates", () => {
  const passing: LaunchFacts = {
    podId: null,
    admissionState: "active",
    executionRevokedAt: null,
    sourceDeletedAt: null,
    takeoverRequiredAt: null,
    costUsd: 0,
    providerTokens: 0,
    restoreRetryAt: null,
    workspaceReclaimId: null,
  };
  const budget: SessionBudget = { costUsd: 5, tokens: null };

  test("a refusal names the first check that failed, in the gate's order", async () => {
    const failing = {
      ...passing,
      podId: "execution-1",
      executionRevokedAt: NOW,
      costUsd: 5,
    };
    expect((await judged("claimCandidate", failing, budget, NOW)).refusal).toBe(
      "unbound",
    );
    expect((await judged("queue", failing, budget, NOW)).refusal).toBe(
      "not_revoked",
    );
    expect((await judged("catalogGiveUp", failing, budget, NOW)).refusal).toBe(
      "unbound",
    );
    expect(
      (await judged("holdIncompatible", failing, budget, NOW)).refusal,
    ).toBe(null);
  });

  test("the queue and a reservation apply the same checks, so nothing listed is refused its launch for a check the queue skipped", () => {
    expect([...LAUNCH_GATES.reserve].sort()).toEqual(
      [...LAUNCH_GATES.queue].sort(),
    );
  });

  test("what a claim picks is judged again under its lock on every check the pick made, and no other", () => {
    expect([...LAUNCH_GATES.claimLocked].sort()).toEqual(
      [...LAUNCH_GATES.claimCandidate].sort(),
    );
  });

  test("every gate checks admission: none lets a session outside active and resuming through", async () => {
    for (const gate of GATES) {
      const checks: readonly LaunchCheck[] = LAUNCH_GATES[gate];
      expect({ gate, admission: checks.includes("admission") }).toEqual({
        gate,
        admission: true,
      });
      for (const admissionState of sessions.admissionState.enumValues) {
        const { refusal } = await judged(
          gate,
          { ...passing, admissionState },
          budget,
          NOW,
        );
        expect({ gate, admissionState, through: refusal === null }).toEqual({
          gate,
          admissionState,
          through: LAUNCHABLE.includes(admissionState),
        });
      }
    }
  });

  test("a gate that reads the budget or the clock cannot be asked without them", async () => {
    // @ts-expect-error the queue reads the budget
    expect(() => launchable("queue")).toThrow();
    // @ts-expect-error a reservation reads the budget and the clock
    await expect(launchRefusal("reserve", passing)).rejects.toThrow();
    await expect(
      // @ts-expect-error a reservation reads the clock too
      launchRefusal("reserve", { ...passing, restoreRetryAt: NOW }, { budget }),
    ).rejects.toThrow();
    // A gate that reads only the row takes nothing else.
    expect(await launchRefusal("replay", passing)).toBe(null);
  });
});

describe("launchable, the SQL form of a gate", () => {
  let client: PGlite;
  beforeAll(() => {
    client = new PGlite();
  });
  afterAll(() => client.close());

  test("each gate's condition admits exactly the sessions launchRefusal lets through", async () => {
    const db = drizzle(client);
    // The condition judges the backoff on the database's own clock, so the
    // rows stand an hour either side of it.
    const around = Date.now();
    const rows = everySession([
      null,
      new Date(around - 3_600_000),
      new Date(around + 3_600_000),
    ]);
    // A stand-in for `sessions` with the columns the conditions read.
    const standIn = JSON.stringify(
      rows.map((row, at) => ({
        at,
        pod_id: row.podId,
        admission_state: row.admissionState,
        execution_revoked_at: row.executionRevokedAt,
        source_deleted_at: row.sourceDeletedAt,
        takeover_required_at: row.takeoverRequiredAt,
        cost_usd: row.costUsd,
        provider_tokens: row.providerTokens,
        restore_retry_at: row.restoreRetryAt,
        workspace_reclaim_id: row.workspaceReclaimId,
      })),
    );
    for (const gate of GATES) {
      for (const budget of BUDGETS) {
        const answered = await db.execute<{ at: number; through: boolean }>(sql`
          SELECT sessions.at, ${launchable(gate, { budget })} AS through
          FROM jsonb_to_recordset(${standIn}::jsonb) AS sessions (
            at int,
            pod_id text,
            admission_state text,
            execution_revoked_at timestamptz,
            source_deleted_at timestamptz,
            takeover_required_at timestamptz,
            cost_usd numeric(14, 6),
            provider_tokens bigint,
            restore_retry_at timestamptz,
            workspace_reclaim_id text
          )`);
        expect(answered.rows).toHaveLength(rows.length);
        const differing: unknown[] = [];
        for (const { at, through } of answered.rows) {
          const session = rows[at];
          if (session === undefined) throw new Error(`no row ${at}`);
          const { refusal } = await judged(gate, session, budget, new Date());
          if (through !== (refusal === null)) {
            differing.push({ gate, budget, session, sql: through, refusal });
          }
        }
        expect(differing).toEqual([]);
      }
    }
  });
});
