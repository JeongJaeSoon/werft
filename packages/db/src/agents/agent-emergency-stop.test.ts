import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Agent,
  type AgentId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  DEFAULT_SURFACE_CEILING,
  ENDED_ADMISSION_STATES,
  type SessionId,
  scopesForRole,
  type WorkspaceId,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  hashConversationCallToken,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentAdminStore } from "../access-control/agent-admins.ts";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import {
  createPostgresAgentStore,
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentReleases,
  agents,
  checkpoints,
  conversationTurns,
  memberships,
  pendingRequests,
  receipts,
  sessions,
  slackApps,
  slackOutbox,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import { resumeAtomic as resumeWith } from "../sessions/recovery-control.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { createPostgresSessionLinkStore } from "../surface/session-links.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { TEST_MODEL, testSessionCatalog } from "../testing/spec-pins.ts";
import { armedWait, WAIT_SESSION_BUDGET } from "../testing/waits.ts";
import { getWait } from "../waits/wait-store.ts";
import { createPostgresAgentEmergencyStopStore } from "./agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "./workspace-emergency-stop.ts";

// An emergency stop of a whole agent by one of its owners: every open session
// of it stops in one transaction, and nothing starts until it is turned on.

const OWNER = testCaller("00000000-0000-4000-8000-00000000004a");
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
// The workspace roles the service lets in beside the agent's managers.
const CHANNEL = "C0AGENTSTOP";
const TEAM = "T0AGENTSTOP";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresAgentEmergencyStopStore(db);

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
 * A session of the agent with its first turn running on a claimed worker
 * and a restore point, a manager of the agent who is a plain member, a
 * workspace owner who does not administer it, and a member.
 */
async function stage(options: { restorePoint?: false } = {}) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const { kind: _kind, ...fence } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  if (options.restorePoint !== false) {
    const committed = await commitCheckpoint(db, {
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://bucket/agent-stop-0.json",
        manifest_sha256: "a".repeat(64),
      },
      fence,
      now: new Date(),
      sessionId: worker.sessionId,
      turnId: null,
    });
    if (committed.outcome !== "committed") throw new Error(committed.outcome);
  }
  const [made] = await db
    .select({
      releaseId: sessions.agentReleaseId,
      agentId: agentReleases.agentId,
      workspaceId: agents.workspaceId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, worker.sessionId));
  if (!made?.releaseId) throw new Error("no release");
  const { workspaceId, agentId, releaseId } = made;
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, worker.sessionId));
  const agentAdmin = await person(workspaceId, "member");
  await db
    .insert(agentAdmins)
    .values({ workspaceId, agentId, userId: agentAdmin.userId });
  const workspaceAdmin = await person(workspaceId, "owner");
  const member = await person(workspaceId, "member");
  return {
    worker,
    workspaceId,
    agentId,
    releaseId,
    agentAdmin,
    workspaceAdmin,
    member,
  };
}

type Stage = Awaited<ReturnType<typeof stage>>;

const stop = (s: Stage, principal: Caller, workspaceId = s.workspaceId) =>
  store().stop({
    principal,
    workspaceId,
    agentId: s.agentId,
    reason: "a leak suspected",
  });

const stopWorkspace = (s: Stage) =>
  createPostgresWorkspaceEmergencyStopStore(db).stop({
    principal: s.workspaceAdmin,
    workspaceId: s.workspaceId,
    actorUserId: s.workspaceAdmin.userId,
    reason: "the whole workspace",
  });

/** The agent stop the session's read names, as a member reads it. */
const stopOfSession = (s: Stage) => () =>
  createPostgresSessionReader(db)
    .getSession(OWNER.ownerId, s.worker.sessionId, {
      userId: s.member.userId,
      apiKeyId: null,
      agentIds: [],
    })
    .then((detail) => {
      if (!detail) throw new Error("session not read");
      return detail.agent_emergency_stop;
    });

const reenable = (s: Stage, principal: Caller) =>
  store().reenable({
    principal,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    reason: "the leak is closed",
  });

async function agentRow(agentId: string) {
  const [row] = await db
    .select({
      status: agents.status,
      stoppedAt: agents.emergencyStoppedAt,
      stoppedBy: agents.emergencyStoppedBy,
      reason: agents.emergencyStopReason,
    })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (!row) throw new Error("no agent");
  return row;
}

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
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

const newSession = (s: Stage) =>
  createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: { ...OWNER, requestId: randomUUID() },
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: s.releaseId,
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "a new session",
  });

const send = async (s: Stage) => {
  // Read as the channel stop's tests send: the session's owner, no workspace.
  await db
    .update(sessions)
    .set({ workspaceId: null })
    .where(eq(sessions.id, s.worker.sessionId));
  const sent = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ...OWNER, requestId: randomUUID() },
    sessionId: s.worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message: "after the stop",
    limits: LIMITS,
  });
  await db
    .update(sessions)
    .set({ workspaceId: s.workspaceId })
    .where(eq(sessions.id, s.worker.sessionId));
  return sent;
};

const resume = async (sessionId: string, by: Caller = OWNER) =>
  resumeWith(
    db,
    {
      principal: { ...by, requestId: randomUUID() },
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: (await sessionOf(sessionId)).revision,
      now: new Date(),
    },
    {
      sessionHeld: slackSessionInputParticipation.sessionHeld,
      continuedSources: conversationSessionSourceParticipation.continuedSources,
      notices: slackSessionThreadNotices,
    },
  );

/** With foreign keys unchecked: the rows a statement names are not under test. */
async function loosely<T>(work: () => Promise<T>): Promise<T> {
  await client.exec("SET session_replication_role = replica");
  try {
    return await work();
  } finally {
    await client.exec("SET session_replication_role = DEFAULT");
  }
}

