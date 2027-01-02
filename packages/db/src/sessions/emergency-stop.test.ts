import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  DEFAULT_SURFACE_CEILING,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
  TURN_CONVERSATION_HIDDEN_REASON,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  hashConversationCallToken,
  messageOrigin,
  SecretKey,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { beginConversationTurn } from "../conversations/conversation-turns.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import {
  CREATE_SESSION,
  createPostgresSessionControl,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  SESSIONS_RESOURCE,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  conversationTurns,
  executions,
  memberships,
  pendingRequests,
  receipts,
  sessions,
  slackApps,
  slackOutbox,
  surfaceBindings,
  turns,
  unassignedSessions,
  users,
  workspaces,
} from "../schema.ts";
import { stopChannelWork } from "../surface/channel-stop.ts";
import {
  emergencyStopBindingOf,
  emergencyStopHolds,
} from "../surface/emergency-stop-hold.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { createPostgresSessionLinkStore } from "../surface/session-links.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  gatewayFailure,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { withoutLastTurn } from "../testing/last-turn.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import {
  CONTINUED_TRACE_LINE,
  NEW_WORKER_LINE,
  STOPPED_REQUEST_LINE,
  stoppedUnsavedLine,
} from "./cut-off-input.ts";
import { markCutTurnRetrySince } from "./cut-turn-retry-since.ts";
import { stopJoiningSession, stopSessionsWork } from "./emergency-stop.ts";
import {
  decideRecoveryAtomic as decideRecoveryWith,
  resumeAtomic as resumeWith,
} from "./recovery-control.ts";

// An emergency stop of one Slack channel: what runs there stops at once, what
// was about to be posted is not, and only a person goes on afterwards.

const OWNER = testCaller("00000000-0000-4000-8000-00000000000c");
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
const LIMITS = { storageLimitBytes: 1e15 };
const CHANNEL = "C0STOP";

let client: PGlite;
let db: Database;
const decideRecoveryAtomic = (
  on: Database,
  input: Parameters<typeof decideRecoveryWith>[1],
) =>
  decideRecoveryWith(on, input, {
    ...slackSessionInputParticipation,
    ...slackOutsideStopNotices,
  });
const resumeAtomic = (on: Database, input: Parameters<typeof resumeWith>[1]) =>
  resumeWith(on, input, {
    sessionHeld: slackSessionInputParticipation.sessionHeld,
    continuedSources: conversationSessionSourceParticipation.continuedSources,
    notices: slackSessionThreadNotices,
  });
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresSurfaceBindingStore(db);

async function person(workspaceId: string, role: WorkspaceRole) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: `the ${role}`,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  const caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );
  return Object.assign(caller, { userId });
}

/**
 * A running first turn ("first input") of a session whose parent is the
 * agent's private channel, and posts waiting to go to it and to another.
 */
async function stage(options: { checkpoint?: boolean } = {}) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  // A pause stands on a committed checkpoint: the restore point a resume
  // goes back to.
  if (options.checkpoint !== false) {
    const { kind: _kind, ...fence } = worker.principal as Extract<
      typeof worker.principal,
      { kind: "session" }
    >;
    const committed = await commitCheckpoint(db, {
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://bucket/stop-0.json",
        manifest_sha256: "a".repeat(64),
      },
      fence,
      now: new Date(),
      sessionId: worker.sessionId,
      turnId: null,
    });
    if (committed.outcome !== "committed") throw new Error(committed.outcome);
  }
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const owner = await person(workspaceId, "owner");
  const admin = await person(workspaceId, "owner");
  const member = await person(workspaceId, "member");
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "notes",
    name: "notes",
  });
  const key = { appId: "A0STOP", teamId: "T0STOP" };
  const appRowId = randomUUID();
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: key.appId,
    clientId: "1.stop",
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await registerSlackInstallation(db, { ...key, workspaceId });
  await verifySlackInstallation(db, { ...key, botUserId: "B0BOT" });
  const linked = await createPostgresAgentIdentityStore(db).link({
    principal: owner,
    workspaceId,
    agentId,
    key,
    credentialRef: "slack-bot-stop",
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const installationId = linked.identity.installationId;
  const bound = await store().set({
    principal: owner,
    workspaceId,
    agentId,
    channelId: CHANNEL,
    channelKind: "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (bound.outcome !== "set") throw new Error(bound.outcome);
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: key.teamId,
    channelId: CHANNEL,
  });
  await db
    .update(sessions)
    .set({ workspaceId, parentConversationId: conversation.id })
    .where(eq(sessions.id, worker.sessionId));
  for (const channelId of [CHANNEL, "C0ELSE"]) {
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      slackAppId: appRowId,
      installationId,
      kind: "reply",
      channelId,
      threadTs: "100.000100",
      body: { text: "a reply on its way" } as never,
      dedupeKey: `reply:${channelId}`,
    });
  }
  return {
    worker,
    workspaceId,
    owner,
    admin,
    member,
    agentId,
    installationId,
    bindingId: bound.binding.id,
  };
}

type Stage = Awaited<ReturnType<typeof stage>>;

const stop = (s: Stage, principal: Caller, reason = "a leak suspected") =>
  store().emergencyStop({
    principal,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    bindingId: s.bindingId,
    reason,
  });

const turnOn = (s: Stage, principal: Caller, reason?: string) =>
  store().set({
    principal,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    channelId: CHANNEL,
    channelKind: "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
    ...(reason === undefined ? {} : { reason }),
  });

// The stop of a version before the mode a stop found was kept: it writes the
// mode and its marks, and leaves that column as it was.
const olderVersionStop = (bindingId: string, stoppedBy: string) =>
  db
    .update(surfaceBindings)
    .set({
      mode: "off",
      emergencyStoppedAt: new Date(),
      emergencyStoppedBy: stoppedBy,
      emergencyStopReason: "stopped by an older version",
    })
    .where(eq(surfaceBindings.id, bindingId));

async function sessionOf(sessionId: string) {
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

const turnsOf = (sessionId: string) =>
  db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      reason: turns.terminalReason,
      prepended: turns.prependedTurn,
      skipped: turns.prependSkipReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

const codesOf = (sessionId: string) =>
  db
    .select({ code: turns.errorCode })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "failed")));

/** The fenced worker's execution is seen gone, so the pause settles. */
async function executionGone(worker: Stage["worker"]) {
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
}

/**
 * Input from the session's owner. The session leaves the workspace the stop
 * found it in first, as a session from before workspaces has none: its
 * fixture agent is no one's to use there, and the stop still holds by agent
 * and channel.
 */
const send = async (
  s: Stage,
  input: { message: string } | { continueTurn: number },
) => {
  await db
    .update(sessions)
    .set({ workspaceId: null })
    .where(eq(sessions.id, s.worker.sessionId));
  return createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ...OWNER, requestId: randomUUID() },
    sessionId: s.worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    ...("message" in input
      ? { message: input.message }
      : { message: "", continueTurn: input.continueTurn }),
    limits: LIMITS,
  });
};

const resume = async (sessionId: string) =>
  resumeAtomic(db, {
    principal: { ...OWNER, requestId: randomUUID() },
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: (await sessionOf(sessionId)).revision,
    now: new Date(),
  });

async function nextWorker(sessionId: string) {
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
  return workerOf(claimed, executionId);
}

async function delivered(worker: Awaited<ReturnType<typeof nextWorker>>) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  // What a new worker is told ahead of an input is cut-off-input's to test.
  const message = withoutLastTurn(
    next.input.message.replace(`${NEW_WORKER_LINE}\n\n`, ""),
  );
  return { ...next.input, message };
}

/** A new worker restores the session a resume left resuming. */
async function restored(sessionId: string) {
  const worker = await nextWorker(sessionId);
  await gateway.ready(worker.principal, {
    ...worker.scope,
    restored_revision: 0,
  });
  return worker;
}

/** Stopped, the execution gone, turned on again, resumed and restored. */
async function stoppedAndBack(s: Stage) {
  expect((await stop(s, s.admin)).outcome).toBe("stopped");
  await executionGone(s.worker);
  expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
  expect((await resume(s.worker.sessionId)).outcome).toBe("accepted");
  return restored(s.worker.sessionId);
}

