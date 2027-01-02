import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  PostSessionAnswerRequest,
  RegisterPendingRequest,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  SessionServiceError,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { pendingRequests, receipts, sessions } from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A request takes one answer. A second one is refused with 409
 * REQUEST_EXPIRED and changes nothing: the first answer stays, with its one
 * receipt, and only it reaches the worker.
 *
 * PGlite runs one transaction at a time, so no two answers overlap here. The
 * answers that do are in pending-requests.integration.test.ts ("answers
 * racing on one request record one, ...; the rest are REQUEST_EXPIRED").
 */

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: crypto.randomUUID(),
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

const QUESTION: Extract<
  RegisterPendingRequest["request"],
  { kind: "question" }
> = {
  kind: "question",
  questions: [
    {
      question_id: "q0",
      prompt: "Which environment?",
      options: [
        { option_id: "q0o0", label: "staging" },
        { option_id: "q0o1", label: "production" },
      ],
      multi_select: false,
      allow_free_text: false,
    },
  ],
};
const PERMISSION: RegisterPendingRequest["request"] = {
  kind: "permission",
  tool: "Bash",
  input: { command: "ls" },
};
const REMEMBERED_PERMISSION: RegisterPendingRequest["request"] = {
  ...PERMISSION,
  remember_offer: [{ tool_name: "Bash", rule_content: "ls:*" }],
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let owner: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  gateway = testWorkerGateway(db, CATALOG, {
    authorization: databasePolicy(db),
    pending: createPostgresWorkerPendingStore(db),
  });
});

afterEach(async () => {
  await client.close();
});

/** A session whose first turn has `request` open on its worker. */
async function askingSession(request: RegisterPendingRequest["request"]) {
  const { sessionId, principal, scope } = await claimedSession(
    db,
    gateway,
    owner,
  );
  const next = await gateway.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const turnScope = { ...scope, turn_id: next.input.turn_id };
  const requestId = `req_${crypto.randomUUID()}`;
  await gateway.registerPending(principal, {
    ...turnScope,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request,
  });
  const delivered = async () =>
    (
      await gateway.pendingControl(principal, {
        ...turnScope,
        answers_after: 0,
        settled: [],
      })
    ).answers.map((item) => item.answer);
  const askerLeaves = () =>
    gateway.release(principal, { ...scope, turn_id: null, reason: "replaced" });
  return { sessionId, requestId, delivered, askerLeaves };
}

function answer(sessionId: string, body: PostSessionAnswerRequest) {
  return createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).answer(owner, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body,
  });
}

const EXPIRED = { code: "REQUEST_EXPIRED", status: 409 } as const;

async function refusal(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      return {
        code: error.code,
        status: API_ERROR_DEFINITIONS[error.code].status,
      };
    }
    throw error;
  }
  throw new Error("expected the answer to be refused");
}

/**
 * What an answer may write, as the database holds it: the whole request row
 * (timestamps to the microsecond) and how many receipts, idempotency keys and
 * events the session has.
 */
async function written(sessionId: string, requestId: string) {
  const { rows } = await client.query(
    `SELECT
       (SELECT to_jsonb(p) FROM pending_requests p WHERE p.request_id = $2) AS request,
       (SELECT count(*)::int FROM receipts WHERE target_ref->>'session_id' = $1::text) AS receipts,
       (SELECT count(*)::int FROM idempotency_keys WHERE resource = $1::text) AS idempotency_keys,
       (SELECT count(*)::int FROM events WHERE session_id = $1::text::uuid) AS events`,
    [sessionId, requestId],
  );
  return rows[0];
}

async function stored(requestId: string) {
  const [row] = await db
    .select({
      answer: pendingRequests.answer,
      receiptId: pendingRequests.answerReceiptId,
      sequence: pendingRequests.answerSequence,
    })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  return row;
}

async function answerReceipts(requestId: string) {
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "answer"),
        sql`${receipts.targetRef}->>'request_id' = ${requestId}`,
      ),
    );
  return rows.map((row) => row.id);
}

const permissionAnswers = (requestId: string) =>
  [
    { request_id: requestId, kind: "permission", decision: "allow" },
    {
      request_id: requestId,
      kind: "permission",
      decision: "deny",
      reason: "Not now",
    },
  ] satisfies PostSessionAnswerRequest[];

