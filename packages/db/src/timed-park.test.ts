import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_USER_LOCALE,
  parseSessionId,
  type RegisterPendingRequest,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  type TimedParkSettings,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { dbNow } from "./db-clock.ts";
import {
  createPostgresPendingRequests,
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  expireParkedGroups,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  approvalCheckpoints,
  attempts,
  events,
  installationConfig,
  pendingRequests,
  permissionGrants,
  receipts,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  turnContinuations,
  turns,
} from "./schema.ts";
import { parkTurnRequests } from "./sessions/pending-requests.ts";
import { NOT_NOW_RETRY_MS, parkDueRequests } from "./sessions/timed-park.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { linkSlackAccount } from "./testing/linked-slack.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * Timed parks: a request a worker that parks on a timer registered with an
 * approval-wait checkpoint gets a park time, and the reconciler's pass opens
 * the system park once it is due. Nothing turns it off.
 */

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
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const LIVE_MS = 1_800_000;
const ON: TimedParkSettings = {
  parkAfterMs: 300_000,
  parkedTtlMs: 604_800_000,
};
const PASS = { limit: 100, dryRun: false };

/**
 * Leaves the row the removed `timed_park_enabled` key had in the table, which
 * nothing reads; null leaves none.
 */
async function leaveRemovedSwitchRow(value: boolean | null) {
  if (value === null) return;
  await db
    .insert(installationConfig)
    .values({ key: "timed_park_enabled", value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
});

afterEach(async () => {
  await client.close();
});

function gatewayWith(timedPark: TimedParkSettings | null) {
  return testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      pendingTtlMs: LIVE_MS,
      timedPark: async () => timedPark,
    },
  });
}

/** A turn of a claimed session, and how to register a request in it. */
async function askingTurn(timedPark: TimedParkSettings | null = ON) {
  const gateway = gatewayWith(timedPark);
  const worker = await claimedSession(db, gateway, owner);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope = { ...worker.scope, turn_id: next.input.turn_id };
  const register = (
    options: { checkpoint?: boolean; timedPark?: boolean } = {},
  ) => {
    const requestId = `req_${crypto.randomUUID()}`;
    const body: RegisterPendingRequest = {
      ...scope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
      ...(options.checkpoint === false
        ? {}
        : {
            checkpoint: {
              revision: 0,
              manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
              manifest_sha256: "c".repeat(64),
              answers_through: 0,
            },
          }),
      ...(options.timedPark === false ? {} : { timed_park: true as const }),
    };
    return gateway
      .registerPending(worker.principal, body)
      .then((response) => ({ requestId, response }));
  };
  return { ...worker, gateway, scope, register };
}

async function row(requestId: string) {
  const [found] = await db
    .select()
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  if (!found) throw new Error("no row");
  return found;
}

async function due(requestId: string) {
  await db
    .update(pendingRequests)
    .set({ parkAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.requestId, requestId));
}

