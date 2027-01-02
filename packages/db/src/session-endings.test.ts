import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  DEFAULT_USER_LOCALE,
  EGRESS_PURPOSE_VALUES,
  type HandoffId,
  parseSessionId,
  RECEIPT_OPERATION_VALUES,
  type ReceiptOperation,
  type SessionId,
  SLACK_NOTICE_MESSAGES,
  slackDateTime,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  WERFT_MCP_SERVER,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type EgressPurpose,
  type SurfaceOutboxBody,
  THREAD_POST_TOOL,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  like,
  ne,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import { setWorkspaceStopped } from "./access-control/workspace-stop.ts";
import { stopWorkspaceHandoffs } from "./handoffs/index.ts";
import {
  createPostgresEgressForwardRead,
  createPostgresEndingNoticeStore,
  createPostgresSessionControl,
  createPostgresSessionEndingReadStore,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  createSessionUnitOfWorkWithoutSurface,
  reconcileExpiredLeases,
  recordEgressAccess,
  settleSessionEndings,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentIdentities,
  agentUsage,
  apiKeys,
  attempts,
  catalogRepositories,
  channelContexts,
  conversations,
  events,
  linkedAccounts,
  memberships,
  memberTeamMembers,
  pendingRequests,
  receipts,
  sessionCleanups,
  sessionEndingNotices,
  sessionEndings,
  sessionLinks,
  sessionPushes,
  sessionShares,
  sessions,
  slackApps,
  slackChannelMemberCache,
  slackInstallations,
  slackOutbox,
  slackPeopleKinds,
  slackPeopleReads,
  surfaceBindings,
  toolCallProgress,
  toolCalls,
  turns,
  unassignedSessions,
  workerCredentials,
  workerLaunches,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "./schema.ts";
import { earliestUnknownTurn } from "./sessions/control-locks.ts";
import {
  CHECK_UNCONFIRMED_LINE,
  CONFIRMED_LINE,
  CONTINUED_TRACE_LINE,
  LEFT_TRACE_LINE,
  UNCONFIRMED_LINE,
  WENT_ON_LINE,
} from "./sessions/cut-off-input.ts";
import { continuesFromSave } from "./sessions/cut-turn-wait.ts";
import { unconfirmedWorkOf } from "./sessions/ending-rows.ts";
import { GITHUB_TOOL_END_RECEIPTS } from "./sessions/github-call-ends.ts";
import { ENDING_CONFIRM_MS } from "./sessions/session-endings.ts";
import type { SessionThreadNotices } from "./sessions/thread-notices.ts";
import { unsavedAtPoll } from "./sessions/unsaved-leave.ts";
import { slackSessionThreadNotices } from "./surface/model-cut-notices.ts";
import { withNoticeNow } from "./surface/person-notices.ts";
import { createPostgresSlackOutboxStore } from "./surface/slack-outbox.ts";
import { slackRequestMarksDue } from "./surface/slack-request-marks.ts";
import { createPostgresSurfaceBindingStore } from "./surface/surface-bindings.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam, joinFixtureTeam } from "./testing/fixture-team.ts";
import {
  checkpointOf,
  deliverTurn,
  finalizeTurn,
  type TestWorker,
  testWorkerGateway,
} from "./testing/gateway.ts";
import { withoutLastTurn } from "./testing/last-turn.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { idOf, person } from "./testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
  sessionRow,
} from "./testing/sessions.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

/**
 * What becomes of the work a session was doing outside when a person ended
 * it: noted once its execution is gone, looked into, and told once to whoever
 * had asked for it, whichever way it was ended.
 */

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

// One test's endings are not another's to settle.
afterEach(async () => {
  await db.delete(schema.agentHandoffs);
  await db.delete(sessionEndings);
});

type World = {
  workspaceId: string;
  agentId: string;
  requester: Caller;
  admin: Caller;
  releaseId: string;
  installationId: string;
  team: string;
};

/**
 * An agent in Slack with a manager of its own, and the person who asks it, who
 * is on none of its teams.
 */