/** A topic of the agent in a channel, its rollout on, as a mention's turn needs. */
async function channelTopic(s: Stage) {
  const conversationId = conversationIdSchema.parse(randomUUID());
  const topicId = conversationTopicIdSchema.parse(randomUUID());
  await db
    .update(agents)
    .set({ conversationRollout: "on" })
    .where(eq(agents.id, s.agentId));
  await loosely(async () => {
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, $5)`,
      [conversationId, s.workspaceId, s.agentId, TEAM, CHANNEL],
    );
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
        conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', $5, $6, '600.000100')`,
      [topicId, s.workspaceId, s.agentId, conversationId, TEAM, CHANNEL],
    );
  });
  return { conversationId, topicId };
}

type Place = Awaited<ReturnType<typeof channelTopic>>;

const turnOf = (s: Stage, place: Place) => {
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  return {
    turnId,
    tokenHash: hashConversationCallToken(randomUUID()),
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    ...place,
    releaseId: null,
    connectionId: "conn-messages",
    path: "/v1/messages",
    model: "claude-sonnet-5",
    maxTokens: 256,
    maxRequestBytes: 4_096,
    callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
    ttlMs: 180_000,
  };
};

/** A person's mention of the agent in the topic's thread, as its turn. */
const mentionTurn = (s: Stage, place: Place, ts: string) =>
  loosely(async () => {
    const turn = turnOf(s, place);
    const issued = await createPostgresConversationCalls(
      db,
    ).issueMentionTurnAtomic({
      ...turn,
      requesterUserId: s.member.userId,
      installationId: randomUUID(),
      message: { teamId: TEAM, channelId: CHANNEL, ts },
      written: [],
    });
    return { turnId: turn.turnId, outcome: issued.outcome };
  });

const conversationTurnsOf = (agentId: string) =>
  db
    .select({
      id: conversationTurns.id,
      state: conversationTurns.state,
      endReason: conversationTurns.endReason,
    })
    .from(conversationTurns)
    .where(eq(conversationTurns.agentId, agentId));

/** Another session of the agent whose first turn runs. */
async function anotherSession(s: Stage, options: { restorePoint?: true } = {}) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  if (options.restorePoint) {
    const { kind: _kind, ...fence } = worker.principal as Extract<
      typeof worker.principal,
      { kind: "session" }
    >;
    const committed = await commitCheckpoint(db, {
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://bucket/agent-stop-late.json",
        manifest_sha256: "b".repeat(64),
      },
      fence,
      now: new Date(),
      sessionId: worker.sessionId,
      turnId: null,
    });
    if (committed.outcome !== "committed") throw new Error(committed.outcome);
  }
  await db
    .update(sessions)
    .set({ workspaceId: s.workspaceId, agentReleaseId: s.releaseId })
    .where(eq(sessions.id, worker.sessionId));
  return worker.sessionId;
}

