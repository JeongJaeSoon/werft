import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type RegisterPendingRequest,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  type Caller,
  callerLimitedError,
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type TimedParkSettings,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "./access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import { queuePushFollowUps } from "./action/push-follow-ups.ts";
import { conversationSessionSourceParticipation } from "./conversations/index.ts";
import {
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  SCHEDULER_WAKE_CHANNEL,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentCallerLimits,
  agentReleases,
  agentUsage,
  authzDecisions,
  installationConfig,
  linkedAccounts,
  pendingRequests,
  permissionGrants,
  receipts,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  turns,
  users,
} from "./schema.ts";
import { attemptRequestersOf } from "./sessions/attempt-requesters.ts";
import { closeParkedGroup } from "./sessions/parked-group.ts";
import { parkTurnRequests } from "./sessions/pending-requests.ts";
import { markPostAuthorsSince } from "./sessions/post-authors-since.ts";
import { parkDueRequests } from "./sessions/timed-park.ts";
import { carriedTurnRefusal } from "./sessions/turn-caller-limit.ts";
import { slackSessionThreadNotices } from "./surface/model-cut-notices.ts";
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
const LIMITS = { storageLimitBytes: 1e15 };
const TIMED_PARK: TimedParkSettings = {
  parkAfterMs: 300_000,
  parkedTtlMs: 604_800_000,
};
// What the requester of an input hears when the limit refuses it.
const INPUT_REFUSAL = callerLimitedError("tool");

let client: PGlite;

