import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  hashConversationCallToken,
  hashWorkerToken,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import {
  createPostgresEgressForwardRead,
  createPostgresJudgmentBufferStore,
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  conversationTurns,
  pendingRequests,
  receipts,
  sessions,
  sessionTitleRequests,
  slackOutbox,
  turns,
  unassignedSessions,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { resumeAtomic as resumeWith } from "../sessions/recovery-control.ts";
import { createPostgresSessionTitleStore } from "../sessions/session-titles.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  finalizeTurn,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { idOf, person } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "./workspace-emergency-stop.ts";

// An emergency stop of a whole workspace by one of its owners: every open
// session of it stops in one transaction, and while the stop holds it starts
// no session, takes no input and gets no answer from the egress authorizer.

const OWNER = testCaller(randomUUID());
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
const REPOSITORY = {
  id: "sample-app",
  url: "https://example.invalid/app.git",
  branch: "main",
};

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

const store = () => createPostgresWorkspaceEmergencyStopStore(db);

/** A workspace with an agent's release, an owner, and a member inside the agent. */
async function workspace() {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  const admin = await person(db, workspaceId, "owner");
  const member = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(member));
  return { workspaceId, releaseId, agentId: release.agentId, admin, member };
}

type Workspace = Awaited<ReturnType<typeof workspace>>;

/**
 * A session of the workspace whose first turn runs on a claimed worker, with
 * a restore point unless told otherwise, or ended and in its save (`saved`);
 * `releaseId` makes it another agent's, null no agent's.
 */
async function runningSession(
  w: Pick<Workspace, "workspaceId">,
  options: {
    restorePoint?: false;
    saved?: true;
    releaseId?: string | null;
  } = {},
) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const { kind: _kind, ...fence } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  if (options.saved) {
    await finalizeTurn(gateway, worker, "1", 0);
  } else if (options.restorePoint !== false) {
    const committed = await commitCheckpoint(db, {
      checkpoint: {
        revision: 0,
        manifest_ref: `s3://bucket/${worker.sessionId}-0.json`,
        manifest_sha256: randomBytes(32).toString("hex"),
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
    .set({
      workspaceId: w.workspaceId,
      ...(options.releaseId === undefined
        ? {}
        : { agentReleaseId: options.releaseId }),
    })
    .where(eq(sessions.id, worker.sessionId));
  return worker;
}

const stop = (w: Workspace, by: Caller, workspaceId = w.workspaceId) =>
  store().stop({
    principal: by,
    workspaceId,
    actorUserId: idOf(by),
    reason: "a leak suspected",
  });

const reenable = (w: Workspace, by: Caller, workspaceId = w.workspaceId) =>
  store().reenable({
    principal: by,
    workspaceId,
    actorUserId: idOf(by),
    reason: "the leak is closed",
  });

async function stoppedSetting(workspaceId: string): Promise<unknown> {
  const [row] = await db
    .select({ stopped: sql<unknown>`${workspaces.settings} -> 'kill_switch'` })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.stopped ?? null;
}

/** The switch on with no stop run: what a check reads, and nothing else. */
const switchOn = (workspaceId: string) =>
  db
    .update(workspaces)
    .set({
      settings: sql`jsonb_set(${workspaces.settings}, '{kill_switch}', 'true'::jsonb)`,
    })
    .where(eq(workspaces.id, workspaceId));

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

const receiptsOf = (operation: string, status: "failed" | "succeeded") =>
  db
    .select({
      id: receipts.id,
      ownerId: receipts.ownerId,
      targetRef: receipts.targetRef,
      result: receipts.result,
      error: receipts.error,
      actor: receipts.actor,
    })
    .from(receipts)
    .where(and(eq(receipts.operation, operation), eq(receipts.status, status)));

/** The failed receipts the workspace's stop left of the acts it refused. */
const refusalsOf = async (operation: string) =>
  (await receiptsOf(operation, "failed")).filter(
    (receipt) =>
      (receipt.result as { reason_code?: string } | null)?.reason_code ===
      "workspace_stopped",
  );

/** A new session of the workspace's agent, asked for by its member. */
const newSession = (w: Workspace) =>
  createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: { ...w.member, requestId: randomUUID() },
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: w.releaseId,
    model: TEST_MODEL,
    repository: REPOSITORY,
    message: "a new session",
  });

/** A message to a session by the member who started it. */
const send = (w: Workspace, sessionId: string) =>
  createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ...w.member, requestId: randomUUID() },
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message: "after the stop",
    limits: LIMITS,
  });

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
      notices: slackSessionThreadNotices,
    },
  );