async function admission(sessionId: string) {
  const [found] = await db
    .select({
      admission: sessions.admissionState,
      pauseReason: sessions.pauseReason,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return found;
}

async function pauseReceipts(sessionId: string) {
  const found = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "pause"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
  return found.length;
}

async function controlOf(turn: Awaited<ReturnType<typeof askingTurn>>) {
  const polled = await turn.gateway.pendingControl(turn.principal, {
    ...turn.scope,
    answers_after: 0,
    settled: [],
  });
  return polled.control;
}

const ms = (from: Date, to: Date | null) =>
  to === null ? null : to.getTime() - from.getTime();

describe("registering a request", () => {
  test("from a gateway given no park terms: no park time and no parked lifetime, the live wait alone", async () => {
    const turn = await askingTurn(null);
    const { requestId, response } = await turn.register();
    const stored = await row(requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
    expect(ms(stored.createdAt, stored.expiresAt)).toBe(LIVE_MS);
    expect(response.expires_in_ms).toBe(LIVE_MS);
  });

  test("a person's request parks in five minutes, takes answers for the live wait until then, and for seven days once parked", async () => {
    const turn = await askingTurn();
    const { requestId, response } = await turn.register();
    const stored = await row(requestId);
    expect(ms(stored.createdAt, stored.parkAt)).toBe(ON.parkAfterMs);
    expect(ms(stored.createdAt, stored.expiresAt)).toBe(LIVE_MS);
    expect(ms(stored.createdAt, stored.parkedExpiresAt)).toBe(ON.parkedTtlMs);
    expect(response.expires_in_ms).toBe(LIVE_MS);
  });

  test("from a worker that does not park on a timer: the live wait alone", async () => {
    const turn = await askingTurn();
    const { requestId, response } = await turn.register({ timedPark: false });
    const stored = await row(requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
    expect(response.expires_in_ms).toBe(LIVE_MS);
  });

  test("without an approval-wait checkpoint: the live wait alone", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register({ checkpoint: false });
    const stored = await row(requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
  });

  test("a turn an API key asked parks at once", async () => {
    const turn = await askingTurn();
    await db
      .update(turns)
      .set({ requesterKind: "api_key" })
      .where(eq(turns.sessionId, turn.sessionId));
    const { requestId } = await turn.register();
    const stored = await row(requestId);
    expect(ms(stored.createdAt, stored.parkAt)).toBe(0);
  });

  test("a turn an API key asked is parked by its registration, with no pass: pausing for input, and the worker's poll hands it the park", async () => {
    const turn = await askingTurn();
    await db
      .update(turns)
      .set({ requesterKind: "api_key" })
      .where(eq(turns.sessionId, turn.sessionId));
    await turn.register();
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "awaiting_input",
    });
    expect((await controlOf(turn))?.kind).toBe("park");
  });

  test("the pass does not open again the park a registration opened", async () => {
    const turn = await askingTurn();
    await db
      .update(turns)
      .set({ requesterKind: "api_key" })
      .where(eq(turns.sessionId, turn.sessionId));
    await turn.register();
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect(await pauseReceipts(turn.sessionId)).toBe(1);
  });

  test("a person's turn is not parked by its registration", async () => {
    const turn = await askingTurn();
    await turn.register();
    expect((await admission(turn.sessionId))?.admission).toBe("active");
    expect(await pauseReceipts(turn.sessionId)).toBe(0);
  });

  test("the session's permission_wait shortens both waits", async () => {
    const turn = await askingTurn();
    await db
      .update(sessions)
      .set({
        permissionWaitOverride: {
          park_after_seconds: 60,
          expire_after_seconds: 86_400,
        },
      })
      .where(eq(sessions.id, turn.sessionId));
    const { requestId } = await turn.register();
    const stored = await row(requestId);
    expect(ms(stored.createdAt, stored.parkAt)).toBe(60_000);
    expect(ms(stored.createdAt, stored.parkedExpiresAt)).toBe(86_400_000);
  });

  test("a replay keeps the row's live expiry", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const stored = await row(requestId);
    const replay = await turn.gateway.registerPending(turn.principal, {
      ...turn.scope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
      timed_park: true,
    });
    expect(replay.expires_at).toBe(stored.expiresAt.toISOString());
    expect(replay.expires_in_ms).toBeLessThanOrEqual(LIVE_MS);
  });
});

describe("the pass over due requests", () => {
  test("a request nobody answered by its park time parks its turn: pausing for input, and the worker's poll hands it the park", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    expect(await parkDueRequests(db, PASS)).toEqual([
      parseSessionId(turn.sessionId),
    ]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "awaiting_input",
    });
    expect((await controlOf(turn))?.kind).toBe("park");
  });

  test("the park's receipt is stamped by the database clock while the pass runs", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    const before = await dbNow(db);
    await parkDueRequests(db, PASS);
    const after = await dbNow(db);
    const [park] = await db
      .select({ createdAt: receipts.createdAt })
      .from(receipts)
      .where(
        and(
          eq(receipts.operation, "pause"),
          sql`${receipts.targetRef}->>'session_id' = ${turn.sessionId}`,
        ),
      );
    expect(park?.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(park?.createdAt.getTime()).toBeLessThanOrEqual(after.getTime());
  });

  test("before its park time nothing parks", async () => {
    const turn = await askingTurn();
    await turn.register();
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("a turn whose attempt's lease ran out is not parked: no worker is left to take the park", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(attempts.id, turn.scope.attempt_id));
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("past its live wait nothing parks: the worker has given it up", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, requestId));
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("a due request parks, with no row for the removed switch and with the false or true row it left", async () => {
    for (const left of [null, false, true]) {
      await leaveRemovedSwitchRow(left);
      const turn = await askingTurn();
      const { requestId } = await turn.register();
      await due(requestId);
      expect(await parkDueRequests(db, PASS), String(left)).toEqual([
        parseSessionId(turn.sessionId),
      ]);
      expect(await admission(turn.sessionId), String(left)).toEqual({
        admission: "pausing",
        pauseReason: "awaiting_input",
      });
    }
  });

  test("a dry run names the session and parks nothing", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    expect(await parkDueRequests(db, { ...PASS, dryRun: true })).toEqual([
      parseSessionId(turn.sessionId),
    ]);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("an answer already taken for the turn holds the park off", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const sibling = await turn.register();
    await due(requestId);
    await createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    }).answer(owner, turn.sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body: {
        request_id: sibling.requestId,
        kind: "permission",
        decision: "allow",
      },
    });
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("a session someone paused is not parked by the clock", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await db
      .update(sessions)
      .set({ admissionState: "pausing" })
      .where(eq(sessions.id, turn.sessionId));
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: null,
    });
  });

  test("a voided checkpoint takes the park time and the parked lifetime away and parks nothing", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    const stored = await row(requestId);
    await db
      .update(approvalCheckpoints)
      .set({ invalidatedAt: new Date() })
      .where(eq(approvalCheckpoints.manifestRef, stored.checkpointRef ?? ""));
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    const after = await row(requestId);
    expect(after.parkAt).toBeNull();
    expect(after.parkedExpiresAt).toBeNull();
    expect(after.expiresAt).toEqual(stored.expiresAt);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
  });

  test("two passes at once open one park", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    const [a, b] = await Promise.all([
      parkDueRequests(db, PASS),
      parkDueRequests(db, PASS),
    ]);
    expect([...a, ...b]).toEqual([parseSessionId(turn.sessionId)]);
  });
});