/** Payloads heard on the scheduler's wake channel from now on. */
async function schedulerWakes() {
  const woken: string[] = [];
  await client.listen(SCHEDULER_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
  return woken;
}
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

/** Where a turn stands in line as stored, and whether it joined the line at the time of this read. */
async function placeOf(sessionId: string, sequence: number) {
  const [row] = await db
    .select({
      owner: turns.queueOwner,
      source: turns.queueSource,
      since: turns.queueSince,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  if (!row) throw new Error(`no turn ${sequence}`);
  return {
    owner: row.owner as string | null,
    source: row.source as string | null,
    joinedNow:
      row.since !== null && Math.abs(row.since.getTime() - Date.now()) < 60_000,
  };
}

/**
 * Sets the first turn's place in line, from long ago. With none, it is as a
 * turn stored before the columns were kept.
 */
async function placeFirstTurn(
  asking: Asking,
  place: { owner: string; source: string } | null,
) {
  await db
    .update(turns)
    .set({
      queueOwner: (place?.owner ?? null) as QueueOwnerKey | null,
      queueSource: (place?.source ?? null) as QueueSourceKey | null,
      queueSince: place === null ? null : new Date("2020-01-01T00:00:00Z"),
    })
    .where(eq(turns.id, asking.turnRowId));
}

/** Marks the first turn as a person's own input, or as none. */
async function markFirstTurn(asking: Asking, sent: boolean) {
  await db
    .update(turns)
    .set({ sentByPerson: sent })
    .where(eq(turns.id, asking.turnRowId));
}

async function sentByPerson(sessionId: string, sequence: number) {
  const [row] = await db
    .select({ sent: turns.sentByPerson })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  if (!row) throw new Error(`no turn ${sequence}`);
  return row.sent;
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
    // The answer is taken, and its response says the turn did not go on.
    expect(await asking.answer()).toMatchObject({
      resumed: false,
      refused: { reason_code: "caller_limited", dimension: "tool" },
    });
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

  test("an answer's replay keeps its receipt and says no refusal", async () => {
    const asking = await askingSession();
    await asking.park();
    await asking.limit(["Bash"]);
    const service = createPendingRequestService({
      authorization: policy(),
      store: createPostgresPendingRequests(db),
    });
    const request = {
      idempotencyKey: crypto.randomUUID(),
      body: {
        request_id: asking.requestId,
        kind: "permission" as const,
        decision: "allow" as const,
      },
    };
    const first = await service.answer(asking.by, asking.sessionId, request);
    const replay = await service.answer(asking.by, asking.sessionId, request);
    expect(first.refused).toEqual({
      reason_code: "caller_limited",
      dimension: "tool",
    });
    expect(replay.receipt_id).toBe(first.receipt_id);
    expect(replay.refused).toBeUndefined();
  });

  test("after a drain park, with no limit on its channel, the answer carries it on as before", async () => {
    const asking = await askingSession();
    await asking.park();
    await asking.limit(["Bash"], "C0OTHER");
    const answered = await asking.answer();
    expect(answered.resumed).toBe(true);
    expect(answered.refused).toBeUndefined();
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
        return closeParkedGroup(
          tx as unknown as Database,
          session,
          { by, at: new Date() },
          {
            ...conversationSessionSourceParticipation,
            notices: slackSessionThreadNotices,
          },
        );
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
describe("the turn that carries a parked turn on, in line", () => {
  test("keeps the parked turn's owner and source, and joins the line now", async () => {
    const asking = await askingSession();
    const agentId = crypto.randomUUID();
    const keyId = crypto.randomUUID();
    await placeFirstTurn(asking, {
      owner: `agent:${agentId}`,
      source: `key:${keyId}`,
    });
    await asking.park();
    expect((await asking.answer()).resumed).toBe(true);
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `agent:${agentId}`,
      source: `key:${keyId}`,
      joinedNow: true,
    });
  });

  test("a parked turn stored with none has them read from its requester", async () => {
    const asking = await askingSession();
    await placeFirstTurn(asking, null);
    await asking.park();
    expect((await asking.answer()).resumed).toBe(true);
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `user:${asking.by.actor?.userId}`,
      source: "chat",
      joinedNow: true,
    });
  });

  test("back from a person's answer, it is a person's turn, whoever sent the parked one", async () => {
    const asking = await askingSession();
    await markFirstTurn(asking, false);
    await asking.park();
    expect((await asking.answer()).resumed).toBe(true);
    expect(await sentByPerson(asking.sessionId, 2)).toBe(true);
  });

  test("back from requests that only lapsed, it is no person's turn", async () => {
    const asking = await askingSession();
    await markFirstTurn(asking, true);
    await asking.park();
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, asking.requestId));
    const closed = await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.id, asking.sessionId));
      if (!session) throw new Error("no session");
      return closeParkedGroup(
        tx as unknown as Database,
        session,
        { by: "expiry", at: new Date() },
        {
          ...conversationSessionSourceParticipation,
          notices: slackSessionThreadNotices,
        },
      );
    });
    expect(closed).toMatchObject({ resumed: true });
    expect(await sentByPerson(asking.sessionId, 2)).toBe(false);
    // On its worker it counts who asked for the session's earlier turns.
    const attemptId = crypto.randomUUID();
    await db
      .update(turns)
      .set({ attemptId, status: "running" })
      .where(and(eq(turns.sessionId, asking.sessionId), eq(turns.sequence, 2)));
    const requesters = async () =>
      (
        await attemptRequestersOf(db as unknown as Database, {
          sessionId: asking.sessionId,
          attemptId,
        })
      ).attemptRequesters;
    expect(await requesters()).toBe("inside");
    await db.insert(turns).values({
      sessionId: asking.sessionId,
      sequence: 0,
      message: "earlier",
      status: "completed",
      attemptId: crypto.randomUUID(),
      requesterKind: "user",
      requesterAuth: { method: "slack_link" },
    });
    expect(await requesters()).toBe("session_outside");
  });
});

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
      expect(await resume(asking, from)).toMatchObject({
        outcome: "accepted",
        response: {
          refused: { reason_code: "caller_limited", dimension: "tool" },
        },
      });
      expect(await turnCount(asking.sessionId)).toBe(1);
      await expectAnswerRefused(asking);
    });

    test(`from a person's ${from === "paused" ? "pause" : "stop"}: a replay of the resume says no refusal`, async () => {
      const asking = await askingSession();
      await asking.limit(["Bash"]);
      await asking.answer();
      await asking.park();
      await db
        .update(sessions)
        .set({ admissionState: from, executionId: null, podId: null })
        .where(eq(sessions.id, asking.sessionId));
      const request = {
        principal: asking.by,
        sessionId: asking.sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        expectedRevision: (await sessionRow(asking.sessionId)).revision,
        now: new Date(),
      };
      const control = createPostgresSessionControl(db);
      const first = await control.resumeAtomic(request);
      const replay = await control.resumeAtomic(request);
      expect(first).toMatchObject({
        outcome: "accepted",
        response: {
          refused: { reason_code: "caller_limited", dimension: "tool" },
        },
      });
      expect(replay).toMatchObject({
        outcome: "replayed",
        response: {
          receipt_id: first.outcome === "accepted" && first.response.receipt_id,
        },
      });
      expect(
        replay.outcome === "replayed" ? replay.response.refused : null,
      ).toBeUndefined();
    });

    test(`from a person's ${from === "paused" ? "pause" : "stop"}: the turn goes on without one`, async () => {
      const asking = await askingSession();
      await asking.limit(["Write"]);
      const resumed = await resume(asking, from);
      expect(resumed.outcome).toBe("accepted");
      expect(
        resumed.outcome === "accepted" ? resumed.response.refused : null,
      ).toBeUndefined();
      expect(await turnCount(asking.sessionId)).toBe(2);
      expect(await grantCount(asking.requestId)).toBe(1);
    });
  }
});