describe("a manager of the agent stops it", () => {
  test("its open session is paused and its running turn cut, the agent paused with who and why, in one receipt", async () => {
    const s = await stage();
    const stopped = await stop(s, s.agentAdmin);
    expect(stopped).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 1, turns: 1 },
    });
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    // A list row says it too, for a list to tell it from one at rest.
    const listed = await createPostgresSessionReader(db).listSessions(
      OWNER.ownerId,
      { limit: 10 },
      { userId: s.agentAdmin.userId, apiKeyId: null, agentIds: [s.agentId] },
    );
    expect(
      listed.items.map((row) => [row.id, row.pause_reason]),
    ).toContainEqual([s.worker.sessionId, "emergency_stopped"]);
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    expect(await agentRow(s.agentId)).toMatchObject({
      status: "paused",
      stoppedBy: s.agentAdmin.userId,
      reason: "a leak suspected",
    });
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const [receipt] = await db
      .select({ operation: receipts.operation, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, stopped.receiptId));
    expect(receipt).toMatchObject({
      operation: "emergency_stop_agent",
      result: { reason: "a leak suspected", status_before: "active" },
    });
    expect((await stop(s, s.agentAdmin)).outcome).toBe("already_stopped");
  });

  test("before it, the preview counts the sessions not ended and the turns under way, in sessions and conversations, and nothing of another agent's", async () => {
    const s = await stage();
    const preview = (agentId = s.agentId, workspaceId = s.workspaceId) =>
      store().preview({ workspaceId, agentId });
    expect(await preview()).toEqual({ openSessions: 1, runningTurns: 1 });

    const other = await anotherSession(s);
    await mentionTurn(s, await channelTopic(s), "600.000100");
    expect(await preview()).toEqual({ openSessions: 2, runningTurns: 3 });

    // Ended whatever its status still says, and its turn with it.
    for (const admissionState of ENDED_ADMISSION_STATES) {
      await loosely(() =>
        db
          .update(sessions)
          .set({ admissionState })
          .where(eq(sessions.id, other)),
      );
      expect(await preview()).toEqual({ openSessions: 1, runningTurns: 2 });
    }

    const elsewhere = randomUUID();
    await fixtureAgent(db, {
      id: elsewhere,
      workspaceId: s.workspaceId,
      managingTeamId: await fixtureTeam(db, s.workspaceId),
      slug: "another",
      name: "another",
    });
    expect(await preview(elsewhere)).toEqual({
      openSessions: 0,
      runningTurns: 0,
    });
    expect(await preview(s.agentId, randomUUID())).toBeNull();
    expect(await preview("not-an-id")).toBeNull();
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, elsewhere));
    expect(await preview(elsewhere)).toBeNull();
  });

  test("while it holds, no new session starts, its session takes no message and no resume", async () => {
    const s = await stage();
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect(await newSession(s)).toMatchObject({
      outcome: "not_runnable",
      reason: "agent_inactive",
    });
    expect((await send(s)).outcome).toBe("emergency_stopped");
    expect((await resume(s.worker.sessionId)).outcome).toBe(
      "emergency_stopped",
    );
  });

  test("turned on again it starts sessions, its paused session stays paused, and a second turn-on writes nothing", async () => {
    const s = await stage();
    const stopped = await stop(s, s.agentAdmin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const on = await reenable(s, s.agentAdmin);
    if (on.outcome !== "reenabled" || on.receiptId === null) {
      throw new Error("not turned on");
    }
    expect(await agentRow(s.agentId)).toEqual({
      status: "active",
      stoppedAt: null,
      stoppedBy: null,
      reason: null,
    });
    const [receipt] = await db
      .select({ operation: receipts.operation, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, on.receiptId));
    expect(receipt).toMatchObject({
      operation: "reenable_agent",
      result: {
        reason: "the leak is closed",
        emergency_stop_ended: {
          stopped_by_user_id: s.agentAdmin.userId,
          reason: "a leak suspected",
        },
      },
    });
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    expect((await newSession(s)).outcome).toBe("accepted");
    expect(await reenable(s, s.agentAdmin)).toEqual({
      outcome: "reenabled",
      receiptId: null,
    });
  });

  test("the wait of a session it paused goes on once a person who may work there resumes it, and not for a key's resume", async () => {
    for (const [by, state] of [
      ["key", "held"],
      ["departed", "held"],
      ["person", "waiting"],
    ] as const) {
      const s = await stage();
      const sessionId = s.worker.sessionId as SessionId;
      const world = { ...s, agentId: s.agentId as AgentId, sessionId };
      const id = await armedWait(db, {
        ...world,
        workspaceId: s.workspaceId as WorkspaceId,
        asker: s.workspaceAdmin,
      });
      await stop(s, s.agentAdmin);
      await reenable(s, s.agentAdmin);
      const now = (set: Partial<typeof sessions.$inferInsert>) =>
        db.update(sessions).set(set).where(eq(sessions.id, sessionId));
      // Its worker is gone: the session is paused.
      await now({ admissionState: "paused", executionId: null, podId: null });
      const wake = () =>
        runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
          throw error;
        });
      await wake();
      const caller = await person(s.workspaceId, "owner");
      const { ownerId } = OWNER;
      const resumed = await resume(
        sessionId,
        by === "key" ? OWNER : { ...caller, ownerId },
      );
      expect([by, resumed.outcome]).toEqual([by, "accepted"]);
      // The next worker is up.
      await now({ admissionState: "active" });
      if (by === "departed") {
        await db
          .delete(memberships)
          .where(eq(memberships.userId, caller.userId));
      }
      await wake();
      const wait = await getWait(db, s.workspaceId as WorkspaceId, id);
      expect([by, wait?.state]).toEqual([by, state]);
    }
  });

  test("the session it paused says who stopped it, when and why, after the agent is on again, until it is resumed", async () => {
    const s = await stage();
    const id = s.worker.sessionId;
    const read = () =>
      createPostgresSessionReader(db)
        .getSession(OWNER.ownerId, id, {
          userId: s.member.userId,
          apiKeyId: null,
          agentIds: [],
        })
        .then((detail) => {
          if (!detail) throw new Error("session not read");
          return detail.agent_emergency_stop;
        });
    const set = (patch: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(patch).where(eq(sessions.id, id));
    expect(await read()).toBeNull();
    const stopped = await stop(s, s.agentAdmin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const { stoppedAt } = await agentRow(s.agentId);
    if (!stoppedAt) throw new Error("not stopped");
    const held = {
      stopped_at: stoppedAt.toISOString(),
      stopped_by: { user_id: s.agentAdmin.userId, name: "the member" },
      reason: "a leak suspected",
    };
    expect(await read()).toEqual(held);
    // Paused for another reason, it was not this stop's.
    await set({ pauseReason: "awaiting_input" });
    expect(await read()).toBeNull();
    await set({ pauseReason: "emergency_stopped" });
    // Its cut turn ended: the session is paused, from now on.
    await set({ admissionState: "paused" });
    expect(await read()).toEqual(held);
    // The agent's row forgets the stop; the re-enable's receipt keeps it.
    const on = await reenable(s, s.agentAdmin);
    if (on.outcome !== "reenabled" || on.receiptId === null) {
      throw new Error("not turned on");
    }
    expect(await read()).toEqual(held);
    const [{ onAt } = { onAt: new Date(0) }] = await db
      .select({ onAt: receipts.createdAt })
      .from(receipts)
      .where(eq(receipts.id, on.receiptId));
    // Newer receipts that are not this agent's re-enable do not stand for it.
    const ended = (reason: string) => ({
      reason: "on",
      emergency_stop_ended: {
        stopped_at: stoppedAt.toISOString(),
        stopped_by_user_id: s.agentAdmin.userId,
        reason,
      },
    });
    const later = (ms: number) => new Date(onAt.getTime() + ms);
    const others = [randomUUID(), randomUUID()];
    await db.insert(receipts).values([
      {
        id: others[0] as string,
        ownerId: s.workspaceId,
        operation: "reenable_agent",
        status: "succeeded",
        targetRef: {
          resource: { kind: "agent", id: randomUUID() },
          workspace_id: s.workspaceId,
        },
        result: ended("another agent's"),
        createdAt: later(1),
      },
      {
        id: others[1] as string,
        ownerId: s.workspaceId,
        operation: "emergency_stop_agent",
        status: "succeeded",
        targetRef: {
          resource: { kind: "agent", id: s.agentId },
          workspace_id: s.workspaceId,
        },
        result: ended("not a re-enable"),
        createdAt: later(2),
      },
    ]);
    expect(await read()).toEqual(held);
    // Of two re-enables of this pause's stop, the later one says it.
    await db.insert(receipts).values({
      id: randomUUID(),
      ownerId: s.workspaceId,
      operation: "reenable_agent",
      status: "succeeded",
      targetRef: {
        resource: { kind: "agent", id: s.agentId },
        workspace_id: s.workspaceId,
      },
      result: ended("the later re-enable"),
      createdAt: later(4),
    });
    expect(await read()).toEqual({ ...held, reason: "the later re-enable" });
    await db
      .delete(receipts)
      .where(
        and(
          eq(receipts.ownerId, s.workspaceId),
          sql`${receipts.createdAt} > ${onAt}`,
        ),
      );

    // Resumed, then paused by the workspace's stop: the agent's old stop
    // is not that pause's. (Its worker still holds it, so the resume is
    // the state it leaves.)
    await set({ admissionState: "active" });
    expect(await read()).toBeNull();
    expect((await stopWorkspace(s)).outcome).toBe("stopped");
    expect(await sessionOf(id)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    expect(await read()).toBeNull();
  });

  test("a session the workspace's stop paused names no later stop of its agent, held or ended", async () => {
    const s = await stage();
    const read = stopOfSession(s);
    // An earlier stop of the agent paused it; it was on again and resumed.
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    await db
      .update(sessions)
      .set({ admissionState: "active", pauseReason: null })
      .where(eq(sessions.id, s.worker.sessionId));
    expect((await stopWorkspace(s)).outcome).toBe("stopped");
    // Its cut turn ended: paused by the workspace's stop.
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, s.worker.sessionId));
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    });
    // The agent's stop pauses another session of the owner, and this one
    // gets a later receipt that is not a pause: neither is this pause.
    const other = await anotherSession(s, { restorePoint: true });
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect(await sessionOf(other)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    await db.insert(receipts).values({
      id: randomUUID(),
      ownerId: OWNER.ownerId,
      operation: "interrupt",
      status: "succeeded",
      targetRef: {
        session_id: s.worker.sessionId,
        turn_id: null,
        request_id: null,
      },
    });
    expect(await read()).toBeNull();
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(await read()).toBeNull();
  });

  test.each([
    ["waiting on an answer", "awaiting_input"],
    ["by a person", null],
  ] as const)(
    "a session paused before the stop (%s) names it while it holds and after the agent is on again",
    async (_, pauseReason) => {
      const s = await stage();
      const read = stopOfSession(s);
      await db
        .update(sessions)
        .set({ admissionState: "paused", pauseReason })
        .where(eq(sessions.id, s.worker.sessionId));
      expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
      expect(await sessionOf(s.worker.sessionId)).toMatchObject({
        admissionState: "paused",
        pauseReason: "emergency_stopped",
      });
      // The platform's pause, settled: nothing drains in a paused session.
      expect(
        await db
          .select({ status: receipts.status, actor: receipts.actor })
          .from(receipts)
          .where(
            and(
              eq(receipts.operation, "pause"),
              sql`${receipts.targetRef}->>'session_id' = ${s.worker.sessionId}`,
            ),
          ),
      ).toEqual([{ status: "succeeded", actor: null }]);
      const { stoppedAt } = await agentRow(s.agentId);
      if (!stoppedAt) throw new Error("not stopped");
      const held = {
        stopped_at: stoppedAt.toISOString(),
        stopped_by: { user_id: s.agentAdmin.userId, name: "the member" },
        reason: "a leak suspected",
      };
      expect(await read()).toEqual(held);
      expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
      expect(await read()).toEqual(held);
    },
  );

  test("a session waiting on an answer that the workspace's stop marked first names no later stop of its agent", async () => {
    const s = await stage();
    const read = stopOfSession(s);
    await db
      .update(sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" })
      .where(eq(sessions.id, s.worker.sessionId));
    expect((await stopWorkspace(s)).outcome).toBe("stopped");
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect(await read()).toBeNull();
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(await read()).toBeNull();
  });

  test("a session still pausing when its agent is on again keeps the stop once its turn ends", async () => {
    const s = await stage();
    const id = s.worker.sessionId;
    const read = stopOfSession(s);
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect(await sessionOf(id)).toMatchObject({
      admissionState: "pausing",
      pauseReason: "emergency_stopped",
    });
    const { stoppedAt } = await agentRow(s.agentId);
    if (!stoppedAt) throw new Error("not stopped");
    const held = {
      stopped_at: stoppedAt.toISOString(),
      stopped_by: { user_id: s.agentAdmin.userId, name: "the member" },
      reason: "a leak suspected",
    };
    expect(await read()).toEqual(held);
    // At the stop's time: another agent's stop and another receipt of this
    // agent. Neither is the stop that started before the pause.
    await db.insert(receipts).values(
      [
        { operation: "emergency_stop_agent", agent: randomUUID() },
        { operation: "update_agent", agent: s.agentId },
      ].map(({ operation, agent }) => ({
        id: randomUUID(),
        ownerId: s.workspaceId,
        operation,
        status: "succeeded" as const,
        targetRef: {
          resource: { kind: "agent", id: agent },
          workspace_id: s.workspaceId,
        },
        createdAt: stoppedAt,
      })),
    );
    expect(await read()).toEqual(held);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(await read()).toEqual(held);
    // The worker's turn ends after the re-enable: paused from now on.
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, id));
    expect(await read()).toEqual(held);
  });

  test("its read and its list row say who stopped it, when and why while it holds, and nothing once it is on", async () => {
    const s = await stage();
    // GET /v1/agents/{id} is read over the real stores in the route's test.
    const read = async () => {
      const listed = await createPostgresAgentStore(db).list(
        s.workspaceId,
        { limit: 50 },
        { userId: s.agentAdmin.userId },
      );
      const administered = await createPostgresAgentAdminStore(
        db,
      ).listAdministered(s.workspaceId, s.agentAdmin.userId, 50);
      const of = (items: readonly Agent[]) =>
        items.find((agent) => agent.id === s.agentId)?.emergency_stop;
      return {
        row: of(listed.items),
        administered: of(administered.map(({ agent }) => agent)),
      };
    };
    expect(await read()).toEqual({ row: null, administered: null });
    const stopped = await stop(s, s.agentAdmin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const { stoppedAt } = await agentRow(s.agentId);
    if (!stoppedAt) throw new Error("not stopped");
    const held = {
      stopped_at: stoppedAt.toISOString(),
      stopped_by: { user_id: s.agentAdmin.userId, name: "the member" },
      reason: "a leak suspected",
    };
    expect(await read()).toEqual({ row: held, administered: held });
    const on = await reenable(s, s.agentAdmin);
    if (on.outcome !== "reenabled") throw new Error(on.outcome);
    expect(await read()).toEqual({ row: null, administered: null });
  });
});

