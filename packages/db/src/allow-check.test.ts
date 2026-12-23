import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AllowCheckRequest } from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "./access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import {
  createPostgresPendingRequests,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentCallerLimits,
  agentReleases,
  agentUsage,
  memberships,
  memberTeamMembers,
  pendingRequests,
  permissionGrants,
  sessions,
  turnContinuations,
  turns,
} from "./schema.ts";
import { standingRefusals } from "./sessions/standing-refusals.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { testWorkerGateway, workerOf } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { person } from "./testing/people.ts";
import { claimedSession } from "./testing/sessions.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

// Every allow keeps who gave it, and an allow the worker holds (the grant a
// parked allow leaves, or an allow kept for the session) is judged again
// before the call it would cover runs: on its giver, and on the caller
// limits as they stand now.

const OWNER = testCaller("00000000-0000-4000-8000-00000000000b");
const STRANGER = testCaller("00000000-0000-4000-8000-00000000000c");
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
const HASH = "a".repeat(64);

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

/**
 * The policy as the control host composes it, for a workspace's session.
 * The owner's own session keeps the bare policy: its test key has no row.
 */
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
 * A session a workspace admin started with the workspace's agent, claimed;
 * `channelId` is the channel its first input came from.
 */
async function workspaceSession(channelId?: string) {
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
    limits: { storageLimitBytes: 1e15 },
    principal: by,
    callerSubject:
      channelId === undefined
        ? by.subject
        : {
            ...by.subject,
            surface: { ...by.subject.surface, channel_id: channelId },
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
  return {
    sessionId,
    by,
    workspaceId,
    agentId: release.agentId,
    ...workerOf(claimed, executionId),
  };
}

/**
 * A session whose first turn has a permission request its starter allowed:
 * the owner's own by default, or, `inWorkspace`, one a workspace admin
 * started with the workspace's agent, which caller limits reach.
 */
async function allowedRequest(
  remember?: "session",
  {
    inWorkspace = false,
    anotherAdminAnswers = false,
    managingMemberAnswers = false,
    refusedCall = false,
    decision = "allow",
    channelId,
  }: {
    /** The request is about a call auto mode refused. */
    refusedCall?: boolean;
    decision?: "allow" | "deny";
    inWorkspace?: boolean;
    anotherAdminAnswers?: boolean;
    /** A plain member of the agent's managing team answers. */
    managingMemberAnswers?: boolean;
    channelId?: string;
  } = {},
) {
  const workspace =
    inWorkspace ||
    anotherAdminAnswers ||
    managingMemberAnswers ||
    channelId !== undefined
      ? await workspaceSession(channelId)
      : null;
  const by: Caller =
    workspace === null
      ? OWNER
      : anotherAdminAnswers
        ? await person(db, workspace.workspaceId, "admin")
        : managingMemberAnswers
          ? await managingMember(workspace.workspaceId)
          : workspace.by;
  const { sessionId, principal, scope } =
    workspace ?? (await claimedSession(db, gateway, OWNER));
  const next = await gateway.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const turnId = next.input.turn_id;
  const requestId = `req_${crypto.randomUUID()}`;
  await gateway.registerPending(principal, {
    ...scope,
    turn_id: turnId,
    request_id: requestId,
    input_hash: HASH,
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command: "git status" },
      ...(refusedCall
        ? { classifier: { verdict: "blocked" as const, reason: "Risky" } }
        : {}),
      ...(remember
        ? {
            remember_offer: [
              { tool_name: "Bash", rule_content: "git status:*" },
            ],
          }
        : {}),
    },
  });
  const authorization = workspace ? policy() : createAuthorizationPolicy();
  const judging = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    authorization,
  });
  await createPendingRequestService({
    authorization,
    store: createPostgresPendingRequests(db),
  }).answer(by, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: {
      request_id: requestId,
      kind: "permission",
      decision,
      ...(remember ? { remember } : {}),
    },
  });
  const check = (allow: AllowCheckRequest["allow"], inputHash = HASH) =>
    judging.allowCheck(principal, {
      ...scope,
      turn_id: turnId,
      allow,
      request_id: requestId,
      tool_call_id: "toolu_later",
      input_hash: inputHash,
    });
  // The answer as the worker that still waits for it is handed it.
  const answered = async () =>
    (await judging.pendingControl(principal, { ...scope, answers_after: 0 }))
      .answers[0]?.answer;
  // The same allow kept for the session, as an older worker asks for it.
  const older = () =>
    judging.sessionAllow(principal, {
      ...scope,
      turn_id: turnId,
      grant_request_id: requestId,
      tool_call_id: "toolu_later",
      input_hash: HASH,
    });
  // What parked-group writes for the turn that carries a parked allow on,
  // here for the asking turn and attempt themselves.
  const grantIt = async () => {
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    if (!turn) throw new Error("no turn");
    await db.insert(permissionGrants).values({
      requestId,
      sessionId,
      turnId: turn.id,
      attemptId: scope.attempt_id,
    });
  };
  // An agent admin's caller limit for everyone in the workspace, or in one
  // channel, set after the session started.
  const limit = async (toolsDeny: string[], channel?: string) => {
    if (workspace === null) throw new Error("no workspace to limit");
    await db
      .delete(agentCallerLimits)
      .where(eq(agentCallerLimits.agentId, workspace.agentId));
    await db.insert(agentCallerLimits).values({
      agentId: workspace.agentId,
      workspaceId: workspace.workspaceId,
      toolsDeny,
      ...(channel === undefined
        ? { targetKind: "workspace" as const }
        : { targetKind: "channel" as const, channelId: channel }),
    });
  };
  const giverIs = (subject: unknown) =>
    db
      .update(pendingRequests)
      .set({ allowSubject: subject })
      .where(eq(pendingRequests.requestId, requestId));
  return {
    sessionId,
    requestId,
    by,
    check,
    older,
    answered,
    grantIt,
    giverIs,
    limit,
  };
}

