import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  appendEventsRequestSchema,
  type PermissionGrant,
  type PostSessionAnswerRequest,
  type RegisterPendingRequest,
  type ToolDecisionReport,
  type WorkerCapabilities,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  expireParkedGroups,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  checkpoints,
  pendingRequests,
  queueMessages,
  sessions,
  toolCallAudits,
  turns,
} from "./schema.ts";
import { testWorkerGateway, workerOf } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A call auto mode refused and a person allowed once: the run makes the same
 * call again under a new id, and no grant row stands for it. The audit grounds
 * that one call in the request; anything else stays unverified. Also what the
 * trail holds of a call a park cut, whatever the person then answered.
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
const CALL_HASH = approvalInputHash("Bash", { command: "ls" });
const OTHER_HASH = "d".repeat(64);
const INPUT_SHA = "a".repeat(64);
const REFUSED = { verdict: "blocked", reason: "Reads outside the repository" };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let service: ReturnType<typeof createPendingRequestService>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
  });
  service = createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  });
});

afterEach(async () => {
  await client.close();
});

type Running = Awaited<ReturnType<typeof running>>;

async function running() {
  const owner = await newWorkspaceAdmin(db);
  return delivered(owner, await claimedSession(db, gateway, owner));
}

// The worker's next input taken: the turn it now runs.
async function delivered(
  owner: Caller,
  worker: Awaited<ReturnType<typeof claimedSession>>,
) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope: WorkerScope & { turn_id: string } = {
    ...worker.scope,
    turn_id: next.input.turn_id,
  };
  const [turn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, worker.sessionId),
        eq(turns.sequence, Number(next.input.turn_id)),
      ),
    );
  if (!turn) throw new Error("no turn row");
  return { ...worker, owner, scope, turnRowId: turn.id, sequence: 0 };
}

async function ask(
  run: Running,
  options: {
    classifier?: boolean;
    answer?: "allow" | "deny";
    attemptId?: string;
    expired?: boolean;
  } = {},
): Promise<string> {
  const requestId = `req_${crypto.randomUUID()}`;
  await db.insert(pendingRequests).values({
    requestId,
    sessionId: run.sessionId,
    turnId: run.turnRowId,
    attemptId: options.attemptId ?? run.scope.attempt_id,
    kind: "permission",
    payload: {
      kind: "permission",
      tool: "Bash",
      input: { command: "ls ~/.ssh" },
      ...(options.classifier === false ? {} : { classifier: REFUSED }),
    },
    inputHash: CALL_HASH,
    expiresAt: new Date(Date.now() + (options.expired ? -1_000 : 600_000)),
    tool: "Bash",
    toolUseId: "toolu_refused",
    ...(options.answer === undefined
      ? {}
      : {
          answer: { decision: options.answer },
          answeredAt: new Date(),
          resolvedAt: new Date(),
          answeredBy: { kind: "user", user_id: crypto.randomUUID() },
          answerSurface: "web",
          answerDecisionId: crypto.randomUUID(),
        }),
  });
  return requestId;
}

const again = (
  requestId: string,
  toolUseId = "toolu_again",
  overrides: Partial<ToolDecisionReport> = {},
): ToolDecisionReport => ({
  call_key: `t:${toolUseId}`,
  tool_name: "Bash",
  tool_use_id: toolUseId,
  input_sha256: INPUT_SHA,
  input_bytes: 21,
  decision: "allow",
  basis: "approval",
  pending_request_id: requestId,
  approval_input_hash: CALL_HASH,
  ...overrides,
});

async function append(run: Running, decisions: ToolDecisionReport[]) {
  run.sequence += 1;
  await gateway.appendEvents(
    run.principal,
    appendEventsRequestSchema.parse({
      ...run.scope,
      batch_key: `${run.scope.attempt_id}:${run.sequence}-${run.sequence}`,
      events: [
        {
          event: "status",
          data: { phase: "running" },
          occurred_at: "2026-01-01T00:00:00.000Z",
          source_sequence: run.sequence,
        },
      ],
      tool_decisions: decisions,
    }),
  );
}