describe("who may stop it", () => {
  test("a member who does not administer the agent is refused and nothing changes", async () => {
    const s = await stage();
    expect((await stop(s, s.member)).outcome).toBe("outranked");
    expect((await agentRow(s.agentId)).status).toBe("active");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "running" },
    ]);
  });

  test("a workspace owner who does not administer the agent stops it and turns it on", async () => {
    const s = await stage();
    expect(await stop(s, s.workspaceAdmin)).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 1, turns: 1 },
    });
    expect(await agentRow(s.agentId)).toMatchObject({
      status: "paused",
      stoppedBy: s.workspaceAdmin.userId,
    });
    expect((await reenable(s, s.workspaceAdmin)).outcome).toBe("reenabled");
    expect((await agentRow(s.agentId)).status).toBe("active");
  });

  test("an owner of another workspace never reaches the agent", async () => {
    const s = await stage();
    const elsewhere = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: `ws-${elsewhere}`, name: "elsewhere" });
    const stranger = await person(elsewhere, "owner");
    expect((await stop(s, stranger, elsewhere)).outcome).toBe("not_found");
    expect((await agentRow(s.agentId)).status).toBe("active");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "running" },
    ]);
  });
});

describe("who may turn it on", () => {
  test("a member and a manager of another agent are refused, and the stop holds", async () => {
    const s = await stage();
    const elsewhere = await person(s.workspaceId, "member");
    await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: s.workspaceId,
        managingTeamId: await fixtureTeam(db, s.workspaceId),
        slug: "another",
        name: "another",
      },
      { userId: elsewhere.userId },
    );
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    for (const who of [s.member, elsewhere]) {
      expect((await reenable(s, who)).outcome).toBe("outranked");
    }
    expect(await agentRow(s.agentId)).toMatchObject({
      status: "paused",
      stoppedBy: s.agentAdmin.userId,
    });
    expect((await newSession(s)).outcome).toBe("not_runnable");
  });
});