const questionAnswers = (requestId: string) =>
  (["q0o0", "q0o1"] as const).map(
    (option): PostSessionAnswerRequest => ({
      request_id: requestId,
      kind: "question",
      answers: [{ question_id: "q0", selected_option_ids: [option] }],
    }),
  );

describe.each([
  ["a permission", PERMISSION, permissionAnswers],
  // The denial first: it keeps the allow for nobody, so an allow refused
  // after it has an empty place to leave its answerer in. The allow keeps
  // the rule for the session, so it has that place to fill too.
  [
    "a denied permission",
    REMEMBERED_PERMISSION,
    (requestId: string) =>
      [
        {
          request_id: requestId,
          kind: "permission",
          decision: "deny",
          reason: "Not now",
        },
        {
          request_id: requestId,
          kind: "permission",
          decision: "allow",
          remember: "session",
        },
      ] satisfies PostSessionAnswerRequest[],
  ],
  ["a question", QUESTION, questionAnswers],
] as const)("a second answer to %s", (_, request, bodies) => {
  // A denial stops its turn at once, and no worker is handed it.
  const stops = (body: PostSessionAnswerRequest) =>
    body.kind === "permission" && body.decision === "deny";
  test("after the first is REQUEST_EXPIRED, and the first answer stands alone", async () => {
    const { sessionId, requestId, delivered } = await askingSession(request);
    const [first, second] = bodies(requestId);
    if (first === undefined || second === undefined) throw new Error();
    const accepted = await answer(sessionId, first);
    expect(accepted.receipt_status).toBe(
      stops(first) ? "succeeded" : "accepted",
    );
    const before = await written(sessionId, requestId);

    expect(await refusal(answer(sessionId, second))).toEqual(EXPIRED);
    expect(await written(sessionId, requestId)).toEqual(before);
    expect(await stored(requestId)).toEqual({
      answer: first,
      receiptId: accepted.receipt_id,
      sequence: 1,
    });
    expect(await answerReceipts(requestId)).toEqual([accepted.receipt_id]);
    expect(await delivered()).toEqual(stops(first) ? [] : [first]);
  });

  test("sent together with the first, in whichever order they run, only one of the two is recorded", async () => {
    const { sessionId, requestId, delivered } = await askingSession(request);
    const sent = bodies(requestId);
    const results = await Promise.allSettled(
      sent.map((body) => answer(sessionId, body)),
    );
    const won = results.flatMap((result, index) =>
      result.status === "fulfilled" ? [{ index, ...result.value }] : [],
    );
    const lost = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(await refusal(Promise.reject(lost[0]))).toEqual(EXPIRED);
    const [winner] = won;
    const body = winner && sent[winner.index];
    if (winner === undefined || body === undefined) throw new Error();
    expect(await stored(requestId)).toEqual({
      answer: body,
      receiptId: winner.receipt_id,
      sequence: 1,
    });
    expect(await answerReceipts(requestId)).toEqual([winner.receipt_id]);
    expect(await delivered()).toEqual(stops(body) ? [] : [body]);
  });

  test("is REQUEST_EXPIRED, not REQUEST_STALE, once the asker has gone too", async () => {
    const { sessionId, requestId, askerLeaves } = await askingSession(request);
    const [first, second] = bodies(requestId);
    if (first === undefined || second === undefined) throw new Error();
    const accepted = await answer(sessionId, first);
    await askerLeaves();
    const before = await written(sessionId, requestId);

    expect(await refusal(answer(sessionId, second))).toEqual(EXPIRED);
    expect(await written(sessionId, requestId)).toEqual(before);
    expect((await stored(requestId))?.receiptId).toBe(accepted.receipt_id);
  });
});