async function audits(run: Running) {
  const rows = await db
    .select()
    .from(toolCallAudits)
    .where(
      and(
        eq(toolCallAudits.sessionId, run.sessionId),
        eq(toolCallAudits.phase, "decided"),
      ),
    );
  return new Map(rows.map((row) => [row.callKey, row]));
}

const UNVERIFIED = {
  decision: "unknown",
  basis: "approval_unverified",
  pendingRequestId: null,
  answeredBy: null,
};

describe("the call a person let through after auto mode refused it", () => {
  test("is recorded as allowed by the person, with the request they answered", async () => {
    const run = await running();
    const requestId = await ask(run, { answer: "allow" });
    await append(run, [again(requestId)]);
    const [request] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    const row = (await audits(run)).get("t:toolu_again");
    expect(row).toMatchObject({
      decision: "allow",
      basis: "approval",
      pendingRequestId: requestId,
      answerSurface: "web",
      answerDecisionId: request?.answerDecisionId,
    });
    expect(row?.answeredBy).toEqual(request?.answeredBy ?? null);
  });

  test("a later call of it is not: the allow covers one call", async () => {
    const run = await running();
    const requestId = await ask(run, { answer: "allow" });
    await append(run, [again(requestId)]);
    await append(run, [again(requestId, "toolu_third")]);
    const together = await ask(run, { answer: "allow" });
    await append(run, [again(together, "toolu_a"), again(together, "toolu_b")]);
    const rows = await audits(run);
    expect(rows.get("t:toolu_again")?.basis).toBe("approval");
    expect(rows.get("t:toolu_third")).toMatchObject(UNVERIFIED);
    expect(
      [rows.get("t:toolu_a")?.basis, rows.get("t:toolu_b")?.basis].sort(),
    ).toEqual(["approval", "approval_unverified"]);
  });

  test("a denial or an expiry grounds no allow", async () => {
    const run = await running();
    const denied = await ask(run, { answer: "deny" });
    const expired = await ask(run, { expired: true });
    const open = await ask(run);
    await append(run, [
      again(denied, "toolu_denied"),
      again(expired, "toolu_expired"),
      again(open, "toolu_open"),
    ]);
    const rows = await audits(run);
    for (const key of ["t:toolu_denied", "t:toolu_expired", "t:toolu_open"]) {
      expect(rows.get(key)).toMatchObject(UNVERIFIED);
    }
  });

  test("the link holds only for the same arguments, the same run and a refused call", async () => {
    const run = await running();
    const changed = await ask(run, { answer: "allow" });
    const elsewhere = await ask(run, {
      answer: "allow",
      attemptId: "att_another_run",
    });
    const ordinary = await ask(run, { answer: "allow", classifier: false });
    await append(run, [
      again(changed, "toolu_changed", { approval_input_hash: OTHER_HASH }),
      again(elsewhere, "toolu_elsewhere"),
      again(ordinary, "toolu_ordinary"),
    ]);
    const rows = await audits(run);
    for (const key of [
      "t:toolu_changed",
      "t:toolu_elsewhere",
      "t:toolu_ordinary",
    ]) {
      expect(rows.get(key)).toMatchObject(UNVERIFIED);
    }
  });
});

async function register(
  run: Running,
  request: RegisterPendingRequest["request"],
  inputHash = CALL_HASH,
  announce?: RegisterPendingRequest["announce"],
): Promise<string> {
  const requestId = `req_${crypto.randomUUID()}`;
  await gateway.registerPending(run.principal, {
    ...run.scope,
    request_id: requestId,
    input_hash: inputHash,
    request,
    ...(announce === undefined ? {} : { announce }),
  });
  return requestId;
}

function answer(
  run: Running,
  body: Omit<PostSessionAnswerRequest & { kind: "permission" }, "kind">,
) {
  return service.answer(run.owner, run.sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { kind: "permission", ...body },
  });
}