describe("a stopped agent is deleted", () => {
  test("it is archived, and its row keeps who stopped it, when and why", async () => {
    const s = await stage();
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    const before = await agentRow(s.agentId);
    const archived = await createPostgresAgentStore(db).archive({
      principal: s.workspaceAdmin,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      deletedBy: s.workspaceAdmin.userId,
    });
    expect(archived.outcome).toBe("archived");
    const after = await agentRow(s.agentId);
    expect(after).toMatchObject({
      status: "archived",
      stoppedBy: s.agentAdmin.userId,
      reason: "a leak suspected",
    });
    expect(before.stoppedAt).not.toBeNull();
    expect(after.stoppedAt?.toISOString()).toBe(
      before.stoppedAt?.toISOString(),
    );
    // Deleted, it is no agent to turn on.
    expect((await reenable(s, s.workspaceAdmin)).outcome).toBe("not_found");
  });
});

describe("its conversation turns and posts", () => {
  test("a mention's turn is refused while the stop holds, as in a stopped channel, and none is written; on again it is issued", async () => {
    const s = await stage();
    const place = await channelTopic(s);
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect((await mentionTurn(s, place, "600.000100")).outcome).toBe(
      "channel_stopped",
    );
    expect(await conversationTurnsOf(s.agentId)).toEqual([]);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    const issued = await mentionTurn(s, place, "600.000100");
    expect(issued.outcome).toBe("issued");
    expect(await conversationTurnsOf(s.agentId)).toEqual([
      { id: issued.turnId, state: "running", endReason: null },
    ]);
  });

  test("a conversation turn running as the stop comes ends with no decision for it, and is counted", async () => {
    const s = await stage();
    const place = await channelTopic(s);
    const running = await mentionTurn(s, place, "600.000100");
    expect(running.outcome).toBe("issued");
    expect(await stop(s, s.agentAdmin)).toMatchObject({
      outcome: "stopped",
      // The session's turn and the conversation's.
      stopped: { sessions: 1, turns: 2 },
    });
    expect(await conversationTurnsOf(s.agentId)).toEqual([
      {
        id: running.turnId,
        state: "no_decision",
        endReason: "emergency_stopped",
      },
    ]);
  });

  test("its posts not sent yet are cancelled, one under way is marked so its retry ends failed, and another agent's stay", async () => {
    const s = await stage();
    const post = async (status: "pending" | "sending", agentId = s.agentId) => {
      const id = randomUUID();
      await loosely(() =>
        db.insert(slackOutbox).values({
          id,
          workspaceId: s.workspaceId,
          agentId,
          slackAppId: randomUUID(),
          installationId: randomUUID(),
          kind: "reply",
          channelId: CHANNEL,
          threadTs: "700.000100",
          body: { text: "a reply" } as never,
          dedupeKey: `reply:${id}`,
          status,
          // A send under way holds its claim.
          ...(status === "sending"
            ? {
                claimToken: randomUUID(),
                leaseExpiresAt: new Date(Date.now() + 30_000),
              }
            : {}),
        }),
      );
      return id;
    };
    const waiting = await post("pending");
    const underWay = await post("sending");
    const anothers = await post("pending", randomUUID());
    expect(await stop(s, s.agentAdmin)).toMatchObject({
      outcome: "stopped",
      stopped: { posts: 1 },
    });
    const rows = await db
      .select({
        id: slackOutbox.id,
        status: slackOutbox.status,
        errorCode: slackOutbox.errorCode,
      })
      .from(slackOutbox);
    expect(new Map(rows.map((row) => [row.id, row]))).toEqual(
      new Map([
        [
          waiting,
          { id: waiting, status: "failed", errorCode: "emergency_stopped" },
        ],
        [
          underWay,
          { id: underWay, status: "sending", errorCode: "emergency_stopped" },
        ],
        [anothers, { id: anothers, status: "pending", errorCode: null }],
      ]),
    );
  });
});