describe("a parked turn's requests", () => {
  test("take their parked lifetime when the park is finalized", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const stored = await row(requestId);
    const now = new Date();
    await parkTurnRequests(db, {
      sessionId: turn.sessionId,
      turnRowId: stored.turnId,
      now,
    });
    const after = await row(requestId);
    expect(after.parkedAt).toEqual(now);
    expect(after.expiresAt).toEqual(stored.parkedExpiresAt ?? new Date(0));
  });

  test("park by their parked lifetime: a finalize after the live expiry still parks the turn's request", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, requestId));
    const stored = await row(requestId);
    const parkedIds = await parkTurnRequests(db, {
      sessionId: turn.sessionId,
      turnRowId: stored.turnId,
      now: new Date(),
    });
    expect(parkedIds).toEqual([requestId]);
    expect((await row(requestId)).expiresAt).toEqual(
      stored.parkedExpiresAt ?? new Date(0),
    );
  });

  test("park together at the earliest: a sibling with no parked lifetime keeps the group at its live expiry", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const sibling = await turn.register({ timedPark: false });
    const stored = await row(sibling.requestId);
    await parkTurnRequests(db, {
      sessionId: turn.sessionId,
      turnRowId: stored.turnId,
      now: new Date(),
    });
    expect((await row(requestId)).expiresAt).toEqual(stored.expiresAt);
    expect((await row(sibling.requestId)).expiresAt).toEqual(stored.expiresAt);
  });
});

describe("a parked request answered after the thirty minutes a live wait lasts", () => {
  test("is not denied: its answer is taken, the turn goes on with the grant, and the session resumes", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await parkDueRequests(db, PASS);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    // Thirty-one minutes on: every time the row holds, moved back as far.
    const parked = await row(requestId);
    const earlier = (at: Date | null) =>
      at === null ? null : new Date(at.getTime() - 31 * 60_000);
    await db
      .update(pendingRequests)
      .set({
        createdAt: earlier(parked.createdAt) ?? parked.createdAt,
        parkAt: earlier(parked.parkAt),
        parkedAt: earlier(parked.parkedAt),
        expiresAt: earlier(parked.expiresAt) ?? parked.expiresAt,
        parkedExpiresAt: earlier(parked.parkedExpiresAt),
      })
      .where(eq(pendingRequests.requestId, requestId));
    const waited = await row(requestId);
    expect(Date.now() - waited.createdAt.getTime()).toBeGreaterThan(LIVE_MS);
    expect(ms(waited.createdAt, waited.expiresAt)).toBe(ON.parkedTtlMs);

    // The pass over expired parks finds nothing to deny.
    expect(await expireParkedGroups(db, PASS)).toEqual([]);
    await createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    }).answer(owner, turn.sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body: { request_id: requestId, kind: "permission", decision: "allow" },
    });

    const answered = await row(requestId);
    expect(answered.answeredAt).not.toBeNull();
    expect(answered.settledOutcome).not.toBe("expired");
    expect(
      await db
        .select({ requestId: permissionGrants.requestId })
        .from(permissionGrants)
        .where(eq(permissionGrants.sessionId, turn.sessionId)),
    ).toEqual([{ requestId }]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "resuming",
      pauseReason: null,
    });
  });
});

