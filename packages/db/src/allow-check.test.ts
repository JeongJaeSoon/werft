import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AllowCheckRequest } from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerFence,
  type WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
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
import { settleParkedDeliveries } from "./sessions/parked-group.ts";
import { standingRefusals } from "./sessions/standing-refusals.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { testWorkerGateway, workerOf } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { newWorkspaceAdmin, person } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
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
const HASH = approvalInputHash("Bash", { command: "git status" });

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let owner: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    authorization: databasePolicy(db),
  });
});

afterEach(async () => {
  await client.close();
});

/**
 * A session a workspace owner started with the workspace's agent, claimed;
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
 * the owner's own by default, or, `inWorkspace`, one of a workspace of its
 * own, whose agent's caller limits the test sets.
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
    folder,
  }: {
    /** Where the call was made, as a worker that says so names it. */
    folder?: string | null;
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
      ? owner
      : anotherAdminAnswers
        ? await person(db, workspace.workspaceId, "admin")
        : managingMemberAnswers
          ? await managingMember(workspace.workspaceId)
          : workspace.by;
  const { sessionId, principal, scope } =
    workspace ?? (await claimedSession(db, gateway, owner));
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
      ...(folder === undefined ? {} : { folder }),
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
  const authorization = databasePolicy(db);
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
  const check = (
    allow: AllowCheckRequest["allow"],
    inputHash = HASH,
    madeIn?: string | null,
  ) =>
    judging.allowCheck(principal, {
      ...(madeIn === undefined ? {} : { folder: madeIn }),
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
  // The worker says its run took the answer.
  const report = () =>
    judging.pendingControl(principal, {
      ...scope,
      answers_after: 0,
      settled: [
        {
          request_id: requestId,
          outcome: "answered",
          answer_result: "applied",
        },
      ],
    });
  const withdraw = (stale: Partial<WorkerFence> = {}, named = requestId) =>
    createPostgresWorkerPendingStore(db).withdrawAllowAtomic({
      fence: {
        sessionId,
        attemptId: scope.attempt_id,
        leaseEpoch: scope.lease_epoch,
        executionGeneration: scope.execution_generation,
        authRevision: scope.auth_revision,
        ...stale,
      },
      requestId: named,
    });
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
  // An agent manager's caller limit for everyone in the workspace, or in one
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
    report,
    withdraw,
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
    expect(row?.allowSubject).toEqual(subjectOf(owner.subject));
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
    expect(row?.allowSubject).toEqual(subjectOf(owner.subject));
    expect(row?.sessionAllowSubject).toEqual(subjectOf(owner.subject));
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

  test("an owner who answered and is no longer one allows nothing", async () => {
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

  describe("the policy's no on such an allow", () => {
    const stored = async (requestId: string) => {
      const [row] = await db
        .select({
          reason: pendingRequests.settledReason,
          outcome: pendingRequests.settledOutcome,
          sessionId: pendingRequests.sessionId,
          turnId: pendingRequests.turnId,
        })
        .from(pendingRequests)
        .where(eq(pendingRequests.requestId, requestId));
      if (!row) throw new Error("no request");
      return row;
    };
    const standing = async (requestId: string) => {
      const { sessionId, turnId } = await stored(requestId);
      return standingRefusals(db, { id: turnId, sessionId });
    };
    const settle = (requestId: string, reason: string | null) =>
      db
        .update(pendingRequests)
        .set({
          settledAt: new Date(),
          settledOutcome: "answered",
          settledReason: reason,
        })
        .where(eq(pendingRequests.requestId, requestId));
    const promote = (caller: Caller) =>
      db
        .update(memberships)
        .set({ role: "admin" })
        .where(eq(memberships.userId, caller.actor?.userId ?? ""));
    const withdrawn = [{ input_hash: HASH, outcome: "withdrawn" as const }];
    const byAnotherAdmin = { anotherAdminAnswers: true, refusedCall: true };

    test.each(["grant", "answer"] as const)(
      "stands as a refusal though asked again, its giver an owner once more (%s)",
      async (way) => {
        const { by, check, grantIt, answered, requestId } =
          await allowedRequest(undefined, byAnotherAdmin);
        await grantIt();
        await demote(by);
        const no = async () =>
          way === "grant"
            ? expect(await check("grant")).toEqual({ allowed: false })
            : expect(await answered()).toMatchObject({ decision: "deny" });
        await no();
        expect(await stored(requestId)).toMatchObject({
          reason: "allow_refused",
          outcome: null,
        });
        expect(await standing(requestId)).toEqual(withdrawn);
        await no();
        await promote(by);
        await no();
        expect(await standing(requestId)).toEqual(withdrawn);
      },
    );

    test("is not written while the giver may approve, nor for an ordinary card's allow", async () => {
      const allowed = await allowedRequest(undefined, byAnotherAdmin);
      await allowed.grantIt();
      await allowed.check("grant");
      await allowed.answered();
      expect((await stored(allowed.requestId)).reason).toBeNull();

      const ordinary = await allowedRequest(undefined, {
        anotherAdminAnswers: true,
      });
      await ordinary.grantIt();
      await demote(ordinary.by);
      expect(await ordinary.check("grant")).toEqual({ allowed: false });
      expect((await stored(ordinary.requestId)).reason).toBeNull();
      expect(await standing(ordinary.requestId)).toBeUndefined();
    });

    test.each([
      ["an allow already spent", null, true],
      ["a request settled before", null, false],
      ["a request that ended for another reason", "interrupt", false],
    ] as const)("leaves %s as it was", async (_, reason, spent) => {
      const { requestId, withdraw, grantIt } = await allowedRequest(
        undefined,
        byAnotherAdmin,
      );
      await grantIt();
      if (spent) {
        await db
          .update(permissionGrants)
          .set({ consumedAt: new Date() })
          .where(eq(permissionGrants.requestId, requestId));
      } else {
        await settle(requestId, reason);
      }
      const before = await stored(requestId);
      expect(await withdraw()).toEqual({ outcome: "ok" });
      expect(await stored(requestId)).toEqual(before);
      expect(await standing(requestId)).toBeUndefined();
    });

    // Each case differs from an allow it is written on in one thing only.
    test.each([
      ["an ordinary card's allow", { refusedCall: false }],
      ["a denial", { decision: "deny" as const }],
    ])("is not written on %s", async (_, differs) => {
      const { requestId, withdraw } = await allowedRequest(undefined, {
        ...byAnotherAdmin,
        ...differs,
      });
      const { reason } = await stored(requestId);
      expect(await withdraw()).toEqual({ outcome: "ok" });
      expect((await stored(requestId)).reason).toBe(reason);
    });

    test("is not written over a reason the request has already", async () => {
      const { requestId, withdraw } = await allowedRequest(
        undefined,
        byAnotherAdmin,
      );
      await db
        .update(pendingRequests)
        .set({ settledReason: "interrupt" })
        .where(eq(pendingRequests.requestId, requestId));
      expect(await withdraw()).toEqual({ outcome: "ok" });
      expect((await stored(requestId)).reason).toBe("interrupt");
    });

    test("is not written by another session's worker, nor kept off by another request's spent grant", async () => {
      const own = await allowedRequest(undefined, byAnotherAdmin);
      const other = await allowedRequest(undefined, byAnotherAdmin);
      expect(await own.withdraw({}, other.requestId)).toEqual({
        outcome: "ok",
      });
      expect((await stored(other.requestId)).reason).toBeNull();
      await own.grantIt();
      await db.update(permissionGrants).set({ consumedAt: new Date() });
      await other.withdraw();
      expect((await stored(other.requestId)).reason).toBe("allow_refused");
    });

    test("outlives the worker's report of the denial it became", async () => {
      const { by, answered, requestId, report } = await allowedRequest(
        undefined,
        byAnotherAdmin,
      );
      await demote(by);
      await answered();
      await report();
      expect(await stored(requestId)).toMatchObject({
        reason: "allow_refused",
        outcome: "answered",
      });
      expect(await standing(requestId)).toEqual(withdrawn);
    });

    test("model check: in every order of withdrawing and settling, the first one stands", async () => {
      const { check, requestId, report, withdraw, grantIt } =
        await allowedRequest(undefined, byAnotherAdmin);
      const carried = (outcome: "grant_consumed" | "grant_unused") =>
        db.transaction(async (tx) =>
          settleParkedDeliveries(tx, {
            rows: await tx
              .select()
              .from(pendingRequests)
              .where(eq(pendingRequests.requestId, requestId)),
            delivered: [{ request_id: requestId, outcome }],
            at: new Date(),
          }),
        );
      const steps = {
        withdraw: () => withdraw(),
        answered: () => report(),
        consumed: () => carried("grant_consumed"),
        unused: () => carried("grant_unused"),
      };
      const names = Object.keys(steps) as (keyof typeof steps)[];
      const orders = names.flatMap((a) =>
        names.flatMap((b) => names.map((c) => [a, b, c] as const)),
      );
      for (const order of orders) {
        await db
          .delete(permissionGrants)
          .where(eq(permissionGrants.requestId, requestId));
        await grantIt();
        await db
          .update(pendingRequests)
          .set({ settledAt: null, settledOutcome: null, settledReason: null })
          .where(eq(pendingRequests.requestId, requestId));
        for (const [index, step] of order.entries()) {
          await steps[step]();
          const done = order.slice(0, index + 1);
          const at = `${done.join(" > ")}: `;
          const gone = done[0] === "withdraw";
          const settled = done.some((name) => name !== "withdraw");
          const { reason, outcome } = await stored(requestId);
          expect(`${at}${reason} ${outcome}`).toBe(
            `${at}${gone ? "allow_refused" : null} ${settled ? "answered" : null}`,
          );
          expect([at, await standing(requestId)]).toEqual([
            at,
            gone ? withdrawn : undefined,
          ]);
          expect([at, await check("grant")]).toEqual([at, { allowed: false }]);
        }
      }
    }, 30_000);

    test("is refused to an attempt that no longer holds the session", async () => {
      const { requestId, withdraw } = await allowedRequest(
        undefined,
        byAnotherAdmin,
      );
      expect(await withdraw({ leaseEpoch: 99 })).toEqual({
        outcome: "stale_epoch",
      });
      expect((await stored(requestId)).reason).toBeNull();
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

  test("a grant allows the call only in the folder its person was shown; one for a place outside the workspace, nowhere", async () => {
    const shown = await allowedRequest(undefined, { folder: "api" });
    await shown.grantIt();
    for (const madeIn of ["web", ".", null, undefined]) {
      expect(await shown.check("grant", HASH, madeIn)).toEqual({
        allowed: false,
      });
    }
    expect(await shown.check("grant", HASH, "api")).toEqual({ allowed: true });

    const outside = await allowedRequest(undefined, { folder: null });
    await outside.grantIt();
    expect(await outside.check("grant", HASH, null)).toEqual({
      allowed: false,
    });

    // Kept for the session, the allow is of its rules, wherever the call is.
    const kept = await allowedRequest("session", { folder: "api" });
    await kept.grantIt();
    expect(await kept.check("grant", HASH, "web")).toEqual({ allowed: true });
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
      principal: owner,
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

  test("in a routine's run, an allow covers the one call it was given for and is never kept for the session", async () => {
    const run = async (remember?: "session") => {
      const allowed = await allowedRequest(remember, { inWorkspace: true });
      await db
        .update(turns)
        .set({
          actorId: null,
          requesterKind: "routine",
          requesterId: crypto.randomUUID(),
          requesterAuth: { method: "routine", slack_user_kind: "member" },
        })
        .where(eq(turns.sessionId, allowed.sessionId));
      return allowed;
    };
    const once = await run();
    await once.grantIt();
    expect(await once.check("grant")).toEqual({ allowed: true });
    expect(
      await once.check("grant", approvalInputHash("Bash", { command: "ls" })),
    ).toEqual({ allowed: false });
    await db
      .update(permissionGrants)
      .set({ consumedAt: new Date() })
      .where(eq(permissionGrants.requestId, once.requestId));
    expect(await once.check("grant")).toEqual({ allowed: false });

    const kept = await run("session");
    expect(await kept.check("session")).toEqual({ allowed: false });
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