describe("a session that starts as the stop runs", () => {
  // A start that read the agent active before the stop wrote its row commits
  // while the stop waits for that row. One connection has no such wait: a
  // trigger on the row's write makes the session the agent's at that point.
  test("one that joins the agent after its sessions were stopped and before its row is written is stopped after the row", async () => {
    const s = await stage();
    const late = await anotherSession(s, { restorePoint: true });
    await db
      .update(sessions)
      .set({ agentReleaseId: null })
      .where(eq(sessions.id, late));
    await client.exec(`
      CREATE FUNCTION join_as_the_agent_stops() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE sessions SET agent_release_id = '${s.releaseId}'
        WHERE id = '${late}';
        RETURN NEW;
      END $$;
      CREATE TRIGGER join_as_the_agent_stops
        BEFORE UPDATE OF emergency_stopped_at ON agents
        FOR EACH ROW EXECUTE FUNCTION join_as_the_agent_stops();`);
    expect(await stop(s, s.agentAdmin)).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 2, turns: 2 },
    });
    expect(await turnsOf(late)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    // Paused after the stop wrote its time, it still names that stop.
    expect(await sessionOf(late)).toMatchObject({
      pauseReason: "emergency_stopped",
    });
    const detail = await createPostgresSessionReader(db).getSession(
      OWNER.ownerId,
      late,
      { userId: s.member.userId, apiKeyId: null, agentIds: [] },
    );
    expect(detail?.agent_emergency_stop?.reason).toBe("a leak suspected");
  });
});

/**
 * A request the session's first turn asked, by the worker that runs it;
 * parked, the turn ended on it and the session is paused for it.
 */
async function waitingRequest(
  sessionId: string,
  options: {
    kind: "permission" | "question";
    parked?: true;
    /** An approval that offers to keep its allow for the session. */
    remember?: true;
  },
) {
  const [turn] = await db
    .select({ id: turns.id, attemptId: turns.attemptId })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence))
    .limit(1);
  if (!turn?.attemptId) throw new Error("no turn");
  if (options.parked) {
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
    // The save a worker makes as it parks holds the turn.
    await loosely(() =>
      db
        .update(checkpoints)
        .set({ turnId: turn.id })
        .where(eq(checkpoints.sessionId, sessionId)),
    );
  }
  const requestId = randomUUID();
  await db.insert(pendingRequests).values({
    requestId,
    sessionId,
    turnId: turn.id,
    attemptId: turn.attemptId,
    kind: options.kind,
    payload:
      options.kind === "permission"
        ? {
            kind: "permission",
            tool: "Bash",
            input: { command: "ls" },
            ...(options.remember
              ? {
                  remember_offer: [{ tool_name: "Bash", rule_content: "ls:*" }],
                }
              : {}),
          }
        : {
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
    expiresAt: new Date(Date.now() + 3_600_000),
    ...(options.parked ? { parkedAt: new Date() } : {}),
  });
  return requestId;
}

type AnswerInput = Parameters<
  ReturnType<typeof createPostgresPendingRequests>["answerAtomic"]
>[0];

/** `by`'s answer to a request of OWNER's session: by default an allow, from the web. */
const answer = async (
  by: Caller,
  sessionId: string,
  requestId: string,
  given: {
    answer?: AnswerInput["answer"];
    surface?: AnswerInput["approval"]["surface"];
  } = {},
) => {
  const answered = await createPostgresPendingRequests(db).answerAtomic({
    principal: { ...by, ownerId: OWNER.ownerId, requestId: randomUUID() },
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    answer: given.answer ?? {
      request_id: requestId,
      kind: "permission",
      decision: "allow",
    },
    approval: { surface: given.surface ?? "web", decisionId: randomUUID() },
    answererSubject: by.subject,
  });
  return answered.outcome;
};

const requestRow = async (requestId: string) => {
  const [row] = await db
    .select({
      resolved: sql<boolean>`${pendingRequests.resolvedAt} IS NOT NULL`,
      answered: sql<boolean>`${pendingRequests.answeredAt} IS NOT NULL`,
      settledOutcome: pendingRequests.settledOutcome,
      settledReason: pendingRequests.settledReason,
    })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  return row;
};

const answerReceiptsOf = (requestId: string) =>
  db
    .select({
      status: receipts.status,
      actor: receipts.actor,
      result: receipts.result,
      error: receipts.error,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "answer"),
        sql`${receipts.targetRef} ->> 'request_id' = ${requestId}`,
      ),
    );

