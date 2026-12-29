import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  TERMINAL_TURN_STATUS_VALUES,
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_STATUS_VALUES,
} from "@werft-ai/contracts";
import {
  type EgressPurpose,
  hashWorkerToken,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import { attempts, sessions, turns, workerCredentials } from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { attemptMayCallProvider } from "./attempt-may-call.ts";
import { createPostgresEgressForwardRead } from "./egress-forward.ts";
import {
  egressTurnStopped,
  type LastHandedTurn,
  parseLastHandedTurn,
} from "./egress-turn.ts";

/** Not turn statuses: one added later, a case slip, nothing at all. */
const UNKNOWN_STATUSES = ["paused", "Interrupted", ""];

const PURPOSES: EgressPurpose[] = [
  "provider",
  "repository",
  "object_store",
  "mcp",
  "packages",
];

describe("egressTurnStopped, every case", () => {
  // The statuses a person's stop leaves on the turn, and the reason that
  // marks an emergency stop's, an agent deletion's or a hiding's `failed`;
  // everything else is not a stop.
  const stoppedStatuses = new Set(["interrupted", "cancelled"]);
  const knownStatuses = new Set<string>(TURN_STATUS_VALUES);
  const stops: readonly (string | null)[] = [
    TURN_EMERGENCY_STOPPED_REASON,
    TURN_AGENT_DELETED_REASON,
    TURN_CONVERSATION_HIDDEN_REASON,
  ];
  const reasons = [null, ...stops, "error"];
  const cells: { purpose: EgressPurpose; turn: LastHandedTurn }[] = [];
  for (const purpose of PURPOSES) {
    cells.push({ purpose, turn: null });
    for (const status of [...TURN_STATUS_VALUES, ...UNKNOWN_STATUSES]) {
      for (const terminalReason of reasons) {
        for (const stopAccepted of [false, true]) {
          cells.push({
            purpose,
            turn: { status, terminalReason, stopAccepted },
          });
        }
      }
    }
  }

  test("the cells cover every purpose, status, reason and accepted stop", () => {
    expect(cells).toHaveLength(
      PURPOSES.length *
        (1 +
          (TURN_STATUS_VALUES.length + UNKNOWN_STATUSES.length) *
            reasons.length *
            2),
    );
  });

  test.each(cells.map((cell) => [JSON.stringify(cell), cell] as const))(
    "%s",
    (_, { purpose, turn }) => {
      const expected =
        // E3: the checkpoint and transcript of a stopped turn go out here.
        purpose !== "object_store" &&
        // Before its first turn an attempt has stopped nothing.
        turn !== null &&
        // E1: a stop accepted, settled or not, or the turn it left.
        (turn.stopAccepted ||
          stoppedStatuses.has(turn.status) ||
          // A status the check does not know is not known to be no stop.
          !knownStatuses.has(turn.status) ||
          (turn.status === "failed" && stops.includes(turn.terminalReason)));
      expect(egressTurnStopped(purpose, turn)).toBe(expected);
    },
  );

  test("a status the check does not know refuses every route but the object store", () => {
    for (const status of UNKNOWN_STATUSES) {
      for (const terminalReason of reasons) {
        const turn = { status, terminalReason, stopAccepted: false };
        for (const purpose of PURPOSES) {
          expect(egressTurnStopped(purpose, turn)).toBe(
            purpose !== "object_store",
          );
        }
      }
    }
  });

  test("a turn row read but not understood is refused, unlike no turn at all", () => {
    expect(parseLastHandedTurn(null)).toBeNull();
    for (const value of [{}, { status: 7 }, 42, "[]", JSON.stringify({})]) {
      const turn = parseLastHandedTurn(value);
      expect(turn).not.toBeNull();
      expect(egressTurnStopped("provider", turn)).toBe(true);
      expect(egressTurnStopped("object_store", turn)).toBe(false);
    }
    expect(
      parseLastHandedTurn(
        JSON.stringify({
          status: "running",
          terminal_reason: null,
          stop_accepted: false,
        }),
      ),
    ).toEqual({ status: "running", terminalReason: null, stopAccepted: false });
  });

  test("E6: a turn that ended on its own leaves the calls between turns alone", () => {
    for (const status of TERMINAL_TURN_STATUS_VALUES) {
      if (stoppedStatuses.has(status)) continue;
      const turn = { status, terminalReason: "error", stopAccepted: false };
      for (const purpose of PURPOSES) {
        expect(egressTurnStopped(purpose, turn)).toBe(false);
      }
    }
  });
});

const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

/**
 * A session with its first input, claimed, and the egress check for the
 * tokens its claim handed out.
 */
async function claimed() {
  const { sessionId, ownerId } = await newPartitionedSession(db, "egress-turn");
  const owner = testCaller(ownerId);
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
    },
  );
  const tokens: Partial<Record<EgressPurpose, string>> = {
    provider: claim.runtime_config.provider.auth.token,
    object_store: claim.object_store.access.token,
  };
  const repository = claim.workspace.repository?.access?.token;
  if (repository !== undefined) tokens.repository = repository;
  const packages = claim.packages?.access.token;
  if (packages !== undefined) tokens.packages = packages;
  // The claim of a session with no MCP server of the workspace's issues none.
  const mcp = crypto.randomUUID();
  tokens.mcp = mcp;
  await db.insert(workerCredentials).values({
    tokenHash: hashWorkerToken(mcp),
    attemptId: claim.attempt_id,
    purpose: "mcp",
    binding: "test",
    expiresAt: new Date(Date.now() + 60_000),
  });
  const work = createPostgresWorkerUnitOfWork(db);
  const check = async (purpose: EgressPurpose) => {
    const token = tokens[purpose];
    if (token === undefined) throw new Error(`no ${purpose} token`);
    const result = await work.authorizeEgressAtomic({
      tokenHash: hashWorkerToken(token),
      purpose,
    });
    return result.outcome;
  };
  return { sessionId, owner, check, ...workerOf(claim, executionId) };
}

