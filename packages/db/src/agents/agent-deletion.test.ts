import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAgentStore,
  createPostgresGitHubGateStore,
  createPostgresPendingRequests,
  createPostgresPushTargets,
  createPostgresSessionControl,
  createPostgresSessionForks,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionAlias, sessionAwaitsRecovery } from "../sessions/index.ts";
import {
  sessionStateIs,
  sessionStateWord,
} from "../sessions/session-state-sql.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { checkpointOf, testWorkerGateway } from "../testing/gateway.ts";
import { idOf, person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { countedBytes } from "../testing/storage-counter.ts";

// Deleting an agent leaves its sessions to be read: what runs or waits in
// them ends saying so, and nothing puts one of them back to work.

const { agents, pendingRequests, receipts, sessions, turns } = schema;
const DELETED = "agent_deleted";

let client: PGlite;
let db: Database;
let workspaceId: string;
let releaseId: string;
let agentId: string;
let admin: Caller;
let member: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  workspaceId = randomUUID();
  releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  agentId = release.agentId;
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  admin = await person(db, workspaceId, "owner");
  member = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(member));
});

const remove = (by: Caller) =>
  createPostgresAgentStore(db).archive({
    principal: by,
    workspaceId,
    agentId,
    deletedBy: idOf(by),
  });

const waiting = () =>
  queuedSession(db, { principal: member, agentReleaseId: releaseId });

/** A session whose first turn a worker runs, with a checkpoint to go on from. */
async function running(options: { restorePoint?: true } = {}) {
  const sessionId = await waiting();
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input).not.toBeNull();
  if (options.restorePoint) {
    const { kind: _kind, ...fence } = worker.principal as Extract<
      typeof worker.principal,
      { kind: "session" }
    >;
    const committed = await commitCheckpoint(db, {
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://bucket/agent-deletion-0.json",
        manifest_sha256: "a".repeat(64),
      },
      fence,
      now: new Date(),
      sessionId,
      turnId: null,
    });
    expect(committed.outcome).toBe("committed");
  }
  return { sessionId, gateway, worker };
}

const turnsOf = (sessionId: string) =>
  db
    .select({ status: turns.status, reason: turns.terminalReason })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select({
      admissionState: sessions.admissionState,
      pauseReason: sessions.pauseReason,
      revision: sessions.revision,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("no session");
  return row;
}

/** An approval the session's running turn waits on. */
async function approval(sessionId: string) {
  const [turn] = await db
    .select({ id: turns.id, attemptId: turns.attemptId })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  if (!turn?.attemptId) throw new Error("no turn");
  const requestId = randomUUID();
  await db.insert(pendingRequests).values({
    requestId,
    sessionId,
    turnId: turn.id,
    attemptId: turn.attemptId,
    kind: "permission",
    payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    inputHash: randomUUID(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  return requestId;
}

const request = (sessionId: string, by = member) => ({
  principal: by,
  sessionId,
  idempotencyKey: randomUUID(),
  payloadHash: randomUUID(),
  now: new Date(),
});

const GOES_ON = {
  message: (sessionId: string, by?: Caller) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      ...request(sessionId, by),
      message: "go on",
      limits: { storageLimitBytes: 1e15 },
    }),
  "the turn cut off, again": (sessionId: string, by?: Caller) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      ...request(sessionId, by),
      message: "",
      continueTurn: 1,
      limits: { storageLimitBytes: 1e15 },
    }),
  resume: async (sessionId: string, by?: Caller) =>
    createPostgresSessionControl(db).resumeAtomic({
      ...request(sessionId, by),
      expectedRevision: (await sessionRow(sessionId)).revision,
    }),
  start_fresh: async (sessionId: string, by?: Caller) =>
    createPostgresSessionControl(db).decideRecoveryAtomic({
      ...request(sessionId, by),
      asWriter: true,
      decision: {
        decision: "start_fresh",
        expected_revision: (await sessionRow(sessionId)).revision,
        reason: "again",
      },
    }),
  retry_restore: async (sessionId: string, by?: Caller) =>
    createPostgresSessionControl(db).decideRecoveryAtomic({
      ...request(sessionId, by),
      asWriter: true,
      decision: {
        decision: "retry_restore",
        expected_revision: (await sessionRow(sessionId)).revision,
        reason: "again",
      },
    }),
  fork: (sessionId: string, by = member) =>
    createPostgresSessionForks(db).request({
      asker: { ownerId: workspaceId, userId: idOf(by) },
      principal: by,
      firstInput: "go on",
      requestKey: randomUUID(),
      sourceSessionId: sessionId,
    }),
} as const;

test("deleting the agent ends what runs and waits in its sessions, each saying the agent was deleted", async () => {
  const { sessionId, gateway, worker } = await running({ restorePoint: true });
  const requestId = await approval(sessionId);
  await sendInput(db, member, sessionId, "after that");
  const bare = await running();
  const unstarted = await waiting();
  const held = await countedBytes(db);
  expect(held).toBeGreaterThan(0);

  expect((await remove(admin)).outcome).toBe("archived");
  expect(await countedBytes(db)).toBe(held);

  expect(await turnsOf(sessionId)).toEqual([
    { status: "failed", reason: DELETED },
    { status: "cancelled", reason: DELETED },
  ]);
  expect(await turnsOf(bare.sessionId)).toEqual([
    { status: "failed", reason: DELETED },
  ]);
  expect(await turnsOf(unstarted)).toEqual([
    { status: "cancelled", reason: DELETED },
  ]);
  // No reason of its own: an emergency stop's would say it can be lifted.
  expect(await sessionRow(sessionId)).toMatchObject({
    admissionState: "pausing",
    pauseReason: null,
  });
  // The worker is fenced out, so nothing it still does is taken.
  await expect(
    gateway.nextInput(worker.principal, worker.scope),
  ).rejects.toThrow();

  const [closed] = await db
    .select({
      outcome: pendingRequests.settledOutcome,
      reason: pendingRequests.settledReason,
    })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  expect(closed).toEqual({ outcome: "cancelled", reason: DELETED });
  expect(
    await createPostgresPendingRequests(db).answerAtomic({
      ...request(sessionId),
      answer: {
        request_id: requestId,
        kind: "permission",
        decision: "allow",
      },
      approval: { surface: "web", decisionId: randomUUID() },
    }),
  ).toEqual({ outcome: "emergency_stopped", reason: DELETED });

  const written = await db
    .select({ operation: receipts.operation, error: receipts.error })
    .from(receipts)
    .where(eq(receipts.status, "failed"));
  expect(JSON.stringify(written)).not.toContain("emergency stop");
  expect(JSON.stringify(written)).not.toContain("permission");
});