describe("calls their worker cut as the turn stopped", () => {
  const LIST = {
    kind: "permission",
    tool: "Bash",
    input: { command: "ls" },
  } as const;
  const asked = (run: Running, toolUseId: string) =>
    register(run, LIST, CALL_HASH, { tool_use_id: toolUseId, tool: "Bash" });
  const cut = (requestId: string, toolUseId: string) =>
    again(requestId, toolUseId, {
      decision: "deny",
      basis: "approval_cancelled",
    });

  test("the one a person denied is recorded as denied by them, one beside it as cancelled, and a resend changes neither", async () => {
    const run = await running();
    const denied = await asked(run, "toolu_denied");
    const beside = await asked(run, "toolu_beside");
    await answer(run, { request_id: beside, decision: "allow" });
    await answer(run, { request_id: denied, decision: "deny" });
    const reports = [cut(denied, "toolu_denied"), cut(beside, "toolu_beside")];
    await append(run, reports);
    const rows = await audits(run);
    expect(rows.get("t:toolu_denied")).toMatchObject({
      decision: "deny",
      basis: "approval_denied",
      pendingRequestId: denied,
      answeredBy: { actor_user_id: run.owner.actor?.userId },
    });
    expect(rows.get("t:toolu_beside")).toMatchObject({
      decision: "deny",
      basis: "approval_cancelled",
      pendingRequestId: beside,
      answeredBy: null,
    });
    await append(run, reports);
    expect(await audits(run)).toEqual(rows);
  });

  test("one a person stopped is recorded as cancelled, not as denied", async () => {
    const run = await running();
    const requestId = await asked(run, "toolu_stopped");
    await db
      .update(pendingRequests)
      .set({
        resolvedAt: sql`now()`,
        settledAt: sql`now()`,
        settledOutcome: "cancelled",
      })
      .where(eq(pendingRequests.requestId, requestId));
    await append(run, [cut(requestId, "toolu_stopped")]);
    expect((await audits(run)).get("t:toolu_stopped")).toMatchObject({
      basis: "approval_cancelled",
      answeredBy: null,
    });
  });
});

// A park as finalize commits it, then the execution goes.
async function park(run: Running, requestIds: string[]) {
  const [turn] = await db
    .update(turns)
    .set({
      status: "interrupted",
      endedAt: sql`now()`,
      terminalReason: "input_wait_parked",
    })
    .where(eq(turns.id, run.turnRowId))
    .returning({ id: turns.id });
  if (!turn) throw new Error("no turn");
  await db
    .update(pendingRequests)
    .set({ parkedAt: sql`now()` })
    .where(inArray(pendingRequests.requestId, requestIds));
  await db.delete(queueMessages).where(eq(queueMessages.turnId, turn.id));
  await db.insert(checkpoints).values({
    sessionId: run.sessionId,
    revision: 0,
    manifestRef: `manifests/${run.sessionId}/0`,
    manifestSha256: "c".repeat(64),
    parentRevision: null,
    turnId: turn.id,
  });
  await db
    .update(sessions)
    .set({ checkpointRevision: 0 })
    .where(eq(sessions.id, run.sessionId));
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: run.executionId,
    now: new Date(),
  });
  await db
    .update(sessions)
    .set({
      admissionState: "paused",
      status: "idle",
      pauseReason: "awaiting_input",
    })
    .where(eq(sessions.id, run.sessionId));
}

// The next worker's claim of a session whose park closed.
async function claimAgain(
  sessionId: string,
  capabilities: WorkerCapabilities = { grant_policy: true },
) {
  const { executionId, generation, nonce } = await launchSession(db, {
    sessionId,
  });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      capabilities,
      execution_id: executionId,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce },
    },
  );
  const worker = workerOf(claimed, executionId);
  if (claimed.restore !== null) {
    await gateway.ready(worker.principal, {
      ...worker.scope,
      restored_revision: claimed.restore.revision,
    });
  }
  return { claimed, worker };
}