async function world(): Promise<World> {
  const workspaceId = randomUUID();
  await db.execute(
    sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}, ${`ws-${workspaceId}`}, 'ws')`,
  );
  const [requester, admin] = [
    await person(db, workspaceId, "member"),
    await person(db, workspaceId, "member"),
  ];
  const agentId = await fixtureAgent(
    db,
    {
      id: randomUUID(),
      workspaceId,
      slug: `a-${randomUUID().slice(0, 8)}`,
      name: "builder",
      managingTeamId: await fixtureTeam(db, workspaceId),
    },
    { userId: idOf(admin) },
  );
  const releaseId = await makeFixtureRelease(db, { workspaceId, agentId });
  const short = randomBytes(4).toString("hex").toUpperCase();
  const team = `T${short}`;
  const installationId = randomUUID();
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: `A${short}`,
    clientId: `1.${short}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${short}`,
    teamId: team,
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: `B${short}`,
    credentialRef: "slack-bot",
  });
  return {
    workspaceId,
    agentId,
    requester,
    admin,
    releaseId,
    installationId,
    team,
  };
}

const slackIdOf = (caller: Caller) =>
  `U${idOf(caller).slice(0, 8).toUpperCase()}`;

/** Their account in the team, which Slack last said is a member's. */
async function linkSlack(w: World, caller: Caller) {
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: w.workspaceId,
    userId: idOf(caller),
    provider: "slack",
    externalTenant: w.team,
    externalUserId: slackIdOf(caller),
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.insert(slackPeopleKinds).values({
    installationId: w.installationId,
    slackUserId: slackIdOf(caller),
    kind: "member",
    seenAt: new Date(),
  });
}

/** They are no longer a member of the workspace. */
const leaves = (w: World, caller: Caller) =>
  db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(
      and(
        eq(memberships.workspaceId, w.workspaceId),
        eq(memberships.userId, idOf(caller)),
      ),
    );

/** A key of the agent's that `creator` made; its id. */
async function agentKey(w: World, creator: Caller): Promise<string> {
  const id = randomUUID();
  await db.insert(apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: w.workspaceId,
    workspaceId: w.workspaceId,
    kind: "agent",
    scopes: ["sessions:write"],
    agentId: w.agentId,
    createdByUserId: idOf(creator),
  });
  return id;
}

type Working = World & {
  sessionId: SessionId;
  executionId: string;
  attemptId: string;
  turnId: number;
  /** That turn's place in the session. */
  sequence: string;
  /** The worker ends the turn, its checkpoint committed. */
  save: () => Promise<void>;
  /** The worker ends the turn with no checkpoint. */
  finish: (status: "completed" | "outcome_unknown") => Promise<void>;
  /** The worker takes the input next in line. */
  take: () => Promise<Working>;
  /** The worker ends the turn on a request that expired. */
  expire: () => Promise<void>;
  /** The worker goes with its server, which shuts down. */
  shutDown: () => Promise<void>;
};

/** A session of the requester whose worker is in its first turn. */
async function working(w: World): Promise<Working> {
  const sessionId = parseSessionId(
    await queuedSession(db, {
      principal: w.requester,
      callerSubject: w.requester.subject,
      agentReleaseId: w.releaseId,
    }),
  );
  await db
    .update(sessions)
    .set({ title: "Fix the build", titleSource: "user" })
    .where(eq(sessions.id, sessionId));
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    authorization: createAuthorizationPolicy(),
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  return inTurn(w, sessionId, gateway, worker);
}

/** The session with its worker in the turn it takes next. */
async function inTurn(
  w: World,
  sessionId: SessionId,
  gateway: WorkerGateway,
  worker: TestWorker,
): Promise<Working> {
  const sequence = await deliverTurn(gateway, worker);
  const [turn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, Number(sequence))),
    );
  if (!turn) throw new Error("no turn");
  return {
    ...w,
    sessionId,
    executionId: worker.executionId,
    attemptId: worker.scope.attempt_id,
    turnId: turn.id,
    sequence,
    save: async () => {
      await finalizeTurn(gateway, worker, sequence, 0);
    },
    finish: async (status) => {
      await finalizeTurn(gateway, worker, sequence, null, status);
    },
    take: () => inTurn(w, sessionId, gateway, worker),
    shutDown: async () => {
      await gateway.release(worker.principal, {
        ...worker.scope,
        reason: "Received SIGTERM",
        stop_kind: "drain",
      });
    },
    expire: async () => {
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: sequence,
        finalize_key: `${worker.scope.attempt_id}:${sequence}`,
        final_source_sequence: 0,
        terminal: {
          status: "interrupted",
          reason: TURN_INPUT_WAIT_EXPIRED_REASON,
          result: null,
          usage: null,
        },
        checkpoint: checkpointOf(sessionId, 0),
      });
    },
  };
}

/**
 * The session is of a private channel with those in it, or null for a list
 * nobody has read yet. Returns its conversation.
 */
async function inPrivateChannel(s: Working, members: string[] | null) {
  const id = randomUUID();
  const channel = {
    workspaceId: s.workspaceId,
    teamId: s.team,
    channelId: "C0PRIVATE",
  };
  await db.insert(channelContexts).values({ id: randomUUID(), ...channel });
  await db
    .insert(conversations)
    .values({ id, agentId: s.agentId, kind: "channel", ...channel });
  await db
    .update(sessions)
    .set({ parentConversationId: id })
    .where(eq(sessions.id, s.sessionId));
  if (members !== null) {
    await db.insert(slackChannelMemberCache).values({
      installationId: s.installationId,
      channelId: "C0PRIVATE",
      memberIds: members,
      fetchedAt: new Date(),
    });
  }
  return id;
}

/** The session is its creator's alone. */
const narrow = (s: Working) =>
  db.insert(sessionShares).values({
    sessionId: s.sessionId,
    ownerId: s.workspaceId,
    workspaceId: s.workspaceId,
    scope: "private",
  });

/** The session has a thread in that channel, which its notices go to. */
async function inThread(s: Working) {
  const bindingId = randomUUID();
  await db.insert(surfaceBindings).values({
    id: bindingId,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    surface: "slack",
    installationId: s.installationId,
    externalSurfaceId: "C0PRIVATE",
    surfaceKind: "private_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(sessionLinks).values({
    id: randomUUID(),
    workspaceId: s.workspaceId,
    ownerId: s.workspaceId,
    sessionId: s.sessionId,
    installationId: s.installationId,
    surfaceBindingId: bindingId,
    surfaceRef: `slack:${s.team}:C0PRIVATE:100.1`,
    channelId: "C0PRIVATE",
    threadId: "100.1",
    openedByTs: "100.1",
    agentId: s.agentId,
    releaseId: s.releaseId,
    role: "primary",
    muted: false,
    createdBy: null,
  });
}

type Way = "terminate" | "close";

/** The person ends the session, its worker still in the turn. */
async function ask(s: Working, way: Way): Promise<string> {
  const controls = createPostgresSessionControl(db);
  const input = {
    principal: s.requester,
    sessionId: s.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    expectedRevision: (await sessionRow(db, s.sessionId)).revision,
    reason: null,
    now: new Date(),
  };
  const result =
    way === "terminate"
      ? await controls.terminateAtomic(input)
      : await controls.closeAtomic(input);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  return result.response.receipt_id;
}

/** They close it as a decision, its worker lost but not yet seen gone. */
async function recoveryClose(s: Working) {
  await db
    .update(sessions)
    .set({ admissionState: "recovery_required" })
    .where(eq(sessions.id, s.sessionId));
  const { outcome } = await createPostgresSessionControl(
    db,
  ).decideRecoveryAtomic({
    principal: { ownerId: s.workspaceId },
    sessionId: s.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    decision: {
      decision: "close",
      expected_revision: (await sessionRow(db, s.sessionId)).revision,
      reason: "give up",
    },
    now: new Date(),
  });
  expect(outcome).toBe("accepted");
}

/** The person ends the session, and its worker goes away under the turn. */
async function end(s: Working, way: Way): Promise<string> {
  const receiptId = await ask(s, way);
  await confirmExecutionGone(db, s.executionId);
  return receiptId;
}

/** What the egress proxy is told of each way out the worker was given. */
async function waysOut(s: Working): Promise<string[]> {
  const given = await db
    .select({
      tokenHash: workerCredentials.tokenHash,
      purpose: workerCredentials.purpose,
    })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, s.attemptId),
        inArray(workerCredentials.purpose, [...EGRESS_PURPOSE_VALUES]),
      ),
    );
  expect(given.length).toBeGreaterThan(0);
  const work = createPostgresWorkerUnitOfWork(db);
  const told = await Promise.all(
    given.map(({ tokenHash, purpose }) =>
      work.authorizeEgressAtomic({
        tokenHash,
        purpose: purpose as EgressPurpose,
      }),
    ),
  );
  // A web request goes by its own question; an address on no list is
  // "unlisted" to a worker still let out.
  const [web] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, s.attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!web) throw new Error("no web token");
  const { outcome } = await createPostgresEgressForwardRead(db).find({
    tokenHash: web.tokenHash,
    host: "example.invalid",
    port: 443,
    entryRules: false,
  });
  return [
    ...new Set([
      ...told.map((one) => one.outcome),
      outcome === "unlisted" ? "ok" : outcome,
    ]),
  ];
}

/** One pass of the reconciler, every ending due. */
async function pass(): Promise<number> {
  await db
    .update(sessionEndings)
    .set({ nextLookAt: sql`now() - interval '1 second'` })
    .where(sql`${sessionEndings.nextLookAt} IS NOT NULL`);
  return settleSessionEndings(db, {
    limit: 100,
    onError: (_, error) => {
      throw error;
    },
  });
}

/** Has the time to confirm an ending, or all of a session's, run out. */
const timeUp = (of: string | Working) =>
  db
    .update(sessionEndings)
    .set({
      goneAt: sql`now() - ${`${ENDING_CONFIRM_MS + 1000} milliseconds`}::interval`,
    })
    .where(
      typeof of === "string"
        ? eq(sessionEndings.receiptId, of)
        : eq(sessionEndings.sessionId, of.sessionId),
    );

const endingOf = async (receiptId: string) => {
  const [row] = await db
    .select()
    .from(sessionEndings)
    .where(eq(sessionEndings.receiptId, receiptId));
  if (!row) throw new Error("no ending");
  return row;
};

const dmsOf = (w: World) =>
  db
    .select()
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.agentId, w.agentId),
        like(slackOutbox.dedupeKey, "session_ending:%"),
      ),
    )
    .orderBy(asc(slackOutbox.channelId));

/** What the first of them says as it goes out, in the facts it is drawn from. */
async function saidNow(w: World) {
  const [dm] = await dmsOf(w);
  if (!dm?.installationId) throw new Error("no direct message");
  const { installationId, workspaceId } = dm;
  const body = dm.body as SurfaceOutboxBody;
  const row = { installationId, workspaceId, sessionId: dm.sessionId, body };
  return (await withNoticeNow(db, row)).body;
}

const told = (receiptId: string) =>
  db
    .select({
      userId: sessionEndingNotices.userId,
      as: sessionEndingNotices.askedAs,
      way: sessionEndingNotices.way,
    })
    .from(sessionEndingNotices)
    .where(eq(sessionEndingNotices.receiptId, receiptId));

/** The receipt the egress proxy writes before a call goes out. */
async function called(
  s: Working,
  server: { name: string; id: string | null },
  tool: string,
  requestId: string | null = null,
  account: Record<string, string> = {},
) {
  await db.insert(receipts).values({
    id: randomUUID(),
    ownerId: s.workspaceId,
    operation: "call_mcp",
    targetRef: {
      session_id: s.sessionId,
      turn_id: s.sequence,
      request_id: requestId,
    },
    requestId,
    status: "accepted",
    result: {
      attempt_id: s.attemptId,
      server_id: server.name,
      ...(server.id === null ? {} : { workspace_server_id: server.id }),
      ...account,
      tool,
    },
  });
}

const GITHUB = { name: "github", id: null };

/** A receipt the service writes under a call's request. */
const wrote = (
  s: Working,
  operation: ReceiptOperation,
  requestId: string,
  failed?: Record<string, unknown>,
) =>
  db.insert(receipts).values({
    id: randomUUID(),
    ownerId: s.workspaceId,
    operation,
    targetRef: { session_id: s.sessionId, request_id: requestId },
    requestId,
    status: failed === undefined ? "succeeded" : "failed",
    result: failed ?? null,
  });

/** What the stream's projection leaves of a call that came back, or did not. */
async function streamed(s: Working, name: string, back: boolean) {
  const event = async () => {
    const [row] = await db
      .insert(events)
      .values({ sessionId: s.sessionId, type: "assistant", payload: {} })
      .returning({ id: events.id });
    if (!row) throw new Error("no event");
    return row.id;
  };
  await db.insert(toolCalls).values({
    useEventId: await event(),
    ord: 0,
    sessionId: s.sessionId,
    attemptKey: s.attemptId,
    toolUseId: randomUUID(),
    name,
    at: new Date(),
    createdAt: new Date(),
    resultEventId: back ? await event() : null,
  });
}

/** How far the projection has read: all of it, or none. */
const projected = (through: number) =>
  db
    .insert(toolCallProgress)
    .values({ id: 1, appliedThrough: through })
    .onConflictDoUpdate({
      target: toolCallProgress.id,
      set: { appliedThrough: through },
    });

async function trackerServer(w: World, readOnly: string[] = []) {
  const id = randomUUID();
  const readAt = new Date();
  await db.insert(workspaceMcpServers).values({
    id,
    workspaceId: w.workspaceId,
    name: "tracker",
    url: "https://tracker.example.invalid/mcp",
    authKind: "none",
    toolsReadOnly: readOnly,
    toolsReadAt: readAt,
    toolsHintsReadAt: readAt,
  });
  return { name: "tracker", id };
}

beforeEach(async () => {
  await projected(Number.MAX_SAFE_INTEGER);
});

/**
 * A push of the session's the platform is at when it is ended, with the
 * receipt the platform writes of the call before it sends anything.
 */
async function pushOf(s: Working, ref = "refs/heads/agent/fix") {
  const id = randomUUID();
  const requestId = randomUUID();
  await called(s, GITHUB, "git_push", requestId);
  await db.insert(sessionPushes).values({
    id,
    ownerId: s.workspaceId,
    sessionId: s.sessionId,
    turnSequence: Number(s.sequence),
    requestId,
    actor: {},
    repositoryId: "acme/api",
    ref,
    commit: randomBytes(20).toString("hex"),
  });
  return id;
}

/** Then the platform loses it: GitHub may have taken it or not. */
const lose = (pushId: string) =>
  db
    .update(sessionPushes)
    .set({ sentAt: sql`now() - interval '6 minutes'` })
    .where(eq(sessionPushes.id, pushId));

for (const way of ["terminate", "close"] as const) {
  describe(`a session ended by ${way} as its worker goes away`, () => {
    test("is closed, its request succeeds and its turn reads unknown; nothing it did reached outside, so no one is told", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      const receiptId = await end(s, way);
      expect(await pass()).toBe(0);
      const session = await sessionRow(db, s.sessionId);
      const [turn] = await db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.id, s.turnId));
      const [receipt] = await db
        .select({ status: receipts.status })
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      expect({
        admission: session.admissionState,
        turn: turn?.status,
        receipt: receipt?.status,
        dms: (await dmsOf(w)).length,
        told: await told(receiptId),
      }).toEqual({
        admission: "closed",
        turn: "outcome_unknown",
        receipt: "succeeded",
        dms: 0,
        told: [],
      });
      expect(await endingOf(receiptId)).toMatchObject({
        nextLookAt: null,
        toldAt: null,
      });
    });

    test("a worker left over reaches nothing outside, whichever way out it was given", async () => {
      const s = await working(await world());
      expect(await waysOut(s)).toEqual(["ok"]);
      await ask(s, way);
      // A close lets the turn it waits for finish; a terminate cuts it.
      if (way === "terminate") expect(await waysOut(s)).not.toContain("ok");
      await confirmExecutionGone(db, s.executionId);
      expect(await waysOut(s)).not.toContain("ok");
    });

    test("a tool call with no result is told once to the person who asked, in a direct message", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      await linkSlack(w, w.admin);
      const s = await working(w);
      await called(s, await trackerServer(w), "create_issue");
      const receiptId = await end(s, way);
      expect(await pass()).toBe(1);
      expect(await pass()).toBe(0);
      const dms = await dmsOf(w);
      expect(dms).toHaveLength(1);
      expect(dms[0]).toMatchObject({
        kind: "approval_dm",
        channelId: slackIdOf(w.requester),
        sessionId: s.sessionId,
        sessionLinkId: null,
        status: "pending",
        body: {
          approver_as: "requester",
          // For a release that draws no notice: it names no title.
          text: expect.not.stringContaining("Fix the build"),
          person_notice: {
            to: idOf(w.requester),
            said: {
              kind: "session_ended",
              facts: {
                cause: "closed",
                as: "requester",
                session: { session: s.sessionId },
                work: ["tool"],
              },
            },
          },
        },
      });
      expect(await told(receiptId)).toEqual([
        { userId: idOf(w.requester), as: "requester", way: "slack" },
      ]);
      // Whoever opens the closed session reads what it was.
      expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([
        { kind: "tool", server: "tracker", tool: "create_issue" },
      ]);
    });

    test("a call that came back and one its server marks read-only tell no one", async () => {
      const w = await world();
      const s = await working(w);
      const tracker = await trackerServer(w, ["list_issues"]);
      await called(s, tracker, "create_issue");
      await streamed(s, "mcp__tracker__create_issue", true);
      await called(s, tracker, "list_issues");
      const receiptId = await end(s, way);
      expect(await pass()).toBe(0);
      expect((await endingOf(receiptId)).work).toEqual([]);
    });

    test("a tool is read-only as its server marks it to the account it was called on", async () => {
      const w = await world();
      const s = await working(w);
      const tracker = await trackerServer(w, ["sync", "both", "no_account"]);
      const own = idOf(w.requester);
      const readAt = new Date().toISOString();
      const listing = (readOnly: string[]) => ({
        generation: 1,
        readAt,
        skipped: 0,
        unlistable: null,
        incomplete: null,
        tools: ["sync", "list_mine", "both", "apart"].map((name) => ({
          name,
          description: null,
          readOnly: readOnly.includes(name),
        })),
      });
      const active = {
        serverId: tracker.id,
        state: "active" as const,
        authKind: "bearer" as const,
        generation: 1,
        connectedByUserId: own,
        connectedAt: new Date(),
      };
      await db.insert(workspaceMcpConnections).values([
        {
          ...active,
          subject: `user:${own}`,
          toolList: listing(["list_mine", "both"]),
        },
        {
          ...active,
          subject: `agent:${w.agentId}`,
          toolList: listing(["both", "apart"]),
        },
      ]);
      const persons = {
        connection_owner: "user",
        connection_user_id: own,
        agent_id: w.agentId,
      };
      const agents = { connection_owner: "agent", agent_id: w.agentId };
      await called(s, tracker, "sync", null, persons);
      await called(s, tracker, "list_mine", null, persons);
      for (const account of [persons, agents, {}])
        await called(s, tracker, "both", null, account);
      // Marked to one of its two accounts, and to an account that is gone.
      for (const account of [persons, agents])
        await called(s, tracker, "apart", null, account);
      await called(s, tracker, "no_account", null, {
        ...persons,
        connection_user_id: randomUUID(),
      });
      const receiptId = await end(s, way);
      expect(await pass()).toBe(1);
      expect((await endingOf(receiptId)).work).toEqual([
        ...["apart", "no_account", "sync"].map((tool) => ({
          kind: "tool" as const,
          server: "tracker",
          tool,
          outcome: "unknown" as const,
        })),
      ]);
    });

    test("a push GitHub has is recorded and told to no one", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      const push = await pushOf(s);
      const receiptId = await end(s, way);
      await lose(push);
      expect(await pass()).toBe(0);
      const reads = createPostgresSessionEndingReadStore(db);
      const [due] = await reads.claimUnread({ limit: 10, leaseMs: 60_000 });
      expect(due?.looks).toMatchObject([
        { pushId: push, repositoryId: "acme/api", branch: "agent/fix" },
      ]);
      await reads.record(
        receiptId,
        [{ of: "push", pushId: push, outcome: "done" }],
        60_000,
      );
      expect(await pass()).toBe(0);
      expect({
        work: (await endingOf(receiptId)).work,
        dms: (await dmsOf(w)).length,
        shown: await unconfirmedWorkOf(db, s.sessionId),
      }).toEqual({
        work: [{ kind: "push", pushId: push, outcome: "done" }],
        dms: 0,
        shown: [],
      });
    });

    test("a tag nobody learned the end of is told as unconfirmed at once, by its whole ref: GitHub is not asked of tags", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      const push = await pushOf(s, "refs/tags/v1");
      await end(s, way);
      await lose(push);
      expect(await pass()).toBe(1);
      const reads = createPostgresSessionEndingReadStore(db);
      expect({
        asked: await reads.claimUnread({ limit: 10, leaseMs: 60_000 }),
        shown: await unconfirmedWorkOf(db, s.sessionId),
      }).toMatchObject({
        asked: [],
        shown: [{ kind: "push", branch: "refs/tags/v1" }],
      });
    });

    test("a push GitHub gave no answer for in time is told as unconfirmed; a later answer changes the record alone", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      const push = await pushOf(s);
      const receiptId = await end(s, way);
      await lose(push);
      expect(await pass()).toBe(0);
      const reads = createPostgresSessionEndingReadStore(db);
      await reads.record(receiptId, [], 60_000);
      // Not "it was not pushed": still to be asked.
      expect((await endingOf(receiptId)).work).toEqual([
        { kind: "push", pushId: push, outcome: "unread" },
      ]);
      await timeUp(receiptId);
      expect(await pass()).toBe(1);
      expect((await unconfirmedWorkOf(db, s.sessionId))[0]?.kind).toBe("push");
      await reads.record(
        receiptId,
        [{ of: "push", pushId: push, outcome: "done" }],
        60_000,
      );
      expect(await pass()).toBe(0);
      expect({
        shown: await unconfirmedWorkOf(db, s.sessionId),
        dms: (await dmsOf(w)).length,
      }).toEqual({ shown: [], dms: 1 });
    });
  });
}

describe("what is left unconfirmed", () => {
  test("a request the turn sent to an allowed address counts, with no name", async () => {
    const w = await world();
    const s = await working(w);
    await db
      .update(turns)
      .set({ forwardAllowedAt: new Date() })
      .where(eq(turns.id, s.turnId));
    await end(s, "terminate");
    expect(await pass()).toBe(1);
    expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([
      { kind: "other" },
    ]);
  });

  const web = ALLOWED_BY_PUBLIC_WEB_READ;
  test.each([
    ["public web read alone let out", [["a", web]], 0],
    [
      "an allowed address let out beside public web read",
      [
        ["a", web],
        ["b", undefined],
      ],
      1,
    ],
    [
      "went to an address first read, then allowed",
      [
        ["a", web],
        ["a", "*.example.invalid"],
      ],
      1,
    ],
  ] as const)(
    "of the requests the turn sent, those %s count: %p tell %d",
    async (_, reached, tells) => {
      const s = await working(await world());
      await db
        .update(turns)
        .set({ forwardAllowedAt: new Date() })
        .where(eq(turns.id, s.turnId));
      for (const [host, allowedBy] of reached) {
        await recordEgressAccess(db, {
          attemptId: s.attemptId,
          route: "forward",
          routeRef: null,
          host: `${host}.example.invalid`,
          port: 443,
          network: "public",
          ...(allowedBy && { allowedBy }),
        });
      }
      await end(s, "terminate");
      expect(await pass()).toBe(tells);
    },
  );

  describe("a GitHub call", () => {
    /** A session ended after a call of `tool` that wrote `writes`. */
    const endedAfter = async (
      tool: string,
      writes: readonly ReceiptOperation[],
      failed?: Parameters<typeof wrote>[3],
    ) => {
      const s = await working(await world());
      const requestId = randomUUID();
      await called(s, GITHUB, tool, requestId);
      for (const operation of writes) {
        await wrote(s, operation, requestId, failed);
      }
      await end(s, "terminate");
      return s.sessionId;
    };
    const leftOf = async (...call: Parameters<typeof endedAfter>) => {
      const sessionId = await endedAfter(...call);
      await pass();
      return unconfirmedWorkOf(db, sessionId);
    };
    const calls = Object.entries(GITHUB_TOOL_END_RECEIPTS);
    const [tool, ends] = calls[0] as (typeof calls)[number];
    const itself = (name: string) =>
      [{ kind: "tool", server: "GitHub", tool: name }] as never;

    test("of any tool is left by every receipt but the one of its end", async () => {
      const ended = [];
      for (const [name, end] of calls) {
        ended.push({
          name,
          done: await endedAfter(name, ["mint_github_token", end]),
          left: await endedAfter(
            name,
            RECEIPT_OPERATION_VALUES.filter((other) => other !== end),
          ),
        });
      }
      await pass();
      for (const { name, done, left } of ended) {
        expect(await unconfirmedWorkOf(db, done), name).toEqual([]);
        expect(await unconfirmedWorkOf(db, left), name).toEqual(itself(name));
      }
    });

    test("that wrote nothing is left", async () => {
      expect(await leftOf(tool, [])).toEqual(itself(tool));
    });

    test("is told once GitHub refused or did not answer it only where it may have been done", async () => {
      expect(await leftOf(tool, [ends], { status: 422 })).toEqual([]);
      expect(
        await leftOf(tool, [ends], { status: null, unanswered: true }),
      ).toEqual(itself(tool));
    });
  });

  test("waits until the stream's calls are read, and no longer than the time to confirm", async () => {
    const w = await world();
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await projected(0);
    const receiptId = await end(s, "terminate");
    expect(await pass()).toBe(0);
    expect((await endingOf(receiptId)).work).toBeNull();
    await timeUp(receiptId);
    expect(await pass()).toBe(1);
  });

  test("a push the platform is still at is waited for, and tells no one once it is through", async () => {
    const w = await world();
    const s = await working(w);
    const push = await pushOf(s);
    const receiptId = await end(s, "terminate");
    expect(await pass()).toBe(0);
    expect((await endingOf(receiptId)).work).toMatchObject([
      { outcome: "open" },
    ]);
    await db
      .update(sessionPushes)
      .set({ state: "pushed", endedAt: sql`now()` })
      .where(eq(sessionPushes.id, push));
    expect(await pass()).toBe(0);
    expect(await told(receiptId)).toEqual([]);
    expect((await endingOf(receiptId)).nextLookAt).toBeNull();
  });

  test("only the session's own pushes count, each once: those under way as it ended, and those since", async () => {
    const w = await world();
    const s = await working(w);
    await sendInput(db, s.requester, s.sessionId, "and the tests");
    const other = await working(w);
    const ended = await pushOf(s);
    await db
      .update(sessionPushes)
      .set({ state: "pushed", endedAt: sql`now()` })
      .where(eq(sessionPushes.id, ended));
    const underWay = await pushOf(s);
    await pushOf(other);
    const receiptId = await end(s, "terminate");
    expect((await endingOf(receiptId)).openPushIds).toEqual([underWay]);
    const since = await pushOf(s);
    await pushOf(other);
    await pass();
    expect((await endingOf(receiptId)).work).toEqual([
      { kind: "push", pushId: underWay, outcome: "open" },
      { kind: "push", pushId: since, outcome: "open" },
    ]);
  });

  test("the last answer and the pass that gives up tell at most once, whichever is first", async () => {
    const w = await world();
    const s = await working(w);
    const push = await pushOf(s);
    const receiptId = await end(s, "terminate");
    await lose(push);
    await pass();
    await timeUp(receiptId);
    const reads = createPostgresSessionEndingReadStore(db);
    const [toldNow] = await Promise.all([
      pass(),
      reads.record(
        receiptId,
        [{ of: "push", pushId: push, outcome: "done" }],
        60_000,
      ),
    ]);
    expect(await pass()).toBe(0);
    expect((await told(receiptId)).length).toBe(toldNow);
    expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([]);
  });

  test("two readers never hold one ending at a time", async () => {
    const w = await world();
    const s = await working(w);
    const push = await pushOf(s);
    await end(s, "terminate");
    await lose(push);
    await pass();
    const claim = () =>
      createPostgresSessionEndingReadStore(db).claimUnread({
        limit: 10,
        leaseMs: 60_000,
      });
    const claimed = await Promise.all([claim(), claim()]);
    expect(claimed.map((due) => due.length).sort()).toEqual([0, 1]);
  });
});

describe("who is told", () => {
  const inbox = (w: World, caller: Caller) =>
    createPostgresEndingNoticeStore(db).list({
      workspaceId: w.workspaceId,
      userId: idOf(caller),
      viewer: { userId: idOf(caller), apiKeyId: null, agentIds: [w.agentId] },
      limit: 100,
    });

  test("the agent's managers, for what a routine of it was doing", async () => {
    const w = await world();
    // A workspace's owner who does not administer the agent is not told.
    const manager = await person(db, w.workspaceId, "owner");
    for (const one of [w.requester, w.admin, manager]) await linkSlack(w, one);
    const s = await working(w);
    await db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: randomUUID() })
      .where(eq(turns.id, s.turnId));
    await called(s, await trackerServer(w), "create_issue");
    const receiptId = await end(s, "terminate");
    expect(await pass()).toBe(1);
    expect(await told(receiptId)).toEqual([
      { userId: idOf(w.admin), as: "agent_admin", way: "slack" },
    ]);
    expect((await dmsOf(w)).map((row) => row.channelId)).toEqual([
      slackIdOf(w.admin),
    ]);
  });

  test("the agent's managers once, when who asked is no longer a member; one who cannot see the session gets the agent, the time and the kinds of work alone", async () => {
    for (const hide of [narrow, (s: Working) => inPrivateChannel(s, [])]) {
      const w = await world();
      await linkSlack(w, w.admin);
      const s = await working(w);
      await hide(s);
      await called(s, await trackerServer(w), "create_issue");
      await db
        .update(turns)
        .set({ forwardAllowedAt: new Date() })
        .where(eq(turns.id, s.turnId));
      const receiptId = await end(s, "terminate");
      await leaves(w, w.requester);
      expect(await pass()).toBe(1);
      expect(await pass()).toBe(0);
      expect(await told(receiptId)).toEqual([
        { userId: idOf(w.admin), as: "agent_admin", way: "slack" },
      ]);
      const { createdAt } = await endingOf(receiptId);
      const [dm, ...more] = await dmsOf(w);
      expect(more).toEqual([]);
      // A row that names no session goes out with no link to it.
      expect(dm?.sessionId).toBeNull();
      const { text, person_notice: notice } = await saidNow(w);
      expect(text).toBe(
        [
          "A session was closed",
          "Agent: builder",
          `Time: ${slackDateTime(createdAt)}`,
          "Was doing: Outside tool call, Request to an outside address",
          "Its work may already have reached outside services. We could not confirm whether it finished. You cannot see this session, so nothing else of it is here.",
        ].join("\n"),
      );
      expect(notice?.said).toMatchObject({
        facts: { session: { title: null, opens: false }, urls: [] },
      });
      // The session's own read, should they come by its address.
      expect(
        await createPostgresSessionShareStore(db).visibleTo(
          w.workspaceId,
          s.sessionId,
          { userId: idOf(w.admin), apiKeyId: null, agentIds: [w.agentId] },
        ),
      ).toBe(false);
      await db
        .update(slackOutbox)
        .set({ status: "failed" })
        .where(eq(slackOutbox.agentId, w.agentId));
      expect(await inbox(w, w.admin)).toMatchObject([
        {
          sessionId: null,
          as: "agent_admin",
          agentName: "builder",
          session: null,
          endedAt: createdAt,
          workKinds: ["tool", "other"],
        },
      ]);
    }
  });

  test("the workspace's owners in the inbox alone, when the agent has no owner either", async () => {
    const w = await world();
    const manager = await person(db, w.workspaceId, "owner");
    await linkSlack(w, manager);
    const s = await working(w);
    await narrow(s);
    await called(s, await trackerServer(w), "create_issue");
    const receiptId = await end(s, "terminate");
    await leaves(w, w.requester);
    await leaves(w, w.admin);
    expect(await pass()).toBe(1);
    expect(await dmsOf(w)).toEqual([]);
    expect(await told(receiptId)).toEqual([
      { userId: idOf(manager), as: "workspace_admin", way: "inbox" },
    ]);
    expect(await inbox(w, manager)).toMatchObject([
      {
        sessionId: null,
        agentName: "builder",
        session: null,
        workKinds: ["tool"],
      },
    ]);
    // A workspace keeps an owner: another, so this one can stop being one.
    await person(db, w.workspaceId, "owner");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, idOf(manager)));
    expect(await inbox(w, manager)).toEqual([]);
  });

  test.each([
    ["close", "terminate", "requester"],
    ["close", "terminate", "agent_admin"],
    ["close", "recovery", "requester"],
  ] as const)(
    "once, of a session ended by %s and then by %s: its %s",
    async (first, then, as) => {
      const w = await world();
      const reader = as === "requester" ? w.requester : w.admin;
      await linkSlack(w, reader);
      const s = await working(w);
      await called(s, await trackerServer(w), "create_issue");
      const push = await pushOf(s);
      await ask(s, first);
      if (then === "terminate") await ask(s, then);
      else await recoveryClose(s);
      await lose(push);
      if (as === "agent_admin") await leaves(w, w.requester);
      await confirmExecutionGone(db, s.executionId);
      await pass();
      await timeUp(s);
      expect(await pass()).toBe(1);
      expect(await pass()).toBe(0);
      expect(await dmsOf(w)).toHaveLength(1);
      expect(
        (await unconfirmedWorkOf(db, s.sessionId)).map(({ kind }) => kind),
      ).toEqual(["tool", "push"]);
      await db
        .update(slackOutbox)
        .set({ status: "failed" })
        .where(eq(slackOutbox.agentId, w.agentId));
      expect(await inbox(w, reader)).toHaveLength(1);
    },
  );

  test.each([
    ["requester", true],
    ["requester", false],
    ["agent_admin", false],
  ] as const)(
    "where a push is on GitHub: the %s who sees the session (%p), and no one else",
    async (as, sees) => {
      const w = await world();
      await linkSlack(w, as === "requester" ? w.requester : w.admin);
      await db
        .insert(catalogRepositories)
        .values({
          id: "acme/api",
          owner: "acme",
          name: "api",
          url: "https://github.com/acme/api",
          branch: "main",
          source: "seed",
        })
        .onConflictDoNothing();
      const s = await working(w);
      if (!sees) await inPrivateChannel(s, []);
      const push = await pushOf(s);
      const receiptId = await end(s, "terminate");
      await lose(push);
      if (as === "agent_admin") await leaves(w, w.requester);
      await pass();
      await timeUp(receiptId);
      expect(await pass()).toBe(1);
      const [dm] = await dmsOf(w);
      const text = JSON.stringify(dm?.body);
      expect(
        ["acme", "github.com", `agent/`].filter((part) => text.includes(part)),
      ).toEqual(sees ? ["acme", "github.com", "agent/"] : []);
    },
  );

  test("a manager of the agent who can see the session gets its title, for a person no longer a member", async () => {
    const w = await world();
    await linkSlack(w, w.admin);
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await leaves(w, w.requester);
    await pass();
    const [dm] = await dmsOf(w);
    expect(dm?.sessionId).toBe(s.sessionId);
    expect((await saidNow(w)).text).toStartWith(
      "A session was closed\nSession: Fix the build\nAgent: builder\n",
    );
  });

  test("[보안] the title is left out until Slack has said that the reader is a member, and nothing says they cannot see the session", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    await db
      .delete(slackPeopleKinds)
      .where(eq(slackPeopleKinds.installationId, w.installationId));
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await pass();
    const { text } = await saidNow(w);
    expect(text).toStartWith("A session was closed\nAgent: builder\n");
    expect(text).not.toContain("cannot see");
    expect(text).not.toContain("no longer see");
  });

  test("[보안] whoever asked, with a routine's name as the session's title only inside its agent", async () => {
    const textOf = async (inside: boolean) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await db
        .update(sessions)
        .set({ requesterKind: "routine", requesterId: randomUUID() })
        .where(eq(sessions.id, s.sessionId));
      if (inside) await joinFixtureTeam(db, w.workspaceId, idOf(w.requester));
      await called(s, await trackerServer(w), "create_issue");
      await end(s, "terminate");
      await pass();
      return (await saidNow(w)).text;
    };
    expect(await textOf(true)).toContain("Fix the build");
    expect(await textOf(false)).not.toContain("Fix the build");
  });

  test.each([
    ["is still a member who sees the session", null],
    ["is no longer a member", leaves],
    [
      "unlinked their Slack account",
      (_: World, caller: Caller) =>
        db
          .update(linkedAccounts)
          .set({
            status: "revoked",
            revokedAt: new Date(),
            revokedReason: "unlinked",
          })
          .where(eq(linkedAccounts.userId, idOf(caller))),
    ],
    [
      "can no longer see the session",
      async (_: World, __: Caller, s: Working) => {
        await db
          .update(sessions)
          .set({ createdByUserId: idOf(s.admin) })
          .where(eq(sessions.id, s.sessionId));
        await narrow(s);
      },
    ],
  ] as const)(
    "is judged again as the message goes: its person %s",
    async (_, change) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await called(s, await trackerServer(w), "create_issue");
      await end(s, "terminate");
      await pass();
      const [dm] = await dmsOf(w);
      await change?.(w, w.requester, s);
      const claimed = await createPostgresSlackOutboxStore(db).claim({
        limit: 100,
        leaseMs: 60_000,
      });
      expect(
        claimed.filter(({ id }) => id === dm?.id).map(({ kind }) => kind),
      ).toEqual(change === null ? ["approval_dm"] : []);
    },
  );

  test("the agent's manager only while they still are, in the message and in the inbox alike", async () => {
    const w = await world();
    await linkSlack(w, w.admin);
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await leaves(w, w.requester);
    await pass();
    const [dm] = await dmsOf(w);
    const next = await person(db, w.workspaceId, "member");
    await db.transaction(async (tx) => {
      const { workspaceId, agentId } = w;
      await tx
        .insert(agentAdmins)
        .values({ workspaceId, agentId, userId: idOf(next) });
      await tx
        .delete(agentAdmins)
        .where(
          and(
            eq(agentAdmins.agentId, agentId),
            eq(agentAdmins.userId, idOf(w.admin)),
          ),
        );
    });
    const claimed = await createPostgresSlackOutboxStore(db).claim({
      limit: 100,
      leaseMs: 60_000,
    });
    expect(claimed.filter(({ id }) => id === dm?.id)).toEqual([]);
    await db
      .update(slackOutbox)
      .set({ status: "failed" })
      .where(eq(slackOutbox.agentId, w.agentId));
    expect(await inbox(w, w.admin)).toEqual([]);
  });

  test("whoever asked, with the agent's name only while they are told it elsewhere", async () => {
    const w = await world();
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await pass();
    await db.insert(agentUsage).values({
      agentId: w.agentId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    await joinFixtureTeam(db, w.workspaceId, idOf(w.admin));
    await db
      .delete(memberTeamMembers)
      .where(eq(memberTeamMembers.userId, idOf(w.requester)));
    expect(await inbox(w, w.requester)).toMatchObject([
      { as: "requester", agentName: null },
    ]);
  });

  test("a person with no Slack account in the console's inbox, until they open it, and nowhere else", async () => {
    const w = await world();
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    const receiptId = await end(s, "terminate");
    await pass();
    expect(await dmsOf(w)).toEqual([]);
    expect(await inbox(w, w.requester)).toMatchObject([
      {
        id: receiptId,
        sessionId: s.sessionId,
        as: "requester",
        agentName: "builder",
        session: { title: "Fix the build" },
      },
    ]);
    expect(await inbox(w, w.admin)).toEqual([]);
    const store = createPostgresEndingNoticeStore(db);
    expect(await store.markSeen({ userId: idOf(w.admin), id: receiptId })).toBe(
      false,
    );
    expect(
      await store.markSeen({ userId: idOf(w.requester), id: receiptId }),
    ).toBe(true);
    expect(await inbox(w, w.requester)).toEqual([]);
  });

  test.each([
    ["done", "The PR was merged.", undefined],
    ["not_done", "The PR was not merged.", { status: 405 }],
  ] as const)(
    "how a GitHub call of a closed session came out, once its receipt does, where they were told it was unconfirmed: %s",
    async (result, said, failed) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      const id = randomUUID();
      await called(s, GITHUB, "merge_pull_request", id);
      await end(s, "terminate");
      expect(await pass()).toBe(1);
      const unsure = "We could not confirm whether it finished.";
      const dm = async () => (await dmsOf(w))[0]?.body.text;
      expect(await dm()).toContain(unsure);
      await wrote(s, "merge_pull_request", id, failed);
      expect(await pass()).toBe(0);
      expect(await dm()).toContain(said);
      expect(await dm()).not.toContain(unsure);
      // As it is drawn again, of the session it names.
      expect((await saidNow(w)).person_notice?.said).toMatchObject({
        facts: {
          session: { opens: true },
          late: { came_out: [{ work: "merge", result }], left: false },
        },
      });
      expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([]);

      await db
        .update(slackOutbox)
        .set({ status: "failed" })
        .where(eq(slackOutbox.agentId, w.agentId));
      expect(await inbox(w, w.requester)).toMatchObject([
        { late: { came_out: [{ work: "merge", result }], left: false } },
      ]);
    },
  );

  test("[보안] nothing of how it came out, when they cannot see the session", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await inPrivateChannel(s, []);
    const id = randomUUID();
    await called(s, GITHUB, "merge_pull_request", id);
    await end(s, "terminate");
    await pass();
    const dm = async () => (await dmsOf(w))[0];
    const before = await dm();
    expect(before?.sessionId).toBeNull();
    await wrote(s, "merge_pull_request", id);
    await pass();
    expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([]);
    expect((await dm())?.body).toEqual(before?.body);
    await db
      .update(slackOutbox)
      .set({ status: "failed" })
      .where(eq(slackOutbox.agentId, w.agentId));
    const [notice] = await inbox(w, w.requester);
    expect(notice?.session).toBeNull();
    expect(notice?.late).toBeUndefined();
  });

  const memberList = (s: Working, set: { memberIds?: []; fetchedAt: Date }) =>
    db
      .update(slackChannelMemberCache)
      .set(set)
      .where(eq(slackChannelMemberCache.installationId, s.installationId));
  test.each<[string, boolean, (s: Working) => Promise<unknown>]>([
    ["they are in its private channel", true, async () => {}],
    [
      "they are in its channel, private since they were told",
      true,
      (s) =>
        db
          .update(slackOutbox)
          .set({ body: sql`${slackOutbox.body} - 'member_of'` })
          .where(eq(slackOutbox.agentId, s.agentId)),
    ],
    // The row alone: the redraw asks Slack before its post changes.
    [
      "the list of its private channel is old",
      true,
      (s) => memberList(s, { fetchedAt: new Date(0) }),
    ],
    [
      "they left its private channel",
      false,
      (s) => memberList(s, { memberIds: [], fetchedAt: new Date() }),
    ],
    [
      "it was shared with others alone",
      false,
      async (s) => {
        await db.insert(sessionShares).values({
          sessionId: s.sessionId,
          ownerId: s.workspaceId,
          workspaceId: s.workspaceId,
          scope: "people",
        });
        await db
          .update(sessions)
          .set({ createdByUserId: null })
          .where(eq(sessions.id, s.sessionId));
      },
    ],
    ["their account was disabled", false, (s) => leaves(s, s.requester)],
  ])(
    "how it came out in the direct message they have, while they see the session: %s",
    async (_, sees, meanwhile) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await inPrivateChannel(s, [slackIdOf(w.requester)]);
      const id = randomUUID();
      await called(s, GITHUB, "merge_pull_request", id);
      await end(s, "terminate");
      expect(await pass()).toBe(1);
      const [before] = await dmsOf(w);
      expect(before?.body.member_of).toMatchObject({
        channels: [{ channel_id: "C0PRIVATE" }],
      });
      await meanwhile(s);
      await wrote(s, "merge_pull_request", id);
      await pass();
      const [after] = await dmsOf(w);
      if (!sees) return expect(after?.body).toEqual(before?.body);
      expect(after?.body.text).toContain("The PR was merged.");
      expect(after?.body.member_of).toEqual(before?.body.member_of);
    },
  );

  test("nobody, of a session an owner hid", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await db.execute(sql`
      INSERT INTO hidden_sessions (session_id, hidden_id, relation)
      VALUES (${s.sessionId}::uuid, ${randomUUID()}::uuid, 'own')`);
    await pass();
    expect(await dmsOf(w)).toEqual([]);
    expect(await inbox(w, w.requester)).toEqual([]);
  });

  test("a message Slack never took is in the inbox instead", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await pass();
    expect(await inbox(w, w.requester)).toEqual([]);
    await db
      .update(slackOutbox)
      .set({ status: "failed" })
      .where(eq(slackOutbox.agentId, w.agentId));
    expect(await inbox(w, w.requester)).toHaveLength(1);
  });

  test("a person who left the private channel gets neither its title nor its link, in Slack or the inbox", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await inPrivateChannel(s, []);
    await called(s, await trackerServer(w), "create_issue");
    await end(s, "terminate");
    await pass();
    const [dm] = await dmsOf(w);
    expect(dm?.sessionId).toBeNull();
    const going = await saidNow(w);
    expect(going.person_notice?.said).toMatchObject({
      kind: "session_ended",
      facts: { agent: { name: "builder" }, session: { opens: false } },
    });
    expect(JSON.stringify([dm?.body, going])).not.toContain("Fix the build");
    await db
      .update(slackOutbox)
      .set({ status: "failed" })
      .where(eq(slackOutbox.agentId, w.agentId));
    expect(await inbox(w, w.requester)).toMatchObject([
      { session: null, workKinds: [] },
    ]);
  });

  test("a private channel's work names the channel to ask Slack of, with or without a cached list", async () => {
    for (const known of [false, true]) {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await inPrivateChannel(s, known ? [slackIdOf(w.requester)] : null);
      await called(s, await trackerServer(w), "create_issue");
      await end(s, "terminate");
      await pass();
      const [dm] = await dmsOf(w);
      expect(dm).toMatchObject({
        sessionId: s.sessionId,
        body: {
          member_of: {
            user_id: idOf(w.requester),
            channels: [{ agent_id: w.agentId, channel_id: "C0PRIVATE" }],
          },
        },
      });
    }
  });

  describe("whoever asked for work another agent handed on, once its worker is silent", () => {
    const FOR_LONG = 15;

    /** Another agent handed the session its work. */
    async function handedOn(w: World): Promise<Working> {
      const s = await working(w);
      const giver = await world();
      const now = new Date();
      await db.transaction(async (tx) => {
        // The giver's session and its agent are not looked at here.
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.insert(schema.agentHandoffs).values({
          id: randomUUID() as HandoffId,
          workspaceId: w.workspaceId,
          giverAgentId: giver.agentId,
          receiverAgentId: w.agentId,
          giverSessionId: parseSessionId(randomUUID()),
          giverTurnSequence: 1,
          sendKey: "one",
          title: "Fix the build",
          state: "working",
          askedByUserId: idOf(w.requester),
          personWroteAt: now,
          receiverSessionId: s.sessionId,
          openedAt: now,
        });
      });
      await db
        .update(sessions)
        .set({ handedByAgentId: giver.agentId })
        .where(eq(sessions.id, s.sessionId));
      return s;
    }

    /** Its worker lost its lease `minutes` ago, and nobody saw it gone. */
    async function silentFor(s: Working, minutes: number) {
      await db
        .update(attempts)
        .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
        .where(eq(attempts.id, s.attemptId));
      await reconcileExpiredLeases(db, {});
      await db
        .update(attempts)
        .set({ endedAt: sql`now() - ${minutes} * interval '1 minute'` })
        .where(eq(attempts.id, s.attemptId));
    }

    const standing = async (s: Working) => ({
      session: (await sessionRow(db, s.sessionId)).admissionState,
      handoff: await db
        .select({ state: schema.agentHandoffs.state })
        .from(schema.agentHandoffs)
        .where(eq(schema.agentHandoffs.receiverSessionId, s.sessionId)),
      turns: await db
        .select({ status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, s.sessionId)),
    });

    test("in one direct message, not before 15 minutes, and nothing is ended by it", async () => {
      const w = await world();
      for (const one of [w.requester, w.admin]) await linkSlack(w, one);
      const s = await handedOn(w);
      await silentFor(s, FOR_LONG - 1);
      const before = await standing(s);
      expect(await pass()).toBe(0);
      expect(await dmsOf(w)).toEqual([]);

      await silentFor(s, FOR_LONG);
      expect(await pass()).toBe(1);
      for (let again = 0; again < 2; again++) expect(await pass()).toBe(0);
      const [dm, ...others] = await dmsOf(w);
      expect(others).toEqual([]);
      expect(dm).toMatchObject({
        channelId: slackIdOf(w.requester),
        sessionId: s.sessionId,
        body: { tells: "ending.unconfirmed" },
      });
      expect((await saidNow(w)).person_notice?.said).toMatchObject({
        kind: "session_ended",
        facts: {
          cause: "handed_unconfirmed",
          as: "requester",
          session: { title: "Fix the build", opens: true },
        },
      });
      expect(await standing(s)).toEqual(before);
    });

    test("in the inbox with no Slack account, till it is seen gone, and not of that again", async () => {
      const w = await world();
      const s = await handedOn(w);
      await silentFor(s, FOR_LONG);
      expect(await pass()).toBe(1);
      expect(await inbox(w, w.requester)).toMatchObject([
        { cause: "handed_unconfirmed", session: { title: "Fix the build" } },
      ]);
      expect(await inbox(w, w.admin)).toEqual([]);
      await confirmExecutionGone(db, s.executionId);
      expect(await inbox(w, w.requester)).toEqual([]);
      await pass();
      expect(
        (await inbox(w, w.requester)).map(({ cause }) => cause),
      ).not.toContain("handed_unconfirmed");
    });

    test("[보안] with neither title nor link where they cannot see the session", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await handedOn(w);
      await inPrivateChannel(s, []);
      await silentFor(s, FOR_LONG);
      await pass();
      const [dm] = await dmsOf(w);
      expect(dm?.sessionId).toBeNull();
      expect(dm?.body.text).not.toContain("Fix the build");
      expect(dm?.body.text).not.toContain("End session");
    });

    test.each<[string, (s: Working) => Promise<unknown>]>([
      [
        "[보안] once an owner hid the session",
        (s) =>
          db.insert(sessionCleanups).values({
            sessionId: s.sessionId,
            state: "deleted",
            noticeId: randomUUID(),
            periodDays: 30,
            lastUsedAt: new Date(),
            notifiedAt: new Date(),
            slackNotice: "sent",
            deletedAt: new Date(),
            purgeAfter: new Date(),
          }),
      ],
      ["once a person ended the session", (s) => ask(s, "terminate")],
      [
        "once an emergency stop ended the work",
        (s) => db.transaction((tx) => stopWorkspaceHandoffs(tx, s.workspaceId)),
      ],
      [
        "while the worker is heard from",
        (s) =>
          db
            .update(attempts)
            .set({ state: "active", endedAt: null })
            .where(eq(attempts.id, s.attemptId)),
      ],
    ])("but not %s", async (_, first) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await handedOn(w);
      await silentFor(s, FOR_LONG);
      await first(s);
      await pass();
      expect(
        (await dmsOf(w)).filter(
          ({ body }) =>
            (body as { tells?: string }).tells === "ending.unconfirmed",
        ),
      ).toEqual([]);
    });

    test("but not of a session no agent handed its work", async () => {
      const w = await world();
      const s = await working(w);
      await silentFor(s, FOR_LONG);
      expect(await pass()).toBe(0);
    });
  });
});

describe("a turn its worker ended on a request that expired", () => {
  const SAID = SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE];
  const EXPIRED_AT = new Date(Date.now() - 60_000);
  const created = (back: "before" | "after") =>
    new Date(EXPIRED_AT.getTime() + (back === "before" ? -1_000 : 1_000));

  /** A frame of the turn, as the worker streamed it. */
  const framed = (
    s: Working,
    type: "tool_use" | "tool_result",
    neutral: Record<string, unknown>,
    createdAt: Date,
  ) =>
    db.insert(events).values({
      sessionId: s.sessionId,
      turnId: s.turnId,
      type,
      payload: {},
      neutral,
      createdAt,
    });
  const used = (s: Working, id: string, name: string) =>
    framed(s, "tool_use", { tool_call: { id, name } }, created("before"));
  const back = (
    s: Working,
    id: string,
    when: "before" | "after",
    isError?: boolean,
  ) =>
    framed(
      s,
      "tool_result",
      {
        tool_result: {
          tool_call_id: id,
          ...(isError === undefined ? {} : { is_error: isError }),
        },
      },
      created(when),
    );
  /** A call to create an issue the egress proxy let out, earlier in the turn. */
  async function calling(s: Working, readOnly: string[] = []) {
    await called(s, await trackerServer(s, readOnly), "create_issue");
    await db
      .update(receipts)
      .set({ createdAt: new Date(EXPIRED_AT.getTime() - 5_000) })
      .where(eq(receipts.operation, "call_mcp"));
    await db
      .update(turns)
      .set({ createdAt: new Date(EXPIRED_AT.getTime() - 60_000) })
      .where(eq(turns.id, s.turnId));
    const id = randomUUID();
    await used(s, id, "mcp__tracker__create_issue");
    return id;
  }

  /** The request runs out of its time, and the worker ends the turn on it. */
  async function expire(s: Working, toolUseId: string = randomUUID()) {
    await db.insert(pendingRequests).values({
      sessionId: s.sessionId,
      requestId: randomUUID(),
      turnId: s.turnId,
      attemptId: s.attemptId,
      kind: "permission",
      payload: {},
      inputHash: "asked",
      toolUseId,
      expiresAt: EXPIRED_AT,
    });
    await s.expire();
  }

  const lines = async (w: World) =>
    (
      await db
        .select({ to: slackOutbox.channelId, body: slackOutbox.body })
        .from(slackOutbox)
        .where(
          and(
            eq(slackOutbox.agentId, w.agentId),
            eq(slackOutbox.kind, "approval_dm"),
          ),
        )
    ).map(({ to, body }) => ({ to, text: (body as { text: string }).text }));

  test.each<[string, boolean, (s: Working) => Promise<unknown>]>([
    ["had nothing out", false, async () => {}],
    ["had a call out with no result", true, (s) => calling(s)],
    [
      "had one out its engine dropped as it was interrupted",
      true,
      async (s) => back(s, await calling(s), "after", true),
    ],
    [
      "had one that came back as it was interrupted",
      false,
      async (s) => back(s, await calling(s), "after", false),
    ],
    [
      "had one that came back before, failed or not",
      false,
      async (s) => back(s, await calling(s), "before", true),
    ],
    [
      "had one out its server marks read-only",
      false,
      (s) => calling(s, ["create_issue"]),
    ],
    [
      "had sent a request to an allowed address",
      true,
      (s) =>
        db
          .update(turns)
          .set({ forwardAllowedAt: new Date() })
          .where(eq(turns.id, s.turnId)),
    ],
  ])(
    "that %s: its person gets one line, which says whether work was cut off: %p",
    async (_, cut, doing) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await doing(s);
      await expire(s);
      expect(await lines(w)).toEqual([
        {
          to: slackIdOf(w.requester),
          text: cut ? SAID.approvalWaitCut : SAID.approvalWaitEnded,
        },
      ]);
      expect(await inbox(w, w.requester)).toEqual([]);
    },
  );

  test("the call it asked for never went out: an earlier one of the same tool that came back leaves nothing", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await back(s, await calling(s), "before");
    const asked = randomUUID();
    await used(s, asked, "mcp__tracker__create_issue");
    await expire(s, asked);
    expect((await lines(w)).map(({ text }) => text)).toEqual([
      SAID.approvalWaitEnded,
    ]);
  });

  /** `channels` are the private ones they are in as they open it. */
  const inbox = (w: World, caller: Caller, channels: string[] = []) =>
    createPostgresEndingNoticeStore(db).list({
      workspaceId: w.workspaceId,
      userId: idOf(caller),
      viewer: {
        userId: idOf(caller),
        apiKeyId: null,
        agentIds: [w.agentId],
        privateChannels: channels,
      },
      limit: 100,
    });

  /** Slack takes none of the agent's messages of that kind. */
  const slackRefuses = (w: World, kind: "approval_dm" | "failure_notice") =>
    db
      .update(slackOutbox)
      .set({ status: "failed" })
      .where(
        and(eq(slackOutbox.agentId, w.agentId), eq(slackOutbox.kind, kind)),
      );
  const inTheThread = async (w: World) =>
    (
      await db
        .select({ body: slackOutbox.body })
        .from(slackOutbox)
        .where(
          and(
            eq(slackOutbox.agentId, w.agentId),
            eq(slackOutbox.kind, "failure_notice"),
          ),
        )
    ).map(({ body }) => (body as { text: string }).text);

  /** The worker idles, its saves failing for an hour, and polls. */
  async function savesFail(
    s: Working,
    tellSavesFailing: SessionThreadNotices["tellSavesFailing"],
  ) {
    await s.finish("completed");
    await db
      .update(turns)
      .set({ endedAt: new Date(Date.now() - 3_600_000) })
      .where(eq(turns.id, s.turnId));
    await db
      .update(workerLaunches)
      .set({ slotReservedAt: new Date(Date.now() - 7_200_000) })
      .where(eq(workerLaunches.executionId, s.executionId));
    await unsavedAtPoll(
      db,
      {
        tellNotSaved: () => Promise.reject(new Error("gives nothing up")),
        tellSaveCause: () => Promise.reject(new Error("the cause is the same")),
        tellSavesFailing,
      },
      {
        outcome: "ok",
        session: await sessionRow(db, s.sessionId),
        attempt: { executionId: s.executionId },
      } as Parameters<typeof unsavedAtPoll>[2],
      { asked: false, leaves: true },
    );
  }

  /** The turn was asked with a key that `creator` made. */
  async function askedWithKey(s: Working, creator: Caller) {
    const id = await agentKey(s, creator);
    await db
      .update(turns)
      .set({ requesterKind: "api_key", requesterId: id })
      .where(eq(turns.id, s.turnId));
  }

  test.each([
    ["the person who asked", "requester", async () => {}],
    [
      "whoever made the key it was asked with",
      "requester",
      (s: Working) => askedWithKey(s, s.requester),
    ],
    [
      "the agent's manager, for a routine's",
      "agent_admin",
      (s: Working) =>
        db
          .update(turns)
          .set({ requesterKind: "routine", requesterId: randomUUID() })
          .where(eq(turns.id, s.turnId)),
    ],
    [
      "the agent's manager, once who asked is no longer a member",
      "agent_admin",
      (s: Working) => leaves(s, s.requester),
    ],
    [
      "the workspace's owner, with neither left",
      "workspace_admin",
      async (s: Working) => {
        await leaves(s, s.requester);
        await leaves(s, s.admin);
      },
    ],
  ] as const)(
    "that saves keep failing, in a session with no thread, is in the inbox of %s",
    async (_, as, before) => {
      const w = await world();
      const manager = await person(db, w.workspaceId, "owner");
      const s = await working(w);
      await before(s);
      await savesFail(s, slackSessionThreadNotices.tellSavesFailing);
      const people = {
        requester: w.requester,
        agent_admin: w.admin,
        workspace_admin: manager,
      };
      for (const [kind, caller] of Object.entries(people)) {
        const told = await inbox(w, caller);
        expect(told.map((one) => [one.cause, one.as])).toEqual(
          kind === as ? [["saves_failing", as]] : [],
        );
      }
      expect((await sessionRow(db, s.sessionId)).unsavedToldAt).toBeNull();
    },
  );

  test.each([
    [
      "a save goes through",
      { checkpointCommittedAt: new Date(Date.now() + 3_600_000) },
    ],
    ["the session starts over", { contextResetTurnSequence: 1 }],
  ])(
    "that saves keep failing is in the inbox of whoever asked when Slack never took it, until %s",
    async (_until, ends) => {
      const w = await world();
      const s = await working(w);
      await savesFail(s, async () => "undelivered");
      expect(await inbox(w, w.admin)).toEqual([]);
      expect(await inbox(w, w.requester)).toMatchObject([
        {
          cause: "saves_failing",
          as: "requester",
          session: { title: "Fix the build" },
          workKinds: [],
          pushable: true,
        },
      ]);
      await db
        .update(sessions)
        .set({ checkpointPendingReason: "workspace_too_large" })
        .where(eq(sessions.id, s.sessionId));
      expect(await inbox(w, w.requester)).toMatchObject([{ pushable: false }]);
      // It says nothing was cut off, so the session lists no such work.
      expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([]);
      await db.update(sessions).set(ends).where(eq(sessions.id, s.sessionId));
      expect(await inbox(w, w.requester)).toEqual([]);
    },
  );

  test("a direct message Slack did not take is in the inbox instead, when work was cut off", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await calling(s);
    await expire(s);
    expect(await inbox(w, w.requester)).toEqual([]);
    await slackRefuses(w, "approval_dm");
    expect(await inbox(w, w.requester)).toMatchObject([
      { cause: "wait_expired", session: { title: "Fix the build" } },
    ]);
  });

  test.each<
    [
      string,
      (s: Working) => Promise<unknown>,
      (s: Working) => Promise<unknown>,
      unknown,
    ]
  >([
    [
      "a request that expired",
      (s) => expire(s),
      async (s) =>
        (
          await db
            .select({ payload: events.payload })
            .from(events)
            .where(
              and(
                eq(events.sessionId, s.sessionId),
                sql`${events.payload}->>'subtype' = 'input_wait'`,
              ),
            )
        ).map(({ payload }) => (payload as { stage: string }).stage),
      ["ended"],
    ],
    [
      "work an ended session left unconfirmed",
      async (s) => {
        await end(s, "terminate");
        await pass();
      },
      async (s) =>
        (await unconfirmedWorkOf(db, s.sessionId)).map(({ kind }) => kind),
      ["tool"],
    ],
  ])(
    "[보안] the direct message of %s goes neither under an emergency stop of the session's channel nor after it; the session and the inbox say it",
    async (_, happen, inSession, says) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await inPrivateChannel(s, []);
      await inThread(s);
      await calling(s);
      await happen(s);
      const dms = () =>
        db
          .select({
            id: slackOutbox.id,
            to: slackOutbox.channelId,
            status: slackOutbox.status,
            code: slackOutbox.errorCode,
          })
          .from(slackOutbox)
          .where(
            and(
              eq(slackOutbox.agentId, w.agentId),
              eq(slackOutbox.kind, "approval_dm"),
            ),
          );
      const to = slackIdOf(w.requester);
      expect(await dms()).toMatchObject([{ to, status: "pending" }]);

      const [bound] = await db
        .select({ id: surfaceBindings.id })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.agentId, w.agentId));
      const channel = {
        principal: await person(db, w.workspaceId, "owner"),
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        bindingId: String(bound?.id),
        reason: "a drill",
      };
      const channels = createPostgresSurfaceBindingStore(db);
      const goes = async () => {
        const [dm] = await dms();
        const claimed = await createPostgresSlackOutboxStore(db).claim({
          limit: 100,
          leaseMs: 60_000,
        });
        return claimed.some(({ id }) => id === dm?.id);
      };
      const ended = [{ to, status: "failed", code: "emergency_stopped" }];
      expect((await channels.emergencyStop(channel)).outcome).toBe("stopped");
      expect(await goes()).toBe(false);
      expect(await dms()).toMatchObject(ended);
      expect((await channels.endEmergencyStop(channel)).outcome).toBe("ended");
      expect(await goes()).toBe(false);
      expect(await dms()).toMatchObject(ended);

      expect(await inbox(w, w.requester)).toHaveLength(1);
      expect(await inSession(s)).toEqual(says);
    },
  );

  test("a line in the thread its person is in tells them, and is in the inbox instead when Slack did not take it", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    const channel = await inPrivateChannel(s, [slackIdOf(w.requester)]);
    await inThread(s);
    await calling(s);
    await expire(s);
    expect(await inTheThread(w)).toEqual([SAID.approvalWaitCut]);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, w.requester, [channel])).toEqual([]);
    await slackRefuses(w, "failure_notice");
    expect(await inbox(w, w.requester, [channel])).toMatchObject([
      { cause: "wait_expired", session: { title: "Fix the build" } },
    ]);
  });

  test("a person who left the thread's private channel is told by a direct message, else in the inbox, with neither the title nor the work", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await inPrivateChannel(s, []);
    await inThread(s);
    await calling(s);
    await expire(s);
    expect(await lines(w)).toEqual([
      {
        to: slackIdOf(w.requester),
        text: expect.not.stringMatching(/Fix the build|create_issue/),
      },
    ]);
    // The others' line in the thread is not theirs to miss.
    await slackRefuses(w, "failure_notice");
    expect(await inbox(w, w.requester)).toEqual([]);
    await slackRefuses(w, "approval_dm");
    expect(await inbox(w, w.requester)).toMatchObject([
      { cause: "wait_expired", session: null, workKinds: [] },
    ]);
  });

  test.each([
    ["the session's own", false],
    ["a private channel's", true],
  ])(
    "a person with no Slack account is told in the inbox, though %s thread has the line",
    async (_, inChannel) => {
      const w = await world();
      // Another person's account is not theirs.
      await linkSlack(w, w.admin);
      const s = await working(w);
      const channels = inChannel ? [await inPrivateChannel(s, [])] : [];
      await inThread(s);
      await calling(s);
      await expire(s);
      expect(await inTheThread(w)).toEqual([SAID.approvalWaitCut]);
      expect(await lines(w)).toEqual([]);
      expect(await inbox(w, w.requester, channels)).toMatchObject([
        { cause: "wait_expired", session: { title: "Fix the build" } },
      ]);
    },
  );

  test("a person who cannot see the session is told by a direct message with neither the title nor the work, though its thread has the line", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    await inThread(s);
    await calling(s);
    // Another made it, and shares it with nobody.
    await db
      .update(sessions)
      .set({ createdByUserId: idOf(w.admin) })
      .where(eq(sessions.id, s.sessionId));
    await narrow(s);
    await expire(s);
    const told = await lines(w);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).not.toContain("Fix the build");
    await slackRefuses(w, "approval_dm");
    expect(await inbox(w, w.requester)).toMatchObject([
      { cause: "wait_expired", session: null, workKinds: [] },
    ]);
  });

  test("a person no longer a member is told nowhere, and the thread calls the agent's manager instead", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    await linkSlack(w, w.admin);
    const s = await working(w);
    await inThread(s);
    await calling(s);
    await leaves(w, w.requester);
    await expire(s);
    expect(await inTheThread(w)).toEqual([SAID.approvalWaitCut]);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, w.requester)).toEqual([]);
    expect(await inbox(w, w.admin)).toEqual([]);
    await slackRefuses(w, "failure_notice");
    expect(await inbox(w, w.admin)).toHaveLength(1);
  });

  test("a person who left it and has no Slack account is told in the inbox", async () => {
    const w = await world();
    const s = await working(w);
    await inPrivateChannel(s, []);
    await inThread(s);
    await calling(s);
    await expire(s);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, w.requester)).toMatchObject([
      { cause: "wait_expired", session: null, workKinds: [] },
    ]);
  });

  test("while nobody can say they are still in the channel, the inbox tells only one who is not", async () => {
    const w = await world();
    await linkSlack(w, w.requester);
    const s = await working(w);
    const channel = await inPrivateChannel(s, null);
    await inThread(s);
    await calling(s);
    await expire(s);
    expect(await inTheThread(w)).toEqual([SAID.approvalWaitCut]);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, w.requester, [channel])).toEqual([]);
    expect(await inbox(w, w.requester)).toMatchObject([
      { cause: "wait_expired", session: null, workKinds: [] },
    ]);
    await slackRefuses(w, "failure_notice");
    expect(await inbox(w, w.requester, [channel])).toHaveLength(1);
  });

  test("a person no line reaches is told of work cut off in the console's inbox, and the session has no closed work", async () => {
    const w = await world();
    const s = await working(w);
    await calling(s);
    await expire(s);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, w.requester)).toMatchObject([
      {
        sessionId: s.sessionId,
        as: "requester",
        cause: "wait_expired",
        session: { title: "Fix the build" },
      },
    ]);
    expect(await inbox(w, w.admin)).toEqual([]);
    expect(await pass()).toBe(0);
    await end(s, "terminate");
    expect(await unconfirmedWorkOf(db, s.sessionId)).toEqual([]);
  });

  test("a person no line reaches is told nothing more when no work was cut off", async () => {
    const w = await world();
    const s = await working(w);
    await expire(s);
    expect(await inbox(w, w.requester)).toEqual([]);
  });

  test("the agent's managers are told once each, by the expired request's line, when who asked is no longer a member", async () => {
    const w = await world();
    await linkSlack(w, w.admin);
    const s = await working(w);
    await calling(s);
    await leaves(w, w.requester);
    await expire(s);
    expect(await lines(w)).toEqual([
      { to: slackIdOf(w.admin), text: SAID.approvalWaitCut },
    ]);
  });

  test("the workspace's owners are told in the inbox alone when the agent has no owner either", async () => {
    const w = await world();
    const manager = await person(db, w.workspaceId, "owner");
    await linkSlack(w, manager);
    const s = await working(w);
    await calling(s);
    await leaves(w, w.requester);
    await leaves(w, w.admin);
    await expire(s);
    expect(await lines(w)).toEqual([]);
    expect(await inbox(w, manager)).toMatchObject([
      { as: "workspace_admin", cause: "wait_expired" },
    ]);
  });
});

describe("a close an earlier release's scheduler put back to a decision", () => {
  test("is closed again, its request with it", async () => {
    const { s, receiptId } = await putBack(await working(await world()));
    await pass();
    const [receipt] = await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    expect({
      admission: (await sessionRow(db, s.sessionId)).admissionState,
      ...receipt,
    }).toEqual({ admission: "closed", status: "succeeded", error: null });
  });

  test("is left alone once anything was asked of the session since", async () => {
    const { s, receiptId } = await putBack(await working(await world()));
    // Taken on as that release's recovery would have it.
    await db
      .update(sessions)
      .set({ admissionState: "active", status: "idle" })
      .where(eq(sessions.id, s.sessionId));
    await sendInput(db, s.requester, s.sessionId, "go on");
    await pass();
    expect((await sessionRow(db, s.sessionId)).admissionState).toBe("active");
    expect((await endingOf(receiptId)).nextLookAt).toBeNull();
    const queued = await db
      .select({ status: turns.status })
      .from(turns)
      .where(and(eq(turns.sessionId, s.sessionId), ne(turns.id, s.turnId)));
    expect(queued).toEqual([{ status: "queued" }]);
  });
});

describe("a session cut off after its last save", () => {
  /** Its first turn saved, and its worker in the second one. */
  async function savedOnce(w: World): Promise<Working> {
    const s = await working(w);
    await s.save();
    await says(s, "second input");
    return s.take();
  }
  const cut = (s: Working) => confirmExecutionGone(db, s.executionId);

  const stateOf = async ({ sessionId }: Working) => {
    const { admissionState, status, checkpointRevision } = await sessionRow(
      db,
      sessionId,
    );
    return { admissionState, status, checkpointRevision };
  };
  const WAITS = {
    admissionState: "recovery_required",
    status: "idle",
    checkpointRevision: 0,
  } as const;
  const turnsOf = async ({ sessionId }: Working) =>
    (
      await db
        .select({ status: turns.status, message: turns.message })
        .from(turns)
        .where(eq(turns.sessionId, sessionId))
        .orderBy(asc(turns.sequence))
    ).map(({ status, message }) => `${status}: ${message}`);
  /** A worker is asked for. */
  const wanted = async ({ sessionId }: Working) =>
    (
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId))
    ).length === 1;
  const waiting = async ({ sessionId }: Working) => {
    const [row] = await db
      .select()
      .from(sessionEndings)
      .where(eq(sessionEndings.sessionId, sessionId))
      .orderBy(desc(sessionEndings.createdAt))
      .limit(1);
    if (!row) throw new Error("it does not wait");
    return row;
  };
  const answer = async (
    s: Working,
    pushId: string,
    outcome: "done" | "not_done" | "unknown",
  ) =>
    createPostgresSessionEndingReadStore(db).record(
      (await waiting(s)).receiptId,
      [{ of: "push", pushId, outcome }],
      60_000,
    );
  /** The person writes on the web. */
  const says = async (s: Working, message = "and now?") => {
    const { actor } = s.requester;
    if (!actor) throw new Error("the requester names no one");
    const webSessionId = webSessionIdSchema.parse(randomUUID());
    const principal = { ...s.requester, actor: { ...actor, webSessionId } };
    await sendInput(db, principal, s.sessionId, message);
  };

  /** What the next worker restores, and the input it is handed first. */
  async function nextWorker(s: Working) {
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const { claimed, worker } = await claimLaunch(db, gateway, s.sessionId, {
      egress_start_bind: true,
      workspace_restore: true,
      workspace_stale: true,
    });
    const { input } = await gateway.nextInput(worker.principal, worker.scope);
    return {
      restored: claimed.restore?.revision,
      turn: input?.turn_id,
      message: withoutLastTurn(input?.message ?? ""),
      executionId: worker.executionId,
      gateway,
      worker,
    };
  }

  /** What the session's detail says of the save it goes on from. */
  const readable = async (s: Working) =>
    continuesFromSave(db, await sessionRow(db, s.sessionId));

  const reachedOut = (s: Working) =>
    db
      .update(turns)
      .set({ forwardAllowedAt: new Date() })
      .where(eq(turns.id, s.turnId));

  describe("goes on at once", () => {
    test("with every finished turn after the save written off, none run again, and what waited in line going first", async () => {
      const s = await savedOnce(await world());
      await s.finish("completed");
      await says(s, "third input");
      await cut(s);
      expect(await stateOf(s)).toEqual({
        admissionState: "active",
        status: "queued",
        checkpointRevision: 0,
      });
      const next = await nextWorker(s);
      expect(next.restored).toBe(0);
      expect(next.message).toStartWith(WENT_ON_LINE);
      expect(next.message).toContain("second input");
      expect(next.message).toEndWith("third input");
      expect(await turnsOf(s)).toEqual([
        "completed: first input",
        "completed: second input",
        "running: third input",
      ]);
    });

    test("[보안] with nothing that waited in line from a person no longer a member", async () => {
      const s = await savedOnce(await world());
      await s.finish("completed");
      await says(s, "third input");
      await cut(s);
      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(eq(memberships.userId, s.requester.actor?.userId ?? ""));
      expect((await nextWorker(s)).turn).toBeUndefined();
      expect((await turnsOf(s)).at(-1)).not.toStartWith("running");
    });

    test("over a turn whose outcome is unknown and that did nothing outside: it stays unknown and is not run again", async () => {
      const s = await savedOnce(await world());
      await s.finish("outcome_unknown");
      await cut(s);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      await says(s);
      expect((await nextWorker(s)).turn).toBe("3");
      expect(await turnsOf(s)).toEqual([
        "completed: first input",
        "outcome_unknown: second input",
        "running: and now?",
      ]);
    });

    test("over a tool its server marks read-only", async () => {
      const w = await world();
      const s = await savedOnce(w);
      await called(s, await trackerServer(w, ["list_issues"]), "list_issues");
      await cut(s);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      expect(await pass()).toBe(0);
    });

    test("over a post to its person's thread, which Werft took itself as it wrote the receipt", async () => {
      const s = await savedOnce(await world());
      await called(
        s,
        { name: WERFT_MCP_SERVER, id: null },
        THREAD_POST_TOOL,
        randomUUID(),
      );
      await cut(s);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      expect(await pass()).toBe(0);
      await says(s);
      expect((await nextWorker(s)).message).not.toContain(UNCONFIRMED_LINE);
    });

    test("and is told again what others' own sessions had posted to its thread by the turn it lost", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await working(w);
      await inPrivateChannel(s, [slackIdOf(w.requester)]);
      await inThread(s);
      await s.save();
      const [app] = await db
        .select({ id: slackApps.id })
        .from(slackApps)
        .where(eq(slackApps.agentId, s.agentId));
      if (!app) throw new Error("no app");
      await db.insert(slackOutbox).values({
        id: randomUUID(),
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        slackAppId: app.id,
        installationId: s.installationId,
        kind: "thread_post",
        channelId: "C0PRIVATE",
        threadTs: "100.1",
        body: { text: "The design review is at 3 pm." },
        dedupeKey: `thread_post:${randomUUID()}`,
        status: "sent",
        slackTs: (Date.now() / 1000).toFixed(6),
      });
      await says(s, "second input");
      const lost = await s.take();
      await cut(lost);
      await says(lost);
      expect((await nextWorker(lost)).message).toContain(
        "| The design review is at 3 pm.",
      );
    });

    test("over a push GitHub had already taken", async () => {
      const s = await savedOnce(await world());
      const push = await pushOf(s);
      await db
        .update(sessionPushes)
        .set({ state: "pushed", endedAt: new Date() })
        .where(eq(sessionPushes.id, push));
      await cut(s);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      await says(s);
      expect((await nextWorker(s)).message).not.toContain(UNCONFIRMED_LINE);
    });

    test("over a web request alone of a turn that was cut, which the agent is told may have gone through", async () => {
      const s = await savedOnce(await world());
      await reachedOut(s);
      await cut(s);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      await says(s);
      const { message } = await nextWorker(s);
      expect(message).toStartWith(`${LEFT_TRACE_LINE}\n\nsecond input`);
      expect(message).toEndWith("and now?");
    });

    test("with [Continue], told to look first for what the turn may have done outside", async () => {
      const s = await savedOnce(await world());
      await reachedOut(s);
      await cut(s);
      const continued = await createPostgresSessionUnitOfWork(
        db,
      ).appendInputAtomic({
        principal: { ...s.requester, requestId: randomUUID() },
        sessionId: s.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: "continue:2",
        message: "",
        continueTurn: 2,
        limits: { storageLimitBytes: 1e15 },
      });
      expect(continued.outcome).toBe("accepted");
      expect((await nextWorker(s)).message).toEndWith(
        `${CONTINUED_TRACE_LINE}\n\nsecond input`,
      );
    });

    test("and once more from the same save when the turn it went on with is cut off too", async () => {
      const s = await savedOnce(await world());
      await s.finish("completed");
      await cut(s);
      await says(s, "third input");
      const next = await nextWorker(s);
      await finalizeTurn(next.gateway, next.worker, "3", null);
      await confirmExecutionGone(db, next.executionId);
      await says(s, "fourth input");
      const again = await nextWorker(s);
      expect(again.restored).toBe(0);
      expect(again.turn).toBe("4");
      for (const said of ["second input", "third input", "fourth input"]) {
        expect(again.message).toContain(said);
      }
      expect(await turnsOf(s)).toEqual([
        "completed: first input",
        "completed: second input",
        "completed: third input",
        "running: fourth input",
      ]);
    });
  });

  describe("waits over what nobody has confirmed", () => {
    test.each([
      [
        "a push of a turn that was cut",
        async (s: Working) => void (await pushOf(s)),
      ],
      [
        "a tool that changes something",
        async (s: Working) => called(s, await trackerServer(s), "create_issue"),
      ],
      [
        "a web request of a turn whose outcome is unknown",
        async (s: Working) => {
          await reachedOut(s);
          await s.finish("outcome_unknown");
        },
      ],
    ])("%s: no turn runs", async (_, does) => {
      const s = await savedOnce(await world());
      await says(s, "third input");
      await does(s);
      await cut(s);
      expect(await stateOf(s)).toEqual(WAITS);
      expect(await wanted(s)).toBe(false);
    });

    test("a push under way as its server shuts down: no turn runs until it is known", async () => {
      const s = await savedOnce(await world());
      const push = await pushOf(s);
      await says(s, "third input");
      await s.shutDown();
      await cut(s);
      await lose(push);
      expect(await pass()).toBe(0);
      expect(await stateOf(s)).toEqual(WAITS);
      expect(await wanted(s)).toBe(false);
      await answer(s, push, "done");
      await pass();
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      expect((await nextWorker(s)).restored).toBe(0);
    });

    test("until GitHub has the push: it goes on by itself, no one is told, and the push is not asked for again", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      const push = await pushOf(s);
      await says(s, "third input");
      await cut(s);
      await lose(push);
      expect(await pass()).toBe(0);
      expect(await stateOf(s)).toEqual(WAITS);
      await answer(s, push, "done");
      expect(await pass()).toBe(0);
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      expect(await dmsOf(w)).toEqual([]);
      const { restored, message } = await nextWorker(s);
      expect(restored).toBe(0);
      expect(message).toStartWith(WENT_ON_LINE);
      expect(message).not.toContain(UNCONFIRMED_LINE);
      expect(message).toEndWith("third input");
    });

    test.each([
      ["with a token minted for it", true],
      ["with the token there already", false],
    ])(
      "until GitHub says whether its one call for a pull request opened one, of the branch it pushed (%s)",
      async (_, minted) => {
        const w = await world();
        await linkSlack(w, w.requester);
        const s = await savedOnce(w);
        const push = await pushOf(s);
        await db
          .update(sessionPushes)
          .set({ state: "pushed", endedAt: sql`now()` })
          .where(eq(sessionPushes.id, push));
        const requestId = randomUUID();
        await called(s, GITHUB, "open_pull_request", requestId);
        if (minted) await wrote(s, "mint_github_token", requestId);
        await cut(s);
        expect(await stateOf(s)).toEqual(WAITS);
        expect(await pass()).toBe(0);
        const reads = createPostgresSessionEndingReadStore(db);
        const [due] = await reads.claimUnread({ limit: 10, leaseMs: 60_000 });
        expect(due?.looks).toEqual([
          {
            of: "pull_request",
            calledAt: expect.any(Date),
            branches: [{ repositoryId: "acme/api", branch: "agent/fix" }],
          },
        ]);
        await reads.record(
          (await waiting(s)).receiptId,
          [{ of: "pull_request", outcome: "done" }],
          60_000,
        );
        expect(await pass()).toBe(0);
        expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
        expect(await dmsOf(w)).toEqual([]);
        await says(s);
        const { message } = await nextWorker(s);
        expect(message).toContain(
          [
            CONFIRMED_LINE,
            '- a push of "agent/fix" to the repository "acme/api"',
            '- a call of the tool "open_pull_request" of the MCP server "GitHub"',
          ].join("\n"),
        );
        expect(message).not.toContain(UNCONFIRMED_LINE);
      },
    );

    test("for a person, over one of two pushes of a branch: the turn after is told to look first, and not that it was done", async () => {
      const s = await savedOnce(await world());
      const taken = await pushOf(s);
      await db
        .update(sessionPushes)
        .set({ state: "pushed", endedAt: sql`now()` })
        .where(eq(sessionPushes.id, taken));
      await pushOf(s);
      await cut(s);
      await says(s);
      const { message } = await nextWorker(s);
      expect(message).toContain(
        `${UNCONFIRMED_LINE}\n- a push of "agent/fix" to the repository "acme/api"\n${CHECK_UNCONFIRMED_LINE}`,
      );
      expect(message).not.toContain(CONFIRMED_LINE);
    });

    test.each(
      [
        "comment_pull_request",
        "merge_pull_request",
        "dispatch_workflow",
      ].flatMap((tool) => [
        [tool, "with a token minted for it", true] as const,
        [tool, "with the token there already", false] as const,
      ]),
    )(
      "for a person, over a GitHub call of %s no answer came to (%s): the turn after is told to look first",
      async (tool, _, minted) => {
        const s = await savedOnce(await world());
        const requestId = randomUUID();
        await called(s, GITHUB, tool, requestId);
        if (minted) await wrote(s, "mint_github_token", requestId);
        await cut(s);
        await pass();
        expect(await stateOf(s)).toEqual(WAITS);
        expect(await wanted(s)).toBe(false);
        await says(s);
        expect((await nextWorker(s)).message).toContain(
          [
            UNCONFIRMED_LINE,
            `- a call of the tool "${tool}" of the MCP server "GitHub"`,
            CHECK_UNCONFIRMED_LINE,
          ].join("\n"),
        );
      },
    );

    test.each([
      [
        "two calls for a pull request",
        ["open_pull_request", "open_pull_request"],
      ],
      ["another GitHub tool", ["create_issue"]],
    ])(
      "and tells its people at once of %s, which GitHub cannot say the end of",
      async (_, tools) => {
        const w = await world();
        await linkSlack(w, w.requester);
        const s = await savedOnce(w);
        for (const tool of tools) await called(s, GITHUB, tool, randomUUID());
        await cut(s);
        expect(await pass()).toBe(1);
        expect(
          await createPostgresSessionEndingReadStore(db).claimUnread({
            limit: 10,
            leaseMs: 60_000,
          }),
        ).toEqual([]);
        expect(await stateOf(s)).toEqual(WAITS);
        expect(await dmsOf(w)).toHaveLength(1);
      },
    );

    test("until a person writes, once GitHub did not say in time: nothing else wakes it, and then what waited goes first", async () => {
      const w = await world();
      const s = await savedOnce(w);
      const push = await pushOf(s);
      await says(s, "third input");
      await cut(s);
      await lose(push);
      await timeUp(s);
      expect(await pass()).toBe(1);
      expect(await pass()).toBe(0);
      // A caller's key is no person, nor is what a wait or a routine sends.
      const key = callerFor(
        {
          kind: "api_key",
          id: await agentKey(w, w.requester),
          owner_id: w.workspaceId,
          workspace_id: w.workspaceId,
          scopes: ["sessions:write"],
        },
        { kind: "api" },
        randomUUID(),
        { creatorId: null, agentId: w.agentId, kind: "agent" },
      );
      const refused = await createSessionUnitOfWorkWithoutSurface(
        db,
      ).appendInputAtomic({
        principal: key,
        sessionId: s.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        message: "CI finished",
        limits: { storageLimitBytes: 1e15 },
      });
      expect(refused.outcome).toBe("rejected");
      expect(await stateOf(s)).toEqual(WAITS);
      expect(await wanted(s)).toBe(false);

      await says(s);
      const { turn, message } = await nextWorker(s);
      expect(turn).toBe("3");
      expect(message).toContain(
        `${UNCONFIRMED_LINE}\n- a push of "agent/fix" to the repository "acme/api"\n${CHECK_UNCONFIRMED_LINE}`,
      );
      expect(message).toEndWith("third input");
      expect((await turnsOf(s)).slice(1)).toEqual([
        "failed: second input",
        "running: third input",
        "queued: and now?",
      ]);
    });

    test("no longer than until a person writes, who need not wait for GitHub; an answer that comes late changes nothing that runs", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      const push = await pushOf(s);
      await cut(s);
      await lose(push);
      await pass();
      await says(s);
      const { message } = await nextWorker(s);
      expect(message).toContain(UNCONFIRMED_LINE);
      const before = {
        session: await sessionRow(db, s.sessionId),
        turns: await turnsOf(s),
      };
      for (const outcome of ["done", "not_done"] as const) {
        await answer(s, push, outcome);
        await timeUp(s);
        expect(await pass()).toBe(0);
      }
      expect({
        session: await sessionRow(db, s.sessionId),
        turns: await turnsOf(s),
      }).toEqual(before);
      expect(await dmsOf(w)).toEqual([]);
    });

    test.each([
      ["before its people were told: they are, as of any closed session", 0],
      ["after they were told: they are not told again", 1],
    ])("or ends it, %s", async (_, before) => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      const push = await pushOf(s);
      await cut(s);
      await lose(push);
      if (before === 1) await timeUp(s);
      expect(await pass()).toBe(before);
      await ask(s, "terminate");
      expect(await stateOf(s)).toMatchObject({ admissionState: "closed" });
      await timeUp(s);
      expect(await pass()).toBe(1 - before);
      expect(await pass()).toBe(0);
      expect(await dmsOf(w)).toHaveLength(1);
    });

    test("or starts it over: a new context then, with nothing of the save", async () => {
      const s = await savedOnce(await world());
      await pushOf(s);
      await cut(s);
      const restarted = await createPostgresSessionStops(db).cancelQueued({
        principal: s.requester,
        sessionId: s.sessionId,
        idempotencyKey: randomUUID(),
        restart: true,
      });
      expect(restarted.outcome).toBe("cancelled");
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
      expect(await readable(s)).toBeNull();
      await says(s);
      const { restored, message } = await nextWorker(s);
      expect(restored).toBeUndefined();
      expect(message).not.toContain(WENT_ON_LINE);
      expect(message).toEndWith("and now?");
    });

    test("as its people read it, until a turn started from there", async () => {
      const s = await savedOnce(await world());
      expect(await readable(s)).toBeNull();
      await pushOf(s);
      await cut(s);
      expect(await readable(s)).toMatchObject({
        waits: true,
        unconfirmed_work: [{ kind: "push", branch: "agent/fix" }],
      });
      await says(s);
      expect(await readable(s)).toMatchObject({ waits: false });
      await nextWorker(s);
      expect(await readable(s)).toBeNull();
    });

    test("and a turn it went on without is no one's to decide any more", async () => {
      const s = await savedOnce(await world());
      await pushOf(s);
      await s.finish("outcome_unknown");
      await cut(s);
      await says(s);
      const { outcome } = await createPostgresSessionControl(
        db,
      ).decideRecoveryAtomic({
        principal: { ownerId: s.workspaceId },
        sessionId: s.sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        decision: {
          decision: "abandon",
          target_turn_id: s.sequence,
          expected_revision: (await sessionRow(db, s.sessionId)).revision,
          reason: "too late",
        },
        now: new Date(),
      });
      expect(outcome).toBe("turn_not_unknown");
      expect(await stateOf(s)).toMatchObject({ admissionState: "active" });
    });
  });

  test("one an earlier release stopped goes on with a person's next message, and is not moved before it", async () => {
    const s = await savedOnce(await world());
    await s.finish("outcome_unknown");
    await cut(s);
    await db
      .delete(sessionEndings)
      .where(eq(sessionEndings.sessionId, s.sessionId));
    await db
      .update(sessions)
      .set({
        admissionState: "recovery_required",
        status: "failed",
        unsavedTurnSequence: null,
      })
      .where(eq(sessions.id, s.sessionId));
    await pass();
    expect(await stateOf(s)).toMatchObject({
      admissionState: "recovery_required",
    });
    await says(s);
    const { restored, turn } = await nextWorker(s);
    expect({ restored, turn }).toEqual({ restored: 0, turn: "3" });
  });

  test("a later turn of unknown outcome holds the session, which the one it went on without does not", async () => {
    const s = await savedOnce(await world());
    await s.finish("outcome_unknown");
    await cut(s);
    await says(s, "third input");
    const next = await nextWorker(s);
    expect(next.turn).toBe("3");
    expect(await earliestUnknownTurn(db, s.sessionId)).toBeNull();
    await finalizeTurn(next.gateway, next.worker, "3", null, "outcome_unknown");
    expect(await earliestUnknownTurn(db, s.sessionId)).toBe("3");
  });

  describe("does not go on", () => {
    test("for a person's message while its worker is not seen gone", async () => {
      const s = await savedOnce(await world());
      await s.finish("outcome_unknown");
      await expect(says(s)).rejects.toThrow();
      expect(await sessionRow(db, s.sessionId)).toMatchObject({
        executionId: s.executionId,
        unsavedTurnSequence: null,
      });
      await cut(s);
      await says(s);
      expect(await sessionRow(db, s.sessionId)).toMatchObject({
        admissionState: "active",
        unsavedTurnSequence: 2,
      });
    });

    test.each<[string, (s: Working) => Promise<unknown>]>([
      [
        "with no save",
        (s) =>
          db
            .update(sessions)
            .set({ checkpointRevision: null })
            .where(eq(sessions.id, s.sessionId)),
      ],
      [
        "from a save its transcript is missing from",
        (s) =>
          db
            .update(sessions)
            .set({ checkpointPendingReason: "mirror_error" })
            .where(eq(sessions.id, s.sessionId)),
      ],
      [
        "from a save that did not open",
        (s) =>
          db
            .update(sessions)
            .set({ restoreFailureCount: 3 })
            .where(eq(sessions.id, s.sessionId)),
      ],
      [
        "under an emergency stop",
        (s) => setWorkspaceStopped(db, s.workspaceId, true),
      ],
      [
        "once hidden",
        (s) =>
          db.insert(sessionCleanups).values({
            sessionId: s.sessionId,
            state: "deleted",
            noticeId: randomUUID(),
            periodDays: 30,
            lastUsedAt: new Date(),
            notifiedAt: new Date(),
            slackNotice: "sent",
            deletedAt: new Date(),
            purgeAfter: new Date(),
          }),
      ],
      [
        "once its source is deleted",
        (s) =>
          db
            .update(sessions)
            .set({ sourceDeletedAt: new Date() })
            .where(eq(sessions.id, s.sessionId)),
      ],
      [
        "once its right to run is taken back",
        (s) =>
          db
            .update(sessions)
            .set({
              executionRevokedAt: new Date(),
              executionRevokedReason: "agent_archived",
            })
            .where(eq(sessions.id, s.sessionId)),
      ],
      ["once a person ended it", (s) => ask(s, "terminate")],
      ...(
        [
          [
            "once an owner stopped it",
            { adminStop: { at: new Date().toISOString(), reason: "test" } },
          ],
          [
            "once its agent's emergency stop cut it",
            {
              admissionState: "paused",
              pauseReason: TURN_EMERGENCY_STOPPED_REASON,
            },
          ],
          [
            "while its workspace is being taken away",
            { workspaceReclaimId: randomUUID() },
          ],
          ["once its run was ended", { status: "stopped" }],
        ] as const
      ).map(
        ([name, set]) =>
          [
            name,
            (s: Working) =>
              db.update(sessions).set(set).where(eq(sessions.id, s.sessionId)),
          ] as [string, (s: Working) => Promise<unknown>],
      ),
    ])("%s", async (_, before) => {
      const s = await savedOnce(await world());
      await s.finish("completed");
      await before(s);
      await cut(s);
      expect(
        (await sessionRow(db, s.sessionId)).unsavedTurnSequence,
      ).toBeNull();
      expect(
        await db
          .select()
          .from(sessionEndings)
          .where(
            and(
              eq(sessionEndings.sessionId, s.sessionId),
              isNotNull(sessionEndings.savedAt),
            ),
          ),
      ).toEqual([]);
    });
  });

  describe("tells its people once that it waits", () => {
    const threadLines = async (w: World) =>
      (
        await db
          .select({ body: slackOutbox.body })
          .from(slackOutbox)
          .where(
            and(
              eq(slackOutbox.agentId, w.agentId),
              like(slackOutbox.dedupeKey, "checkpoint-waits:%"),
            ),
          )
      ).map(({ body }) => (body as { text: string }).text);
    /** Everyone in the channel is a member, and Slack said so just now. */
    async function companyAlone(s: Working, kind: "member" | "guest") {
      const at = new Date();
      await db
        .update(surfaceBindings)
        .set({ externalShared: false, externalSharedAt: at })
        .where(eq(surfaceBindings.installationId, s.installationId));
      await db
        .insert(slackPeopleReads)
        .values({ installationId: s.installationId, readAt: at });
      await db
        .update(slackPeopleKinds)
        .set({ kind, seenAt: at })
        .where(
          and(
            eq(slackPeopleKinds.installationId, s.installationId),
            eq(slackPeopleKinds.slackUserId, slackIdOf(s.requester)),
          ),
        );
    }
    /** The turn came of a Slack message. */
    const saidInSlack = (s: Working, sequence: string, ts: string) =>
      db
        .update(turns)
        .set({ slackMessage: sql`${JSON.stringify({ ts })}::jsonb` })
        .where(
          and(
            eq(turns.sessionId, s.sessionId),
            eq(turns.sequence, Number(sequence)),
          ),
        );
    /** A thread session cut off in a push nobody could confirm. */
    async function inThreadCut(before: (s: Working) => Promise<unknown>) {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      await inPrivateChannel(s, [slackIdOf(w.requester)]);
      await inThread(s);
      await before(s);
      const push = await pushOf(s);
      await cut(s);
      await lose(push);
      await timeUp(s);
      expect(await pass()).toBe(1);
      expect(await pass()).toBe(0);
      return { w, s, lines: await threadLines(w), dms: await dmsOf(w) };
    }

    test("in its thread, with the branch, where only members read", async () => {
      const { lines, dms } = await inThreadCut((s) =>
        companyAlone(s, "member"),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("agent/fix");
      expect(dms).toEqual([]);
    });

    test.each([
      ["completed", "finished", "white_check_mark"],
      ["failed", "broke_off", "warning"],
    ] as const)(
      "and the line, with the emoji on the message that asked, follows a person's words to how they came out: %s",
      async (status, cameTo, emoji) => {
        const { w, s } = await inThreadCut(async (cutOff) => {
          const ts = "1700000000.000100";
          await saidInSlack(cutOff, cutOff.sequence, ts);
          const at = { agentId: cutOff.agentId, teamId: cutOff.team, ts };
          await db.insert(schema.conversationEngagements).values({
            ...at,
            sessionId: cutOff.sessionId,
            workspaceId: cutOff.workspaceId,
            channelId: "C0PRIVATE",
            kind: "mention",
          });
          await db.insert(schema.slackRequestMarks).values({
            ...at,
            workspaceId: cutOff.workspaceId,
            installationId: cutOff.installationId,
            channelId: "C0PRIVATE",
            askTs: ts,
          });
        });
        await db
          .update(slackOutbox)
          .set({ status: "sent", slackTs: "101.1" })
          .where(eq(slackOutbox.agentId, w.agentId));
        const now = async () => {
          const [row] = await db
            .select({ id: slackOutbox.id })
            .from(slackOutbox)
            .where(eq(slackOutbox.agentId, w.agentId));
          const line = await createPostgresSlackOutboxStore(db).cards?.standing(
            {
              id: row?.id ?? "",
            } as never,
          );
          const mark = (await slackRequestMarksDue(db, 100)).find(
            ({ agentId }) => agentId === w.agentId,
          );
          return [line?.standing, mark?.wanted];
        };
        expect(await now()).toEqual(["up", "warning"]);
        await says(s, "go on");
        await saidInSlack(s, "3", "1700000000.000200");
        expect(await now()).toEqual(["went_on", "eyes"]);
        const next = await nextWorker(s);
        await finalizeTurn(next.gateway, next.worker, "3", null, status);
        expect(await now()).toEqual([cameTo, emoji]);
      },
    );

    describe("and says how a GitHub call came out once its receipt does", () => {
      /** Cut off in the calls, its thread told that nobody could confirm them. */
      const toldOf = (...tools: GitHubWrite[]) => toldAskedAt(HERE, ...tools);
      async function toldAskedAt(
        from: { channel_id: string; ts: string; thread_ts: string | null },
        ...tools: GitHubWrite[]
      ) {
        const w = await world();
        await linkSlack(w, w.requester);
        const s = await savedOnce(w);
        await inPrivateChannel(s, [slackIdOf(w.requester)]);
        await inThread(s);
        await db
          .update(turns)
          .set({ slackMessage: sql`${JSON.stringify(from)}::jsonb` })
          .where(eq(turns.id, s.turnId));
        const calls = tools.map((tool) => ({ tool, id: randomUUID() }));
        for (const { tool, id } of calls) await called(s, GITHUB, tool, id);
        await cut(s);
        expect(await pass()).toBe(1);
        // Slack has the line, and a redraw has shown it since.
        await db
          .update(slackOutbox)
          .set({
            status: "sent",
            slackTs: "101.1",
            settleRendered: "said:save.waits",
          })
          .where(eq(slackOutbox.agentId, w.agentId));
        const lines = async () => {
          const [text, ...others] = await threadLines(w);
          expect(others).toHaveLength(0);
          return text?.split("\n").slice(0, -1);
        };
        expect(await lines()).toEqual([UNSURE]);
        const ends = (at: number, failed?: Record<string, unknown>) => {
          const call = calls[at];
          if (call === undefined) throw new Error("no such call");
          const end = GITHUB_TOOL_END_RECEIPTS[call.tool];
          return wrote(s, end, call.id, failed);
        };
        /** Whether its post is to be drawn again. */
        const owed = async () => {
          const { cards } = createPostgresSlackOutboxStore(db);
          await cards?.markDue();
          const [row] = await db
            .select({ state: slackOutbox.settleState })
            .from(slackOutbox)
            .where(eq(slackOutbox.agentId, w.agentId));
          return row?.state === "due";
        };
        return { w, s, lines, ends, owed };
      }
      type GitHubWrite = keyof typeof GITHUB_TOOL_END_RECEIPTS;
      const HERE = { channel_id: "C0PRIVATE", ts: "100.9", thread_ts: "100.1" };
      const UNSURE =
        "I was cut off while using an outside tool. I couldn't confirm whether that work was done.";
      const COMMENTED =
        "I was cut off while posting a GitHub comment. The comment was posted.";
      const MERGED = "I was cut off while merging the PR. The PR was merged.";
      const NOT_MERGED =
        "I was cut off while merging the PR. The PR was not merged.";

      test.each([
        ["comment_pull_request", COMMENTED],
        ["merge_pull_request", MERGED],
        [
          "dispatch_workflow",
          "I was cut off while starting a workflow. The run was started.",
        ],
      ] as const)(
        "%s was done: the same line, and still only a person's message takes the work on",
        async (tool, said) => {
          const { s, lines, ends, owed } = await toldOf(tool);
          const before = await turnsOf(s);
          expect(await owed()).toBe(false);
          await ends(0);
          expect(await pass()).toBe(0);
          expect(await lines()).toEqual([said]);
          expect(await owed()).toBe(true);
          expect(await readable(s)).toMatchObject({
            waits: true,
            unconfirmed_work: [],
          });
          expect(await turnsOf(s)).toEqual(before);
          expect(await wanted(s)).toBe(false);
        },
      );

      const ROOT = { channel_id: "C0PRIVATE", ts: "100.1", thread_ts: null };
      const OTHER_THREAD = { ...HERE, thread_ts: "99.1" };
      test.each([
        ["in the thread's first message", ROOT, null, MERGED],
        ["in the channel's other thread", OTHER_THREAD, null, UNSURE],
        [
          "in another channel",
          { ...HERE, channel_id: "C0OTHER" },
          null,
          UNSURE,
        ],
        ["elsewhere, a guest in it", OTHER_THREAD, "guest", UNSURE],
        ["elsewhere, its members alone in it", OTHER_THREAD, "member", MERGED],
      ] as const)(
        "with the kind of work where only members read, or it was asked for; else as an outside tool's: %s",
        async (_, from, company, said) => {
          const { s, lines, ends, owed } = await toldAskedAt(
            from,
            "merge_pull_request",
          );
          if (company !== null) await companyAlone(s, company);
          await ends(0);
          await pass();
          expect(await lines()).toEqual([said]);
          expect(await owed()).toBe(said === MERGED);
        },
      );

      test("though a person took the work on meanwhile", async () => {
        const { s, lines, ends } = await toldOf("merge_pull_request");
        await says(s, "go on");
        await ends(0);
        await pass();
        expect(await lines()).toEqual([MERGED]);
      });

      test("one by one, with what is still unknown said so to the last", async () => {
        const { lines, ends } = await toldOf(
          "merge_pull_request",
          "merge_pull_request",
          "comment_pull_request",
        );
        // GitHub gave no answer to this one: it may have been done.
        await ends(0, { status: null, unanswered: true });
        await pass();
        expect(await lines()).toEqual([UNSURE]);
        await ends(1, { status: 405 });
        await pass();
        expect(await lines()).toEqual([NOT_MERGED, UNSURE]);
        await ends(2);
        await pass();
        const all = (await lines()) ?? [];
        expect(all.at(-1)).toBe(UNSURE);
        expect([...all].sort()).toEqual([NOT_MERGED, COMMENTED, UNSURE].sort());
      });
    });

    test.each([
      ["a guest is in it", (s: Working) => companyAlone(s, "guest")],
      ["nobody knows who is in it", async () => {}],
    ])(
      "in its thread without the repository or the branch while %s",
      async (_, before) => {
        const { lines, dms } = await inThreadCut(before);
        expect(lines).toHaveLength(1);
        expect(
          ["acme", "agent/", "github.com"].filter((part) =>
            lines[0]?.includes(part),
          ),
        ).toEqual([]);
        expect(dms).toEqual([]);
      },
    );

    test.each<[string, (s: Working) => Promise<unknown>]>([
      ["the session was narrowed to its person", narrow],
      [
        "the session left the thread",
        (s) =>
          db
            .update(sessionLinks)
            .set({ revokedAt: new Date() })
            .where(eq(sessionLinks.sessionId, s.sessionId)),
      ],
      [
        "answers do not go there, as it was told of elsewhere",
        (s) =>
          db
            .update(sessions)
            .set({ closedToGuests: true, toldChannelIds: ["C0OTHER"] })
            .where(eq(sessions.id, s.sessionId)),
      ],
    ])("by a direct message to whoever asked, once %s", async (_, before) => {
      const { w, lines, dms } = await inThreadCut(before);
      expect(lines).toEqual([]);
      expect(dms.map(({ channelId }) => channelId)).toEqual([
        slackIdOf(w.requester),
      ]);
    });

    test("by a direct message to whoever asked, with no thread at all", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      await called(s, await trackerServer(w), "create_issue");
      await cut(s);
      // Nobody can look a tool call up: told at once.
      expect(await pass()).toBe(1);
      expect(await threadLines(w)).toEqual([]);
      const [dm, ...others] = await dmsOf(w);
      expect(others).toEqual([]);
      expect(dm?.channelId).toBe(slackIdOf(w.requester));
      expect(dm?.body.text).toContain("goes on from");
    });

    test("without saying that a message takes it on, when another agent handed it the work", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      await db
        .update(sessions)
        .set({ handedByAgentId: randomUUID() })
        .where(eq(sessions.id, s.sessionId));
      await called(s, await trackerServer(w), "create_issue");
      await cut(s);
      expect(await pass()).toBe(1);
      const [dm] = await dmsOf(w);
      expect(dm?.body.text).toContain("cut off");
      expect(dm?.body.text).not.toContain("goes on from");
    });

    test("not as it is cut off when it goes on at once, but at the head of the first answer after it", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      await inPrivateChannel(s, [slackIdOf(w.requester)]);
      await inThread(s);
      await s.finish("completed");
      await cut(s);
      const heads = async () =>
        new Map(
          (await createPostgresSlackOutboxStore(db).unansweredTurns(100)).map(
            ({ turnId, wentOnFrom }) => [turnId, wentOnFrom],
          ),
        );
      expect((await heads()).get(2)).toBeUndefined();
      await says(s, "third input");
      const next = await nextWorker(s);
      await finalizeTurn(next.gateway, next.worker, "3", 1);
      await says(s, "fourth input");
      expect(await deliverTurn(next.gateway, next.worker)).toBe("4");
      await finalizeTurn(next.gateway, next.worker, "4", 2);
      const said = await heads();
      expect(said.get(3)).toBeInstanceOf(Date);
      expect(said.get(4)).toBeUndefined();
    });

    test("not at all when it goes on at once", async () => {
      const w = await world();
      await linkSlack(w, w.requester);
      const s = await savedOnce(w);
      await inPrivateChannel(s, [slackIdOf(w.requester)]);
      await inThread(s);
      await s.finish("completed");
      await cut(s);
      expect(await pass()).toBe(0);
      expect(await threadLines(w)).toEqual([]);
      expect(await dmsOf(w)).toEqual([]);
    });
  });
});

/** What that scheduler left: this release's functions write no such state. */
async function putBack(s: Working) {
  const receiptId = await end(s, "close");
  await db
    .update(sessions)
    .set({
      admissionState: "recovery_required",
      status: "failed",
      workspaceRetainedUntil: null,
    })
    .where(eq(sessions.id, s.sessionId));
  await db
    .update(receipts)
    .set({
      status: "failed",
      result: null,
      error: { code: "RECOVERY_REQUIRED", message: "left unfinished" },
    })
    .where(eq(receipts.id, receiptId));
  return { s, receiptId };
}

describe.each([
  ["closed as its worker goes away", (s: Working) => end(s, "close")],
  [
    "ended by an older api, which left it stopping",
    async (s: Working) => {
      await ask(s, "terminate");
      await db
        .update(sessions)
        .set({
          admissionState: "stopping",
          status: "running",
          workspaceRetainedUntil: null,
        })
        .where(eq(sessions.id, s.sessionId));
      await confirmExecutionGone(db, s.executionId);
    },
  ],
  [
    "put back by an older scheduler and closed again",
    async (s: Working) => {
      await putBack(s);
      await pass();
    },
  ],
] as const)("the volume of a session %s", (_, close) => {
  const DAY_MS = 24 * 60 * 60_000;

  test("is kept for 14 days while it may hold the only copy of the files", async () => {
    const s = await working(await world());
    await close(s);
    const session = await sessionRow(db, s.sessionId);
    expect(session.admissionState).toBe("closed");
    const days =
      ((session.workspaceRetainedUntil?.getTime() ?? 0) - Date.now()) / DAY_MS;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
  });

  test("is not kept once every turn is saved", async () => {
    const s = await working(await world());
    await s.save();
    await close(s);
    expect(await sessionRow(db, s.sessionId)).toMatchObject({
      admissionState: "closed",
      workspaceRetainedUntil: null,
    });
  });
});