describe("a person resuming the platform's park", () => {
  test("goes on live: active, no park time or parked lifetime, and the pass does not park it again", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await parkDueRequests(db, PASS);
    const [paused] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(eq(sessions.id, turn.sessionId));
    if (!paused) throw new Error("no session");
    await createPostgresSessionControl(db).resumeAtomic({
      principal: owner,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      now: new Date(),
      sessionId: turn.sessionId,
      expectedRevision: paused.revision,
    });
    expect((await admission(turn.sessionId))?.admission).toBe("active");
    const stored = await row(requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
    expect(ms(stored.createdAt, stored.expiresAt)).toBe(LIVE_MS);
    expect(await parkDueRequests(db, PASS)).toEqual([]);
  });

  // Only a worker that still holds the session can carry on as if no park
  // had been asked for. The epoch is set by hand: whatever moves it on a
  // bound session ends the pause another way.
  test.each([
    ["its lease ran out", { leaseExpiresAt: new Date(Date.now() - 1_000) }],
    ["its epoch is not the session's", { leaseEpoch: -1 }],
  ] as const)(
    "is told the pause is finishing when the parked worker no longer holds the session: %s",
    async (_name, lost) => {
      const turn = await askingTurn();
      const { requestId } = await turn.register();
      await due(requestId);
      await parkDueRequests(db, PASS);
      await db
        .update(attempts)
        .set(lost)
        .where(eq(attempts.id, turn.scope.attempt_id));
      const [paused] = await db
        .select({ revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, turn.sessionId));
      if (!paused) throw new Error("no session");
      const resumed = await createPostgresSessionControl(db).resumeAtomic({
        principal: owner,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        now: new Date(),
        sessionId: turn.sessionId,
        expectedRevision: paused.revision,
      });
      expect(resumed.outcome).toBe("pause_committing");
      expect((await admission(turn.sessionId))?.admission).toBe("pausing");
    },
  );
});