describe("a call a park cut", () => {
  const PLAIN = {
    kind: "permission",
    tool: "Bash",
    input: { command: "ls" },
  } as const;

  const REFUSED = {
    ...PLAIN,
    classifier: { verdict: "blocked", reason: "Lists every file" },
  } as const;

  async function parked(request: typeof PLAIN | typeof REFUSED = PLAIN) {
    const run = await running();
    // Announced as a worker does, which is what writes the asked row.
    const requestId = await register(run, request, CALL_HASH, {
      tool_use_id: "toolu_cut",
      tool: "Bash",
    });
    await park(run, [requestId]);
    return { run, requestId };
  }

  // Every row of the session's trail: turn, phase, basis, request.
  async function trail(sessionId: string) {
    const rows = await db
      .select()
      .from(toolCallAudits)
      .where(eq(toolCallAudits.sessionId, sessionId))
      .orderBy(toolCallAudits.turnId, toolCallAudits.phase);
    return rows.map((row) => [
      row.turnId,
      row.phase,
      row.basis,
      row.pendingRequestId,
    ]);
  }

  async function requestRow(requestId: string) {
    const [row] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    return row;
  }

  test("a parked allow is audited on the call the resumed turn makes, for a call auto mode refused as for any; the cut call keeps only its asked row", async () => {
    for (const request of [PLAIN, REFUSED]) {
      const { run, requestId } = await parked(request);
      await answer(run, { request_id: requestId, decision: "allow" });
      // The test caller is an API key; a web answer also names its user.
      await db
        .update(pendingRequests)
        .set({ answeredBy: { kind: "user", user_id: crypto.randomUUID() } })
        .where(eq(pendingRequests.requestId, requestId));
      const { worker } = await claimAgain(run.sessionId, {
        grant_policy: true,
        classifier_approval: true,
        classifier_park: true,
      });
      const resumed = await delivered(run.owner, {
        sessionId: run.sessionId,
        ...worker,
      });
      await append(resumed, [again(requestId, "toolu_resumed")]);
      expect(await trail(run.sessionId)).toEqual([
        [1, "asked", "approval_asked", requestId],
        [2, "decided", "approval", requestId],
      ]);
    }
  });

  test("after a parked deny or expiry the cut call has no decided row, and the request keeps what came of it", async () => {
    const denied = await parked();
    await answer(denied.run, {
      request_id: denied.requestId,
      decision: "deny",
    });
    const lapsed = await parked();
    await db
      .update(pendingRequests)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(pendingRequests.requestId, lapsed.requestId));
    await expireParkedGroups(db, { limit: 100, dryRun: false });
    for (const { run, requestId } of [denied, lapsed]) {
      expect(await trail(run.sessionId)).toEqual([
        [1, "asked", "approval_asked", requestId],
      ]);
    }
    expect(await requestRow(denied.requestId)).toMatchObject({
      answer: { decision: "deny" },
      answeredAt: expect.any(Date),
      answerSurface: "web",
    });
    expect(await requestRow(lapsed.requestId)).toMatchObject({
      answer: null,
      settledOutcome: "expired",
    });
  });
});

describe("who asked for the turn a judgment was made in", () => {
  // A turn from before the requester was recorded has none.
  test.each(["user", "routine", "agent", null])(
    "is the turn's own on its asked and decided rows: %s",
    async (kind) => {
      const run = await running();
      const id = kind === null ? null : crypto.randomUUID();
      await db
        .update(turns)
        .set({ requesterKind: kind, requesterId: id })
        .where(eq(turns.id, run.turnRowId));
      await register(
        run,
        { kind: "permission", tool: "Bash", input: { command: "ls" } },
        CALL_HASH,
        { tool_use_id: "toolu_asked", tool: "Bash" },
      );
      await append(run, [
        {
          call_key: "t:toolu_done",
          tool_name: "Bash",
          tool_use_id: "toolu_done",
          input_sha256: INPUT_SHA,
          input_bytes: 21,
          decision: "allow",
          basis: "trusted_tool",
        },
      ]);
      const rows = await db
        .select({
          phase: toolCallAudits.phase,
          requesterKind: toolCallAudits.requesterKind,
          requesterId: toolCallAudits.requesterId,
        })
        .from(toolCallAudits)
        .where(eq(toolCallAudits.sessionId, run.sessionId))
        .orderBy(toolCallAudits.phase);
      expect(rows).toEqual([
        { phase: "asked", requesterKind: kind, requesterId: id },
        { phase: "decided", requesterKind: kind, requesterId: id },
      ]);
    },
  );
});