describe("what the session lists of its requests", () => {
  const service = () =>
    createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    });
  const reasonOf = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: SessionServiceError) =>
        (error.details as { reason_code?: string } | null)?.reason_code,
    );

  test("an open one says what an allow for the session stops asking about", async () => {
    const { sessionId } = await askingSession(REMEMBERED_PERMISSION);
    const { items, settled } = await service().listPendingRequests(
      owner,
      sessionId,
    );
    expect(items).toEqual([
      expect.objectContaining({
        answerable: true,
        session_allow: [{ tool_name: "Bash", rule_content: "ls:*" }],
      }),
    ]);
    expect(settled).toBeUndefined();
  });

  test("a call auto mode refused offers no such allow", async () => {
    const { sessionId } = await askingSession({
      ...REMEMBERED_PERMISSION,
      classifier: { verdict: "blocked", reason: "it reaches outside" },
      classifier_limit: { kind: "in_a_row", count: 3, reason: "outside" },
    });
    const [item] = (await service().listPendingRequests(owner, sessionId))
      .items;
    expect(item).not.toHaveProperty("session_allow");
    expect(item).toMatchObject({
      classifier: { verdict: "blocked", reason: "it reaches outside" },
      classifier_limit: { kind: "in_a_row", count: 3, reason: "outside" },
    });
  });

  test.each([
    [
      REMEMBERED_PERMISSION,
      { decision: "allow" },
      "allowed",
      "already_allowed",
    ],
    [
      REMEMBERED_PERMISSION,
      { decision: "allow", remember: "session" },
      "allowed_session",
      "already_allowed_session",
    ],
    [REMEMBERED_PERMISSION, { decision: "deny" }, "denied", "already_denied"],
  ] as const)(
    "a decided one says how, who and when, and a later answer how it was decided: %#",
    async (request, decided, outcome, reason) => {
      const { sessionId, requestId } = await askingSession(request);
      await answer(sessionId, {
        request_id: requestId,
        kind: "permission",
        ...decided,
      });
      const { items, settled } = await service().listPendingRequests(
        owner,
        sessionId,
      );
      expect(items).toEqual([]);
      expect(settled).toEqual([
        {
          request: expect.objectContaining({
            request_id: requestId,
            answerable: false,
            input: { command: "ls" },
          }),
          outcome,
          decided_at: expect.any(String),
          decided_by: expect.objectContaining({ user_id: owner.actor?.userId }),
        },
      ]);
      expect(settled?.[0]?.request).not.toHaveProperty("session_allow");
      expect(
        await reasonOf(
          answer(sessionId, {
            request_id: requestId,
            kind: "permission",
            decision: "allow",
          }),
        ),
      ).toBe(reason);
    },
  );

  test("a session of no workspace has its decided ones listed too, by nobody it can name", async () => {
    const { sessionId, requestId } = await askingSession(PERMISSION);
    await answer(sessionId, {
      request_id: requestId,
      kind: "permission",
      decision: "allow",
    });
    await db
      .update(sessions)
      .set({ workspaceId: null })
      .where(eq(sessions.id, sessionId));
    const settled = await createPostgresPendingRequests(db).listSettled(
      owner.ownerId,
      sessionId,
    );
    expect(settled).toMatchObject([
      { request: { request_id: requestId }, outcome: "allowed" },
    ]);
    expect(settled?.[0]?.decided_by ?? null).toBeNull();
  });

  test("an answered question says what was picked and what was typed", async () => {
    const question = {
      ...QUESTION,
      questions: QUESTION.questions.map((item) => ({
        ...item,
        allow_free_text: true,
      })),
    };
    const { sessionId, requestId } = await askingSession(question);
    const typed = `typed ${crypto.randomUUID()}`;
    await answer(sessionId, {
      request_id: requestId,
      kind: "question",
      answers: [
        { question_id: "q0", selected_option_ids: ["q0o1"], free_text: typed },
      ],
    });
    const listed = await service().listPendingRequests(owner, sessionId);
    expect(listed.settled?.[0]).toMatchObject({
      outcome: "answered",
      answers: [
        {
          question_id: "q0",
          selected_option_ids: ["q0o1"],
          typed: true,
          text: typed,
        },
      ],
    });
    // The card, which Slack shows as well, only names it.
    expect(
      JSON.stringify(
        await createPostgresPendingRequests(db).displayOf(
          owner.ownerId,
          sessionId,
          requestId,
        ),
      ),
    ).not.toContain(typed);
  });

  test("someone who may not read the session is told none of it", async () => {
    const { sessionId, requestId } = await askingSession(PERMISSION);
    await answer(sessionId, {
      request_id: requestId,
      kind: "permission",
      decision: "allow",
    });
    const stranger = await newWorkspaceAdmin(db);
    await expect(
      service().listPendingRequests(stranger, sessionId),
    ).rejects.toBeInstanceOf(SessionServiceError);
    expect(
      await createPostgresPendingRequests(db).listSettled(
        stranger.ownerId,
        sessionId,
      ),
    ).toEqual([]);
  });
});