/** The attempt's provider token, as its claim handed it out, checked. */
async function claimedWithToken(w: Pick<Workspace, "workspaceId">) {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: { ...OWNER, requestId: randomUUID() },
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: await makeFixtureRelease(db),
    model: TEST_MODEL,
    repository: REPOSITORY,
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      capabilities: { egress_start_bind: true },
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
    },
  );
  await db
    .update(sessions)
    .set({ workspaceId: w.workspaceId })
    .where(eq(sessions.id, sessionId));
  const worker = workerOf(claim, executionId);
  const provider = hashWorkerToken(claim.runtime_config.provider.auth.token);
  const work = createPostgresWorkerUnitOfWork(db);
  // The token the proxy's questions about a destination carry; issued here
  // when the claim handed none out.
  const report =
    claim.egress_report === undefined
      ? randomBytes(32)
      : hashWorkerToken(claim.egress_report.token);
  if (claim.egress_report === undefined) {
    await db.insert(workerCredentials).values({
      tokenHash: report,
      attemptId: worker.scope.attempt_id,
      purpose: "egress_report",
      binding: sessionId,
      expiresAt: new Date(Date.now() + 600_000),
    });
  }
  return {
    sessionId,
    attemptId: worker.scope.attempt_id,
    report,
    check: () =>
      work.authorizeEgressAtomic({ tokenHash: provider, purpose: "provider" }),
  };
}

/**
 * A channel topic of the workspace's agent, its rollout on, and an
 * operator's conversation turn in it: what it answered, and the turns written.
 */