describe("allows a resumed turn or another session may not use", () => {
  test("a parked allow of a refused call is handed only to a resumed turn whose worker parks such calls, marked as one", async () => {
    const parkedPair = async () => {
      const run = await running();
      const refused = await register(run, {
        kind: "permission",
        tool: "Bash",
        input: { command: "ls ~/.ssh" },
        classifier: { verdict: "blocked", reason: "Reads outside the repo" },
      });
      const plain = await register(
        run,
        { kind: "permission", tool: "Bash", input: { command: "ls" } },
        OTHER_HASH,
      );
      await park(run, [refused, plain]);
      await answer(run, { request_id: refused, decision: "allow" });
      await answer(run, { request_id: plain, decision: "allow" });
      return { run, refused, plain };
    };
    const marks = (grants: readonly PermissionGrant[] = []) =>
      new Map(
        grants.map((grant) => [grant.request_id, grant.refused_call ?? false]),
      );

    const older = await parkedPair();
    expect(
      marks((await claimAgain(older.run.sessionId)).claimed.grants),
    ).toEqual(new Map([[older.plain, false]]));
    const newer = await parkedPair();
    const { claimed } = await claimAgain(newer.run.sessionId, {
      grant_policy: true,
      classifier_approval: true,
      classifier_park: true,
    });
    expect(marks(claimed.grants)).toEqual(
      new Map([
        [newer.refused, true],
        [newer.plain, false],
      ]),
    );
  });

  test("a parked allow is handed with the folder its person was shown; one that names none, or kept for the session, goes as before", async () => {
    const run = await running();
    const bash = (command: string) => ({
      kind: "permission" as const,
      tool: "Bash",
      input: { command },
    });
    const shown = await register(run, { ...bash("ls"), folder: "api" });
    const unsaid = await register(run, bash("pwd"), OTHER_HASH);
    const whole = await register(
      run,
      {
        kind: "permission",
        tool: "Read",
        input: { file_path: "/etc/hosts" },
        folder: "api",
      },
      "e".repeat(64),
    );
    const kept = await register(
      run,
      {
        ...bash("git status"),
        folder: "api",
        remember_offer: [{ tool_name: "Bash", rule_content: "git status:*" }],
      },
      "f".repeat(64),
    );
    const all = [shown, unsaid, whole, kept];
    await park(run, all);
    for (const request_id of all) {
      await answer(run, {
        request_id,
        decision: "allow",
        ...(request_id === kept ? { remember: "session" as const } : {}),
      });
    }
    const folders = async (capabilities: WorkerCapabilities) =>
      new Map(
        (await claimAgain(run.sessionId, capabilities)).claimed.grants?.map(
          (grant) => [grant.request_id, grant.folder],
        ),
      );
    const others = [unsaid, whole, kept].map(
      (id) => [id, undefined] as [string, undefined],
    );
    expect(await folders({ grant_policy: true, grant_folder: true })).toEqual(
      new Map([[shown, "api"], ...others]),
    );
  });

  test("an allow kept for one session covers no call of another", async () => {
    const offer = [{ tool_name: "Bash", rule_content: "git status:*" }];
    const mine = await running();
    const other = await running();
    const requestId = await register(mine, {
      kind: "permission",
      tool: "Bash",
      input: { command: "git status" },
      remember_offer: offer,
    });
    await answer(mine, {
      request_id: requestId,
      decision: "allow",
      remember: "session",
    });
    const store = createPostgresWorkerPendingStore(db);
    const check = (run: Running) =>
      store.sessionAllowAtomic({
        fence: {
          sessionId: run.scope.session_id,
          attemptId: run.scope.attempt_id,
          leaseEpoch: run.scope.lease_epoch,
          executionGeneration: run.scope.execution_generation,
          authRevision: run.scope.auth_revision,
        },
        grantRequestId: requestId,
        turnId: run.scope.turn_id,
        allow: "session",
        inputHash: CALL_HASH,
      });
    expect(await check(mine)).toMatchObject({
      outcome: "ok",
      grant: { subject: expect.anything() },
    });
    expect(await check(other)).toEqual({ outcome: "ok", grant: null });
  });
});