describe("an emergency stop of a channel", () => {
  test("mid model call: the turn is cut, the session pauses, the channel's posts are cancelled and the stop line queued", async () => {
    const s = await stage();
    await db
      .update(users)
      .set({ locale: "ja" })
      .where(eq(users.id, s.admin.userId));
    const stopped = await stop(s, s.admin);
    expect(stopped).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 1, turns: 1, posts: 1 },
      binding: {
        mode: "off",
        emergencyStop: {
          stoppedBy: { userId: s.admin.userId, name: "the owner" },
          reason: "a leak suspected",
        },
      },
    });
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "pausing",
      pauseReason: "emergency_stopped",
    });
    const posts = await db
      .select({
        kind: slackOutbox.kind,
        channelId: slackOutbox.channelId,
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
        body: slackOutbox.body,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.workspaceId, s.workspaceId))
      .orderBy(asc(slackOutbox.seq));
    expect(posts).toEqual([
      {
        kind: "reply",
        channelId: CHANNEL,
        status: "failed",
        errorCode: "emergency_stopped",
        body: { text: "a reply on its way" } as never,
      },
      {
        kind: "reply",
        channelId: "C0ELSE",
        status: "pending",
        errorCode: null,
        body: { text: "a reply on its way" } as never,
      },
      {
        kind: "emergency_stop_notice",
        channelId: CHANNEL,
        status: "pending",
        errorCode: null,
        body: {
          tells: "emergencyStop",
          text: SLACK_NOTICE_MESSAGES.ja.emergencyStop,
          locale: "ja",
        } as never,
      },
    ]);
    // The fenced worker's result is not taken.
    const late = await gateway
      .finalize(s.worker.principal, {
        ...s.worker.scope,
        turn_id: "1",
        finalize_key: `${s.worker.scope.attempt_id}:1`,
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      })
      .then(
        () => "taken",
        () => "refused",
      );
    expect(late).toBe("refused");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { status: "failed", reason: "emergency_stopped" },
    ]);
    expect(await codesOf(s.worker.sessionId)).toEqual([
      { code: "SESSION_STOPPED" },
    ]);
  });

  test("the fenced worker puts no checkpoint outside a turn on the turn the stop cut off", async () => {
    const s = await stage();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const { kind: _kind, ...fence } = s.worker.principal as Extract<
      typeof s.worker.principal,
      { kind: "session" }
    >;
    // The turn ended `failed`, which on its own still takes a checkpoint:
    // only the epoch the stop moved refuses this one.
    expect(
      await createPostgresWorkerUnitOfWork(db).commitCheckpointAtomic({
        fence,
        now: new Date(),
        turnId: "1",
        checkpoint: {
          revision: 1,
          manifest_ref: "s3://bucket/stop-1.json",
          manifest_sha256: "b".repeat(64),
        },
      }),
    ).toEqual({ outcome: "stale_epoch" });
    const [session] = await db
      .select({ revision: sessions.checkpointRevision })
      .from(sessions)
      .where(eq(sessions.id, s.worker.sessionId));
    expect(session?.revision).toBe(0);
  });

  test("the receipt says who, when, which channel and why; a second stop is refused", async () => {
    const s = await stage();
    const stopped = await stop(s, s.admin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const [receipt] = await db
      .select({
        operation: receipts.operation,
        actor: receipts.actor,
        targetRef: receipts.targetRef,
        result: receipts.result,
        createdAt: receipts.createdAt,
      })
      .from(receipts)
      .where(eq(receipts.id, stopped.receiptId));
    expect(receipt).toMatchObject({
      operation: "emergency_stop_surface_binding",
      actor: { actor_user_id: s.admin.userId },
      result: {
        reason: "a leak suspected",
        stopped: { sessions: 1, turns: 1, posts: 1 },
      },
    });
    expect(JSON.stringify(receipt?.targetRef)).toContain(s.bindingId);
    expect(receipt?.createdAt).toBeInstanceOf(Date);
    expect((await stop(s, s.admin)).outcome).toBe("already_stopped");
  });

  test("a member who manages nothing cannot stop it", async () => {
    const s = await stage();
    expect((await stop(s, s.member)).outcome).not.toBe("stopped");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { status: "running" },
    ]);
    const [binding] = await db
      .select({
        mode: surfaceBindings.mode,
        at: surfaceBindings.emergencyStoppedAt,
      })
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, s.bindingId));
    expect(binding).toEqual({ mode: "on", at: null });
  });

  test("turning the channel on asks a reason and records the stop it ends", async () => {
    const s = await stage();
    await stop(s, s.admin);
    expect((await turnOn(s, s.owner)).outcome).toBe("reason_required");
    const on = await turnOn(s, s.owner, "checked, nothing leaked");
    if (on.outcome !== "set") throw new Error(on.outcome);
    expect(on.binding).toMatchObject({ mode: "on", emergencyStop: null });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, on.receiptId));
    expect(receipt?.result).toMatchObject({
      reason: "checked, nothing leaked",
      emergency_stop_ended: {
        stopped_by_user_id: s.admin.userId,
        reason: "a leak suspected",
      },
    });
  });

  test("a turn-on that names the stop it saw does not end one that came since", async () => {
    const s = await stage();
    const turnOnSeeing = (seen: Date | undefined) =>
      store().change({
        principal: s.owner,
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        channelId: CHANNEL,
        channelKind: "public_channel",
        mode: "on",
        reason: "checked",
        ...(seen === undefined ? {} : { emergencyStoppedAt: seen }),
      });
    const first = await stop(s, s.admin);
    if (first.outcome !== "stopped") throw new Error(first.outcome);
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    await Bun.sleep(5);
    const second = await stop(s, s.admin, "it leaks again");
    if (second.outcome !== "stopped") throw new Error(second.outcome);

    expect(await turnOnSeeing(first.binding.emergencyStop?.stoppedAt)).toEqual({
      outcome: "conflict",
    });
    expect(
      (await store().findBinding(s.workspaceId, s.bindingId))?.emergencyStop
        ?.reason,
    ).toBe("it leaks again");
    expect(
      (await turnOnSeeing(second.binding.emergencyStop?.stoppedAt)).outcome,
    ).toBe("set");
  });
});

