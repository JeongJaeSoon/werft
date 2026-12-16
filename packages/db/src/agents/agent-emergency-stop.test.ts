import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Agent,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  DEFAULT_SURFACE_CEILING,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  hashConversationCallToken,
  MANAGEMENT_ROLES,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentAdminStore } from "../access-control/agent-admins.ts";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import { createPostgresSurfaceBindingStore } from "../access-control/surface-bindings.ts";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentReleases,
  agents,
  conversationTurns,
  memberships,
  receipts,
  sessions,
  slackApps,
  slackOutbox,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import { resumeAtomic as resumeWith } from "../sessions/recovery-control.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { createPostgresSessionLinkStore } from "../surface/session-links.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { TEST_MODEL, testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresAgentEmergencyStopStore } from "./agent-emergency-stop.ts";
import { createPostgresAgentStore } from "./agents.ts";

// An emergency stop of a whole agent by one of its admins: every open session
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
// The workspace roles the service lets in beside the agent's admins.
const MANAGERS = MANAGEMENT_ROLES["agent.emergency_stop"] ?? [];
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
 * and a restore point, an admin of the agent who is a plain member, a
 * workspace admin who does not administer it, and a member.
 */
async function stage() {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const { kind: _kind, ...fence } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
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
  const workspaceAdmin = await person(workspaceId, "admin");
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
    managerRoles: MANAGERS,
  });

const reenable = (s: Stage, principal: Caller) =>
  store().reenable({
    principal,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    reason: "the leak is closed",
    managerRoles: MANAGERS,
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

const resume = async (sessionId: string) =>
  resumeWith(
    db,
    {
      principal: { ...OWNER, requestId: randomUUID() },
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: (await sessionOf(sessionId)).revision,
      now: new Date(),
    },
    {
      sessionHeld: slackSessionInputParticipation.sessionHeld,
      continuedSources: conversationSessionSourceParticipation.continuedSources,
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
    });
    return { turnId: turn.turnId, outcome: issued.outcome };
  });

const operatorTurn = async (s: Stage, place: Place) => {
  const turn = turnOf(s, place);
  const issued = await createPostgresConversationCalls(
    db,
  ).issueTurnPermitAtomic({
    ...turn,
    requester: { kind: "operator", id: "ops@host" },
    root: { kind: "key", keyKind: "operator", createdByUserId: null },
  });
  return { turnId: turn.turnId, outcome: issued.outcome };
};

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
async function anotherSession(s: Stage) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  await db
    .update(sessions)
    .set({ workspaceId: s.workspaceId, agentReleaseId: s.releaseId })
    .where(eq(sessions.id, worker.sessionId));
  return worker.sessionId;
}

describe("an admin of the agent stops it", () => {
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
      return { row: of(listed.items), administered: of(administered) };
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

  test("a workspace admin who does not administer the agent stops it and turns it on", async () => {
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

  test("an admin of another workspace never reaches the agent", async () => {
    const s = await stage();
    const elsewhere = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: elsewhere, slug: `ws-${elsewhere}`, name: "elsewhere" });
    const stranger = await person(elsewhere, "admin");
    expect((await stop(s, stranger, elsewhere)).outcome).toBe("not_found");
    expect((await agentRow(s.agentId)).status).toBe("active");
    expect(await turnsOf(s.worker.sessionId)).toMatchObject([
      { sequence: 1, status: "running" },
    ]);
  });
});

describe("who may turn it on", () => {
  test("a member and an admin of another agent are refused, and the stop holds", async () => {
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
      managerRoles: MANAGERS,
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

  test("an operator's turn is refused while the stop holds, and none is written; on again it is issued", async () => {
    const s = await stage();
    const place = await channelTopic(s);
    expect((await stop(s, s.agentAdmin)).outcome).toBe("stopped");
    expect((await operatorTurn(s, place)).outcome).toBe("channel_stopped");
    expect(await conversationTurnsOf(s.agentId)).toEqual([]);
    expect((await reenable(s, s.agentAdmin)).outcome).toBe("reenabled");
    const issued = await operatorTurn(s, place);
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
    const late = await anotherSession(s);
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
  });
});

describe("what its Slack threads hear", () => {
  test("a turn the stop cut goes the way any ended turn of the thread is answered", async () => {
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
      managerRoles: ["admin"],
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
      managerRoles: ["admin"],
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
    const owed = await createPostgresSlackOutboxStore(db).unansweredTurns(50);
    expect(
      owed
        .filter((turn) => turn.sessionId === s.worker.sessionId)
        .map((turn) => [turn.turnId, turn.state, turn.terminalReason]),
    ).toEqual([[1, "failed", "emergency_stopped"]]);
  });
});
