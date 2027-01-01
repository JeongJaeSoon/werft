// Test fixtures only: sessions with their first input, for tests that drive
// a worker gateway.
import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { AcceptSessionInput, WorkerGateway } from "@werft-ai/platform";
import { asc, eq } from "drizzle-orm";
import {
  createPostgresSessionControl,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import {
  events,
  executions,
  receipts,
  sessions,
  unassignedSessions,
} from "../schema.ts";
import { availableActions } from "../sessions/available-actions.ts";
import { createPostgresSessionUnitOfWork as createUnitOfWorkWith } from "../sessions/postgres-unit-of-work.ts";
import { settleStatus } from "../sessions/session-events.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { type TestWorker, workerOf } from "./gateway.ts";
import { launchSession } from "./launches.ts";
import { fixtureRelease, TEST_MODEL, testSessionCatalog } from "./spec-pins.ts";
import { testBox } from "./web-address-key.ts";

/** Whether a start_fresh decision would be taken on the session now. */
export async function startFreshAvailable(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!session) return false;
  const read = await availableActions(tx, session, 0, null);
  return read.start_fresh_available === true;
}

/**
 * For a test that writes a turn itself: the session then reads as its turns
 * say, as after every write of the product's own.
 */
export const settleSession = (db: Database, sessionId: string) =>
  db.transaction((tx) => settleStatus(tx, { sessionId, now: new Date() }));

export type PartitionedSession = {
  sessionId: string;
  ownerId: string;
  partition: string;
};

const LIMITS = { storageLimitBytes: 1e15 };
const SAMPLE_APP = {
  id: "sample-app",
  url: "https://example.invalid/app.git",
  branch: "main",
};

/**
 * A catalog whose connection offers `models`, listing the repository a
 * `queuedSession` names. Its settings generation is past any the database
 * holds: only a host that has read the settings gives a session up.
 */
export function sampleAppCatalog(models: readonly string[]) {
  return testSessionCatalog({
    models,
    repositories: {
      [SAMPLE_APP.id]: {
        url: SAMPLE_APP.url,
        branch: SAMPLE_APP.branch,
        auth: { kind: "github_app", registered: true },
      },
    },
    settings_generation: Number.MAX_SAFE_INTEGER,
  });
}

/**
 * A session with its first input, on the test model and the sample app;
 * `input` replaces either or adds what a test needs.
 */
export async function queuedSession(
  db: Database,
  input: Pick<AcceptSessionInput, "principal" | "agentReleaseId"> &
    Partial<AcceptSessionInput>,
): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    model: TEST_MODEL,
    repository: SAMPLE_APP,
    message: "first input",
    ...input,
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