const demote = (caller: Caller) =>
  db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, caller.actor?.userId ?? ""));

const subjectOf = (value: unknown) => JSON.parse(JSON.stringify(value));

async function managingMember(workspaceId: string): Promise<Caller> {
  const member = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, member.actor?.userId ?? "");
  return member;
}

describe("who allowed a permission request", () => {
  test("a plain allow keeps its giver, though nothing is kept for the session", async () => {
    const { requestId } = await allowedRequest();
    const [row] = await db
      .select({
        allowSubject: pendingRequests.allowSubject,
        sessionAllowSubject: pendingRequests.sessionAllowSubject,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row?.allowSubject).toEqual(subjectOf(OWNER.subject));
    expect(row?.sessionAllowSubject).toBeNull();
  });

  test("an allow for the session keeps its giver both ways", async () => {
    const { requestId } = await allowedRequest("session");
    const [row] = await db
      .select({
        allowSubject: pendingRequests.allowSubject,
        sessionAllowSubject: pendingRequests.sessionAllowSubject,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row?.allowSubject).toEqual(subjectOf(OWNER.subject));
    expect(row?.sessionAllowSubject).toEqual(subjectOf(OWNER.subject));
  });
});

describe("a grant judged again on /allow-check", () => {
  test("it stands while its giver may still approve the session", async () => {
    const { check, grantIt } = await allowedRequest();
    await grantIt();
    expect(await check("grant")).toEqual({ allowed: true });
    // A plain allow was never kept for the session.
    expect(await check("session")).toEqual({ allowed: false });
  });

  test("a giver who may no longer approve the session allows nothing", async () => {
    const { check, grantIt, giverIs } = await allowedRequest();
    await grantIt();
    // Who the policy no longer counts as an approver of this session.
    await giverIs(STRANGER.subject);
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("an admin who answered and is no longer one allows nothing", async () => {
    const { by, check, grantIt } = await allowedRequest(undefined, {
      anotherAdminAnswers: true,
    });
    await grantIt();
    expect(await check("grant")).toEqual({ allowed: true });
    await demote(by);
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("an allow of a call auto mode refused goes the same way, carried on by a park or handed to the worker that waits", async () => {
    const { by, check, grantIt, answered } = await allowedRequest(undefined, {
      anotherAdminAnswers: true,
      refusedCall: true,
    });
    await grantIt();
    expect(await check("grant")).toEqual({ allowed: true });
    expect(await answered()).toMatchObject({ decision: "allow" });
    await demote(by);
    expect(await check("grant")).toEqual({ allowed: false });
    // Made again it asks nobody, so the model is not told it would.
    expect(await answered()).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("the same call again asks nobody"),
    });
  });

  test("a denial of such a call stays one for the turn that carries it on, whoever gave it", async () => {
    const { by, sessionId } = await allowedRequest(undefined, {
      anotherAdminAnswers: true,
      refusedCall: true,
      decision: "deny",
    });
    const [parked] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    const [carrying] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence: 2,
        message: "carries it on",
        status: "queued",
      })
      .returning({ id: turns.id });
    if (!parked || !carrying) throw new Error("no turn");
    await db
      .insert(turnContinuations)
      .values({ turnId: carrying.id, parkedTurnId: parked.id });
    await demote(by);
    expect(await standingRefusals(db, { id: carrying.id, sessionId })).toEqual([
      { input_hash: HASH, outcome: "denied" },
    ]);
  });

  test("a plain member of the agent's managing team who answered stands until they leave the team", async () => {
    const { by, check, grantIt } = await allowedRequest(undefined, {
      managingMemberAnswers: true,
    });
    await grantIt();
    expect(await check("grant")).toEqual({ allowed: true });
    // The session's starter stays on the team, so leaving it is no emptying.
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(eq(memberTeamMembers.userId, by.actor?.userId ?? ""));
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("an allow given before its giver was kept allows nothing", async () => {
    const { check, grantIt, giverIs } = await allowedRequest();
    await grantIt();
    await giverIs(null);
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("a grant allows only the call it was asked for", async () => {
    const { check, grantIt } = await allowedRequest();
    await grantIt();
    expect(await check("grant", "b".repeat(64))).toEqual({ allowed: false });
    expect(await check("grant")).toEqual({ allowed: true });
  });

  test("a grant written for another turn allows nothing on this one", async () => {
    const { sessionId, requestId, check, grantIt } = await allowedRequest();
    await grantIt();
    // Another turn this attempt runs too: only its sequence tells it apart.
    const [asking] = await db
      .select({ status: turns.status, attemptId: turns.attemptId })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    const [other] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence: 2,
        message: "later",
        status: asking?.status ?? "running",
        attemptId: asking?.attemptId ?? null,
      })
      .returning({ id: turns.id });
    await db
      .update(permissionGrants)
      .set({ turnId: other?.id ?? -1 })
      .where(eq(permissionGrants.requestId, requestId));
    expect(await check("grant")).toEqual({ allowed: false });
  });

  // The turn still runs after the interrupt: the worker has not heard of it.
  const interrupt = async (sessionId: string) => {
    const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: OWNER,
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      targetTurnId: "1",
    });
    expect(accepted.outcome).toBe("accepted");
  };

  test("a turn with an interrupt waiting on it makes no call on a grant", async () => {
    const { sessionId, check, grantIt } = await allowedRequest();
    await grantIt();
    expect(await check("grant")).toEqual({ allowed: true });
    await interrupt(sessionId);
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("a turn with an interrupt waiting on it makes no call on a session allow", async () => {
    const { sessionId, check } = await allowedRequest("session");
    expect(await check("session")).toEqual({ allowed: true });
    await interrupt(sessionId);
    expect(await check("session")).toEqual({ allowed: false });
  });

  test("a parked allow kept for the session covers nothing before its grant is written", async () => {
    const { requestId, check } = await allowedRequest("session");
    expect(await check("session")).toEqual({ allowed: true });
    await db
      .update(pendingRequests)
      .set({ parkedAt: new Date() })
      .where(eq(pendingRequests.requestId, requestId));
    expect(await check("session")).toEqual({ allowed: false });
  });

  test("a grant whose turn is over allows nothing, though its report has not come", async () => {
    const { sessionId, check, grantIt } = await allowedRequest();
    await grantIt();
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    expect(await check("grant")).toEqual({ allowed: false });
  });

  test("a session allow whose turn is over allows nothing", async () => {
    const { sessionId, check } = await allowedRequest("session");
    expect(await check("session")).toEqual({ allowed: true });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    expect(await check("session")).toEqual({ allowed: false });
  });

  test("a parked allow kept for the session covers later calls only once its grant was spent", async () => {
    const { requestId, check, grantIt } = await allowedRequest("session");
    await grantIt();
    // Its grant not spent yet, or its spending not on record yet.
    expect(await check("session")).toEqual({ allowed: false });
    // What a grant_unused report writes: settled, the grant left unspent.
    await db
      .update(pendingRequests)
      .set({ settledAt: new Date(), settledOutcome: "answered" })
      .where(eq(pendingRequests.requestId, requestId));
    expect(await check("session")).toEqual({ allowed: false });
    await db
      .update(permissionGrants)
      .set({ consumedAt: new Date() })
      .where(eq(permissionGrants.requestId, requestId));
    expect(await check("session")).toEqual({ allowed: true });
  });

  test("an older worker's session allow covers a call before its grant's report lands, unless the grant was given up", async () => {
    const { requestId, check, older, grantIt } =
      await allowedRequest("session");
    await grantIt();
    // The grant spent, its report not landed yet.
    expect(await older()).toEqual({ allowed: true });
    expect(await check("session")).toEqual({ allowed: false });
    // What a grant_unused report writes: settled, the grant left unspent.
    await db
      .update(pendingRequests)
      .set({ settledAt: new Date(), settledOutcome: "answered" })
      .where(eq(pendingRequests.requestId, requestId));
    expect(await older()).toEqual({ allowed: false });
  });

  test("a grant already spent, or never written, allows nothing", async () => {
    const { requestId, check, grantIt } = await allowedRequest();
    expect(await check("grant")).toEqual({ allowed: false });
    await grantIt();
    await db
      .update(permissionGrants)
      .set({ consumedAt: new Date() })
      .where(eq(permissionGrants.requestId, requestId));
    expect(await check("grant")).toEqual({ allowed: false });
  });
});

describe("a caller limit narrowed while the session runs", () => {
  const refused = {
    allowed: false,
    caller_limited: {
      dimension: "tool" as const,
      message:
        "A limit set on the people who use this agent does not allow this tool",
    },
  };

  test("an allow kept for the session no longer covers a call once the limit denies a tool it loads", async () => {
    const { check, limit } = await allowedRequest("session", {
      inWorkspace: true,
    });
    await limit(["Write"]);
    expect(await check("session")).toEqual({ allowed: true });
    await limit(["Bash"]);
    expect(await check("session")).toEqual(refused);
  });

  test("a grant is refused the same way", async () => {
    const { check, grantIt, limit } = await allowedRequest(undefined, {
      inWorkspace: true,
    });
    await grantIt();
    await limit(["Bash"]);
    expect(await check("grant")).toEqual(refused);
  });

  test("an allow the giver could no longer give is refused for the limit first", async () => {
    const { check, grantIt, giverIs, limit } = await allowedRequest(undefined, {
      inWorkspace: true,
    });
    await grantIt();
    await giverIs(STRANGER.subject);
    await limit(["Bash"]);
    expect(await check("grant")).toEqual(refused);
  });

  test("a limit set later on the channel the input came from reaches the turn", async () => {
    const { sessionId, check, limit } = await allowedRequest("session", {
      channelId: "C0OPS",
    });
    const [turn] = await db
      .select({ callerChannel: turns.callerChannel })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(turn?.callerChannel).toBe("C0OPS");
    await limit(["Bash"], "C0OTHER");
    expect(await check("session")).toEqual({ allowed: true });
    await limit(["Bash"], "C0OPS");
    expect(await check("session")).toEqual(refused);
  });

  test("a turn kept before every turn kept its channel is limited on its Slack message's channel", async () => {
    const { sessionId, check, limit } = await allowedRequest("session", {
      inWorkspace: true,
    });
    await db
      .update(turns)
      .set({
        callerChannel: null,
        slackMessage: {
          ts: "1792800000.000100",
          team_id: "T0A1",
          permalink: null,
          thread_ts: null,
          channel_id: "C0OLD",
        },
      })
      .where(eq(turns.sessionId, sessionId));
    await limit(["Bash"], "C0OLD");
    expect(await check("session")).toEqual(refused);
  });

  test("a push follow-up is limited on the channel of the turn that pushed", async () => {
    const { sessionId, check, limit } = await allowedRequest("session", {
      channelId: "C0OPS",
    });
    const [asked] = await db
      .select({
        kind: turns.requesterKind,
        id: turns.requesterId,
        auth: turns.requesterAuth,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    // The turn that pushed; its sequence does not matter here.
    await db.insert(turns).values({
      sessionId,
      sequence: 2,
      message: "push it",
      status: "completed",
      callerChannel: "C0OPS",
    });
    // What pushFollowUpRequester writes for the follow-up of that push.
    await db
      .update(turns)
      .set({
        callerChannel: null,
        requesterAuth: {
          method: "push_decision",
          push_request_id: crypto.randomUUID(),
          decision: "approve",
          root: {
            requester_kind: asked?.kind ?? null,
            requester_id: asked?.id ?? null,
            requester_auth: asked?.auth ?? null,
            via: [],
          },
          carried_from: { turn: "2", reason: "push_follow_up" },
        },
      })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    expect(await check("session")).toEqual({ allowed: true });
    await limit(["Bash"], "C0OPS");
    expect(await check("session")).toEqual(refused);
  });

  test("a limit widened again leaves the session's pinned limit as it was", async () => {
    const { sessionId, check, grantIt, limit } = await allowedRequest(
      undefined,
      { inWorkspace: true },
    );
    await grantIt();
    const pinned = async () =>
      (
        await db
          .select({ callerLimit: sessions.callerLimit })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.callerLimit;
    const before = await pinned();
    await limit(["Bash"]);
    expect(await check("grant")).toEqual(refused);
    await limit([]);
    expect(await check("grant")).toEqual({ allowed: true });
    expect(await pinned()).toEqual(before);
  });
});