async function channelOf(
  w: Pick<Workspace, "workspaceId" | "agentId">,
  channelId: string,
) {
  const conversationId = conversationIdSchema.parse(randomUUID());
  const topicId = conversationTopicIdSchema.parse(randomUUID());
  await db
    .update(agents)
    .set({ conversationRollout: "on" })
    .where(eq(agents.id, w.agentId));
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', 'T0WORKSPACESTOP', $4)`,
    [conversationId, w.workspaceId, w.agentId, channelId],
  );
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
      conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', 'T0WORKSPACESTOP', $5, '600.000100')`,
    [topicId, w.workspaceId, w.agentId, conversationId, channelId],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  const permit = hashConversationCallToken(randomUUID());
  const operatorTurn = async (tokenHash = permit) => {
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const issued = await issueTurnPermit(db, {
      turnId,
      tokenHash,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      conversationId,
      topicId,
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-sonnet-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    return issued.outcome;
  };
  const written = () =>
    db
      .select({
        state: conversationTurns.state,
        endReason: conversationTurns.endReason,
      })
      .from(conversationTurns)
      .where(eq(conversationTurns.agentId, w.agentId));
  return { permit, operatorTurn, written };
}

describe("an owner stops the whole workspace", () => {
  test("every running turn of it, whatever its agent, is cut and a saved session paused, the switch on, in one receipt", async () => {
    const w = await workspace();
    const first = await runningSession(w, { releaseId: w.releaseId });
    const other = await runningSession(w, {
      releaseId: await makeFixtureRelease(db, { workspaceId: w.workspaceId }),
    });
    const agentless = await runningSession(w, { releaseId: null });
    const saved = await runningSession(w, { saved: true });
    const stopped = await stop(w, w.admin);
    expect(stopped).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 4, turns: 3, posts: 0 },
    });
    // Pausing until its execution is seen gone, as any pause with one.
    expect(await sessionOf(saved.sessionId)).toMatchObject({
      admissionState: "pausing",
      pauseReason: "emergency_stopped",
    });
    for (const worker of [first, other, agentless]) {
      expect(await sessionOf(worker.sessionId)).toMatchObject({
        admissionState: "active",
        pauseReason: null,
      });
      expect(await turnsOf(worker.sessionId)).toMatchObject([
        { sequence: 1, status: "failed", reason: "emergency_stopped" },
      ]);
    }
    expect(await stoppedSetting(w.workspaceId)).toBe(true);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, stopped.receiptId));
    expect(receipt).toMatchObject({
      operation: "emergency_stop_workspace",
      status: "succeeded",
      targetRef: {
        resource: { kind: "workspace", id: w.workspaceId },
        workspace_id: w.workspaceId,
      },
      result: {
        reason: "a leak suspected",
        stopped: { sessions: 4, turns: 3, posts: 0 },
        cancelled_requests: 0,
      },
      actor: { actor_user_id: idOf(w.admin) },
    });
    expect(await stop(w, w.admin)).toEqual({ outcome: "already_stopped" });
  });

  test("another workspace is not touched: its session runs on, it starts sessions and its attempt's calls go out", async () => {
    const w = await workspace();
    const elsewhere = await workspace();
    const theirs = await runningSession(elsewhere, {
      releaseId: elsewhere.releaseId,
    });
    const calling = await claimedWithToken(elsewhere);
    expect((await stop(w, w.admin)).outcome).toBe("stopped");
    expect(await stoppedSetting(elsewhere.workspaceId)).toBeNull();
    expect(await sessionOf(theirs.sessionId)).toMatchObject({
      admissionState: "active",
      pauseReason: null,
    });
    expect(await turnsOf(theirs.sessionId)).toMatchObject([
      { sequence: 1, status: "running" },
    ]);
    expect((await newSession(elsewhere)).outcome).toBe("accepted");
    expect((await calling.check()).outcome).toBe("ok");
    expect((await resume(theirs.sessionId)).outcome).not.toBe(
      "emergency_stopped",
    );
    expect(await receiptsOf("refuse_egress", "failed")).toEqual([]);
  });

  test("its running conversation turn ends with no decision, its post not sent yet is cancelled and its waiting approval is closed, all counted; another workspace's stay", async () => {
    const w = await workspace();
    const elsewhere = await workspace();
    const ours = await channelOf(w, "C0WORKSPACESTOP");
    const theirs = await channelOf(elsewhere, "C0ELSEWHERE");
    expect(await ours.operatorTurn()).toBe("issued");
    expect(await theirs.operatorTurn()).toBe("issued");
    const post = async (at: Workspace) => {
      const id = randomUUID();
      await client.exec("SET session_replication_role = replica");
      await db.insert(slackOutbox).values({
        id,
        workspaceId: at.workspaceId,
        agentId: at.agentId,
        slackAppId: randomUUID(),
        installationId: randomUUID(),
        kind: "reply",
        channelId: "C0WORKSPACESTOP",
        threadTs: "700.000100",
        body: { text: "a reply" } as never,
        dedupeKey: `reply:${id}`,
        status: "pending",
      });
      await client.exec("SET session_replication_role = DEFAULT");
      return id;
    };
    const approval = async (at: Workspace) => {
      const worker = await runningSession(at, { releaseId: at.releaseId });
      const [turn] = await db
        .select({ id: turns.id, attemptId: turns.attemptId })
        .from(turns)
        .where(eq(turns.sessionId, worker.sessionId));
      if (!turn?.attemptId) throw new Error("no turn");
      const requestId = randomUUID();
      await db.insert(pendingRequests).values({
        requestId,
        sessionId: worker.sessionId,
        turnId: turn.id,
        attemptId: turn.attemptId,
        kind: "permission",
        payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
        inputHash: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      return requestId;
    };
    const posts = { ours: await post(w), theirs: await post(elsewhere) };
    const asked = {
      ours: await approval(w),
      theirs: await approval(elsewhere),
    };

    const stopped = await stop(w, w.admin);
    // The session's turn and the conversation's.
    expect(stopped).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 1, turns: 2, posts: 1 },
    });
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, stopped.receiptId));
    expect(receipt?.result).toMatchObject({ cancelled_requests: 1 });

    expect(await ours.written()).toEqual([
      { state: "no_decision", endReason: "emergency_stopped" },
    ]);
    expect(await theirs.written()).toEqual([
      { state: "running", endReason: null },
    ]);
    const postRows = await db
      .select({ id: slackOutbox.id, status: slackOutbox.status })
      .from(slackOutbox);
    expect(new Map(postRows.map((row) => [row.id, row.status]))).toEqual(
      new Map([
        [posts.ours, "failed"],
        [posts.theirs, "pending"],
      ]),
    );
    const open = await db
      .select({
        id: pendingRequests.requestId,
        resolved: sql<boolean>`${pendingRequests.resolvedAt} IS NOT NULL`,
      })
      .from(pendingRequests);
    expect(new Map(open.map((row) => [row.id, row.resolved]))).toEqual(
      new Map([
        [asked.ours, true],
        [asked.theirs, false],
      ]),
    );
  });

  test("an approval it closed says the workspace's stop closed it, not its agent's: on the row, its receipt, its card, the session's list and the refusal of a later answer", async () => {
    const w = await workspace();
    const worker = await runningSession(w, { releaseId: w.releaseId });
    const [turn] = await db
      .select({ id: turns.id, attemptId: turns.attemptId })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    if (!turn?.attemptId) throw new Error("no turn");
    const requestId = randomUUID();
    await db.insert(pendingRequests).values({
      requestId,
      sessionId: worker.sessionId,
      turnId: turn.id,
      attemptId: turn.attemptId,
      kind: "permission",
      payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      inputHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    expect((await stop(w, w.admin)).outcome).toBe("stopped");

    const [row] = await db
      .select({
        settledOutcome: pendingRequests.settledOutcome,
        settledReason: pendingRequests.settledReason,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row).toEqual({
      settledOutcome: "cancelled",
      settledReason: "workspace_emergency_stopped",
    });
    expect(
      (await receiptsOf("answer", "failed")).map(({ result, error }) => ({
        result,
        error,
      })),
    ).toEqual([
      {
        result: { reason_code: "workspace_emergency_stopped" },
        error: {
          code: "REQUEST_STALE",
          message:
            "the request was cancelled by an emergency stop of its workspace",
        },
      },
    ]);
    const display = createPostgresPendingRequests(db);
    expect(
      await display.displayOf(OWNER.ownerId, worker.sessionId, requestId),
    ).toMatchObject({
      state: "closed",
      closedReason: "workspace_emergency_stopped",
    });
    expect(
      (await display.listStopCancelled(OWNER.ownerId, worker.sessionId)).map(
        (item) => [item.request_id, item.closed_reason],
      ),
    ).toEqual([[requestId, "workspace_emergency_stopped"]]);

    const answer = () =>
      display.answerAtomic({
        principal: { ...w.admin, ownerId: OWNER.ownerId },
        sessionId: worker.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        answer: {
          request_id: requestId,
          kind: "permission",
          decision: "allow",
        },
        approval: { surface: "web", decisionId: randomUUID() },
      });
    expect(await answer()).toEqual({
      outcome: "emergency_stopped",
      reason: "workspace_emergency_stopped",
    });
    expect((await reenable(w, w.admin)).outcome).toBe("reenabled");
    expect(await answer()).toEqual({
      outcome: "emergency_stopped",
      reason: "workspace_emergency_stopped",
    });
  });
});

describe("who may stop it and turn it on", () => {
  test("a member is refused both, and so is an owner of another workspace; nothing changes and no receipt is written", async () => {
    const w = await workspace();
    const elsewhere = await workspace();
    const running = await runningSession(w, { releaseId: w.releaseId });
    for (const by of [w.member, elsewhere.admin]) {
      expect(await stop(w, by)).toEqual({ outcome: "not_found" });
    }
    expect(await stoppedSetting(w.workspaceId)).toBeNull();
    expect(await sessionOf(running.sessionId)).toMatchObject({
      admissionState: "active",
    });
    expect(await receiptsOf("emergency_stop_workspace", "succeeded")).toEqual(
      [],
    );

    expect((await stop(w, w.admin)).outcome).toBe("stopped");
    for (const by of [w.member, elsewhere.admin]) {
      expect(await reenable(w, by)).toEqual({ outcome: "not_found" });
    }
    expect(await stoppedSetting(w.workspaceId)).toBe(true);
    expect(await receiptsOf("reenable_workspace", "succeeded")).toEqual([]);
  });
});

describe("while the stop holds", () => {
  test("no new session starts, and each refusal leaves a failed create_session receipt on the workspace", async () => {
    const w = await workspace();
    expect((await newSession(w)).outcome).toBe("accepted");
    expect((await stop(w, w.admin)).outcome).toBe("stopped");
    const before = (await db.select({ id: sessions.id }).from(sessions)).length;
    for (let asked = 1; asked <= 2; asked += 1) {
      expect(await newSession(w)).toEqual({
        outcome: "not_runnable",
        reason: "workspace_stopped",
      });
      expect(await refusalsOf("create_session")).toHaveLength(asked);
    }
    expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(
      before,
    );
    const [refusal] = await refusalsOf("create_session");
    expect(refusal).toMatchObject({
      ownerId: w.workspaceId,
      targetRef: {
        resource: { kind: "workspace", id: w.workspaceId },
        workspace_id: w.workspaceId,
      },
      result: { reason_code: "workspace_stopped" },
      error: { code: "AGENT_NOT_RUNNABLE" },
      actor: { actor_user_id: idOf(w.member) },
    });
  });

  test("a session takes no message, each refusal a failed append_message receipt on the session, and none is queued", async () => {
    const w = await workspace();
    const started = await newSession(w);
    if (started.outcome !== "accepted") throw new Error(started.outcome);
    const sessionId = started.response.session_id;
    await switchOn(w.workspaceId);
    const refused = await send(w, sessionId);
    expect(refused).toMatchObject({
      outcome: "emergency_stopped",
      workspaceStopped: true,
    });
    const [refusal] = await refusalsOf("append_message");
    expect(refusal).toMatchObject({
      targetRef: { session_id: sessionId, turn_id: null, request_id: null },
      result: { reason_code: "workspace_stopped" },
      error: { code: "FORBIDDEN" },
      actor: { actor_user_id: idOf(w.member) },
    });
    if (refused.outcome !== "emergency_stopped" || !refused.workspaceStopped) {
      throw new Error("not refused by the workspace's stop");
    }
    expect(refused.receiptId).toBe(refusal?.id ?? "");
    expect(await turnsOf(sessionId)).toHaveLength(1);
  });

  test("a session with no restore point stays active and takes no resume or start_fresh, each refusal on record; its read says it is stopped", async () => {
    const w = await workspace();
    const running = await runningSession(w, { restorePoint: false });
    expect((await stop(w, w.admin)).outcome).toBe("stopped");
    expect(await sessionOf(running.sessionId)).toMatchObject({
      admissionState: "active",
      pauseReason: null,
    });
    const resumed = await resume(running.sessionId);
    expect(resumed).toMatchObject({
      outcome: "emergency_stopped",
      workspaceStopped: true,
    });
    expect(await refusalsOf("resume")).toMatchObject([
      {
        targetRef: { session_id: running.sessionId },
        result: { reason_code: "workspace_stopped" },
        error: { code: "FORBIDDEN" },
      },
    ]);
    // Waiting on a decision: start_fresh would put it back to work.
    await db
      .update(sessions)
      .set({
        admissionState: "recovery_required",
        executionId: null,
        podId: null,
      })
      .where(eq(sessions.id, running.sessionId));
    const fresh = await createPostgresSessionControl(db).decideRecoveryAtomic({
      principal: { ...OWNER, requestId: randomUUID() },
      sessionId: running.sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      decision: {
        decision: "start_fresh",
        expected_revision: (await sessionOf(running.sessionId)).revision,
        reason: "go on from scratch",
      },
      now: new Date(),
    });
    expect(fresh).toMatchObject({
      outcome: "emergency_stopped",
      workspaceStopped: true,
    });
    expect(await refusalsOf("recovery_decision")).toMatchObject([
      {
        targetRef: { session_id: running.sessionId },
        result: { reason_code: "workspace_stopped" },
      },
    ]);
    expect(
      await createPostgresSessionReader(db).getSession(
        OWNER.ownerId,
        running.sessionId,
      ),
    ).toMatchObject({ emergency_stopped: true, start_fresh_available: false });
  });

  test("an attempt whose calls already went out is refused the next one, on one refuse_egress receipt", async () => {
    const w = await workspace();
    const calling = await claimedWithToken(w);
    // Its first accepted call takes it out of `allocated`: from here the
    // authorizer answers from one read, with no lock.
    expect((await calling.check()).outcome).toBe("ok");
    await switchOn(w.workspaceId);
    for (let asked = 0; asked < 2; asked += 1) {
      expect(await calling.check()).toEqual({
        outcome: "workspace_stopped",
        sessionId: calling.sessionId,
        attemptId: calling.attemptId,
      });
    }
    expect(await receiptsOf("refuse_egress", "failed")).toMatchObject([
      { result: { attempt_id: calling.attemptId, purpose: "provider" } },
    ]);
  });

  test("an attempt that still holds its session gets no answer from the egress authorizer, with one refuse_egress receipt however often it asks", async () => {
    const w = await workspace();
    // Its first call: judged under the session's lock.
    const calling = await claimedWithToken(w);
    await switchOn(w.workspaceId);
    for (let asked = 0; asked < 3; asked += 1) {
      expect(await calling.check()).toEqual({
        outcome: "workspace_stopped",
        sessionId: calling.sessionId,
        attemptId: calling.attemptId,
      });
    }
    expect(await receiptsOf("refuse_egress", "failed")).toMatchObject([
      {
        ownerId: OWNER.ownerId,
        targetRef: {
          session_id: calling.sessionId,
          turn_id: null,
          request_id: null,
        },
        result: {
          reason_code: "workspace_stopped",
          attempt_id: calling.attemptId,
          purpose: "provider",
        },
        error: { code: "FORBIDDEN" },
        actor: null,
      },
    ]);
  });

  test("the proxy's question about a destination, and its read of the attempt behind an address, are answered as for an attempt fenced out, on the same one receipt", async () => {
    const w = await workspace();
    const calling = await claimedWithToken(w);
    const read = createPostgresEgressForwardRead(db);
    const question = {
      tokenHash: calling.report,
      host: "example.invalid",
      port: 443,
      entryRules: false,
    };
    // The address the token is held to, as the proxy names it for a call
    // that carries no token.
    const [credential] = await db
      .select({ binding: workerCredentials.binding })
      .from(workerCredentials)
      .where(eq(workerCredentials.tokenHash, calling.report));
    const client = (credential?.binding ?? "") as Parameters<
      typeof read.boundAt
    >[0]["client"];
    const behind = async () =>
      (await read.boundAt({ client })).map((row) => [row.attemptId, row.holds]);
    expect((await read.find(question)).outcome).toBe("unlisted");
    expect(await behind()).toEqual([[calling.attemptId, true]]);
    await switchOn(w.workspaceId);
    expect(await read.find(question)).toEqual({ outcome: "stale" });
    expect(await behind()).toEqual([[calling.attemptId, false]]);
    expect((await calling.check()).outcome).toBe("workspace_stopped");
    expect(await receiptsOf("refuse_egress", "failed")).toMatchObject([
      { result: { attempt_id: calling.attemptId, purpose: "forward" } },
    ]);
  });

  test("a session's title call is not granted, and is again once the workspace is on", async () => {
    const w = await workspace();
    const calling = await claimedWithToken(w);
    const [session] = await db
      .select({ authRevision: sessions.authRevision })
      .from(sessions)
      .where(eq(sessions.id, calling.sessionId));
    const tokenHash = randomBytes(32);
    await db.insert(sessionTitleRequests).values({
      sessionId: calling.sessionId,
      attemptId: calling.attemptId,
      tokenHash,
      authRevision: session?.authRevision ?? 0,
      expiresAt: new Date(Date.now() + 600_000),
    });
    const titles = createPostgresSessionTitleStore(db);
    expect(await titles.peekAuthorize({ tokenHash })).not.toBeNull();
    await switchOn(w.workspaceId);
    expect(await titles.peekAuthorize({ tokenHash })).toBeNull();
    expect((await reenable(w, w.admin)).outcome).toBe("reenabled");
    expect(await titles.peekAuthorize({ tokenHash })).not.toBeNull();
  });

  test("a conversation turn is refused as in a stopped channel and none is written, and the channel's place reads the stop; on again it is issued", async () => {
    const w = await workspace();
    const { permit, operatorTurn, written } = await channelOf(
      w,
      "C0WORKSPACESTOP",
    );
    const place = () =>
      createPostgresJudgmentBufferStore(db).place({
        kind: "channel",
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        teamId: "T0WORKSPACESTOP",
        channelId: "C0WORKSPACESTOP",
      });
    expect((await stop(w, w.admin)).outcome).toBe("stopped");
    expect(await operatorTurn()).toBe("channel_stopped");
    expect(await written()).toEqual([]);
    expect(await place()).toEqual({
      rollout: "on",
      agentActive: true,
      channelState: "active",
      workspaceStopped: true,
    });
    expect((await reenable(w, w.admin)).outcome).toBe("reenabled");
    expect(await place()).toEqual({
      rollout: "on",
      agentActive: true,
      channelState: "active",
    });
    expect(await operatorTurn()).toBe("issued");
    expect(await written()).toHaveLength(1);
    // A turn written before the switch went on: its permit's calls are not
    // granted while it is on, the turn still running or not.
    const calls = createPostgresConversationCalls(db);
    expect(await calls.peekTurnCall({ tokenHash: permit })).not.toBeNull();
    await switchOn(w.workspaceId);
    expect(await calls.peekTurnCall({ tokenHash: permit })).toBeNull();
  });
});

describe("turned on again", () => {
  test("the switch is off with a receipt naming the stop it ended; nothing runs by itself, a paused session goes on only by a person's resume, and a second turn-on writes nothing", async () => {
    const w = await workspace();
    const paused = await runningSession(w, {
      saved: true,
      releaseId: w.releaseId,
    });
    const cut = await runningSession(w, { releaseId: w.releaseId });
    const stopped = await stop(w, w.admin);
    if (stopped.outcome !== "stopped") throw new Error(stopped.outcome);
    const on = await reenable(w, w.admin);
    if (on.outcome !== "reenabled" || on.receiptId === null) {
      throw new Error("not turned on");
    }
    expect(await stoppedSetting(w.workspaceId)).toBe(false);
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, on.receiptId));
    expect(receipt).toMatchObject({
      operation: "reenable_workspace",
      status: "succeeded",
      result: {
        reason: "the leak is closed",
        emergency_stop_receipt_id: stopped.receiptId,
      },
      actor: { actor_user_id: idOf(w.admin) },
    });
    // Its execution seen gone, the pause settles. Nothing the stop paused
    // or cut starts again by itself.
    await confirmExecutionGone(db, paused.executionId);
    expect(await sessionOf(paused.sessionId)).toMatchObject({
      admissionState: "paused",
      pauseReason: "emergency_stopped",
    });
    await confirmExecutionGone(db, cut.executionId);
    expect(await turnsOf(cut.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
    expect(
      await db
        .select({ id: unassignedSessions.sessionId })
        .from(unassignedSessions)
        .where(
          inArray(unassignedSessions.sessionId, [
            paused.sessionId,
            cut.sessionId,
          ]),
        ),
    ).toEqual([]);
    // A person's resume is taken, and so is a new session.
    expect((await resume(paused.sessionId)).outcome).toBe("accepted");
    expect((await newSession(w)).outcome).toBe("accepted");
    expect(await reenable(w, w.admin)).toEqual({
      outcome: "reenabled",
      receiptId: null,
    });
  });

  test("a session with no restore point takes a person's message again, and its attempt's calls go out", async () => {
    const w = await workspace();
    const started = await newSession(w);
    if (started.outcome !== "accepted") throw new Error(started.outcome);
    const calling = await claimedWithToken(w);
    await switchOn(w.workspaceId);
    expect((await send(w, started.response.session_id)).outcome).toBe(
      "emergency_stopped",
    );
    expect((await calling.check()).outcome).toBe("workspace_stopped");
    expect((await reenable(w, w.admin)).outcome).toBe("reenabled");
    expect((await send(w, started.response.session_id)).outcome).toBe(
      "accepted",
    );
    expect((await calling.check()).outcome).toBe("ok");
  });
});

describe("a session that starts as the stop runs", () => {
  // A start that read the workspace on before the stop wrote its row commits
  // while the stop waits for that row. One connection has no such wait: a
  // trigger on the row's write makes the session the workspace's at that
  // point.
  test("one that joins the workspace after its sessions were stopped and before its row is written is stopped after the row", async () => {
    const w = await workspace();
    await runningSession(w, { releaseId: w.releaseId });
    const late = await runningSession(w, { releaseId: w.releaseId });
    await db
      .update(sessions)
      .set({ workspaceId: null })
      .where(eq(sessions.id, late.sessionId));
    await client.exec(`
      CREATE FUNCTION join_as_the_workspace_stops() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE sessions SET workspace_id = '${w.workspaceId}'
        WHERE id = '${late.sessionId}';
        RETURN NEW;
      END $$;
      CREATE TRIGGER join_as_the_workspace_stops
        BEFORE UPDATE OF settings ON workspaces
        FOR EACH ROW EXECUTE FUNCTION join_as_the_workspace_stops();`);
    expect(await stop(w, w.admin)).toMatchObject({
      outcome: "stopped",
      stopped: { sessions: 2, turns: 2 },
    });
    expect(await turnsOf(late.sessionId)).toMatchObject([
      { sequence: 1, status: "failed", reason: "emergency_stopped" },
    ]);
  });
});