describe("going on after an emergency stop", () => {
  test("no resume while the channel is stopped; after it is on, a resume starts nothing by itself", async () => {
    const s = await stage();
    await stop(s, s.admin);
    await executionGone(s.worker);
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    });
    expect((await resume(s.worker.sessionId)).outcome).toBe(
      "emergency_stopped",
    );
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    expect((await resume(s.worker.sessionId)).outcome).toBe("accepted");
    await restored(s.worker.sessionId);
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "active",
      pauseReason: null,
    });
    // Nothing queued: the cut turn waits for a person's [Continue].
    expect(await turnsOf(s.worker.sessionId)).toHaveLength(1);
  });

  test("an approval and a question its parked turn waits on are cancelled, the answered one too, and a resume after the stop carries neither on", async () => {
    const s = await stage();
    const { sessionId } = s.worker;
    const [turn] = await db
      .select({ id: turns.id, attemptId: turns.attemptId })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    if (!turn?.attemptId) throw new Error("no turn");
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.id, turn.id));
    await db
      .update(sessions)
      .set({
        admissionState: "paused",
        pauseReason: "awaiting_input",
        status: "idle",
      })
      .where(eq(sessions.id, sessionId));
    const asked = {
      sessionId,
      turnId: turn.id,
      attemptId: turn.attemptId,
      expiresAt: new Date(Date.now() + 3_600_000),
      parkedAt: new Date(),
    };
    const answered = randomUUID();
    await db.insert(pendingRequests).values([
      {
        ...asked,
        requestId: answered,
        kind: "permission",
        payload: {
          kind: "permission",
          tool: "Bash",
          input: { command: "ls" },
        },
        inputHash: randomUUID(),
        answer: {
          request_id: answered,
          kind: "permission",
          decision: "allow",
        },
        answeredAt: new Date(),
      },
      {
        ...asked,
        requestId: randomUUID(),
        kind: "question",
        payload: {
          kind: "question",
          questions: [
            {
              question_id: "q1",
              prompt: "Which branch?",
              options: [{ option_id: "o1", label: "main" }],
              multi_select: false,
              allow_free_text: false,
            },
          ],
        },
        inputHash: randomUUID(),
      },
    ]);

    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    await executionGone(s.worker);
    expect(
      await db
        .select({
          outcome: pendingRequests.settledOutcome,
          reason: pendingRequests.settledReason,
        })
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, sessionId)),
    ).toEqual([
      { outcome: "cancelled", reason: "agent_emergency_stopped" },
      { outcome: "cancelled", reason: "agent_emergency_stopped" },
    ]);

    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    expect((await resume(sessionId)).outcome).toBe("accepted");
    expect(await turnsOf(sessionId)).toHaveLength(1);
  });

  test("a continuation a second stop cancelled before it ran leaves [Continue] to take again", async () => {
    const s = await stage();
    const back = await stoppedAndBack(s);
    expect((await send(s, { continueTurn: 1 })).outcome).toBe("accepted");
    await db
      .update(sessions)
      .set({ workspaceId: s.workspaceId })
      .where(eq(sessions.id, s.worker.sessionId));
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
      { sequence: 2, status: "cancelled" },
    ]);
    await executionGone({ ...back, sessionId: s.worker.sessionId });
    expect((await turnOn(s, s.admin, "checked again")).outcome).toBe("set");
    expect((await resume(s.worker.sessionId)).outcome).toBe("accepted");
    await restored(s.worker.sessionId);
    expect((await send(s, { continueTurn: 1 })).outcome).toBe("accepted");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1 },
      { sequence: 2, status: "cancelled" },
      { sequence: 3, status: "queued" },
    ]);
  });

  test("[Continue] runs the cut-off input again", async () => {
    const s = await stage();
    const back = await stoppedAndBack(s);
    const continued = await send(s, { continueTurn: 1 });
    expect(continued.outcome).toBe("accepted");
    const input = await delivered(back);
    // Its worker held no token, so what it did outside is not known.
    expect(input.message).toBe(
      `${stoppedUnsavedLine(true)}\n\n${CONTINUED_TRACE_LINE}\n\nfirst input`,
    );
  });

  /** What a new worker is told of the stop, with what was asked before it. */
  const toldOf = (asked: string) =>
    `${stoppedUnsavedLine(true)}\n${STOPPED_REQUEST_LINE}\n\n${asked}`;

  test("the next message is told of the stopped turn's request, not to be taken up unasked, and the record says it may have reached outside", async () => {
    const s = await stage();
    const worker = await stoppedAndBack(s);
    const sent = await send(s, { message: "second input" });
    expect(sent.outcome).toBe("accepted");
    const { queued_at: queuedAt, ...first } = await delivered(worker);
    expect(first.message).toBe(
      `${toldOf("first input")}\n\nThe new request:\n\nsecond input`,
    );
    // Only the first hand-out says when the turn was queued.
    expect(queuedAt).toBeDefined();
    expect(await delivered(worker)).toEqual(first);
    const [second] = await db
      .select({
        prepended: turns.prependedTurn,
        skipped: turns.prependSkipReason,
      })
      .from(turns)
      .where(
        and(eq(turns.sessionId, s.worker.sessionId), eq(turns.sequence, 2)),
      );
    expect(second).toEqual({ prepended: 1, skipped: "left_trace" });
  });

  test("input nobody known sent, which the stop cancelled, is passed over: the next message is told of the stopped turn's", async () => {
    const s = await stage();
    expect((await send(s, { message: "queued behind" })).outcome).toBe(
      "accepted",
    );
    await db
      .update(sessions)
      .set({ workspaceId: s.workspaceId })
      .where(eq(sessions.id, s.worker.sessionId));
    const worker = await stoppedAndBack(s);
    expect((await send(s, { message: "third input" })).outcome).toBe(
      "accepted",
    );
    expect((await delivered(worker)).message).toBe(
      `${toldOf("first input")}\n\nThe new request:\n\nthird input`,
    );
    const [third] = await db
      .select({
        prepended: turns.prependedTurn,
        skipped: turns.prependSkipReason,
      })
      .from(turns)
      .where(
        and(eq(turns.sessionId, s.worker.sessionId), eq(turns.sequence, 3)),
      );
    expect(third).toEqual({ prepended: 1, skipped: "left_trace" });
  });

  test("a session with no checkpoint yet is not paused, and takes no input until the channel is on", async () => {
    const s = await stage({ checkpoint: false });
    expect(await stop(s, s.admin)).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 1, turns: 1 },
    });
    await executionGone(s.worker);
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "active",
      pauseReason: null,
    });
    for (const input of [{ message: "meanwhile" }, { continueTurn: 1 }]) {
      expect((await send(s, input)).outcome).toBe("emergency_stopped");
    }
    expect(await turnsOf(s.worker.sessionId)).toHaveLength(1);
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    expect((await send(s, { continueTurn: 1 })).outcome).toBe("accepted");
  });

  test("a session waiting for its launch is not launched, and reads idle", async () => {
    const s = await stage({ checkpoint: false });
    await db
      .update(turns)
      .set({ status: "queued", startedAt: null })
      .where(eq(turns.sessionId, s.worker.sessionId));
    await db
      .update(sessions)
      .set({ status: "queued" })
      .where(eq(sessions.id, s.worker.sessionId));
    await db
      .insert(unassignedSessions)
      .values({ sessionId: s.worker.sessionId })
      .onConflictDoNothing();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, s.worker.sessionId)),
    ).toEqual([]);
    const [row] = await db
      .select({ status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, s.worker.sessionId));
    expect(row?.status).toBe("idle");
  });
});

describe("what an emergency stop leaves the channel", () => {
  test("a conversation turn leased in the channel is never taken: its queue entry ends failed", async () => {
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const turn = await fixture.turn();
    const now = new Date();
    await queue.enqueue(turn, {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "called" as const,
      requester: { kind: "user" as const, id: "U0QUEUE" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    });
    const taken = await queue.lease({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    expect(taken?.turn_id).toBe(turn.turn_id);
    // The channel's install, in the team of the turn's conversation.
    const [channel] = await db
      .select({ teamId: schema.conversations.teamId })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.agentId, turn.scope.agent_id),
          eq(schema.conversations.channelId, "C0QUEUE"),
        ),
      );
    if (!channel?.teamId) throw new Error("no channel conversation");
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: turn.scope.workspace_id,
      appId: "A0QUEUE",
      teamId: channel.teamId,
    });

    const counts = await db.transaction((tx) =>
      stopChannelWork(
        tx as unknown as Database,
        {
          workspaceId: turn.scope.workspace_id,
          agentId: turn.scope.agent_id,
          installationId,
          channelId: "C0QUEUE",
          installationIds: [installationId],
        },
        { now, attempt: 0, principal: OWNER },
      ),
    );
    expect(counts).toEqual({ sessions: 0, turns: 1, posts: 0 });
    const [row] = await db
      .select({ state: conversationTurns.state })
      .from(conversationTurns)
      .where(eq(conversationTurns.id, turn.turn_id));
    // Only an m2 turn is leased, and the stop ends it as it ends one running.
    expect(row).toEqual({ state: "no_decision" });
    expect(await queue.outcome(turn.turn_id, now)).toEqual({
      outcome: "failed",
      reason: "emergency_stopped",
    });
  });

  test("a conversation turn running in the channel ends with no decision, and keeps the stop as why", async () => {
    const fixture = await conversationTurnQueueFixture(db);
    const { scope } = await fixture.turn();
    const begun = await beginConversationTurn(db, {
      workspaceId: scope.workspace_id,
      agentId: scope.agent_id,
      conversationId: scope.conversation_id,
      topicId: scope.topic_id,
      requester: { kind: "slack_user", id: "U0ASKER" },
      sources: null,
      releaseId: null,
      slackInstallationId: null,
      engagement: null,
    });
    if (begun.outcome !== "begun") throw new Error(begun.outcome);
    const [channel] = await db
      .select({ teamId: schema.conversations.teamId })
      .from(schema.conversations)
      .where(eq(schema.conversations.id, scope.conversation_id));
    if (!channel?.teamId) throw new Error("no channel conversation");
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: scope.workspace_id,
      appId: "A0QUEUE",
      teamId: channel.teamId,
    });

    await db.transaction((tx) =>
      stopChannelWork(
        tx as unknown as Database,
        {
          workspaceId: scope.workspace_id,
          agentId: scope.agent_id,
          installationId,
          channelId: "C0QUEUE",
          installationIds: [installationId],
        },
        { now: new Date(), attempt: 0, principal: OWNER },
      ),
    );
    const [row] = await db
      .select({
        state: conversationTurns.state,
        endReason: conversationTurns.endReason,
        endDetail: conversationTurns.endDetail,
      })
      .from(conversationTurns)
      .where(eq(conversationTurns.id, begun.turnId));
    expect(row).toEqual({
      state: "no_decision",
      endReason: "emergency_stopped",
      endDetail: null,
    });
  });

  test("nothing queued after the stop goes to the channel but the line that says so", async () => {
    const s = await stage();
    await stop(s, s.admin);
    const [notice] = await db
      .select({ slackAppId: slackOutbox.slackAppId })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "emergency_stop_notice"));
    if (!notice) throw new Error("no notice");
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      slackAppId: notice.slackAppId,
      installationId: s.installationId,
      kind: "reply",
      channelId: CHANNEL,
      threadTs: "100.000200",
      body: { text: "a late reply" } as never,
      dedupeKey: "reply:late",
    });
    const claimed = await createPostgresSlackOutboxStore(db).claim({
      limit: 10,
      leaseMs: 30_000,
    });
    expect(claimed.map((row) => [row.kind, row.channelId]).sort()).toEqual([
      ["emergency_stop_notice", CHANNEL],
      ["reply", "C0ELSE"],
    ]);
  });
});

