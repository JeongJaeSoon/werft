import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  PostSessionAnswerRequest,
  RegisterPendingRequest,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  SessionServiceError,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { pendingRequests, receipts } from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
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

const OWNER_ID = crypto.randomUUID();
const OWNER = testCaller(OWNER_ID);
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

const QUESTION: RegisterPendingRequest["request"] = {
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

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG, {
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
    OWNER,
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

function answer(
  sessionId: string,
  body: PostSessionAnswerRequest,
  caller: typeof OWNER = OWNER,
) {
  return createPendingRequestService({
    authorization: createAuthorizationPolicy(),
    store: createPostgresPendingRequests(db),
  }).answer(caller, sessionId, {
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
  test("after the first is REQUEST_EXPIRED, and the first answer stands alone", async () => {
    const { sessionId, requestId, delivered } = await askingSession(request);
    const [first, second] = bodies(requestId);
    if (first === undefined || second === undefined) throw new Error();
    const accepted = await answer(sessionId, first);
    expect(accepted.receipt_status).toBe("accepted");
    const before = await written(sessionId, requestId);

    expect(await refusal(answer(sessionId, second))).toEqual(EXPIRED);
    expect(await written(sessionId, requestId)).toEqual(before);
    expect(await stored(requestId)).toEqual({
      answer: first,
      receiptId: accepted.receipt_id,
      sequence: 1,
    });
    expect(await answerReceipts(requestId)).toEqual([accepted.receipt_id]);
    expect(await delivered()).toEqual([first]);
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
    expect(await delivered()).toEqual([body]);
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

describe("a denial with no reason", () => {
  test("is recorded with who denied it and when", async () => {
    const { sessionId, requestId } = await askingSession(PERMISSION);
    const before = Date.now();
    const denier = {
      ...OWNER,
      actor: {
        principal: { kind: "user", id: OWNER_ID },
        userId: OWNER_ID,
        workspaceId: null,
        apiKeyId: null,
      },
    } as unknown as typeof OWNER;
    await answer(
      sessionId,
      { request_id: requestId, kind: "permission", decision: "deny" },
      denier,
    );

    const [row] = await db
      .select({
        answer: pendingRequests.answer,
        answeredBy: pendingRequests.answeredBy,
        answeredAt: pendingRequests.answeredAt,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row?.answer).toEqual({
      request_id: requestId,
      kind: "permission",
      decision: "deny",
    });
    expect(row?.answeredBy).toMatchObject({ actor_user_id: OWNER_ID });
    expect(row?.answeredAt?.getTime()).toBeGreaterThanOrEqual(before);
  });
});
