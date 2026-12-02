import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { RegisterPendingRequest } from "@werft-ai/contracts";
import {
  type Caller,
  callerLimitedError,
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type TimedParkSettings,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "./access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import { queuePushFollowUps } from "./action/push-follow-ups.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentCallerLimits,
  agentReleases,
  agentUsage,
  authzDecisions,
  pendingRequests,
  permissionGrants,
  receipts,
  sessions,
  turns,
} from "./schema.ts";
import { createPostgresSessionControl } from "./sessions/control-unit-of-work.ts";
import { closeParkedGroup } from "./sessions/parked-group.ts";
import { createPostgresWorkerPendingStore } from "./sessions/pending-control.ts";
import {
  createPostgresPendingRequests,
  parkTurnRequests,
} from "./sessions/pending-requests.ts";
import { createPostgresSessionUnitOfWork } from "./sessions/postgres-unit-of-work.ts";
import { parkDueRequests } from "./sessions/timed-park.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { testWorkerGateway, workerOf } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { person } from "./testing/people.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

// A turn the platform queues to carry another on (a parked turn going on, a
// push's follow-up, an input run again by start_fresh) is refused when a
// caller limit set since would refuse an input from that turn's requester
// now: no turn, and what set it off fails with an input refusal's words.

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {},
});
const HASH = "a".repeat(64);
const CHANNEL = "C0OPS";
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const TIMED_PARK: TimedParkSettings = {
  parkAfterMs: 300_000,
  parkedTtlMs: 604_800_000,
};
// What the requester of an input hears when the limit refuses it.
const INPUT_REFUSAL = callerLimitedError("tool");

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

const policy = () => {
  const store = db as unknown as Database;
  return createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(store),
    agents: createDatabaseAgentAuthority(store),
    sessions: createPostgresSessionShareStore(store),
  });
};

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    authorization: createAuthorizationPolicy(),
  });
});

afterEach(async () => {
  await client.close();
});

/**
 * A workspace admin's session of the workspace's agent, started from
 * CHANNEL and claimed, whose first turn asks to run Bash. Nothing is
 * answered yet.
 */