describe("work that meets an emergency stop as it runs", () => {
  test("a session made as the stop ran is stopped as it joins the channel", async () => {
    const s = await stage();
    const late = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(late.principal, late.scope);
    if (!next.input) throw new Error("no input delivered");
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const [made] = await db
      .select({ releaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, late.sessionId));
    if (!made?.releaseId) throw new Error("no release");
    const links = createPostgresSessionLinkStore(db);
    // The link's release need not be the agent's here: not what is tested.
    await client.exec("SET session_replication_role = replica");
    const { link } = await links.reserve({
      workspaceId: s.workspaceId,
      installationId: s.installationId,
      surfaceBindingId: s.bindingId,
      surfaceRef: `${CHANNEL}:200.000100`,
      channelId: CHANNEL,
      threadId: "200.000100",
      openedByTs: "200.000100",
      agentId: s.agentId,
      releaseId: made.releaseId,
      createdBy: s.owner.userId,
    });
    await client.exec("SET session_replication_role = DEFAULT");
    await links.attachSession(link.id, late.sessionId);
    expect(await turnsOf(late.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
  });

  test("a conversation turn written after the stop is refused", async () => {
    const s = await stage();
    const [conversation] = await db
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(eq(schema.conversations.agentId, s.agentId));
    if (!conversation) throw new Error("no conversation");
    const issue = () => {
      const turnId = conversationTurnIdSchema.parse(randomUUID());
      return issueTurnPermit(db, {
        turnId,
        tokenHash: hashConversationCallToken(randomUUID()),
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        conversationId: conversation.id as never,
        topicId: conversationTopicIdSchema.parse(randomUUID()),
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        model: "claude-sonnet-5",
        maxTokens: 256,
        maxRequestBytes: 4_096,
        callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
        ttlMs: 180_000,
      });
    };
    // Another app's install in the same team binds the channel too.
    const second = { appId: "A0SECOND", teamId: "T0STOP" };
    await registerSlackInstallation(db, {
      ...second,
      workspaceId: s.workspaceId,
    });
    await verifySlackInstallation(db, { ...second, botUserId: "B0SECOND" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      key: second,
      credentialRef: "slack-bot-second",
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    expect(bound.binding.id).not.toBe(s.bindingId);
    // Before the stop the channel takes it as far as its topic.
    expect((await issue()).outcome).toBe("unknown_conversation");
    await stop(s, s.admin);
    expect((await issue()).outcome).toBe("channel_stopped");
    // Either of the two bindings holding the stop holds the channel.
    const unstop = (id: string) =>
      db
        .update(surfaceBindings)
        .set({
          emergencyStoppedAt: null,
          emergencyStoppedBy: null,
          emergencyStopReason: null,
        })
        .where(eq(surfaceBindings.id, id));
    await unstop(s.bindingId);
    expect((await issue()).outcome).toBe("channel_stopped");
    await unstop(bound.binding.id);
    expect((await issue()).outcome).toBe("unknown_conversation");
  });

  test("a send under way when the stop came is not tried again, and what waited is cancelled as the channel is turned on", async () => {
    const s = await stage();
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const sending = claimed.find((row) => row.channelId === CHANNEL);
    if (!sending) throw new Error("nothing claimed for the channel");
    expect(await outbox.beginSend(sending)).not.toBe(false);
    await stop(s, s.admin);
    const [notice] = await db
      .select({ slackAppId: slackOutbox.slackAppId })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "emergency_stop_notice"));
    if (!notice) throw new Error("no notice");
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      slackAppId: notice.slackAppId,
      installationId: s.installationId,
      kind: "reply",
      channelId: CHANNEL,
      threadTs: "100.000300",
      body: { text: "written while stopped" } as never,
      dedupeKey: "reply:meanwhile",
    });
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    // Slack's answer to the send comes only now, the channel on again.
    await outbox.settle(sending, {
      status: "pending",
      errorCode: "ratelimited",
      retryInMs: 1_000,
    });
    const rows = await db
      .select({
        key: slackOutbox.dedupeKey,
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.channelId, CHANNEL))
      .orderBy(asc(slackOutbox.seq));
    expect(rows.filter((row) => row.key.startsWith("reply:"))).toEqual([
      {
        key: `reply:${CHANNEL}`,
        status: "failed",
        errorCode: "emergency_stopped",
      },
      {
        key: "reply:meanwhile",
        status: "failed",
        errorCode: "emergency_stopped",
      },
    ]);
  });
});

describe("a session that meets an emergency stop as it is made", () => {
  test("a Slack message to a stopped channel opens no session", async () => {
    const s = await stage();
    const late = await claimedSession(db, gateway, OWNER);
    const [made] = await db
      .select({ releaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, late.sessionId));
    if (!made?.releaseId) throw new Error("no release");
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, made.releaseId));
    if (!release) throw new Error("no release row");
    await stop(s, s.admin);
    // The stopped binding is the release's agent's.
    await client.exec("SET session_replication_role = replica");
    await db
      .update(surfaceBindings)
      .set({ agentId: release.agentId })
      .where(eq(surfaceBindings.id, s.bindingId));
    await client.exec("SET session_replication_role = DEFAULT");
    const accept = (channelId: string) =>
      createPostgresSessionUnitOfWork(db).acceptInputAtomic({
        principal: { ...OWNER, requestId: randomUUID() },
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        repository: {
          id: "sample-app",
          url: "https://example.invalid/app.git",
          branch: "main",
        },
        agentReleaseId: made.releaseId as string,
        model: "claude-sonnet-5",
        message: "from Slack",
        limits: LIMITS,
        channel: "slack",
        origin: messageOrigin({
          team_id: "T0STOP",
          channel_id: channelId,
          ts: "300.000100",
          thread_ts: null,
          permalink: null,
        }),
      });
    expect((await accept(CHANNEL)).outcome).toBe("emergency_stopped");
    expect((await accept("C0ELSE")).outcome).toBe("accepted");
  });

  test("a thread's session made but not yet linked is stopped with the channel", async () => {
    const s = await stage();
    const late = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(late.principal, late.scope);
    if (!next.input) throw new Error("no input delivered");
    await db
      .update(sessions)
      .set({ workspaceId: s.workspaceId })
      .where(eq(sessions.id, late.sessionId));
    const [made] = await db
      .select({ releaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, late.sessionId));
    await client.exec("SET session_replication_role = replica");
    const { link } = await createPostgresSessionLinkStore(db).reserve({
      workspaceId: s.workspaceId,
      installationId: s.installationId,
      surfaceBindingId: s.bindingId,
      surfaceRef: `${CHANNEL}:400.000100`,
      channelId: CHANNEL,
      threadId: "400.000100",
      openedByTs: "400.000100",
      agentId: s.agentId,
      releaseId: made?.releaseId as string,
      createdBy: s.owner.userId,
    });
    // Reserved before the session was made, as a thread's link is.
    await db
      .update(schema.sessionLinks)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(schema.sessionLinks.id, link.id));
    // What the session's create left: its receipt under the link's key.
    const receiptId = randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: s.workspaceId,
      actor: null,
      requestId: null,
      operation: CREATE_SESSION,
      targetRef: { session_id: late.sessionId, turn_id: "1", request_id: null },
      status: "accepted",
      result: { session_id: late.sessionId } as never,
    });
    await db.insert(schema.idempotencyKeys).values({
      principal: s.workspaceId,
      operation: CREATE_SESSION,
      resource: SESSIONS_RESOURCE,
      key: link.id,
      payloadHash: "x",
      receiptId,
    } as never);
    await client.exec("SET session_replication_role = DEFAULT");
    expect(await stop(s, s.admin)).toMatchObject({
      outcome: "stopped",
      stopped: { turns: 2 },
    });
    expect(await turnsOf(late.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    // Linked only once the channel is on again: its cut turn is still never
    // told there as a failure.
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    await createPostgresSessionLinkStore(db).attachSession(
      link.id,
      late.sessionId,
    );
    const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(50);
    expect(owed.filter((turn) => turn.sessionId === late.sessionId)).toEqual(
      [],
    );
  });
});

describe("a session already paused when the channel is stopped", () => {
  test("its waiting input is cancelled, so a resume after the stop runs nothing", async () => {
    const s = await stage();
    // A message queued behind the running turn, then a person's pause: a
    // pause keeps what is queued for the resume.
    expect((await send(s, { message: "queued behind" })).outcome).toBe(
      "accepted",
    );
    // The pause has settled: its turn drained, its execution gone.
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(
        and(eq(turns.sessionId, s.worker.sessionId), eq(turns.sequence, 1)),
      );
    await executionGone(s.worker);
    await db
      .update(sessions)
      .set({
        admissionState: "paused",
        pauseReason: null,
        workspaceId: s.workspaceId,
      })
      .where(eq(sessions.id, s.worker.sessionId));
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: null,
    });
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    });
    expect((await turnsOf(s.worker.sessionId))[1]).toMatchObject({
      sequence: 2,
      status: "cancelled",
    });
  });
});