describe("the approvals and questions it waits on", () => {
  test("an approval and a question waiting from before the stop are cancelled with it and say why, and no answer is taken, also once it is on again; another agent's approval and parked question stay open", async () => {
    const s = await stage();
    const approval = await waitingRequest(s.worker.sessionId, {
      kind: "permission",
    });
    const parked = await anotherSession(s);
    const question = await waitingRequest(parked, {
      kind: "question",
      parked: true,
    });
    // Another agent's session in the same workspace, its worker waiting on
    // an approval: the agent runs a copy of the release.
    const elsewhere = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: s.workspaceId,
      managingTeamId: await fixtureTeam(db, s.workspaceId),
      slug: "elsewhere",
      name: "elsewhere",
    });
    const release = randomUUID();
    await client.query(
      "CREATE TEMP TABLE copied AS SELECT * FROM agent_releases WHERE id = $1",
      [s.releaseId],
    );
    await client.query("UPDATE copied SET id = $1, agent_id = $2", [
      release,
      elsewhere,
    ]);
    await loosely(() =>
      client.query("INSERT INTO agent_releases SELECT * FROM copied"),
    );
    const other = await claimedSession(db, gateway, OWNER);
    await gateway.nextInput(other.principal, other.scope);
    await db
      .update(sessions)
      .set({ workspaceId: s.workspaceId, agentReleaseId: release })
      .where(eq(sessions.id, other.sessionId));
    const untouched = await waitingRequest(other.sessionId, {
      kind: "permission",
    });
    // Parked, it reads as waiting whatever the stop's time: only its session
    // being another agent's keeps it out of the cancel.
    const untouchedParked = await waitingRequest(
      await anotherSession({ ...s, releaseId: release }),
      { kind: "question", parked: true },
    );
    // Closed before the stop, for another reason.
    const closedBefore = await waitingRequest(s.worker.sessionId, {
      kind: "question",
    });
    await db
      .update(pendingRequests)
      .set({
        resolvedAt: new Date(),
        settledAt: new Date(),
        settledOutcome: "cancelled",
        settledReason: "interrupted",
      })
      .where(eq(pendingRequests.requestId, closedBefore));

    const stopped = await stop(s, s.agentAdmin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);

    for (const requestId of [approval, question]) {
      expect(await requestRow(requestId)).toEqual({
        resolved: true,
        answered: false,
        settledOutcome: "cancelled",
        settledReason: "agent_emergency_stopped",
      });
      expect(await answerReceiptsOf(requestId)).toMatchObject([
        {
          status: "failed",
          actor: { actor_user_id: s.agentAdmin.userId },
          result: { reason_code: "agent_emergency_stopped" },
          error: {
            code: "REQUEST_STALE",
            message:
              "the request was cancelled by an emergency stop of its agent",
          },
        },
      ]);
    }
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, stopped.receiptId));
    expect(receipt?.result).toMatchObject({ cancelled_requests: 2 });
    // A card already posted is drawn again with why it closed.
    const display = createPostgresPendingRequests(db);
    for (const [sessionId, requestId] of [
      [s.worker.sessionId, approval],
      [parked, question],
    ] as const) {
      expect(
        await display.displayOf(OWNER.ownerId, sessionId, requestId),
      ).toMatchObject({
        state: "closed",
        closedReason: "agent_emergency_stopped",
      });
    }
    // The session's pending list keeps each apart from what is open, the
    // other agent's and the one closed for another reason left out.
    const listed = async (sessionId: string) => ({
      open: (await display.listOpen(OWNER.ownerId, sessionId))?.map(
        (item) => item.request_id,
      ),
      cancelled: (
        await display.listStopCancelled(OWNER.ownerId, sessionId)
      ).map((item) => item.request_id),
    });
    expect(await listed(s.worker.sessionId)).toEqual({
      open: [],
      cancelled: [approval],
    });
    expect(await listed(parked)).toEqual({ open: [], cancelled: [question] });
    expect(await listed(other.sessionId)).toEqual({
      open: [untouched],
      cancelled: [],
    });
    // Another owner's call gets none of them: the store itself checks the
    // owner, not only the open list the service asks first.
    expect(
      await display.listStopCancelled(randomUUID(), s.worker.sessionId),
    ).toEqual([]);
    expect(await display.listStopCancelled(randomUUID(), parked)).toEqual([]);

    const answers = async () => [
      await answer(s.workspaceAdmin, s.worker.sessionId, approval),
      await answer(s.workspaceAdmin, parked, question),
    ];
    expect(await answers()).toEqual(["emergency_stopped", "emergency_stopped"]);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(await answers()).toEqual(["emergency_stopped", "emergency_stopped"]);
    for (const requestId of [approval, question]) {
      expect(await requestRow(requestId)).toMatchObject({ answered: false });
      expect(await answerReceiptsOf(requestId)).toHaveLength(1);
    }

    for (const requestId of [untouched, untouchedParked]) {
      expect(await requestRow(requestId)).toEqual({
        resolved: false,
        answered: false,
        settledOutcome: null,
        settledReason: null,
      });
      expect(await answerReceiptsOf(requestId)).toEqual([]);
    }
  });

  test("a parked approval answered before the stop keeps its answer: the stop only settles it and fails the answer's receipt, and a later answer writes nothing", async () => {
    const s = await stage();
    const requestId = await waitingRequest(s.worker.sessionId, {
      kind: "permission",
      parked: true,
      remember: true,
    });
    // Every answer comes from another person and place, and says something
    // else: one written over the first would show.
    const answerer = s.workspaceAdmin;
    const first = answerer.userId;
    const third = await person(s.workspaceId, "owner");
    expect(
      await answer(answerer, s.worker.sessionId, requestId, {
        answer: {
          request_id: requestId,
          kind: "permission",
          decision: "allow",
          remember: "session",
        },
        surface: "web",
      }),
    ).toBe("accepted");
    // As the database holds them: the whole request row, answer receipt and
    // events of the session (timestamps to the microsecond), and how many
    // receipts and idempotency keys there are.
    const held = async () => {
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT
           (SELECT to_jsonb(p) FROM pending_requests p WHERE p.request_id = $2) AS request,
           (SELECT jsonb_agg(to_jsonb(r)) FROM receipts r
             WHERE r.operation = 'answer' AND r.target_ref->>'request_id' = $2) AS answers,
           (SELECT count(*)::int FROM receipts) AS receipts,
           (SELECT count(*)::int FROM idempotency_keys) AS idempotency_keys,
           (SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]')
             FROM events e WHERE e.session_id = $1::uuid) AS events`,
        [s.worker.sessionId, requestId],
      );
      const [row] = rows;
      if (!row) throw new Error("no row");
      return row;
    };
    const answered = await held();
    const [given] = answered.answers as Record<string, unknown>[];
    // The first answer's person is in each place the stop must leave be.
    const firstActor = {
      principal: { kind: "user", id: first },
      actor_user_id: first,
      agent_id: null,
    };
    expect(answered.request).toMatchObject({
      answered_by: firstActor,
      answer_surface: "web",
      allow_subject: { actor_user_id: first },
      session_allow_subject: { actor_user_id: first },
    });
    expect(given).toMatchObject({ actor: firstActor });

    const before = Date.now();
    const stopped = await stop(s, s.agentAdmin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const after = Date.now();

    const settled = await held();
    // One time, the stop's: the row settles and the receipt fails at it.
    const at = (settled.request as Record<string, unknown>).settled_at;
    expect(Date.parse(String(at))).toBeGreaterThanOrEqual(before);
    expect(Date.parse(String(at))).toBeLessThanOrEqual(after);
    expect(settled.request).toEqual({
      ...(answered.request as Record<string, unknown>),
      settled_at: at,
      settled_outcome: "cancelled",
      settled_reason: "agent_emergency_stopped",
    });
    expect(settled.answers).toEqual([
      {
        ...given,
        status: "failed",
        error: {
          code: "REQUEST_STALE",
          message:
            "the request was cancelled by an emergency stop of its agent",
        },
        updated_at: at,
      },
    ]);
    // No idempotency key is added, the session's events stay as they were,
    // and the only new ones are the stop's own.
    expect(settled.idempotency_keys).toBe(answered.idempotency_keys);
    const earlier = answered.events as Record<string, unknown>[];
    const events = settled.events as Record<string, unknown>[];
    expect(events.slice(0, earlier.length)).toEqual(earlier);
    expect(events.slice(earlier.length)).toEqual([
      expect.objectContaining({
        type: "status",
        occurred_at: at,
        payload: {
          admission_state: "pausing",
          phase: "idle",
          reason: "emergency_stopped",
        },
      }),
      expect.objectContaining({
        type: "system",
        occurred_at: at,
        payload: {
          type: "system",
          subtype: "emergency_stopped",
          admission_state: "pausing",
          from_admission_state: "resuming",
          cut_turn_ids: [],
        },
      }),
    ]);

    expect(
      await answer(s.agentAdmin, s.worker.sessionId, requestId, {
        answer: {
          request_id: requestId,
          kind: "permission",
          decision: "deny",
          reason: "Not now",
        },
        surface: "api",
      }),
    ).toBe("emergency_stopped");
    expect(await held()).toEqual(settled);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    const reenabled = await held();
    expect(
      await answer(third, s.worker.sessionId, requestId, {
        answer: {
          request_id: requestId,
          kind: "permission",
          decision: "allow",
        },
        surface: "slack",
      }),
    ).toBe("emergency_stopped");
    expect(await held()).toEqual(reenabled);
    expect(reenabled.request).toEqual(settled.request);
    expect(reenabled.answers).toEqual(settled.answers);
  });
});

describe("a session with no restore point", () => {
  // It is not paused (a pause stands on a checkpoint): it reads active and
  // idle, so whether each command is refused is the server's to say.
  test("stays active under the stop and takes no new session, message, resume or start_fresh; a restart only marks it and a pause only moves it toward paused", async () => {
    const s = await stage({ restorePoint: false });
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "active",
      pauseReason: null,
    });
    expect((await newSession(s)).outcome).toBe("not_runnable");
    expect((await send(s)).outcome).toBe("emergency_stopped");
    expect((await resume(s.worker.sessionId)).outcome).toBe(
      "emergency_stopped",
    );
    // Neither runs anything: the new context starts with the next input, and
    // the pause waits for the execution the stop is ending.
    const restarted = await createPostgresSessionStops(db).cancelQueued({
      principal: { ownerId: OWNER.ownerId },
      sessionId: s.worker.sessionId,
      idempotencyKey: randomUUID(),
      restart: true,
    });
    expect(restarted).toMatchObject({ outcome: "cancelled", cancelled: 0 });
    const control = createPostgresSessionControl(db);
    const paused = await control.pauseAtomic({
      principal: { ...OWNER, requestId: randomUUID() },
      sessionId: s.worker.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: (await sessionOf(s.worker.sessionId)).revision,
      reason: null,
      now: new Date(),
    });
    expect(paused.outcome).toBe("accepted");
    expect(await sessionOf(s.worker.sessionId)).toMatchObject({
      admissionState: "pausing",
    });
    expect((await resume(s.worker.sessionId)).outcome).toBe(
      "emergency_stopped",
    );
    // Waiting on a decision: start_fresh would put it back to work.
    await db
      .update(sessions)
      .set({
        admissionState: "recovery_required",
        executionId: null,
        podId: null,
      })
      .where(eq(sessions.id, s.worker.sessionId));
    const fresh = await control.decideRecoveryAtomic({
      principal: { ...OWNER, requestId: randomUUID() },
      sessionId: s.worker.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      decision: {
        decision: "start_fresh",
        expected_revision: (await sessionOf(s.worker.sessionId)).revision,
        reason: "go on from scratch",
      },
      now: new Date(),
    });
    expect(fresh.outcome).toBe("emergency_stopped");
    const detail = await createPostgresSessionReader(db).getSession(
      OWNER.ownerId,
      s.worker.sessionId,
    );
    expect(detail).toMatchObject({
      emergency_stopped: true,
      start_fresh_available: false,
    });
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(
      await createPostgresSessionReader(db).getSession(
        OWNER.ownerId,
        s.worker.sessionId,
      ),
    ).toMatchObject({ emergency_stopped: false, start_fresh_available: true });
  });
});

describe("what its Slack threads hear", () => {
  test("[보안] nothing of a turn the stop cut, while it holds or after", async () => {
    const s = await stage();
    const key = { appId: "A0AGSTOP", teamId: "T0AGSTOP" };
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId: s.workspaceId,
      kind: "agent",
      agentId: s.agentId,
      state: "created",
      appId: key.appId,
      clientId: "1.agentstop",
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    await registerSlackInstallation(db, { ...key, workspaceId: s.workspaceId });
    await verifySlackInstallation(db, { ...key, botUserId: "B0AGBOT" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: s.workspaceAdmin,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      key,
      credentialRef: "slack-bot-agent-stop",
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    const bound = await createPostgresSurfaceBindingStore(db).set({
      principal: s.workspaceAdmin,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const links = createPostgresSessionLinkStore(db);
    const { link } = await links.reserve({
      workspaceId: s.workspaceId,
      installationId: linked.identity.installationId,
      surfaceBindingId: bound.binding.id,
      surfaceRef: `${CHANNEL}:500.000100`,
      channelId: CHANNEL,
      threadId: "500.000100",
      openedByTs: "500.000100",
      agentId: s.agentId,
      releaseId: s.releaseId,
      createdBy: s.workspaceAdmin.userId,
    });
    await links.attachSession(link.id, s.worker.sessionId);
    // Reserved before the session's turn, as a thread's link is.
    await db
      .update(schema.sessionLinks)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(schema.sessionLinks.id, link.id));
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    const owed = () => createPostgresSlackOutboxStore(db).unansweredTurns(50);
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    expect(await owed()).toEqual([]);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    expect(await owed()).toEqual([]);
  });
});