async function askingSession(timedPark?: TimedParkSettings) {
  const workspaceId = crypto.randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  await db
    .insert(agentUsage)
    .values({ agentId: release.agentId, workspaceId })
    .onConflictDoNothing();
  const by: Caller = await person(db, workspaceId, "admin");
  await joinFixtureTeam(db, workspaceId, by.actor?.userId ?? "");
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: by,
    callerSubject: {
      ...by.subject,
      surface: { ...by.subject.surface, channel_id: CHANNEL },
    },
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId: releaseId,
    model: TEST_MODEL,
    repository: "none",
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
    },
  );
  const { principal, scope } = workerOf(claimed, executionId);
  const registering =
    timedPark === undefined
      ? gateway
      : testWorkerGateway(db, CATALOG, {
          pending: createPostgresWorkerPendingStore(db),
          options: {
            sessionBudget: { costUsd: 1_000, tokens: null },
            leaseTtlMs: 60_000,
            sleep: async () => {},
            pendingTtlMs: 1_800_000,
            timedPark: async () => timedPark,
          },
        });
  const next = await registering.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const requestId = `req_${crypto.randomUUID()}`;
  const body: RegisterPendingRequest = {
    ...scope,
    turn_id: next.input.turn_id,
    request_id: requestId,
    input_hash: HASH,
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    ...(timedPark === undefined
      ? {}
      : {
          announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
          checkpoint: {
            revision: 0,
            manifest_ref: `sessions/${sessionId}/checkpoints/0000000000/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
            manifest_sha256: "c".repeat(64),
            answers_through: 0,
          },
          timed_park: true as const,
        }),
  };
  await registering.registerPending(principal, body);
  const [asking] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  if (!asking) throw new Error("no turn");
  return {
    sessionId,
    workspaceId,
    requestId,
    by,
    turnRowId: asking.id,
    /** The admin allows the request, as on its card. */
    answer: () =>
      createPendingRequestService({
        authorization: policy(),
        store: createPostgresPendingRequests(db),
      }).answer(by, sessionId, {
        idempotencyKey: crypto.randomUUID(),
        body: { request_id: requestId, kind: "permission", decision: "allow" },
      }),
    /**
     * What a drain park leaves of the asking turn: its request parked, and
     * the checkpoint the turn that carries it on restores.
     */
    park: async () => {
      await db
        .update(pendingRequests)
        .set({ parkedAt: new Date() })
        .where(eq(pendingRequests.requestId, requestId));
      await db
        .update(sessions)
        .set({ checkpointRevision: 1 })
        .where(eq(sessions.id, sessionId));
    },
    /** An agent admin's caller limit on one channel, set after the start. */
    limit: async (toolsDeny: string[], channel = CHANNEL) => {
      await db
        .delete(agentCallerLimits)
        .where(eq(agentCallerLimits.agentId, release.agentId));
      await db.insert(agentCallerLimits).values({
        agentId: release.agentId,
        workspaceId,
        toolsDeny,
        targetKind: "channel",
        channelId: channel,
      });
    },
  };
}

type Asking = Awaited<ReturnType<typeof askingSession>>;

const turnCount = async (sessionId: string) =>
  (await db.select().from(turns).where(eq(turns.sessionId, sessionId))).length;

const grantCount = async (requestId: string) =>
  (
    await db
      .select()
      .from(permissionGrants)
      .where(eq(permissionGrants.requestId, requestId))
  ).length;

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("no session");
  return row;
}

/** The request settled cancelled, its answer's receipt an input refusal. */
async function expectAnswerRefused(asking: Asking) {
  const [row] = await db
    .select({
      settled: pendingRequests.settledOutcome,
      receiptId: pendingRequests.answerReceiptId,
    })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, asking.requestId));
  expect(row?.settled).toBe("cancelled");
  if (!row?.receiptId) throw new Error("the answer kept no receipt");
  await expectReceiptRefused(row.receiptId);
  expect(await grantCount(asking.requestId)).toBe(0);
  await expectRecorded(asking);
}

async function expectReceiptRefused(receiptId: string) {
  const [receipt] = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(eq(receipts.id, receiptId));
  expect(receipt).toEqual({
    status: "failed",
    error: { code: INPUT_REFUSAL.code, message: INPUT_REFUSAL.message },
  });
}

/** The refusal is on record as an input's is, for the turn's requester. */
async function expectRecorded(asking: Asking) {
  const rows = await db
    .select({
      action: authzDecisions.action,
      outcome: authzDecisions.outcome,
      reasonCode: authzDecisions.reasonCode,
      actorUserId: authzDecisions.actorUserId,
    })
    .from(authzDecisions)
    .where(
      and(
        eq(authzDecisions.resourceId, asking.sessionId),
        eq(authzDecisions.reasonCode, "caller_limited"),
      ),
    );
  expect(rows).toEqual([
    {
      action: "session.submit",
      outcome: "deny",
      reasonCode: "caller_limited",
      actorUserId: asking.by.actor?.userId ?? null,
    },
  ]);
}

describe("a parked turn carried on once a caller limit refuses its requester", () => {
  test("after a drain park, the answer does not carry the turn on", async () => {
    const asking = await askingSession();
    await asking.park();
    await asking.limit(["Bash"]);
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(1);
    await expectAnswerRefused(asking);
    // A new input from the same person is refused for the same thing.
    const input = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
      limits: LIMITS,
      principal: asking.by,
      callerSubject: {
        ...asking.by.subject,
        surface: { ...asking.by.subject.surface, channel_id: CHANNEL },
      },
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "again",
    });
    expect(input).toEqual({ outcome: "caller_limited", dimension: "tool" });
  });

  test("after a drain park, with no limit on its channel, the answer carries it on as before", async () => {
    const asking = await askingSession();
    await asking.park();
    await asking.limit(["Bash"], "C0OTHER");
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(2);
    expect(await grantCount(asking.requestId)).toBe(1);
  });

  // The other callers that close a parked group: answers that came while
  // the drain went on, once its execution is gone; an expiry; a resume.
  for (const by of ["execution_gone", "expiry", "resume"] as const) {
    const close = async (asking: Asking) => {
      await asking.answer();
      await asking.park();
      return db.transaction(async (tx) => {
        const [session] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.id, asking.sessionId));
        if (!session) throw new Error("no session");
        return closeParkedGroup(tx as unknown as Database, session, {
          by,
          at: new Date(),
        });
      });
    };

    test(`closed by ${by}: no turn under the limit`, async () => {
      const asking = await askingSession();
      await asking.limit(["Bash"]);
      expect(await close(asking)).toMatchObject({ resumed: false });
      expect(await turnCount(asking.sessionId)).toBe(1);
      await expectAnswerRefused(asking);
    });

    test(`closed by ${by}: the turn goes on without one`, async () => {
      const asking = await askingSession();
      await asking.limit(["Write"]);
      expect(await close(asking)).toMatchObject({ resumed: true });
      expect(await turnCount(asking.sessionId)).toBe(2);
      expect(await grantCount(asking.requestId)).toBe(1);
    });
  }
});

// The resumes the existing "closed by resume" cases skip: they close the
// group on an active session, never through a resume from a person's pause or
// from stopped.
describe("a resume carries a parked turn on", () => {
  const resume = async (asking: Asking, from: "paused" | "stopped") => {
    await asking.answer();
    await asking.park();
    await db
      .update(sessions)
      .set({ admissionState: from, executionId: null, podId: null })
      .where(eq(sessions.id, asking.sessionId));
    return createPostgresSessionControl(db).resumeAtomic({
      principal: asking.by,
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: (await sessionRow(asking.sessionId)).revision,
      now: new Date(),
    });
  };

  for (const from of ["paused", "stopped"] as const) {
    test(`from a person's ${from === "paused" ? "pause" : "stop"}: no turn under the limit, the session still resumes`, async () => {
      const asking = await askingSession();
      await asking.limit(["Bash"]);
      expect((await resume(asking, from)).outcome).toBe("accepted");
      expect(await turnCount(asking.sessionId)).toBe(1);
      await expectAnswerRefused(asking);
    });

    test(`from a person's ${from === "paused" ? "pause" : "stop"}: the turn goes on without one`, async () => {
      const asking = await askingSession();
      await asking.limit(["Write"]);
      expect((await resume(asking, from)).outcome).toBe("accepted");
      expect(await turnCount(asking.sessionId)).toBe(2);
      expect(await grantCount(asking.requestId)).toBe(1);
    });
  }
});