describe("a session waiting on a decision when the channel is stopped", () => {
  for (const state of ["recovery_required", "stopped"] as const) {
    test(`${state}: its waiting input is cancelled and no decision puts it back to work`, async () => {
      const s = await stage();
      expect((await send(s, { message: "queued behind" })).outcome).toBe(
        "accepted",
      );
      await db
        .update(turns)
        .set({ status: "completed", endedAt: new Date() })
        .where(
          and(eq(turns.sessionId, s.worker.sessionId), eq(turns.sequence, 1)),
        );
      await executionGone(s.worker);
      await db
        .update(sessions)
        .set({ admissionState: state, workspaceId: s.workspaceId })
        .where(eq(sessions.id, s.worker.sessionId));
      expect((await stop(s, s.admin)).outcome).toBe("stopped");
      expect(await sessionOf(s.worker.sessionId)).toMatchObject({
        admissionState: state,
      });
      expect((await turnsOf(s.worker.sessionId))[1]).toMatchObject({
        sequence: 2,
        status: "cancelled",
      });
      for (const decision of ["start_fresh", "retry_restore"] as const) {
        const decided = await decideRecoveryAtomic(db, {
          principal: { ...OWNER, requestId: randomUUID() },
          sessionId: s.worker.sessionId,
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          decision: {
            decision,
            reason: "try again",
            expected_revision: (await sessionOf(s.worker.sessionId)).revision,
          },
          now: new Date(),
        });
        expect(decided.outcome).toBe("emergency_stopped");
      }
    });
  }
});

describe("a session a person ended when the channel is stopped", () => {
  for (const [end, state] of [
    ["terminateAtomic", "closed"],
    ["closeAtomic", "closing"],
  ] as const) {
    test(`${state}: covered while an execution is bound to it, and closed as asked`, async () => {
      const s = await stage();
      const { sessionId, executionId } = s.worker;
      const ended = await createPostgresSessionControl(db)[end]({
        principal: OWNER,
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        expectedRevision: (await sessionOf(sessionId)).revision,
        reason: null,
        now: new Date(),
      });
      if (ended.outcome !== "accepted") throw new Error(ended.outcome);
      expect((await sessionOf(sessionId)).admissionState).toBe(state);
      // The kill is asked for again even where an earlier one was lost.
      await db
        .update(executions)
        .set({ desiredState: "running" })
        .where(eq(executions.id, executionId));

      expect((await stop(s, s.admin)).outcome).toBe("stopped");
      const [execution] = await db
        .select({ desired: executions.desiredState })
        .from(executions)
        .where(eq(executions.id, executionId));
      expect(execution?.desired).toBe("terminated");
      const refused = await gatewayFailure(
        gateway.nextInput(s.worker.principal, s.worker.scope),
      );
      expect(refused.code).toBe("STALE_EPOCH");

      await executionGone(s.worker);
      expect((await sessionOf(sessionId)).admissionState).toBe("closed");
      const [receipt] = await db
        .select({ status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, ended.response.receipt_id));
      expect(receipt?.status).toBe("succeeded");
    });
  }
});

describe("a post that meets an emergency stop as it goes", () => {
  test("one claimed as the stop ran does not begin once it has", async () => {
    const s = await stage();
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const row = claimed.find((post) => post.channelId === CHANNEL);
    if (!row) throw new Error("nothing claimed for the channel");
    const held = await client.query<{ value: string }>(
      "SELECT CAST(claim_token AS text) AS value FROM slack_outbox WHERE id = $1",
      [row.id],
    );
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    // Written and claimed after the stop's cancel, before it committed.
    await client.query(
      `UPDATE slack_outbox SET (status, error_code, claim_token, lease_expires_at)
        = ('pending', NULL, CAST($2 AS uuid), now() + interval '30 seconds')
       WHERE id = $1`,
      [row.id, held.rows[0]?.value],
    );
    expect(await outbox.beginSend(row)).toBe(false);
    const [after] = await db
      .select({ status: slackOutbox.status, errorCode: slackOutbox.errorCode })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, row.id));
    expect(after).toEqual({ status: "failed", errorCode: "emergency_stopped" });
  });

  test("a reaction under way when the stop came is not asked for again once its lease lapses", async () => {
    const s = await stage();
    await stop(s, s.admin);
    const [notice] = await db
      .select({ slackAppId: slackOutbox.slackAppId })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "emergency_stop_notice"));
    if (!notice) throw new Error("no notice");
    const id = randomUUID();
    await db.insert(slackOutbox).values({
      id,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      slackAppId: notice.slackAppId,
      installationId: s.installationId,
      kind: "reaction",
      channelId: CHANNEL,
      threadTs: "100.000300",
      body: { name: "eyes", timestamp: "100.000300" } as never,
      dedupeKey: "reaction:under-way",
    });
    // Sending when the stop marked it; the channel is on before its lease
    // lapses.
    await client.query(
      `UPDATE slack_outbox SET status = 'sending', error_code = 'emergency_stopped',
        attempts = 1, claim_token = gen_random_uuid(),
        lease_expires_at = now() - interval '1 second'
       WHERE id = $1`,
      [id],
    );
    expect((await turnOn(s, s.admin, "checked")).outcome).toBe("set");
    await createPostgresSlackOutboxStore(db).expireSending();
    const [after] = await db
      .select({ status: slackOutbox.status })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, id));
    expect(after?.status).not.toBe("pending");
  });
});

describe("the same channel id in another Slack team", () => {
  test("is another channel: the stop leaves its work alone", async () => {
    const s = await stage();
    const other = { appId: "A0STOP", teamId: "T0OTHER" };
    await registerSlackInstallation(db, {
      ...other,
      workspaceId: s.workspaceId,
    });
    await verifySlackInstallation(db, { ...other, botUserId: "B0OTHER" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      key: other,
      credentialRef: "slack-bot-other",
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    // The newest install is the one a save writes.
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    expect(bound.binding.id).not.toBe(s.bindingId);
    const conversation = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      teamId: other.teamId,
      channelId: CHANNEL,
    });
    const there = await claimedSession(db, gateway, OWNER);
    if (!(await gateway.nextInput(there.principal, there.scope)).input) {
      throw new Error("no input delivered");
    }
    await db
      .update(sessions)
      .set({
        workspaceId: s.workspaceId,
        parentConversationId: conversation.id,
      })
      .where(eq(sessions.id, there.sessionId));
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    expect(await turnsOf(there.sessionId)).toMatchObject([
      { sequence: 1, status: "running" },
    ]);
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
    expect(await emergencyStopHolds(db, there.sessionId)).toBe(false);
  });
});

describe("a stop that cancelled input behind the cut-off turn", () => {
  test("[Continue] still takes the cut-off turn once the channel is on", async () => {
    const s = await stage();
    expect((await send(s, { message: "queued behind" })).outcome).toBe(
      "accepted",
    );
    await db
      .update(sessions)
      .set({ workspaceId: s.workspaceId })
      .where(eq(sessions.id, s.worker.sessionId));
    await stoppedAndBack(s);
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
      { sequence: 2, status: "cancelled" },
    ]);
    expect((await send(s, { continueTurn: 1 })).outcome).toBe("accepted");
  });
});

describe("the stop's own line", () => {
  test("the stop's line waits for a send already under way in the channel", async () => {
    const s = await stage();
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const sending = claimed.find((row) => row.channelId === CHANNEL);
    if (!sending) throw new Error("nothing claimed for the channel");
    expect(await outbox.beginSend(sending)).not.toBe(false);
    await stop(s, s.admin);
    const kinds = async () =>
      (await outbox.claim({ limit: 10, leaseMs: 30_000 })).map(
        (row) => row.kind,
      );
    expect(await kinds()).not.toContain("emergency_stop_notice");
    await outbox.settle(sending, { status: "sent", slackTs: "100.000200" });
    expect(await kinds()).toContain("emergency_stop_notice");
  });

  test("the stop's line does not wait for another agent's send in the channel", async () => {
    const s = await stage();
    const [app] = await db
      .select({ id: slackApps.id })
      .from(slackApps)
      .where(eq(slackApps.agentId, s.agentId));
    if (!app) throw new Error("no app");
    const other = randomUUID();
    await fixtureAgent(db, {
      id: other,
      workspaceId: s.workspaceId,
      managingTeamId: await fixtureTeam(db, s.workspaceId),
      slug: "other",
      name: "other",
    });
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      agentId: other,
      slackAppId: app.id,
      installationId: s.installationId,
      kind: "reply",
      channelId: CHANNEL,
      threadTs: "100.000100",
      body: { text: "another agent's reply" } as never,
      dedupeKey: "reply:other-agent",
    });
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const sending = claimed.find((row) => row.agentId === other);
    if (!sending) throw new Error("the other agent's reply was not claimed");
    expect(await outbox.beginSend(sending)).not.toBe(false);
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(
      (await outbox.claim({ limit: 10, leaseMs: 30_000 })).map(
        (row) => row.kind,
      ),
    ).toContain("emergency_stop_notice");
  });

  test("the stop's line is told to a channel waiting for approval", async () => {
    const s = await stage();
    await db
      .update(surfaceBindings)
      .set({ surfaceKind: "private_channel", status: "pending_approval" })
      .where(eq(surfaceBindings.id, s.bindingId));
    const stopped = await stop(s, s.admin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    // Refused after the stop by one of the agent's managers: its line still goes.
    await db.insert(schema.agentAdmins).values({
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      userId: s.owner.actor?.userId ?? "",
    });
    const refused = await store().reject({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      bindingId: s.bindingId,
      revision: stopped.binding.revision,
    });
    expect(refused.outcome).toBe("resolved");
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    expect(claimed.map((row) => row.kind)).toContain("emergency_stop_notice");
  });
});