async function nextTurn(worker: Awaited<ReturnType<typeof claimed>>) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return next.input.turn_id;
}

describe("the egress check on a stopped turn (PGlite)", () => {
  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema });
    gateway = testWorkerGateway(db, CATALOG, {
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
      },
    });
  });

  afterEach(async () => {
    await client.close();
  });

  test("refuses after an accepted interrupt until the attempt is handed its next turn", async () => {
    const worker = await claimed();
    const { check } = worker;
    const OWNER = worker.owner;
    // Before its first turn: nothing stopped.
    expect(await check("provider")).toBe("ok");
    const firstTurn = await nextTurn(worker);
    expect(await check("provider")).toBe("ok");

    const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: firstTurn,
    });
    expect(accepted.outcome).toBe("accepted");
    // The turn still runs; the accepted stop is what refuses.
    expect(await check("provider")).toBe("turn_stopped");
    expect(await check("repository")).toBe("turn_stopped");
    expect(await check("object_store")).toBe("ok");

    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: firstTurn,
      finalize_key: `${worker.scope.attempt_id}:${firstTurn}`,
      final_source_sequence: 0,
      terminal: {
        status: "interrupted",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${worker.sessionId}/0`,
        manifest_sha256: "c".repeat(64),
      },
    });
    const [ended] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    expect(ended?.status).toBe("interrupted");
    // Settled, and the turn it left still refuses: no call between turns.
    expect(await check("provider")).toBe("turn_stopped");
    expect(await check("object_store")).toBe("ok");

    // E2: the same attempt's next turn goes out again.
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: OWNER,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "go on",
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
    expect(await nextTurn(worker)).toBe("2");
    expect(await check("provider")).toBe("ok");
    expect(await check("repository")).toBe("ok");
  });

  test("an accepted interrupt still refuses once the turn's worker finalized it failed, until the next turn", async () => {
    const worker = await claimed();
    const firstTurn = await nextTurn(worker);
    const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: worker.owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: firstTurn,
    });
    expect(accepted.outcome).toBe("accepted");
    // The worker never saw the stop and ended the turn on the refusal.
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: firstTurn,
      finalize_key: `${worker.scope.attempt_id}:${firstTurn}`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: "api_error",
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    const [ended] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    expect(ended?.status).toBe("failed");
    expect(await worker.check("provider")).toBe("turn_stopped");
    expect(await worker.check("repository")).toBe("turn_stopped");

    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: worker.owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "go on",
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
    expect(await nextTurn(worker)).toBe("2");
    expect(await worker.check("provider")).toBe("ok");
  });

  test("an emergency stop's turn refuses, a turn that failed on its own does not", async () => {
    const worker = await claimedForTurn();
    const stop = (terminalReason: string) =>
      db
        .update(turns)
        .set({ status: "failed", terminalReason, endedAt: new Date() })
        .where(eq(turns.sessionId, worker.sessionId));
    await stop("error");
    expect(await worker.check("provider")).toBe("ok");
    await stop(TURN_EMERGENCY_STOPPED_REASON);
    expect(await worker.check("provider")).toBe("turn_stopped");
    expect(await worker.check("object_store")).toBe("ok");
  });

  test("E6: after a turn that completed or whose outcome is unknown, the same attempt's calls between turns go out", async () => {
    const worker = await claimedForTurn();
    for (const status of ["completed", "outcome_unknown"]) {
      await db
        .update(turns)
        .set({ status, terminalReason: null, endedAt: new Date() })
        .where(eq(turns.sessionId, worker.sessionId));
      expect(await worker.check("provider")).toBe("ok");
      expect(await worker.check("repository")).toBe("ok");
    }
  });

  test("a turn status the check does not know refuses, on both checks", async () => {
    const worker = await claimedForTurn();
    await db
      .update(turns)
      .set({ status: "paused" })
      .where(eq(turns.sessionId, worker.sessionId));
    expect(await worker.check("provider")).toBe("turn_stopped");
    expect(await worker.check("repository")).toBe("turn_stopped");
    expect(await worker.check("object_store")).toBe("ok");
    // Back to `allocated`, which only the locked check answers.
    await db
      .update(attempts)
      .set({ state: "allocated" })
      .where(eq(attempts.id, worker.scope.attempt_id));
    expect(await worker.check("provider")).toBe("turn_stopped");
  });

  test("a fence refusal comes first: a stopped turn of a lapsed lease is lease_expired", async () => {
    const worker = await claimedForTurn();
    await db
      .update(turns)
      .set({ status: "cancelled", endedAt: new Date() })
      .where(eq(turns.sessionId, worker.sessionId));
    expect(await worker.check("provider")).toBe("turn_stopped");
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(attempts.id, worker.scope.attempt_id));
    expect(await worker.check("provider")).toBe("lease_expired");
    await db
      .update(sessions)
      .set({ leaseEpoch: worker.scope.lease_epoch + 1 })
      .where(eq(sessions.id, worker.sessionId));
    expect(await worker.check("provider")).toBe("stale_epoch");
  });

  test.each(["running", "completed"])(
    "[보안] a session stopped for good refuses every call but the object store's, its last turn %s",
    async (status) => {
      const worker = await claimedForTurn();
      const all = async () =>
        Object.fromEntries(
          await Promise.all(
            PURPOSES.map(async (p) => [p, await worker.check(p)] as const),
          ),
        );
      await db
        .update(turns)
        .set({
          status,
          ...(status === "running" ? {} : { endedAt: new Date() }),
        })
        .where(eq(turns.sessionId, worker.sessionId));
      expect(new Set(Object.values(await all()))).toEqual(new Set(["ok"]));
      await db
        .update(sessions)
        .set({ sourceDeletedAt: new Date() })
        .where(eq(sessions.id, worker.sessionId));
      const refused = {
        provider: "turn_stopped",
        repository: "turn_stopped",
        object_store: "ok",
        mcp: "turn_stopped",
        packages: "turn_stopped",
      } as const;
      expect(await all()).toEqual(refused);
      // Back to `allocated`, which only the locked check answers.
      for (const purpose of PURPOSES) {
        await db
          .update(attempts)
          .set({ state: "allocated" })
          .where(eq(attempts.id, worker.scope.attempt_id));
        expect(await worker.check(purpose)).toBe(refused[purpose]);
      }
    },
  );

  test.each([
    ["running", false],
    ["needs_input", false],
    ["completed", true],
    ["outcome_unknown", true],
  ] as const)(
    "[보안] a worker that is to save and go, its last turn %s, is refused every call but the object store's: %s",
    async (status, stops) => {
      const worker = await claimedForTurn();
      const attempt = eq(attempts.id, worker.scope.attempt_id);
      await db
        .update(turns)
        .set({
          status,
          ...(stops ? { endedAt: new Date() } : {}),
        })
        .where(eq(turns.sessionId, worker.sessionId));
      const report = { tokenHash: hashWorkerToken(crypto.randomUUID()) };
      await db.insert(workerCredentials).values({
        ...report,
        attemptId: worker.scope.attempt_id,
        purpose: "egress_report",
        binding: "test",
        expiresAt: new Date(Date.now() + 60_000),
      });
      // Each check that answers a call: with and without the row lock, the
      // one for an allowed address and the one for the model.
      const refusedNow = async () => {
        const refused: string[] = [];
        for (const state of ["allocated", "starting"] as const) {
          for (const purpose of PURPOSES) {
            await db.update(attempts).set({ state }).where(attempt);
            const outcome = await worker.check(purpose);
            if (outcome !== "ok") refused.push(`${purpose}: ${outcome}`);
          }
        }
        const forward =
          await createPostgresEgressForwardRead(db).identity(report);
        if (forward?.stopped) refused.push("forward");
        const at = {
          sessionId: worker.sessionId,
          attemptId: worker.scope.attempt_id,
        };
        if (!(await attemptMayCallProvider(db, at))) refused.push("model");
        return refused;
      };
      expect(await refusedNow()).toEqual([]);
      await db.update(attempts).set({ stopAskedAt: new Date() }).where(attempt);
      const calls = ["provider", "repository", "mcp", "packages"].map(
        (purpose) => `${purpose}: turn_stopped`,
      );
      expect(await refusedNow()).toEqual(
        stops ? [...calls, ...calls, "forward", "model"] : [],
      );
      // Whoever asked may ask again.
      await db.update(attempts).set({ stopAskedAt: null }).where(attempt);
      expect(await refusedNow()).toEqual([]);
    },
  );

  test("the check under the row lock judges the turn the same way", async () => {
    const worker = await claimedForTurn();
    await db
      .update(turns)
      .set({ status: "interrupted", endedAt: new Date() })
      .where(eq(turns.sessionId, worker.sessionId));
    // Back to `allocated`, which only the locked check answers.
    await db
      .update(attempts)
      .set({ state: "allocated" })
      .where(
        and(
          eq(attempts.id, worker.scope.attempt_id),
          eq(attempts.sessionId, worker.sessionId),
        ),
      );
    expect(await worker.check("provider")).toBe("turn_stopped");
    // The claim replay is closed as before, the refusal notwithstanding.
    const [locked] = await db
      .select({ state: attempts.state })
      .from(attempts)
      .where(eq(attempts.id, worker.scope.attempt_id));
    expect(locked?.state).toBe("starting");
    expect(await worker.check("object_store")).toBe("ok");
  });
});

/** A claimed session running its first turn. */
async function claimedForTurn() {
  const worker = await claimed();
  await nextTurn(worker);
  return worker;
}
