import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import { and, eq, inArray, min, notInArray, sql } from "drizzle-orm";
import {
  lockSessionWriter,
  type SessionWrite,
} from "../access-control/index.ts";
import {
  BindingMoved,
  controlReplay,
  findIdempotent,
  type IdempotencyScope,
  lockIdempotencyScope,
} from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  receipts,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { leftUnknown } from "./status-sets.ts";

export type ControlStageMeasure = <T>(
  stage: string,
  work: () => Promise<T>,
) => Promise<T>;

/**
 * The turn a control receipt reports as unconfirmed: the earliest one whose
 * outcome is unknown, from this exit or from one the session was already
 * recovering from. Null when every turn has a known outcome, or the session
 * went on without it.
 */
export async function earliestUnknownTurn(
  tx: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ sequence: min(turns.sequence) })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.status, "outcome_unknown"),
        sql`NOT ${leftUnknown('"turns"')}`,
      ),
    );
  return row?.sequence === null || row?.sequence === undefined
    ? null
    : String(row.sequence);
}

/**
 * The answer to a stop pressed again on a closed session whose worker is not
 * yet seen gone: the receipt that waits on it. Undefined once it settled.
 */
export async function endingReplay(tx: Database, sessionId: string) {
  const [open] = await tx
    .select({ id: receipts.id, status: receipts.status })
    .from(receipts)
    .where(
      and(
        inArray(receipts.operation, ["terminate", "close"]),
        inArray(receipts.status, ["accepted", "unknown"]),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    )
    .limit(1);
  return (
    open && {
      outcome: "replayed" as const,
      response: { receipt_id: open.id, receipt_status: open.status },
    }
  );
}

/**
 * The claimed attempt still holding the binding, if any: only it can drain
 * for a pause or close. A launch reserved and not yet claimed never will be
 * now — claims take active sessions only — and an attempt that ended is on
 * its way out anyway.
 */
export async function liveDrainer(
  tx: Database,
  executionId: string | null,
): Promise<{ id: string } | undefined> {
  if (executionId === null) return undefined;
  const [drainer] = await tx
    .select({ id: attempts.id })
    .from(workerLaunches)
    .innerJoin(attempts, eq(attempts.id, workerLaunches.claimedAttemptId))
    .where(
      and(
        eq(workerLaunches.executionId, executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
      ),
    )
    .limit(1);
  return drainer;
}

/**
 * Lock order is launch, then session, as confirmExecutionGone takes them.
 * The launch is known only from the session row, so it is read unlocked
 * first; if the binding moved while the launch lock was taken, the caller
 * starts the transaction over rather than locking the new launch out of
 * order. The session row lock serializes this against every other control
 * and against the gateway paths, which lock the session before the attempt;
 * no attempt row is locked here, so the order holds.
 */
export async function lockSessionForControl(
  tx: Database,
  // No owner for an operator command, which acts on any session.
  input: {
    sessionId: string;
    ownerId?: string;
    attempt: number;
    measure?: ControlStageMeasure;
  },
) {
  const measure = input.measure ?? (async (_stage, work) => work());
  const owned = and(
    eq(sessions.id, input.sessionId),
    input.ownerId === undefined
      ? undefined
      : eq(sessions.ownerId, input.ownerId),
  );
  const [peek] = await measure("session_binding_peek_ms", () =>
    tx
      .select({ executionId: sessions.executionId })
      .from(sessions)
      .where(owned)
      .limit(1),
  );
  if (peek?.executionId) {
    const executionId = peek.executionId;
    await measure("launch_lock_ms", () =>
      tx
        .select({ executionId: workerLaunches.executionId })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, executionId))
        .limit(1)
        .for("update"),
    );
  }
  const [session] = await measure("session_lock_ms", () =>
    tx.select().from(sessions).where(owned).limit(1).for("update"),
  );
  if (!session) return null;
  if (session.executionId !== (peek?.executionId ?? null)) {
    throw new BindingMoved(input.sessionId, input.attempt);
  }
  return session;
}

/**
 * Waiting for the session lock is real time; an append that held it
 * committed rows stamped after the caller read its clock, and this
 * transaction's stamps must not fall before them. Same rule as the gateway
 * paths: caller clock plus the wait, so injected clocks hold.
 */
export function controlClock(callerNow: Date, startedAt: number): Date {
  return new Date(callerNow.getTime() + Math.max(0, Date.now() - startedAt));
}

/**
 * How an owner's control on a session opens: the idempotency scope and a
 * replay of its key, the session row (`scope.resource`) under
 * lockSessionForControl, whoever asks judged again under it, the clock, and
 * the refusals every control shares. `done` is the result to return as it is.
 */
export async function openControl(
  tx: Database,
  attempt: number,
  scope: IdempotencyScope,
  write: SessionWrite,
  input: {
    payloadHash: string;
    // null: the caller pins the decision some other way.
    expectedRevision: number | null;
    now: Date;
    startedAt: number;
    measure?: ControlStageMeasure;
  },
): Promise<
  | {
      done:
        | NonNullable<ReturnType<typeof controlReplay>>
        | { outcome: "not_found" | "actor_inactive" | "view_only" }
        | { outcome: "rejected"; admissionState: "closed" }
        | { outcome: "revision_conflict"; currentRevision: number };
    }
  | { session: typeof sessions.$inferSelect; now: Date }
> {
  const measure = input.measure ?? (async (_stage, work) => work());
  await measure("idempotency_lock_ms", () => lockIdempotencyScope(tx, scope));
  const existing = await measure("idempotency_lookup_ms", () =>
    findIdempotent(tx, scope),
  );
  const replay = controlReplay(existing, input.payloadHash);
  if (replay) return { done: replay };
  const writer = await measure("requester_lock_ms", () =>
    lockSessionWriter(tx, write),
  );
  const session = await lockSessionForControl(tx, {
    sessionId: scope.resource,
    ownerId: scope.principal,
    attempt,
    ...(input.measure ? { measure: input.measure } : {}),
  });
  if (!session) return { done: { outcome: "not_found" } };
  const refused = await measure("requester_judge_ms", () =>
    writer.refusal(session),
  );
  if (refused !== null) return { done: { outcome: refused } };
  const now = controlClock(input.now, input.startedAt);
  if (session.admissionState === "closed") {
    return { done: { outcome: "rejected", admissionState: "closed" } };
  }
  if (
    input.expectedRevision !== null &&
    session.revision !== input.expectedRevision
  ) {
    return {
      done: {
        outcome: "revision_conflict",
        currentRevision: session.revision,
      },
    };
  }
  return { session, now };
}