/**
 * Makes the asking turn one a linked Slack account sent from a thread the
 * session reports to, and the requester's language English.
 */
async function fromSlack(asking: Asking) {
  const [session] = await db
    .select({ releaseId: sessions.agentReleaseId })
    .from(sessions)
    .where(eq(sessions.id, asking.sessionId));
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, session?.releaseId ?? ""));
  if (!session?.releaseId || !release) throw new Error("no agent");
  const userId = asking.by.actor?.userId ?? "";
  const appRowId = crypto.randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  const installationId = crypto.randomUUID();
  const linkedAccountId = crypto.randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId: asking.workspaceId,
    kind: "agent",
    agentId: release.agentId,
    state: "created",
    appId,
    clientId: `1.${appRowId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: asking.workspaceId,
    appId,
    teamId: "T1",
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  // The link's surface binding is not this test's subject: its foreign key
  // is left unchecked for the one row.
  await client.exec("SET session_replication_role = replica");
  await db.insert(sessionLinks).values({
    id: crypto.randomUUID(),
    workspaceId: asking.workspaceId,
    ownerId: asking.by.ownerId,
    sessionId: asking.sessionId,
    installationId,
    surfaceBindingId: crypto.randomUUID(),
    surfaceRef: `slack:T1:${CHANNEL}:1700000000.000100`,
    channelId: CHANNEL,
    threadId: "1700000000.000100",
    openedByTs: "1700000000.000100",
    agentId: release.agentId,
    releaseId: session.releaseId,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  await client.exec("SET session_replication_role = origin");
  await db.insert(linkedAccounts).values({
    id: linkedAccountId,
    workspaceId: asking.workspaceId,
    userId,
    provider: "slack",
    externalTenant: "T1",
    externalUserId: "UREQUESTER",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.update(users).set({ locale: "en" }).where(eq(users.id, userId));
  await db
    .update(turns)
    .set({
      requesterAuth: {
        method: "slack_link",
        installation_id: installationId,
        linked_account_id: linkedAccountId,
        linked_account_revision: 1,
      },
    })
    .where(eq(turns.id, asking.turnRowId));
}

const slackNotices = () =>
  db
    .select({
      kind: slackOutbox.kind,
      channelId: slackOutbox.channelId,
      threadTs: slackOutbox.threadTs,
      slackUserId: slackOutbox.slackUserId,
      text: sql<string>`${slackOutbox.body} ->> 'text'`,
    })
    .from(slackOutbox);

describe("the requester of a turn from Slack hears the refusal there", () => {
  test("as an input of theirs would: to them alone, in the thread", async () => {
    const asking = await askingSession();
    await fromSlack(asking);
    await asking.park();
    await asking.limit(["Bash"]);
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(1);
    expect(await slackNotices()).toEqual([
      {
        kind: "notice",
        channelId: CHANNEL,
        threadTs: "1700000000.000100",
        slackUserId: "UREQUESTER",
        text: SLACK_NOTICE_MESSAGES.en.callerLimitedTool,
      },
    ]);
  });

  test("from a resume of a person's pause too", async () => {
    const asking = await askingSession();
    await fromSlack(asking);
    await asking.limit(["Bash"]);
    await asking.answer();
    await asking.park();
    await db
      .update(sessions)
      .set({ admissionState: "paused", executionId: null, podId: null })
      .where(eq(sessions.id, asking.sessionId));
    await createPostgresSessionControl(db).resumeAtomic({
      principal: asking.by,
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: (await sessionRow(asking.sessionId)).revision,
      now: new Date(),
    });
    expect((await slackNotices()).map((row) => row.slackUserId)).toEqual([
      "UREQUESTER",
    ]);
  });

  test("the same trigger again leaves one notice; another trigger of the turn is told again", async () => {
    const asking = await askingSession();
    await fromSlack(asking);
    await asking.park();
    await asking.limit(["Bash"]);
    await asking.answer();
    expect(await slackNotices()).toHaveLength(1);
    const refuse = (requestId: string) =>
      db.transaction((tx) =>
        carriedTurnRefusal(
          tx as unknown as Database,
          slackSessionThreadNotices,
          asking.sessionId,
          asking.turnRowId,
          requestId,
        ),
      );
    // The answer's own trigger, as the platform names it.
    expect(await refuse(asking.requestId)).toBe("tool");
    expect(await slackNotices()).toHaveLength(1);
    expect(await refuse(`req_${crypto.randomUUID()}`)).toBe("tool");
    expect(await slackNotices()).toHaveLength(2);
  });

  test("nothing is said when the turn goes on", async () => {
    const asking = await askingSession();
    await fromSlack(asking);
    await asking.park();
    await asking.limit(["Write"]);
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(2);
    expect(await slackNotices()).toEqual([]);
  });

  test("a turn asked from the web is told nothing in Slack", async () => {
    const asking = await askingSession();
    await asking.park();
    await asking.limit(["Bash"]);
    await asking.answer();
    await expectAnswerRefused(asking);
    expect(await slackNotices()).toEqual([]);
  });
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
      await parkDueRequests(db, { limit: 100, dryRun: false }),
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
    const woken = await schedulerWakes();
    await asking.answer();
    expect(await turnCount(asking.sessionId)).toBe(2);
    expect((await sessionRow(asking.sessionId)).admissionState).toBe(
      "resuming",
    );
    // Resuming waits on a worker, so the scheduler is woken to launch one.
    await client.query("SELECT 1");
    expect(woken).toContain("queued");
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
    return queuePushFollowUps(db, slackSessionThreadNotices, {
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

  test("held to a turn's end: in the line of the person whose turn asked for the push, from now", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    expect(await queueHeld(asking, pushRequestId)).toBe(1);
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `user:${asking.by.actor?.userId}`,
      source: "chat",
      joinedNow: true,
    });
  });

  test("queued at once: in the line of the person whose turn asked for the push, from now", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    expect((await queueNow(asking, pushRequestId)).outcome).toBe("accepted");
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `user:${asking.by.actor?.userId}`,
      source: "chat",
      joinedNow: true,
    });
  });

  test("held to a turn's end or queued at once: no person's turn, though a person's turn asked for the push", async () => {
    const held = await askingSession();
    await markFirstTurn(held, true);
    expect(await queueHeld(held, await pushOf(held))).toBe(1);
    const now = await askingSession();
    await markFirstTurn(now, true);
    expect((await queueNow(now, await pushOf(now))).outcome).toBe("accepted");
    expect(await sentByPerson(held.sessionId, 2)).toBe(false);
    expect(await sentByPerson(now.sessionId, 2)).toBe(false);
  });

  test("held to a turn's end, the asking turn not found: in the agent's own line, from chat", async () => {
    const asking = await askingSession();
    const pushRequestId = await pushOf(asking);
    await client.query("DELETE FROM push_intents");
    const releaseId = (await sessionRow(asking.sessionId)).agentReleaseId;
    if (releaseId === null) throw new Error("no release");
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    expect(await queueHeld(asking, pushRequestId)).toBe(1);
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `agent:${release?.agentId}`,
      source: "chat",
      joinedNow: true,
    });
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
    expect(await startFresh(asking)).toMatchObject({
      outcome: "accepted",
      response: {
        refused: { reason_code: "caller_limited", dimension: "tool" },
      },
    });
    expect(await turnCount(asking.sessionId)).toBe(1);
    await expectReceiptRefused(await inputReceipt(asking.sessionId));
    await expectRecorded(asking);
  });

  test("tells the Slack requester once, in the thread, to them alone", async () => {
    const asking = await unknownTurn();
    await fromSlack(asking);
    await asking.limit(["Bash"]);
    await startFresh(asking);
    expect(await slackNotices()).toEqual([
      {
        kind: "notice",
        channelId: CHANNEL,
        threadTs: "1700000000.000100",
        slackUserId: "UREQUESTER",
        text: SLACK_NOTICE_MESSAGES.en.callerLimitedTool,
      },
    ]);
  });

  test("a replay of the decision says no refusal", async () => {
    const asking = await unknownTurn();
    await asking.limit(["Bash"]);
    const request = {
      principal: asking.by,
      sessionId: asking.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      decision: {
        decision: "start_fresh" as const,
        expected_revision: (await sessionRow(asking.sessionId)).revision,
        reason: "go on",
      },
      now: new Date(),
    };
    const control = createPostgresSessionControl(db);
    const first = await control.decideRecoveryAtomic(request);
    const replay = await control.decideRecoveryAtomic(request);
    expect(first).toMatchObject({
      outcome: "accepted",
      response: {
        refused: { reason_code: "caller_limited", dimension: "tool" },
      },
    });
    expect(replay).toMatchObject({
      outcome: "replayed",
      response: {
        receipt_id: first.outcome === "accepted" && first.response.receipt_id,
      },
    });
    expect(
      replay.outcome === "replayed" ? replay.response.refused : null,
    ).toBeUndefined();
  });

  test("runs it again in the first run's owner and source, and joins the line now", async () => {
    const asking = await unknownTurn();
    const agentId = crypto.randomUUID();
    const keyId = crypto.randomUUID();
    await placeFirstTurn(asking, {
      owner: `agent:${agentId}`,
      source: `key:${keyId}`,
    });
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `agent:${agentId}`,
      source: `key:${keyId}`,
      joinedNow: true,
    });
  });

  test("a first run stored with none has them read from its requester", async () => {
    const asking = await unknownTurn();
    await placeFirstTurn(asking, null);
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await placeOf(asking.sessionId, 2)).toEqual({
      owner: `user:${asking.by.actor?.userId}`,
      source: "chat",
      joinedNow: true,
    });
  });

  test("runs it again with the authors of the posts the first run was given", async () => {
    const guest = {
      kind: "slack_user" as const,
      team_id: "T0OPS",
      id: "U0GUEST",
      standing: "guest" as const,
    };
    for (const [kept, since, expected] of [
      [[guest], null, [guest]],
      // Kept by no release yet, and left out by one that keeps them.
      [null, null, [UNRECORDED_AUTHOR]],
      [null, "2020-01-01T00:00:00Z", [UNKNOWN_AUTHOR]],
    ] as const) {
      const asking = await unknownTurn();
      await db
        .update(turns)
        .set({ textAuthors: kept === null ? null : [...kept] })
        .where(eq(turns.id, asking.turnRowId));
      if (since !== null) {
        await markPostAuthorsSince(db as unknown as Database);
        await db.update(installationConfig).set({ value: since });
      }
      expect((await startFresh(asking)).outcome).toBe("accepted");
      const [again] = await db
        .select({ textAuthors: turns.textAuthors })
        .from(turns)
        .where(
          and(eq(turns.sessionId, asking.sessionId), eq(turns.sequence, 2)),
        );
      expect(again?.textAuthors).toEqual([...expected]);
    }
  });

  test("runs a person's input again as a person's turn", async () => {
    const asking = await unknownTurn();
    await markFirstTurn(asking, true);
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await sentByPerson(asking.sessionId, 2)).toBe(true);
  });

  test("runs an input no person sent again as no person's turn", async () => {
    const asking = await unknownTurn();
    await markFirstTurn(asking, false);
    expect((await startFresh(asking)).outcome).toBe("accepted");
    expect(await sentByPerson(asking.sessionId, 2)).toBe(false);
  });

  test("runs an input a person's message handed on again as handed on", async () => {
    const asking = await unknownTurn();
    await db
      .update(turns)
      .set({ fromPersonMessage: true })
      .where(eq(turns.id, asking.turnRowId));
    expect((await startFresh(asking)).outcome).toBe("accepted");
    const [rerun] = await db
      .select({ from: turns.fromPersonMessage })
      .from(turns)
      .where(and(eq(turns.sessionId, asking.sessionId), eq(turns.sequence, 2)));
    expect(rerun?.from).toBe(true);
  });

  test("runs it again as before without one", async () => {
    const asking = await unknownTurn();
    const woken = await schedulerWakes();
    const decided = await startFresh(asking);
    await client.query("SELECT 1");
    expect(woken).toContain("queued");
    expect(decided.outcome).toBe("accepted");
    expect(
      decided.outcome === "accepted" ? decided.response.refused : null,
    ).toBeUndefined();
    expect(await turnCount(asking.sessionId)).toBe(2);
  });
});