describe("a timed park, timed parks on", () => {
  // The pass parks the due request; the worker's finalize then parks it and
  // leaves the session paused for input.
  async function timedParked() {
    const asking = await askingSession(TIMED_PARK);
    await db
      .update(pendingRequests)
      .set({ parkAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, asking.requestId));
    expect(
      await parkDueRequests(db, { limit: 100, dryRun: false, enabled: true }),
    ).toHaveLength(1);
    await parkTurnRequests(db, {
      sessionId: asking.sessionId,
      turnRowId: asking.turnRowId,
      now: new Date(),
    });
    await db
      .update(sessions)
      .set({ admissionState: "paused", checkpointRevision: 1 })
      .where(eq(sessions.id, asking.sessionId));
    return asking;
  }

  test("the answer does not carry the turn on under the limit", async () => {
    const asking = await timedParked();
    await asking.limit(["Bash"]);
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(1);
    await expectAnswerRefused(asking);
    // As when a cancel took the group away: the pause waits for a person.
    expect((await sessionRow(asking.sessionId)).admissionState).toBe("paused");
  });

  test("without it, the answer carries it on and the session resumes", async () => {
    const asking = await timedParked();
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(2);
    expect((await sessionRow(asking.sessionId)).admissionState).toBe(
      "resuming",
    );
  });
});