describe("a park the worker declines", () => {
  async function parked() {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await parkDueRequests(db, PASS);
    const control = await controlOf(turn);
    if (control?.kind !== "park") throw new Error("no park");
    const decline = (
      reason: "answer_applied" | "checkpoint_unavailable" | "not_now",
    ) =>
      turn.gateway.parkDeclined(turn.principal, {
        ...turn.scope,
        pause_control_id: control.control_id,
        reason,
      });
    return { ...turn, requestId, decline };
  }

  test("for its checkpoint: active again, no park time or parked lifetime, the live expiry kept, and the pass does not open it again", async () => {
    const turn = await parked();
    expect(await turn.decline("checkpoint_unavailable")).toEqual({
      reverted: true,
    });
    const stored = await row(turn.requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
    expect(ms(stored.createdAt, stored.expiresAt)).toBe(LIVE_MS);
    expect((await admission(turn.sessionId))?.admission).toBe("active");
    expect(await parkDueRequests(db, PASS)).toEqual([]);
  });

  test("with the answer applied: the same", async () => {
    const turn = await parked();
    await turn.decline("answer_applied");
    const stored = await row(turn.requestId);
    expect(stored.parkAt).toBeNull();
    expect(stored.parkedExpiresAt).toBeNull();
    expect(ms(stored.createdAt, stored.expiresAt)).toBe(LIVE_MS);
  });

  test("not now: asked again a minute later, not at the next pass, with its parked lifetime", async () => {
    const turn = await parked();
    await turn.decline("not_now");
    const stored = await row(turn.requestId);
    const wait = (stored.parkAt?.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(NOT_NOW_RETRY_MS - 10_000);
    expect(wait).toBeLessThanOrEqual(NOT_NOW_RETRY_MS);
    expect(ms(stored.createdAt, stored.parkedExpiresAt)).toBe(ON.parkedTtlMs);
    expect(await parkDueRequests(db, PASS)).toEqual([]);
    await due(turn.requestId);
    expect(await parkDueRequests(db, PASS)).toEqual([
      parseSessionId(turn.sessionId),
    ]);
  });

  test("sent again, it changes nothing more, as before", async () => {
    const turn = await parked();
    await turn.decline("not_now");
    const first = await row(turn.requestId);
    expect(await turn.decline("not_now")).toEqual({ reverted: false });
    expect((await row(turn.requestId)).parkAt).toEqual(first.parkAt);
  });
});

describe("a full slot limit and a turn that waits on a person (the scheduler store)", () => {
  const store = () =>
    createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => {
        throw new Error("not used");
      },
    });
  const waits = () => store().personWaits("local_docker");

  test("a turn waiting on a person is listed by when it asked; one with no park time, and an idle worker, are not", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const unparkable = await askingTurn();
    await unparkable.register({ checkpoint: false });
    await claimedSession(db, gatewayWith(ON), owner);

    expect(await waits()).toEqual({
      parking: 0,
      later: [
        {
          executionId: turn.executionId,
          generation: expect.any(Number),
          sessionId: parseSessionId(turn.sessionId),
          askedAt: (await row(requestId)).createdAt,
        },
      ],
    });
  });

  test("the longest waiting comes first", async () => {
    const first = await askingTurn();
    const asked = await first.register();
    const second = await askingTurn();
    await second.register();
    await db
      .update(pendingRequests)
      .set({ createdAt: new Date(Date.now() - 120_000) })
      .where(eq(pendingRequests.requestId, asked.requestId));
    expect((await waits()).later.map((wait) => wait.sessionId)).toEqual([
      parseSessionId(first.sessionId),
      parseSessionId(second.sessionId),
    ]);
    await db
      .update(pendingRequests)
      .set({ createdAt: new Date(Date.now() + 120_000) })
      .where(eq(pendingRequests.requestId, asked.requestId));
    expect((await waits()).later.map((wait) => wait.sessionId)).toEqual([
      parseSessionId(second.sessionId),
      parseSessionId(first.sessionId),
    ]);
  });

  test("brought forward, the park time is now: the pass parks the turn, its worker is handed the park, and its slot is given back once it is gone", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const before = await row(requestId);
    const [wait] = (await waits()).later;
    if (!wait) throw new Error("no waiting turn listed");

    expect(await store().hastenPark(wait)).toBe(true);

    const moved = await row(requestId);
    expect(moved.parkAt?.getTime()).toBeLessThanOrEqual(Date.now());
    // Only the park time moved: it still takes answers as long.
    expect(moved.expiresAt).toEqual(before.expiresAt);
    expect(moved.parkedExpiresAt).toEqual(before.parkedExpiresAt);
    // Its room is on its way, and it is not asked twice.
    expect(await waits()).toEqual({ parking: 1, later: [] });
    expect(await store().hastenPark(wait)).toBe(false);

    expect(await parkDueRequests(db, PASS)).toEqual([
      parseSessionId(turn.sessionId),
    ]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "awaiting_input",
    });
    expect((await controlOf(turn))?.kind).toBe("park");
    expect(await waits()).toEqual({ parking: 1, later: [] });

    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await waits()).toEqual({ parking: 0, later: [] });
  });

  test("a park its worker put off (not now) is not brought forward: it counts as room coming in its minute", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    const [wait] = (await waits()).later;
    if (!wait) throw new Error("no waiting turn listed");
    await due(requestId);
    await parkDueRequests(db, PASS);
    const control = await controlOf(turn);
    if (control?.kind !== "park") throw new Error("no park");
    await turn.gateway.parkDeclined(turn.principal, {
      ...turn.scope,
      pause_control_id: control.control_id,
      reason: "not_now",
    });
    const putOff = await row(requestId);
    expect((await admission(turn.sessionId))?.admission).toBe("active");

    expect(await waits()).toEqual({ parking: 1, later: [] });
    expect(await store().hastenPark(wait)).toBe(false);
    expect((await row(requestId)).parkAt).toEqual(putOff.parkAt);
    expect(await parkDueRequests(db, PASS)).toEqual([]);
  });

  test("a session someone paused, and a request past its live wait, are neither listed nor moved", async () => {
    const paused = await askingTurn();
    await paused.register();
    const [pausedWait] = (await waits()).later;
    if (!pausedWait) throw new Error("no waiting turn listed");
    await db
      .update(sessions)
      .set({ admissionState: "pausing" })
      .where(eq(sessions.id, paused.sessionId));
    expect(await waits()).toEqual({ parking: 0, later: [] });

    const lapsed = await askingTurn();
    const { requestId } = await lapsed.register();
    const [lapsedWait] = (await waits()).later;
    if (!lapsedWait) throw new Error("no waiting turn listed");
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, requestId));
    const before = await row(requestId);
    expect(await waits()).toEqual({ parking: 0, later: [] });
    expect(await store().hastenPark(lapsedWait)).toBe(false);
    expect((await row(requestId)).parkAt).toEqual(before.parkAt);
  });
});

async function inputReceipt(sessionId: string) {
  const [found] = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "create_session"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
  return found;
}

function finalizeInterrupted(
  turn: Awaited<ReturnType<typeof askingTurn>>,
  reason: string,
) {
  return turn.gateway.finalize(turn.principal, {
    ...turn.scope,
    finalize_key: `${turn.scope.attempt_id}:${turn.scope.turn_id}`,
    final_source_sequence: 0,
    terminal: { status: "interrupted", reason, result: null, usage: null },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${turn.sessionId}/checkpoints/0000000000/${turn.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "d".repeat(64),
    },
  });
}