describe("two installs of one Slack team in the channel", () => {
  async function secondInstall(s: Stage) {
    const second = { appId: "A0SECOND", teamId: "T0STOP" };
    const appRowId = randomUUID();
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId: s.workspaceId,
      kind: "agent",
      agentId: s.agentId,
      // The agent's one live app is the first's; the row is only what the
      // second install's posts name.
      state: "failed",
      appId: second.appId,
      clientId: "2.stop",
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    await registerSlackInstallation(db, {
      ...second,
      workspaceId: s.workspaceId,
    });
    await verifySlackInstallation(db, { ...second, botUserId: "B0SECOND" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      key: second,
      credentialRef: "slack-bot-second",
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    return { appRowId, installationId: linked.identity.installationId };
  }

  const postThrough = (
    s: Stage,
    install: { appRowId: string; installationId: string },
    channelId: string,
    dedupeKey: string,
  ) =>
    db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      slackAppId: install.appRowId,
      installationId: install.installationId,
      kind: "reply",
      channelId,
      threadTs: "100.000100",
      body: { text: "a reply on its way" } as never,
      dedupeKey,
    });

  const stopsOf = async (ids: readonly string[]) =>
    (
      await db
        .select({
          id: surfaceBindings.id,
          stoppedAt: surfaceBindings.emergencyStoppedAt,
        })
        .from(surfaceBindings)
        .where(inArray(surfaceBindings.id, [...ids]))
    ).map((row) => row.stoppedAt !== null);

  const resultOf = async (receiptId: string) => {
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    return row?.result as Record<string, unknown> | undefined;
  };

  test("one stop covers both: the other install posts nothing after its line, and turning it on frees both", async () => {
    const s = await stage();
    const b = await secondInstall(s);
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    expect(bound.binding.id).not.toBe(s.bindingId);
    const both = [s.bindingId, bound.binding.id].sort();
    await postThrough(s, b, CHANNEL, "reply:b-before");
    await postThrough(s, b, "C0ELSE", "reply:b-else");

    // Stopped through the older install's binding.
    const stopped = await stop(s, s.admin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    expect(await stopsOf(both)).toEqual([true, true]);
    expect(
      ((await resultOf(stopped.receiptId))?.surface_binding_ids as string[])
        .slice()
        .sort(),
    ).toEqual(both);
    expect(await stop(s, s.admin)).toMatchObject({
      outcome: "already_stopped",
    });
    await postThrough(s, b, CHANNEL, "reply:b-after");

    const outbox = createPostgresSlackOutboxStore(db);
    const began: string[] = [];
    for (const row of await outbox.claim({ limit: 50, leaseMs: 30_000 })) {
      if ((await outbox.beginSend(row)) !== false) {
        began.push(`${row.kind}:${row.channelId}`);
      }
    }
    // The other channel's posts go out, the stopped channel's only line.
    expect(began.sort()).toEqual(
      [
        `emergency_stop_notice:${CHANNEL}`,
        "reply:C0ELSE",
        "reply:C0ELSE",
      ].sort(),
    );

    const on = await turnOn(s, s.owner, "checked, it was a false alarm");
    if (on.outcome !== "set") throw new Error(on.outcome);
    expect(on.binding.id).toBe(bound.binding.id);
    expect(await stopsOf(both)).toEqual([false, false]);
    const ended = (await resultOf(on.receiptId))?.emergency_stop_ended as {
      surface_binding_ids: string[];
    };
    expect(ended.surface_binding_ids.slice().sort()).toEqual(both);
    const left = await db
      .select({ status: slackOutbox.status })
      .from(slackOutbox)
      .where(
        and(
          eq(slackOutbox.installationId, b.installationId),
          eq(slackOutbox.channelId, CHANNEL),
        ),
      );
    expect(left.map((row) => row.status)).toEqual(["failed", "failed"]);
  });

  test("a post through an install with no binding of the channel is held as well", async () => {
    const s = await stage();
    const b = await secondInstall(s);
    await postThrough(s, b, CHANNEL, "reply:b-before");
    await postThrough(s, b, "C0ELSE", "reply:b-else");
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    await postThrough(s, b, CHANNEL, "reply:b-after");
    const outbox = createPostgresSlackOutboxStore(db);
    const began: string[] = [];
    for (const row of await outbox.claim({ limit: 50, leaseMs: 30_000 })) {
      if (
        row.installationId === b.installationId &&
        (await outbox.beginSend(row)) !== false
      ) {
        began.push(`${row.kind}:${row.channelId}`);
      }
    }
    expect(began).toEqual(["reply:C0ELSE"]);
    const rows = await db
      .select({ key: slackOutbox.dedupeKey, status: slackOutbox.status })
      .from(slackOutbox)
      .where(
        and(
          eq(slackOutbox.installationId, b.installationId),
          eq(slackOutbox.channelId, CHANNEL),
        ),
      )
      .orderBy(asc(slackOutbox.dedupeKey));
    expect(rows).toEqual([
      { key: "reply:b-after", status: "pending" },
      { key: "reply:b-before", status: "failed" },
    ]);
  });

  test("a channel the other install's bot is invited to while the stop holds starts stopped", async () => {
    const s = await stage();
    const b = await secondInstall(s);
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const joined = await store().ensureInvitedChannel(
      b.installationId,
      CHANNEL,
      "public_channel",
    );
    expect(joined?.emergencyStop?.reason).toBe("a leak suspected");
    expect(joined?.mode).toBe("off");
  });

  test("a thread linked through an install whose binding is gone stays held", async () => {
    const s = await stage();
    const b = await secondInstall(s);
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const [made] = await db
      .select({ releaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, s.worker.sessionId));
    if (!made?.releaseId) throw new Error("no release");
    await db
      .update(sessions)
      .set({ parentConversationId: null })
      .where(eq(sessions.id, s.worker.sessionId));
    const links = createPostgresSessionLinkStore(db);
    await client.exec("SET session_replication_role = replica");
    const { link } = await links.reserve({
      workspaceId: s.workspaceId,
      installationId: s.installationId,
      surfaceBindingId: s.bindingId,
      surfaceRef: `${CHANNEL}:300.000100`,
      channelId: CHANNEL,
      threadId: "300.000100",
      openedByTs: "300.000100",
      agentId: s.agentId,
      releaseId: made.releaseId,
      createdBy: s.owner.userId,
    });
    await client.exec("SET session_replication_role = DEFAULT");
    await links.attachSession(link.id, s.worker.sessionId);
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
    // The first install's binding goes, as a revoke of its identity takes it.
    await db
      .update(surfaceBindings)
      .set({ revokedAt: new Date(), status: "revoked" })
      .where(eq(surfaceBindings.id, s.bindingId));
    expect(b.installationId).not.toBe(s.installationId);
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
  });

  test("a stop outlives the binding it marked: a channel joined again starts stopped, and turning it on ends it", async () => {
    const s = await stage();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    // Refused or its identity revoked: the binding goes, its stop stays.
    await db
      .update(surfaceBindings)
      .set({ revokedAt: new Date(), status: "revoked" })
      .where(eq(surfaceBindings.id, s.bindingId));
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
    expect((await send(s, { message: "meanwhile" })).outcome).toBe(
      "emergency_stopped",
    );
    const joined = await store().ensureInvitedChannel(
      s.installationId,
      CHANNEL,
      "public_channel",
    );
    expect(joined?.emergencyStop?.reason).toBe("a leak suspected");
    if (!joined) throw new Error("not joined");
    expect(
      (await turnOn(s, s.owner, "checked, it was a false alarm")).outcome,
    ).toBe("set");
    expect(await stopsOf([s.bindingId, joined.id])).toEqual([false, false]);
  });

  test("a session through an install whose identity went is stopped with the rest", async () => {
    const s = await stage();
    const b = await secondInstall(s);
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const [made] = await db
      .select({ releaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, s.worker.sessionId));
    if (!made?.releaseId) throw new Error("no release");
    await db
      .update(sessions)
      .set({ parentConversationId: null })
      .where(eq(sessions.id, s.worker.sessionId));
    const links = createPostgresSessionLinkStore(db);
    await client.exec("SET session_replication_role = replica");
    const { link } = await links.reserve({
      workspaceId: s.workspaceId,
      installationId: b.installationId,
      surfaceBindingId: bound.binding.id,
      surfaceRef: `${CHANNEL}:400.000100`,
      channelId: CHANNEL,
      threadId: "400.000100",
      openedByTs: "400.000100",
      agentId: s.agentId,
      releaseId: made.releaseId,
      createdBy: s.owner.userId,
    });
    await client.exec("SET session_replication_role = DEFAULT");
    await links.attachSession(link.id, s.worker.sessionId);
    await db
      .update(surfaceBindings)
      .set({ revokedAt: new Date(), status: "revoked" })
      .where(eq(surfaceBindings.id, bound.binding.id));
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
  });

  test("another agent's post through the same install is left alone", async () => {
    const s = await stage();
    const [app] = await db
      .select({ id: slackApps.id })
      .from(slackApps)
      .where(eq(slackApps.agentId, s.agentId));
    if (!app) throw new Error("no app");
    // An install that went on to another agent keeps its id.
    const other = randomUUID();
    await fixtureAgent(db, {
      id: other,
      workspaceId: s.workspaceId,
      managingTeamId: await fixtureTeam(db, s.workspaceId),
      slug: "other",
      name: "other",
    });
    await db.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      agentId: other,
      slackAppId: app.id,
      installationId: s.installationId,
      kind: "reply",
      channelId: CHANNEL,
      threadTs: "100.000100",
      body: { text: "another agent's reply" } as never,
      dedupeKey: "reply:other-agent",
    });
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const [row] = await db
      .select({ status: slackOutbox.status })
      .from(slackOutbox)
      .where(eq(slackOutbox.dedupeKey, "reply:other-agent"));
    expect(row?.status).toBe("pending");
  });

  test("a binding written while the stop holds starts stopped", async () => {
    const s = await stage();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    await secondInstall(s);
    const saved = await store().set({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "off",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });
    if (saved.outcome !== "set") throw new Error(saved.outcome);
    expect(saved.binding.id).not.toBe(s.bindingId);
    expect(saved.binding.emergencyStop?.reason).toBe("a leak suspected");
    expect(saved.binding.mode).toBe("off");
    expect((await turnOn(s, s.owner)).outcome).toBe("reason_required");
    expect(
      (await turnOn(s, s.owner, "checked, it was a false alarm")).outcome,
    ).toBe("set");
    expect(await stopsOf([s.bindingId, saved.binding.id])).toEqual([
      false,
      false,
    ]);
  });

  test("a member's turn-on by the first install's binding ends its stop alone: the other keeps its narrowed ceiling, its off and its stop", async () => {
    const s = await stage();
    await secondInstall(s);
    const narrowed = await store().set({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: {
        ...DEFAULT_SURFACE_CEILING,
        actions: DEFAULT_SURFACE_CEILING.actions.slice(0, 1),
      },
    });
    if (narrowed.outcome !== "set") throw new Error(narrowed.outcome);
    const other = narrowed.binding.id;
    expect(other).not.toBe(s.bindingId);
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const rowsOf = () =>
      db
        .select({
          id: surfaceBindings.id,
          mode: surfaceBindings.mode,
          actions: surfaceBindings.ceilingActions,
          home: surfaceBindings.home,
          stopped: surfaceBindings.emergencyStoppedAt,
        })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.workspaceId, s.workspaceId))
        .orderBy(asc(surfaceBindings.id));
    const receiptCount = async () =>
      (
        await db
          .select({ id: receipts.id })
          .from(receipts)
          .where(eq(receipts.ownerId, s.workspaceId))
      ).length;
    const before = await rowsOf();
    const receiptsBefore = await receiptCount();

    const ended = await store().endEmergencyStop({
      principal: s.member,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      bindingId: s.bindingId,
      reason: "checked it",
    });
    if (ended.outcome !== "ended") throw new Error(ended.outcome);
    expect(ended.bindingId).toBe(s.bindingId);
    const after = await rowsOf();
    expect(after).toHaveLength(before.length);
    expect(after.find((row) => row.id === other)).toEqual(
      before.find((row) => row.id === other),
    );
    expect(after.find((row) => row.id === other)).toMatchObject({
      mode: "off",
      actions: DEFAULT_SURFACE_CEILING.actions.slice(0, 1),
    });
    expect(after.find((row) => row.id === s.bindingId)).toMatchObject({
      mode: "on",
      actions: [...DEFAULT_SURFACE_CEILING.actions],
      home: false,
      stopped: null,
    });
    expect(await receiptCount()).toBe(receiptsBefore + 1);
    // The other install's stop still holds the channel, until its own id.
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
    expect((await emergencyStopBindingOf(db, s.worker.sessionId))?.id).toBe(
      other,
    );
  });

  test("turned on through the other install, the first's binding keeps no mode an older version's stop of it could turn it on by", async () => {
    const s = await stage();
    await secondInstall(s);
    const bound = await turnOn(s, s.owner);
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    const on = await turnOn(s, s.owner, "checked it");
    if (on.outcome !== "set") throw new Error(on.outcome);
    expect(on.binding.id).toBe(bound.binding.id);
    const first = async () => {
      const [row] = await db
        .select({
          mode: surfaceBindings.mode,
          stopped: surfaceBindings.emergencyStoppedAt,
          prior: surfaceBindings.emergencyStopPriorMode,
        })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, s.bindingId));
      return row;
    };
    expect(await first()).toEqual({ mode: "off", stopped: null, prior: null });
    await olderVersionStop(s.bindingId, s.admin.userId);
    const ended = await store().endEmergencyStop({
      principal: s.member,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      bindingId: s.bindingId,
      reason: "checked it",
    });
    expect(ended.outcome).toBe("ended");
    expect(await first()).toEqual({ mode: "off", stopped: null, prior: null });
  });
});