describe("a push's follow-up", () => {
  // A push the asking turn's intent made.
  async function pushOf(asking: Asking) {
    const pushRequestId = crypto.randomUUID();
    await client.query("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO push_requests (id, owner_id, session_id, repository_id, checkpoint_revision, git_commit, target_branch, state, requested_by, request_receipt_id)
       VALUES ($1::uuid, $2, $3::uuid, 'repo', 1, repeat('a', 40), 'agent/' || $3::text || '-b' || left(replace($1::text, '-', ''), 12), 'requested', '{}', $1::uuid)`,
      [pushRequestId, asking.workspaceId, asking.sessionId],
    );
    await client.query(
      `INSERT INTO push_intents (id, owner_id, session_id, turn_id, attempt_id, repository_id, target_branch, status, pinned_revision, push_request_id, actor)
       VALUES ($1, $2, $3::uuid, $4, 'att', 'repo', 'agent/b', 'requested', 1, $5, '{}')`,
      [
        crypto.randomUUID(),
        asking.workspaceId,
        asking.sessionId,
        asking.turnRowId,
        pushRequestId,
      ],
    );
    await client.query("SET session_replication_role = origin");
    return pushRequestId;
  }

  const queueNow = (asking: Asking, pushRequestId: string) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      limits: LIMITS,
      principal: { ownerId: asking.workspaceId },
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "A person approved the push.",
      platform: { pushRequestId, decision: "approve" },
    });

  async function queueHeld(asking: Asking, pushRequestId: string) {
    await client.query(
      "INSERT INTO push_follow_ups (push_request_id, session_id, message) VALUES ($1, $2, 'note')",
      [pushRequestId, asking.sessionId],
    );
    return queuePushFollowUps(db, {
      session: await sessionRow(asking.sessionId),
    });
  }

  test("queued at once: refused as an input of the person who pushed", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    await asking.limit(["Bash"]);
    expect(await queueNow(asking, pushRequestId)).toEqual({
      outcome: "caller_limited",
      dimension: "tool",
    });
    expect(await turnCount(asking.sessionId)).toBe(1);
    await expectRecorded(asking);
  });

  test("queued at once: as before without the limit", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    await asking.limit(["Bash"], "C0OTHER");
    expect((await queueNow(asking, pushRequestId)).outcome).toBe("accepted");
    expect(await turnCount(asking.sessionId)).toBe(2);
  });

  test("held to a turn's end: dropped under the limit", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    await asking.limit(["Bash"]);
    expect(await queueHeld(asking, pushRequestId)).toBe(0);
    expect(await turnCount(asking.sessionId)).toBe(1);
    const held = await client.query("SELECT 1 FROM push_follow_ups");
    expect(held.rows).toHaveLength(0);
    await expectRecorded(asking);
  });

  test("held to a turn's end: queued as before without it", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    expect(await queueHeld(asking, pushRequestId)).toBe(1);
    expect(await turnCount(asking.sessionId)).toBe(2);
  });
});

describe("start_fresh on an unknown turn", () => {
  // The worker was lost with the turn's outcome unknown.
  async function unknownTurn() {
    const asking = await askingSession();
    await db
      .update(turns)
      .set({ status: "outcome_unknown" })
      .where(eq(turns.id, asking.turnRowId));
    await db
      .update(receipts)
      .set({ status: "unknown" })
      .where(eq(receipts.operation, "create_session"));
    await db
      .update(sessions)
      .set({
        admissionState: "recovery_required",
        status: "failed",
        executionId: null,
        podId: null,
        checkpointRevision: null,
      })
      .where(eq(sessions.id, asking.sessionId));
    return asking;
  }

  const startFresh = async (asking: Asking) =>
    createPostgresSessionControl(db).decideRecoveryAtomic({
      principal: asking.by,
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      decision: {
        decision: "start_fresh",
        expected_revision: (await sessionRow(asking.sessionId)).revision,
        reason: "go on",
      },
      now: new Date(),
    });

  const inputReceipt = async (sessionId: string) => {
    const [row] = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(eq(receipts.operation, "create_session"));
    if (!row) throw new Error(`no input receipt for ${sessionId}`);
    return row.id;
  };

  test("does not run the input again under the limit; its receipt is an input refusal", async () => {
    const asking = await unknownTurn();
    await asking.limit(["Bash"]);
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await turnCount(asking.sessionId)).toBe(1);
    await expectReceiptRefused(await inputReceipt(asking.sessionId));
    await expectRecorded(asking);
  });

  test("runs it again as before without one", async () => {
    const asking = await unknownTurn();
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await turnCount(asking.sessionId)).toBe(2);
  });
});