/** The request ran out a second ago, all there are asked well before then. */
async function runsOut(requestId: string) {
  await db.update(pendingRequests).set({
    createdAt: sql`${pendingRequests.createdAt} - interval '1 minute'`,
  });
  await db
    .update(pendingRequests)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.requestId, requestId));
}

test("a turn ended on a request that expired live leaves the session waiting for a person, and tells its requester once", async () => {
  const turn = await askingTurn();
  const { requestId } = await turn.register({ checkpoint: false });
  // Asked beside it, and still within its time.
  const beside = await turn.register({ checkpoint: false });
  const [asked] = await db
    .select({
      agentId: agentReleases.agentId,
      userId: sessions.createdByUserId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, turn.sessionId));
  if (!asked?.userId) throw new Error("no asker");
  await linkSlackAccount(db, {
    workspaceId: owner.ownerId,
    agentId: asked.agentId,
    userId: asked.userId,
    kind: "member",
  });
  const [installed] = await db.select().from(slackInstallations);
  if (!installed) throw new Error("no install");
  await db.insert(slackApps).values({
    id: crypto.randomUUID(),
    workspaceId: owner.ownerId,
    kind: "agent",
    agentId: asked.agentId,
    state: "created",
    appId: installed.appId,
    clientId: "1.1",
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await runsOut(requestId);

  await finalizeInterrupted(turn, "input_wait_expired");

  expect(
    await db
      .select({ status: sessions.status, admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, turn.sessionId)),
  ).toEqual([{ status: "idle", admission: "active" }]);
  // Each says why it closed: its own time, or the other's.
  const shown = createPostgresPendingRequests(db);
  for (const [id, closedReason] of [
    [requestId, "expired"],
    [beside.requestId, "wait_ended"],
  ] as const) {
    expect(
      await shown.displayOf(owner.ownerId, turn.sessionId, id),
    ).toMatchObject({ state: "closed", closedReason });
  }
  const stages = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, turn.sessionId),
        sql`${events.payload}->>'subtype' = 'input_wait'`,
      ),
    );
  expect(stages.map(({ payload }) => payload)).toEqual([
    expect.objectContaining({ stage: "ended", request_ids: [requestId] }),
  ]);
  const told = await db
    .select({ kind: slackOutbox.kind, body: slackOutbox.body })
    .from(slackOutbox)
    .where(eq(slackOutbox.sessionId, turn.sessionId));
  expect(told).toEqual([
    {
      kind: "approval_dm",
      body: expect.objectContaining({
        text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].approvalWaitEnded,
      }),
    },
  ]);
});