describe("an owner hides the session's conversation", () => {
  const hidden = (s: Stage) =>
    db.transaction((tx) =>
      stopSessionsWork(
        tx as unknown as Database,
        [s.worker.sessionId],
        {
          now: new Date(),
          attempt: 0,
          cause: TURN_CONVERSATION_HIDDEN_REASON,
        },
        {
          turnsCut: async () => {},
          queuedInputCancelled: async () => {},
          notices: slackSessionThreadNotices,
        },
      ),
    );

  for (const checkpoint of [true, false]) {
    test(`the next message goes on from the cut turn, ${checkpoint ? "on its checkpoint" : "with no checkpoint yet"}`, async () => {
      await markCutTurnRetrySince(db);
      const s = await stage({ checkpoint });
      expect(await hidden(s)).toEqual({ sessions: 1, turns: 1 });
      await executionGone(s.worker);
      expect(await sessionOf(s.worker.sessionId)).toMatchObject({
        admissionState: "active",
        pauseReason: null,
      });
      expect(
        await db
          .select({ id: receipts.id })
          .from(receipts)
          .where(
            and(
              eq(receipts.operation, "pause"),
              sql`${receipts.targetRef} ->> 'session_id' = ${s.worker.sessionId}`,
            ),
          ),
      ).toEqual([]);
      // Nothing starts by itself.
      expect(await turnsOf(s.worker.sessionId)).toMatchObject([
        { sequence: 1, status: "failed", reason: "conversation_hidden" },
      ]);
      expect((await send(s, { message: "go on" })).outcome).toBe("accepted");
      const worker = checkpoint
        ? await restored(s.worker.sessionId)
        : await nextWorker(s.worker.sessionId);
      const { message } = await delivered(worker);
      expect(message).toContain("first input");
      expect(message).toContain("go on");
    });
  }

  for (const [state, reason, after] of [
    ["paused", null, "paused"],
    ["paused", "heavy_token_use", "paused"],
    ["paused", "emergency_stopped", "paused"],
    ["paused", "awaiting_input", "active"],
    ["pausing", "heavy_token_use", "paused"],
    ["pausing", "awaiting_input", "active"],
  ] as const) {
    test(`${state} for ${reason ?? "a person"}: ${after} afterwards`, async () => {
      const s = await stage();
      if (state === "paused") {
        await db
          .update(turns)
          .set({ status: "completed", endedAt: new Date() })
          .where(eq(turns.sessionId, s.worker.sessionId));
        await executionGone(s.worker);
      }
      await db
        .update(sessions)
        .set({ admissionState: state, pauseReason: reason })
        .where(eq(sessions.id, s.worker.sessionId));
      await hidden(s);
      if (state === "pausing") await executionGone(s.worker);
      expect(await sessionOf(s.worker.sessionId)).toMatchObject({
        admissionState: after,
        pauseReason: after === "paused" ? reason : null,
      });
    });
  }
});

