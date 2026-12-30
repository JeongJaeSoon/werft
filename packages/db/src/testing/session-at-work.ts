import { randomUUID } from "node:crypto";
import type { SessionId } from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  egressClientAddressOf,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { and, eq, max, sql } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresPendingRequests,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  checkpoints,
  pendingRequests,
  queueMessages,
  sessions,
  turns,
  unassignedSessions,
  workerCredentials,
} from "../schema.ts";
import { enqueueWithin } from "../sessions/enqueue.ts";
import { confirmExecutionGone } from "./launches.ts";
import { databasePolicy } from "./policy.ts";
import { claimedSession, claimLaunch, sendInput } from "./sessions.ts";

// A session at work through its gateway, and what is sent to it by a person
// and by no one: the scenes of work that a person stopped or refused.

export type Worker = Pick<
  Awaited<ReturnType<typeof claimedSession>>,
  "principal" | "scope" | "executionId" | "sessionId"
>;
export type Running = Worker & { turnId: string };

/** An input of a routine's, as it is stored. */
export const BY_ROUTINE = {
  requesterKind: "routine",
  requesterId: randomUUID(),
  requesterAuth: { method: "routine" },
  sentByPerson: false,
} as const;

export const AT_REST = {
  admission: "active",
  status: "idle",
  listed: false,
} as const;