describe("a request beside one that expires while both are held live", () => {
  const service = () =>
    createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    });
  const allow = (turn: { sessionId: string }, requestId: string) =>
    service().answer(owner, turn.sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body: { request_id: requestId, kind: "permission", decision: "allow" },
    });
  type Settled = NonNullable<
    Parameters<
      Awaited<ReturnType<typeof askingTurn>>["gateway"]["pendingControl"]
    >[1]["settled"]
  >;
  const settle = (
    turn: Awaited<ReturnType<typeof askingTurn>>,
    settled: Settled,
  ) =>
    turn.gateway.pendingControl(turn.principal, {
      ...turn.scope,
      answers_after: 0,
      settled,
    });
  const shown = async (turn: { sessionId: string }, requestId: string) => {
    const display = await createPostgresPendingRequests(db).displayOf(
      owner.ownerId,
      turn.sessionId,
      requestId,
    );
    return {
      state: display?.state,
      decision: display?.decision,
      closedReason: display?.closedReason,
      outcome: await service().outcome(owner, turn.sessionId, requestId),
    };
  };

  test("takes no answer from then on, though its own time is not up", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    const beside = await turn.register({ checkpoint: false });
    await runsOut(first.requestId);

    await expect(allow(turn, beside.requestId)).rejects.toMatchObject({
      code: "REQUEST_EXPIRED",
    });
    expect((await row(beside.requestId)).answeredAt).toBeNull();
  });

  test("still takes one when the other was withdrawn before its time ran out", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    const beside = await turn.register({ checkpoint: false });
    await settle(turn, [{ request_id: first.requestId, outcome: "cancelled" }]);
    await runsOut(first.requestId);

    await allow(turn, beside.requestId);
    expect((await row(beside.requestId)).answeredAt).not.toBeNull();
  });

  test("answered before then but dropped with the turn, reads as closed with it and not as allowed, and its card is drawn again", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    const beside = await turn.register({ checkpoint: false });
    await allow(turn, beside.requestId);
    expect(await shown(turn, beside.requestId)).toMatchObject({
      state: "answered",
      decision: "allow",
    });
    const cardId = crypto.randomUUID();
    await client.exec("SET session_replication_role = replica");
    await db.insert(slackOutbox).values({
      id: cardId,
      workspaceId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      slackAppId: crypto.randomUUID(),
      installationId: crypto.randomUUID(),
      kind: "input_notice",
      channelId: "C0ROOM",
      threadTs: "1.1",
      sessionId: turn.sessionId,
      body: { text: "card" },
      dedupeKey: `prompt:${crypto.randomUUID()}:${beside.requestId}`,
      status: "sent",
      slackTs: "2.2",
      settleState: "settled",
      settleRendered: "allowed",
    });
    await client.exec("SET session_replication_role = origin");
    await runsOut(first.requestId);

    await settle(turn, [
      { request_id: first.requestId, outcome: "expired" },
      {
        request_id: beside.requestId,
        outcome: "cancelled",
        reason: "interrupt",
      },
    ]);

    expect(await shown(turn, beside.requestId)).toEqual({
      state: "closed",
      decision: null,
      closedReason: "wait_ended",
      outcome: { state: "closed", kind: "permission" },
    });
    const [card] = await db
      .select({ state: slackOutbox.settleState })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, cardId));
    expect(card).toEqual({ state: "due" });
  });

  test("still takes one when the other had run out before it was asked", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    await runsOut(first.requestId);
    const next = await turn.register({ checkpoint: false });

    await allow(turn, next.requestId);
    expect((await row(next.requestId)).answeredAt).not.toBeNull();
  });

  const settledAs = async (
    turn: Awaited<ReturnType<typeof askingTurn>>,
    first: string,
    beside: string,
    outcome: "answered" | "cancelled",
  ) => {
    await settle(turn, [
      { request_id: first, outcome: "expired" },
      outcome === "answered"
        ? { request_id: beside, outcome }
        : { request_id: beside, outcome, reason: "interrupt" },
    ]);
  };

  // Its own time against the other's, which ran out a second ago.
  test.each([
    ["the same", 0],
    ["a little earlier", -500],
    ["a little later", 500],
    ["much later", 60_000],
  ])(
    "with %s time as its own: an answer dropped with the turn reads as closed with it, one acted on as allowed",
    async (_, apartMs) => {
      for (const outcome of ["cancelled", "answered"] as const) {
        const turn = await askingTurn();
        const first = await turn.register({ checkpoint: false });
        const beside = await turn.register({ checkpoint: false });
        await allow(turn, beside.requestId);
        await runsOut(first.requestId);
        const { expiresAt } = await row(first.requestId);
        await db
          .update(pendingRequests)
          .set({ expiresAt: new Date(expiresAt.getTime() + apartMs) })
          .where(eq(pendingRequests.requestId, beside.requestId));
        const reads =
          outcome === "cancelled"
            ? {
                state: "closed",
                decision: null,
                closedReason: "wait_ended",
                outcome: { state: "closed", kind: "permission" },
              }
            : {
                state: "answered",
                decision: "allow",
                outcome: { state: "answered", decision: "allow" },
              };

        await settledAs(turn, first.requestId, beside.requestId, outcome);
        expect(await shown(turn, beside.requestId)).toMatchObject(reads);
        await finalizeInterrupted(turn, "input_wait_expired");
        expect(await shown(turn, beside.requestId)).toMatchObject(reads);
      }
    },
  );

  test("an answer dropped with a turn a person stopped still reads as given", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    const beside = await turn.register({ checkpoint: false });
    await allow(turn, beside.requestId);
    await settle(turn, [
      {
        request_id: beside.requestId,
        outcome: "cancelled",
        reason: "interrupt",
      },
    ]);
    await finalizeInterrupted(turn, "user_interrupt");
    // Its time comes only once the turn is over.
    await runsOut(first.requestId);

    expect(await shown(turn, beside.requestId)).toMatchObject({
      state: "answered",
      decision: "allow",
    });
  });

  test("answered and acted on, still reads as allowed", async () => {
    const turn = await askingTurn();
    const first = await turn.register({ checkpoint: false });
    const beside = await turn.register({ checkpoint: false });
    await allow(turn, beside.requestId);
    await settle(turn, [{ request_id: beside.requestId, outcome: "answered" }]);
    await runsOut(first.requestId);
    await settle(turn, [{ request_id: first.requestId, outcome: "expired" }]);

    expect(await shown(turn, beside.requestId)).toMatchObject({
      state: "answered",
      decision: "allow",
      outcome: { state: "answered", decision: "allow" },
    });
  });
});