/** Another input to the session from `principal`, accepted. */
export async function sendInput(
  db: Database,
  principal: AcceptSessionInput["principal"],
  sessionId: string,
  message: string,
  of: { undoes?: number } = {},
): Promise<void> {
  const appended = await createUnitOfWorkWith(
    db,
    undefined,
    { continuedSources: async () => null, notices: slackSessionThreadNotices },
    undefined,
    testBox,
  ).appendInputAtomic({
    ...of,
    principal,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

/**
 * `principal` resumes the session, paused over a checkpoint. It is active
 * after, with none, so a later stop leaves it so.
 */
export async function resumedSession(
  db: Database,
  principal: AcceptSessionInput["principal"],
  sessionId: string,
): Promise<void> {
  const [paused] = await db
    .update(sessions)
    .set({ admissionState: "paused", checkpointRevision: 1 })
    .where(eq(sessions.id, sessionId))
    .returning({ revision: sessions.revision });
  if (paused === undefined) throw new Error(`no session ${sessionId}`);
  const resumed = await createPostgresSessionControl(db).resumeAtomic({
    principal,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    expectedRevision: paused.revision,
    now: new Date(),
  });
  if (resumed.outcome !== "accepted") throw new Error(resumed.outcome);
  await db
    .update(sessions)
    .set({ admissionState: "active", checkpointRevision: null })
    .where(eq(sessions.id, sessionId));
}

/** A `queuedSession` of the principal's, on an agent made for it. */
export const firstInput = async (
  db: Database,
  principal: AcceptSessionInput["principal"],
) =>
  queuedSession(db, {
    principal,
    agentReleaseId: await fixtureRelease(
      db,
      principal.actor?.workspaceId ?? undefined,
    ),
  });

/**
 * A launch of the session claimed through `gateway`, and its worker, which
 * announces that it binds its egress trace ID unless told otherwise.
 */
export async function claimLaunch(
  db: Database,
  gateway: WorkerGateway,
  sessionId: string,
  capabilities: WorkerCapabilities = { egress_start_bind: true },
) {
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
      capabilities,
    },
  );
  return { claimed, worker: workerOf(claimed, executionId) };
}

/**
 * The payload of each `agent_release_changed` event of the session, oldest
 * first, with the attempt the move sent away.
 */
export async function releaseMoves(db: Database, sessionId: string) {
  const rows = await db
    .select({ payload: events.payload, attemptId: events.attemptId })
    .from(events)
    .where(eq(events.sessionId, sessionId))
    .orderBy(asc(events.id));
  return rows
    .map(({ payload, attemptId }) => ({
      payload: payload as Record<string, unknown>,
      attemptId,
    }))
    .filter(({ payload }) => payload.subtype === "agent_release_changed");
}

/**
 * A session with its first input, for a new owner, on a partition of its own
 * named after `name`.
 */
export async function newPartitionedSession(
  db: Database,
  name: string,
): Promise<PartitionedSession> {
  const partition = `${name}-${crypto.randomUUID()}`;
  const ownerId = crypto.randomUUID();
  const sessionId = await partitionedSession(db, partition, {
    principal: { ownerId },
  });
  return { sessionId, ownerId, partition };
}

/** Moves the session, and its wait for a worker, to `partition`. */
export async function moveToPartition(
  db: Database,
  sessionId: string,
  partition: string,
): Promise<void> {
  await db
    .update(sessions)
    .set({ partition })
    .where(eq(sessions.id, sessionId));
  await db
    .update(unassignedSessions)
    .set({ partition })
    .where(eq(unassignedSessions.sessionId, sessionId));
}

/**
 * A `queuedSession` on `partition`, on the shared fixture release unless
 * `input` names another.
 */
export async function partitionedSession(
  db: Database,
  partition: string,
  input: Pick<AcceptSessionInput, "principal"> & Partial<AcceptSessionInput>,
): Promise<string> {
  const sessionId = await queuedSession(db, {
    ...input,
    agentReleaseId: input.agentReleaseId ?? (await fixtureRelease(db)),
  });
  await moveToPartition(db, sessionId, partition);
  return sessionId;
}

export async function sessionRow(db: Database, id: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!row) throw new Error("session vanished");
  return row;
}

export async function receiptRow(db: Database, id: string) {
  const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
  if (!row) throw new Error("receipt vanished");
  return row;
}

export async function executionRow(db: Database, id: string) {
  const [row] = await db.select().from(executions).where(eq(executions.id, id));
  if (!row) throw new Error("execution vanished");
  return row;
}

/**
 * A session with its first input, bound to a launch its worker claimed.
 * `claim.before` runs on the session before the claim, and
 * `claim.capabilities` is what the worker announces with it.
 */
export async function claimedSession(
  db: Database,
  gateway: WorkerGateway,
  principal: AcceptSessionInput["principal"],
  claim: SessionClaim = {},
): Promise<TestWorker & { sessionId: string }> {
  const { claimed: _, ...worker } = await sessionClaim(
    db,
    gateway,
    principal,
    claim,
  );
  return worker;
}

type SessionClaim = {
  capabilities?: WorkerCapabilities;
  before?: (sessionId: string) => Promise<unknown>;
};

/** As `claimedSession`, with what the claim answered beside the worker. */
export async function sessionClaim(
  db: Database,
  gateway: WorkerGateway,
  principal: AcceptSessionInput["principal"],
  claim: SessionClaim = {},
): Promise<
  TestWorker & {
    sessionId: string;
    claimed: Awaited<ReturnType<WorkerGateway["bootstrapClaim"]>>;
  }
> {
  const sessionId = await firstInput(db, principal);
  await claim.before?.(sessionId);
  const { claimed, worker } = await claimLaunch(
    db,
    gateway,
    sessionId,
    claim.capabilities,
  );
  return { sessionId, claimed, ...worker };
}
