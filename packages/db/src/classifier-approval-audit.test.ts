import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  appendEventsRequestSchema,
  type PostSessionAnswerRequest,
  type RegisterPendingRequest,
  type ToolDecisionReport,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerUnitOfWork,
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
import { createPostgresWorkerPendingStore } from "./sessions/pending-control.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A call auto mode refused and a person allowed once: the run makes the same
 * call again under a new id, and no grant row stands for it. The audit grounds
 * that one call in the request; anything else stays unverified.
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
const CALL_HASH = "c".repeat(64);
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
    authorization: createAuthorizationPolicy(),
    store: createPostgresPendingRequests(db),
  });
});

afterEach(async () => {
  await client.close();
});

type Running = Awaited<ReturnType<typeof running>>;

async function running() {
  const owner = testCaller(crypto.randomUUID());
  const worker = await claimedSession(db, gateway, owner);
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

describe("the call a person let through after auto mode refused it", () => {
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

describe("allows a resumed turn or another session may not use", () => {
  async function register(
    run: Running,
    request: RegisterPendingRequest["request"],
    inputHash = CALL_HASH,
  ): Promise<string> {
    const requestId = `req_${crypto.randomUUID()}`;
    await gateway.registerPending(run.principal, {
      ...run.scope,
      request_id: requestId,
      input_hash: inputHash,
      request,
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

  test("a parked allow of a refused call is never handed to the resumed turn", async () => {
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
    // A park as finalize commits it, then the execution goes.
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
      .where(inArray(pendingRequests.requestId, [refused, plain]));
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
    await answer(run, { request_id: refused, decision: "allow" });
    await answer(run, { request_id: plain, decision: "allow" });

    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId: run.sessionId,
    });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        capabilities: { grant_policy: true },
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    expect(claimed.grants?.map((grant) => grant.request_id)).toEqual([plain]);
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