describe("the receipt of the input whose turn parks", () => {
  test("a parking finalize settles it succeeded, with no error: a park waits for a person and is no failure", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();

    await finalizeInterrupted(turn, "input_wait_parked");

    expect((await row(requestId)).parkedAt).not.toBeNull();
    expect(await inputReceipt(turn.sessionId)).toEqual({
      status: "succeeded",
      error: null,
    });
  });

  test("an append_message whose turn parks settles its receipt succeeded too", async () => {
    const turn = await askingTurn();
    await turn.register();
    // The turn's input came as a message to the session, not with it.
    await db
      .update(receipts)
      .set({ operation: "append_message" })
      .where(sql`${receipts.targetRef}->>'session_id' = ${turn.sessionId}`);

    await finalizeInterrupted(turn, "input_wait_parked");

    const [found] = await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(
        and(
          eq(receipts.operation, "append_message"),
          sql`${receipts.targetRef}->>'session_id' = ${turn.sessionId}`,
        ),
      );
    expect(found).toEqual({ status: "succeeded", error: null });
  });

  test("an interrupted finalize for any other reason still settles it failed", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();

    await finalizeInterrupted(turn, "interrupted");

    expect((await row(requestId)).parkedAt).toBeNull();
    expect(await inputReceipt(turn.sessionId)).toMatchObject({
      status: "failed",
    });
  });

  test("a worker gone while the clock's park is open parks on its checkpoint and settles it succeeded too", async () => {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await parkDueRequests(db, PASS);

    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });

    expect((await row(requestId)).parkedAt).not.toBeNull();
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await inputReceipt(turn.sessionId)).toEqual({
      status: "succeeded",
      error: null,
    });
  });
});

describe("a timed park nobody answers before it expires", () => {
  const EXPIRY_PASS = { limit: 100, dryRun: false };

  // The clock's park, finalized: the worker gone, the session paused for
  // input with the request parked.
  async function parkedByClock() {
    const turn = await askingTurn();
    const { requestId } = await turn.register();
    await due(requestId);
    await parkDueRequests(db, PASS);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    return { ...turn, requestId, turnRowId: (await row(requestId)).turnId };
  }

  async function lapse(requestId: string) {
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, requestId));
  }

  async function continuationsOf(parkedTurnRowId: number) {
    return db
      .select({ message: turns.message, status: turns.status })
      .from(turnContinuations)
      .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
      .where(eq(turnContinuations.parkedTurnId, parkedTurnRowId));
  }

  test("stays paused for a person: the request expires, nothing is carried on, and no grant is made", async () => {
    const parked = await parkedByClock();
    await lapse(parked.requestId);

    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([
      parked.sessionId,
    ]);

    expect((await row(parked.requestId)).settledOutcome).toBe("expired");
    expect(await continuationsOf(parked.turnRowId)).toEqual([]);
    expect(await admission(parked.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(
      await db
        .select()
        .from(permissionGrants)
        .where(eq(permissionGrants.sessionId, parked.sessionId)),
    ).toEqual([]);
    // Held, it is no candidate for the next pass.
    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([]);
  });

  test("with no row for the removed switch, or whatever row it left, an all-expired system park stays paused", async () => {
    for (const saved of [null, false, true]) {
      const parked = await parkedByClock();
      await leaveRemovedSwitchRow(saved);
      await lapse(parked.requestId);

      expect(await expireParkedGroups(db, EXPIRY_PASS)).toContain(
        parked.sessionId,
      );

      expect((await row(parked.requestId)).settledOutcome).toBe("expired");
      expect(await continuationsOf(parked.turnRowId)).toEqual([]);
      expect(await admission(parked.sessionId)).toEqual({
        admission: "paused",
        pauseReason: "awaiting_input",
      });
    }
  });

  test("a park a person took over stays paused when its requests expire", async () => {
    const parked = await parkedByClock();
    const [before] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(eq(sessions.id, parked.sessionId));
    if (!before) throw new Error("no session");
    const taken = await createPostgresSessionControl(db).pauseAtomic({
      principal: owner,
      sessionId: parked.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: before.revision,
      reason: "mine now",
      now: new Date(),
    });
    expect(taken.outcome).toBe("accepted");
    expect(await admission(parked.sessionId)).toEqual({
      admission: "paused",
      pauseReason: null,
    });
    await lapse(parked.requestId);

    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([
      parked.sessionId,
    ]);

    expect((await row(parked.requestId)).settledOutcome).toBe("expired");
    expect(await continuationsOf(parked.turnRowId)).toEqual([]);
    expect(await admission(parked.sessionId)).toEqual({
      admission: "paused",
      pauseReason: null,
    });
  });
});