export function sessionAtWork(
  at: () => { db: Database; gateway: WorkerGateway; owner: Caller },
) {
  const BINDS = { egress_start_bind: true } as const;

  async function bind(attemptId: string) {
    const [credential] = await at()
      .db.select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    const address = egressClientAddressOf("10.0.3.2");
    if (!credential || !address) throw new Error("no credential to bind");
    await createPostgresEgressForwardBinding(at().db).start({
      tokenHash: credential.tokenHash,
      client: address,
    });
  }

  const handed = async (worker: Worker) =>
    (await at().gateway.nextInput(worker.principal, worker.scope)).input ??
    null;

  async function takesTurn(
    worker: Worker,
  ): Promise<Running & { message: string }> {
    const input = await handed(worker);
    if (!input) throw new Error("no input delivered");
    return { ...worker, turnId: input.turn_id, message: input.message };
  }

  async function running(): Promise<Running> {
    const worker = await claimedSession(at().db, at().gateway, at().owner, {
      capabilities: BINDS,
    });
    await bind(worker.scope.attempt_id);
    return takesTurn(worker);
  }

  async function nextWorker(sessionId: string): Promise<Worker> {
    const { worker } = await claimLaunch(at().db, at().gateway, sessionId);
    await bind(worker.scope.attempt_id);
    return { ...worker, sessionId };
  }

  async function asks(worker: Running) {
    const requestId = `req_${randomUUID()}`;
    await at().gateway.registerPending(worker.principal, {
      ...worker.scope,
      turn_id: worker.turnId,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: {
        kind: "permission",
        tool: "Bash",
        input: { command: "rm -rf build" },
      },
    });
    return requestId;
  }

  const answers = (
    worker: Worker,
    requestId: string,
    decision: "allow" | "deny",
  ) =>
    createPendingRequestService({
      authorization: databasePolicy(at().db),
      store: createPostgresPendingRequests(at().db),
    }).answer(at().owner, worker.sessionId, {
      idempotencyKey: randomUUID(),
      body: { request_id: requestId, kind: "permission", decision },
    });

  const denies = (worker: Worker, requestId: string) =>
    answers(worker, requestId, "deny");

  async function ends(worker: Running, reason = "interrupted") {
    const [saved] = await at()
      .db.select({ revision: sessions.checkpointRevision })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    const revision = (saved?.revision ?? -1) + 1;
    await at().gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: worker.turnId,
      finalize_key: `${worker.scope.attempt_id}:${worker.turnId}`,
      final_source_sequence: 0,
      terminal: { status: "interrupted", reason, result: null, usage: null },
      ...(reason === "interrupted_before_input"
        ? { checkpoint: null }
        : {
            checkpoint: {
              revision,
              manifest_ref: `manifests/${revision}.json`,
              manifest_sha256: "c".repeat(64),
            },
          }),
    });
  }

  /** As a wait, a bot or a notice sends one: signed in as no one. */
  const noOneSends = (sessionId: string, message: string) => {
    const { webSessionId: _, ...actor } = at().owner.actor ?? { userId: "" };
    return sendInput(
      at().db,
      { ...at().owner, actor } as Caller,
      sessionId,
      message,
    );
  };

  /** An input stored as `values` say who sent it. */
  const sends = (
    sessionId: string,
    message: string,
    values: Partial<typeof turns.$inferInsert>,
  ) =>
    at().db.transaction(async (tx) => {
      const [last] = await tx
        .select({ sequence: max(turns.sequence) })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      const [turn] = await tx
        .insert(turns)
        .values({
          sessionId,
          sequence: (last?.sequence ?? 0) + 1,
          message,
          status: "queued",
          ...values,
        })
        .returning({ id: turns.id });
      if (!turn) throw new Error("no turn");
      await enqueueWithin(tx, {
        sessionId: sessionId as SessionId,
        turnId: turn.id,
        payload: { message },
      });
    });

  const turnsOf = (sessionId: string) =>
    at()
      .db.select({
        message: turns.message,
        status: turns.status,
        reason: turns.terminalReason,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(turns.sequence);

  const queued = async (sessionId: string) =>
    (await turnsOf(sessionId))
      .filter((turn) => turn.status === "queued")
      .map((turn) => turn.message);

  const setAside = async (sessionId: string) =>
    (await turnsOf(sessionId))
      .filter((turn) => turn.reason === "taken_along")
      .map((turn) => turn.message);

  async function standing(sessionId: string) {
    const [row] = await at()
      .db.select({
        admission: sessions.admissionState,
        status: sessions.status,
        listed: unassignedSessions.sessionId,
      })
      .from(sessions)
      .leftJoin(
        unassignedSessions,
        eq(unassignedSessions.sessionId, sessions.id),
      )
      .where(eq(sessions.id, sessionId));
    return { ...row, listed: row?.listed != null };
  }

  /** Leaves the turn's request open for an answer, its session active. */
  async function parks(worker: Running, requestId: string) {
    const [turn] = await at()
      .db.update(turns)
      .set({
        status: "interrupted",
        endedAt: sql`now()`,
        terminalReason: "input_wait_parked",
      })
      .where(
        and(
          eq(turns.sessionId, worker.sessionId),
          eq(turns.sequence, Number(worker.turnId)),
        ),
      )
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await at()
      .db.update(pendingRequests)
      .set({ parkedAt: sql`now()` })
      .where(eq(pendingRequests.requestId, requestId));
    await at()
      .db.delete(queueMessages)
      .where(eq(queueMessages.turnId, turn.id));
    const [saved] = await at()
      .db.select({ revision: sessions.checkpointRevision })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    const before = saved?.revision ?? null;
    const revision = (before ?? -1) + 1;
    await at().db.execute(sql`SET session_replication_role = replica`);
    await at()
      .db.insert(checkpoints)
      .values({
        sessionId: worker.sessionId,
        revision,
        manifestRef: `manifests/${worker.sessionId}/${revision}`,
        manifestSha256: "c".repeat(64),
        parentRevision: before,
        turnId: turn.id,
      });
    await at().db.execute(sql`SET session_replication_role = origin`);
    await at()
      .db.update(sessions)
      .set({ checkpointRevision: revision })
      .where(eq(sessions.id, worker.sessionId));
  }

  /** The ways a worker at work goes before its turn ended. */
  const goes = {
    "with no word": (worker: Worker) =>
      confirmExecutionGone(at().db, worker.executionId),
    "having lost its lease": async (worker: Worker) => {
      await at()
        .db.update(attempts)
        .set({ leaseExpiresAt: fromDbNow(-1_000) })
        .where(eq(attempts.id, worker.scope.attempt_id));
      await createPostgresWorkerUnitOfWork(at().db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
        endReason: WORKER_LEASE_LOST_END_REASON,
      });
    },
  };

  return {
    bind,
    goes,
    handed,
    takesTurn,
    running,
    nextWorker,
    asks,
    answers,
    denies,
    ends,
    noOneSends,
    parks,
    sends,
    turnsOf,
    queued,
    setAside,
    standing,
  };
}