describe("a stop of a session without its surface's part", () => {
  async function running() {
    const session = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(session.principal, session.scope);
    if (!next.input) throw new Error("no input delivered");
    return session.sessionId;
  }

  test("is refused before it issues any statement", async () => {
    // A transaction that records anything asked of it: a refused stop asks
    // nothing.
    const asked: string[] = [];
    const tx = new Proxy(
      {},
      {
        get: (_target, name) => {
          asked.push(String(name));
          throw new Error("the transaction was used");
        },
      },
    ) as Database;
    const sessionId = randomUUID();
    for (const participation of [undefined, null, {}, { turnsCut: 1 }]) {
      await expect(
        stopSessionsWork(
          tx,
          [sessionId],
          { now: new Date(), attempt: 0 },
          participation as never,
        ),
      ).rejects.toThrow("a stop of a session needs its surface's part");
      await expect(
        stopJoiningSession(tx, sessionId, participation as never),
      ).rejects.toThrow("a stop of a session needs its surface's part");
    }
    expect(asked).toEqual([]);
  });

  test("with it, the surface hears of each session whose turns the stop cut", async () => {
    const sessionId = await running();
    const told: string[] = [];
    const counts = await db.transaction((tx) =>
      stopSessionsWork(
        tx as unknown as Database,
        [sessionId],
        { now: new Date(), attempt: 0 },
        {
          turnsCut: async (_tx, id) => {
            told.push(id);
          },
          queuedInputCancelled: async () => {},
          notices: slackSessionThreadNotices,
        },
      ),
    );
    expect(counts).toEqual({ sessions: 1, turns: 1 });
    expect(told).toEqual([sessionId]);
    const cut = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(cut.map((turn) => turn.status)).toEqual(["failed"]);
  });

  test("two or more sessions are stopped and locked in id order, whatever order they come in", async () => {
    const ids = [await running(), await running(), await running()];
    const ascending = [...ids].sort();
    // Each session's id as the stop first takes its row for update.
    const locked: string[] = [];
    const recording = drizzle(client, {
      schema,
      logger: {
        logQuery(query, params) {
          const id = String(params[0]);
          if (
            /from "sessions" .*for update/.test(query) &&
            ids.includes(id) &&
            !locked.includes(id)
          ) {
            locked.push(id);
          }
        },
      },
    }) as unknown as Database;
    const told: string[] = [];
    await recording.transaction((tx) =>
      stopSessionsWork(
        tx as unknown as Database,
        [...ascending].reverse(),
        { now: new Date(), attempt: 0 },
        {
          turnsCut: async (_tx, id) => {
            told.push(id);
          },
          queuedInputCancelled: async () => {},
          notices: slackSessionThreadNotices,
        },
      ),
    );
    expect(locked).toEqual(ascending);
    expect(told).toEqual(ascending);
  });
});

describe("a member of the channel turns it on (reenable)", () => {
  const memberTurnOn = (s: Stage, principal: Caller, reason = "checked it") =>
    store().endEmergencyStop({
      principal,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      bindingId: s.bindingId,
      reason,
    });

  const bindingOf = async (bindingId: string) => {
    const [row] = await db
      .select({
        mode: surfaceBindings.mode,
        at: surfaceBindings.emergencyStoppedAt,
        prior: surfaceBindings.emergencyStopPriorMode,
        revision: surfaceBindings.revision,
        actions: surfaceBindings.ceilingActions,
        home: surfaceBindings.home,
      })
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, bindingId));
    return row;
  };

  const saveOff = (s: Stage) =>
    store().set({
      principal: s.owner,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "off",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });

  const counts = async (s: Stage) => ({
    bindings: (
      await db
        .select({ id: surfaceBindings.id })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.workspaceId, s.workspaceId))
    ).length,
    receipts: (
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.ownerId, s.workspaceId))
    ).length,
  });

  const turnOnReceipts = (s: Stage) =>
    db
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, s.workspaceId),
          eq(receipts.operation, "set_surface_binding"),
        ),
      );

  test("a member with no manager's right ends the stop, and the receipt says who, when and why", async () => {
    const s = await stage();
    await stop(s, s.admin);
    const before = await counts(s);
    const on = await memberTurnOn(s, s.member, "checked with the team");
    if (on.outcome !== "ended") throw new Error(on.outcome);
    expect(on.bindingId).toBe(s.bindingId);
    // On when the stop came, so on again; its settings as they were.
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "on",
      at: null,
      prior: null,
      actions: [...DEFAULT_SURFACE_CEILING.actions],
      home: false,
    });
    expect(await counts(s)).toEqual({
      bindings: before.bindings,
      receipts: before.receipts + 1,
    });
    const [receipt] = await db
      .select({
        operation: receipts.operation,
        actor: receipts.actor,
        createdAt: receipts.createdAt,
        result: receipts.result,
      })
      .from(receipts)
      .where(eq(receipts.id, on.receiptId));
    expect(receipt).toMatchObject({
      operation: "set_surface_binding",
      actor: { actor_user_id: s.member.userId },
      result: {
        reason: "checked with the team",
        ended_by: "channel_member",
        emergency_stop_ended: {
          stopped_by_user_id: s.admin.userId,
          reason: "a leak suspected",
          surface_binding_ids: [s.bindingId],
        },
      },
    });
    expect(receipt?.createdAt).toBeInstanceOf(Date);
  });

  test("turned on twice: the second answers not_stopped, and the binding and its receipts change once", async () => {
    const s = await stage();
    await stop(s, s.admin);
    const receiptsBefore = (await turnOnReceipts(s)).length;
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    const once = await bindingOf(s.bindingId);
    expect(await memberTurnOn(s, s.member)).toEqual({
      outcome: "not_stopped",
      bindingId: s.bindingId,
    });
    expect(await bindingOf(s.bindingId)).toEqual(once);
    expect(await turnOnReceipts(s)).toHaveLength(receiptsBefore + 1);
  });

  test("the session the stop paused stays paused once the channel is on, and no turn is added", async () => {
    const s = await stage();
    await stop(s, s.admin);
    await executionGone(s.worker);
    const turnsBefore = await turnsOf(s.worker.sessionId);
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    });
    expect(await turnsOf(s.worker.sessionId)).toEqual(turnsBefore);
    // A person's resume is what takes it on now.
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(false);
  });

  test("the session's detail names the binding while the stop holds, and none before or after", async () => {
    const s = await stage();
    expect(await emergencyStopBindingOf(db, s.worker.sessionId)).toBeNull();
    await stop(s, s.admin);
    expect((await emergencyStopBindingOf(db, s.worker.sessionId))?.id).toBe(
      s.bindingId,
    );
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    expect(await emergencyStopBindingOf(db, s.worker.sessionId)).toBeNull();
  });

  test("a channel its owner had off stays off when a member ends the stop", async () => {
    const s = await stage();
    expect((await saveOff(s)).outcome).toBe("set");
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "off",
      at: null,
    });
  });

  test("a channel its owner saved off while it was stopped stays off when a member ends the stop", async () => {
    const s = await stage();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect((await saveOff(s)).outcome).toBe("set");
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "off",
      at: null,
    });
  });

  test("a channel its owner turned on and then saved off stays off when a member ends an older version's stop of it", async () => {
    const s = await stage();
    expect((await stop(s, s.admin)).outcome).toBe("stopped");
    expect((await turnOn(s, s.owner, "checked it")).outcome).toBe("set");
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "on",
      at: null,
      prior: null,
    });
    expect((await saveOff(s)).outcome).toBe("set");
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "off",
      prior: null,
    });
    await olderVersionStop(s.bindingId, s.admin.userId);
    expect((await memberTurnOn(s, s.member)).outcome).toBe("ended");
    expect(await bindingOf(s.bindingId)).toMatchObject({
      mode: "off",
      at: null,
      prior: null,
    });
  });

  test("a revoked binding whose stop still holds is not_found: no binding, receipt or end of the stop is written", async () => {
    const s = await stage();
    await stop(s, s.admin);
    await db
      .update(surfaceBindings)
      .set({ revokedAt: new Date(), status: "revoked" })
      .where(eq(surfaceBindings.id, s.bindingId));
    const before = await counts(s);
    expect(await memberTurnOn(s, s.member)).toEqual({ outcome: "not_found" });
    expect(await counts(s)).toEqual(before);
    expect((await bindingOf(s.bindingId))?.at).not.toBeNull();
    expect(await emergencyStopHolds(db, s.worker.sessionId)).toBe(true);
  });

  test("a person gone from the workspace, or a binding of another agent, turns nothing on", async () => {
    const s = await stage();
    await stop(s, s.admin);
    expect(
      (
        await store().endEmergencyStop({
          principal: s.member,
          workspaceId: s.workspaceId,
          agentId: randomUUID(),
          bindingId: s.bindingId,
          reason: "checked it",
        })
      ).outcome,
    ).toBe("not_found");
    await db.delete(memberships).where(eq(memberships.userId, s.member.userId));
    expect((await memberTurnOn(s, s.member)).outcome).toBe("actor_inactive");
    expect((await bindingOf(s.bindingId))?.at).not.toBeNull();
  });
});