test.each(Object.entries(GOES_ON))(
  "%s: refused because the agent was deleted, to those who still see the session alone",
  async (_name, goOn) => {
    const { sessionId } = await running({ restorePoint: true });
    expect((await remove(admin)).outcome).toBe("archived");
    expect(await goOn(sessionId)).toEqual({ outcome: DELETED });
    const outsider = await person(db, workspaceId, "member");
    expect(await goOn(sessionId, outsider)).toEqual({ outcome: "not_found" });
  },
);

test("input left queued by a deletion that stopped nothing ends as the agent's deletion, not a lost permission", async () => {
  const sessionId = await waiting();
  await sendInput(db, member, sessionId, "after that");
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, sessionId);
  await db
    .update(agents)
    .set({
      status: "archived",
      deletedAt: new Date(),
      deletedBy: idOf(admin),
    })
    .where(eq(agents.id, agentId));
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input).toBeNull();
  expect(await turnsOf(sessionId)).toEqual([
    { status: "cancelled", reason: DELETED },
    { status: "cancelled", reason: DELETED },
  ]);
});

test.each(["slot_yielded", "worker_drained"])(
  "a turn its worker then ends as %s stays the deletion's, and nothing carries it on",
  async (reason) => {
    const { sessionId, gateway, worker } = await running();
    expect((await remove(admin)).outcome).toBe("archived");
    await expect(
      gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: "1",
        finalize_key: randomUUID(),
        final_source_sequence: 0,
        terminal: { status: "interrupted", reason, result: null, usage: null },
        checkpoint: checkpointOf(sessionId, 0),
      }),
    ).rejects.toThrow();
    expect(await turnsOf(sessionId)).toEqual([
      { status: "failed", reason: DELETED },
    ]);
  },
);

test("a session of a deleted agent is read as before", async () => {
  const { sessionId } = await running();
  expect((await remove(admin)).outcome).toBe("archived");
  const detail = await createPostgresSessionReader(db).getSession(
    workspaceId,
    sessionId,
    { userId: idOf(member), apiKeyId: null, agentIds: [] },
  );
  expect(detail).toMatchObject({
    id: sessionId,
    agent: { archived: true },
  });
});

test.each([
  ["recovery_required", "needs_look", "stopped"],
  ["active", "needs_look", "stopped"],
  ["closed", "ended", "ended"],
] as const)(
  "a %s session counts as %s, and with its agent deleted as %s: it waits on nobody",
  async (admissionState, before, after) => {
    const sessionId = await waiting();
    const stand = () =>
      db
        .update(sessions)
        .set({ admissionState, status: "failed" })
        .where(eq(sessions.id, sessionId));
    const read = async () => {
      const viewer = { userId: idOf(member), apiKeyId: null, agentIds: [] };
      const detail = await createPostgresSessionReader(db).getSession(
        workspaceId,
        sessionId,
        viewer,
      );
      const [row] = await db
        .select({
          word: sessionStateWord(db),
          looks: sql<boolean>`${sessionStateIs(db, "needs_look")}`,
          decides: sql<boolean>`(${sessionAwaitsRecovery(sessionAlias("sessions"))})`,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return { state: detail?.state, ...row };
    };
    await stand();
    expect(await read()).toEqual({
      state: before,
      word: before,
      looks: before === "needs_look",
      decides: admissionState === "recovery_required",
    });
    expect((await remove(admin)).outcome).toBe("archived");
    await stand();
    expect(await read()).toEqual({
      state: after,
      word: after,
      looks: false,
      decides: false,
    });
  },
);

test("the GitHub gate and the push policy read that the session's agent was deleted", async () => {
  const { sessionId } = await running();
  const read = async () => [
    (await createPostgresGitHubGateStore(db).context(sessionId))?.agent
      ?.deleted,
    (await createPostgresPushTargets(db).findSession(workspaceId, sessionId))
      ?.agentDeleted,
  ];
  expect(await read()).toEqual([false, false]);
  expect((await remove(admin)).outcome).toBe("archived");
  expect(await read()).toEqual([true, true]);
});

test("a deletion its caller has no right to stops nothing", async () => {
  const { sessionId } = await running();
  const outsider = await person(db, workspaceId, "member");
  expect((await remove(outsider)).outcome).toBe("outranked");
  expect(await turnsOf(sessionId)).toEqual([
    { status: "running", reason: null },
  ]);
});

test("a session the agent's own pause leaves alone still takes a message", async () => {
  const { sessionId } = await running();
  await db
    .update(agents)
    .set({ status: "paused" })
    .where(eq(agents.id, agentId));
  expect(await GOES_ON.message(sessionId)).toMatchObject({
    outcome: "accepted",
  });
});
