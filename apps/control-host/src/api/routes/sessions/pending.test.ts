import { describe, expect, test } from "bun:test";
import {
  ANSWER_TEXT_MAX_BYTES,
  type ApiErrorCode,
  apiErrorResponseSchema,
  listAnswerablePendingRequestsResponseSchema,
  listPendingRequestsResponseSchema,
} from "@werft-ai/contracts";
import {
  type AnswerRequestInput,
  type AnswerRequestResult,
  type AuthorizationPolicy,
  type Caller,
  createAuthorizationPolicy,
  createPendingRequestService,
  type PendingRequestStore,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerPendingRoutes } from "./pending.ts";

const createApiApp = recordRouteErrors("routes/sessions/pending.test.ts");

const SESSION = "11111111-1111-4111-8111-111111111111";

// A signed-in person the store has no request place for is answerable by no
// one under the real policy; the routes that need one only ask what it says.
const allowing = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "ok",
    decision_id: "019a0000-0000-7000-8000-0000000000d2",
  }),
} as unknown as AuthorizationPolicy;

function app(
  overrides: Partial<PendingRequestStore> = {},
  authorization: AuthorizationPolicy = createAuthorizationPolicy(),
) {
  const service = createPendingRequestService({
    authorization,
    store: {
      confirmOf: async () => undefined,
      listOpen: async () => null,
      listStopCancelled: async () => [],
      listSettled: async () => [],
      listOpenAcross: async () => [],
      answerAtomic: async () => {
        throw new Error("not reached");
      },
      recordSelfApproval: async () => {
        throw new Error("not reached");
      },
      requestOutcome: async () => null,
      ...overrides,
    },
  });
  return createApiApp({
    registerRoutes: (router) => registerPendingRoutes(router, service),
  });
}

function answer(
  result: AnswerRequestResult,
  body: unknown = {
    request_id: "req_1",
    kind: "permission",
    action: "allow",
  },
  headers: Record<string, string> = { "Idempotency-Key": "key-1" },
) {
  const seen: AnswerRequestInput[] = [];
  const response = app(
    {
      answerAtomic: async (input) => {
        seen.push(input);
        return result;
      },
    },
    allowing,
  ).request(`/v1/sessions/${SESSION}/answers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: bearerFor("owner-a"),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { response, seen };
}

async function errorOf(response: Response | Promise<Response>) {
  const settled = await response;
  return {
    status: settled.status,
    code: apiErrorResponseSchema.parse(await settled.json()).error.code,
  };
}

describe("pending-request routes", () => {
  test("GET lists the owner's open requests", async () => {
    const response = await app({
      listOpen: async (ownerId, sessionId) =>
        ownerId === "owner-a" && sessionId === SESSION
          ? [
              {
                request_id: "req_1",
                kind: "permission",
                turn_id: "1",
                attempt_id: "att_1",
                tool: "Bash",
                input: { command: "ls" },
                created_at: "2026-09-23T00:00:00.000Z",
                expires_at: "2026-09-23T00:30:00.000Z",
              },
            ]
          : null,
    }).request(`/v1/sessions/${SESSION}/pending-requests`, {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(response.status).toBe(200);
    const body = listPendingRequestsResponseSchema.parse(await response.json());
    expect(body.items.map((item) => item.request_id)).toEqual(["req_1"]);
  });

  test("GET lists apart, unanswerable and with why, the requests an emergency stop of the agent cancelled", async () => {
    const request = (id: string) => ({
      request_id: id,
      kind: "question" as const,
      turn_id: "1",
      attempt_id: "att_1",
      questions: [
        {
          question_id: "q1",
          prompt: "Which branch?",
          options: [{ option_id: "o1", label: "main" }],
          multi_select: false,
          allow_free_text: false,
        },
      ],
      created_at: "2026-09-23T00:00:00.000Z",
      expires_at: "2026-09-23T00:30:00.000Z",
    });
    const asked: string[] = [];
    const response = await app({
      listOpen: async () => [request("req_open")],
      listSettled: async () => [],
      listStopCancelled: async (ownerId, sessionId) => {
        asked.push(`${ownerId} ${sessionId}`);
        return [
          {
            ...request("req_stopped"),
            closed_reason: "agent_emergency_stopped",
          },
          {
            ...request("req_workspace_stopped"),
            closed_reason: "workspace_emergency_stopped",
          },
        ];
      },
    }).request(`/v1/sessions/${SESSION}/pending-requests`, {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(response.status).toBe(200);
    const body = listPendingRequestsResponseSchema.parse(await response.json());
    expect(asked).toEqual([`owner-a ${SESSION}`]);
    expect(body.items.map((item) => item.request_id)).toEqual(["req_open"]);
    expect(body.items[0]?.closed_reason).toBeUndefined();
    expect(body.cancelled).toEqual([
      {
        ...request("req_stopped"),
        answerable: false,
        closed_reason: "agent_emergency_stopped",
      },
      {
        ...request("req_workspace_stopped"),
        answerable: false,
        closed_reason: "workspace_emergency_stopped",
      },
    ]);
  });

  test("GET /v1/pending-requests lists the owner's open requests with their session", async () => {
    const asked: [string, number][] = [];
    const response = await app(
      {
        listOpenAcross: async (ownerId, _viewer, limit) => {
          asked.push([ownerId, limit]);
          return [
            {
              sessionId: SESSION,
              sessionTitle: "Fix README",
              agentName: "docs",
              agentHidden: false,
              request: {
                request_id: "req_1",
                kind: "permission",
                turn_id: "1",
                attempt_id: "att_1",
                tool: "Bash",
                input: { command: "ls" },
                created_at: "2026-09-23T00:00:00.000Z",
                expires_at: "2026-09-23T00:30:00.000Z",
              },
            },
          ];
        },
      },
      allowing,
    ).request("/v1/pending-requests", {
      headers: { Authorization: bearerFor("owner-a") },
    });
    expect(response.status).toBe(200);
    const body = listAnswerablePendingRequestsResponseSchema.parse(
      await response.json(),
    );
    expect(asked).toEqual([["owner-a", 101]]);
    expect(body).toEqual({
      items: [
        {
          session_id: SESSION,
          session_title: "Fix README",
          agent_name: "docs",
          request: expect.objectContaining({
            request_id: "req_1",
            answerable: true,
          }),
        },
      ],
      more: false,
    });
  });

  test("GET answers 404 for a session the caller cannot see", async () => {
    expect(
      await errorOf(
        app().request(`/v1/sessions/${SESSION}/pending-requests`, {
          headers: { Authorization: bearerFor("owner-a") },
        }),
      ),
    ).toEqual({ status: 404, code: "NOT_FOUND" });
  });

  test("POST accepts with 202 and hands the store the body and key", async () => {
    const { response, seen } = answer({
      outcome: "accepted",
      response: {
        receipt_id: "019a0000-0000-7000-8000-000000000001",
        receipt_status: "accepted",
        approval: {
          answered_by: null,
          surface: "api",
          decision_id: "019a0000-0000-7000-8000-0000000000d1",
        },
      },
    });
    const settled = await response;
    expect(settled.status).toBe(202);
    expect(await settled.json()).toEqual({
      receipt_id: "019a0000-0000-7000-8000-000000000001",
      receipt_status: "accepted",
      approval: {
        answered_by: null,
        surface: "api",
        decision_id: "019a0000-0000-7000-8000-0000000000d1",
      },
    });
    expect(seen[0]).toMatchObject({
      principal: { ownerId: "owner-a" },
      sessionId: SESSION,
      idempotencyKey: "key-1",
      answer: { request_id: "req_1", kind: "permission", decision: "allow" },
      approval: { surface: "web" },
    });
    // The id of the session.approve decision that admitted this answer.
    expect(seen[0]?.approval.decisionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  test("POST maps each refusal to its status and code", async () => {
    const cases: Array<[AnswerRequestResult, number, ApiErrorCode]> = [
      [{ outcome: "expired" }, 409, "REQUEST_EXPIRED"],
      [{ outcome: "stale" }, 409, "REQUEST_STALE"],
      [
        { outcome: "emergency_stopped", reason: "agent_emergency_stopped" },
        409,
        "REQUEST_EXPIRED",
      ],
      [
        { outcome: "emergency_stopped", reason: "workspace_emergency_stopped" },
        409,
        "REQUEST_EXPIRED",
      ],
      [{ outcome: "conflict" }, 409, "IDEMPOTENCY_CONFLICT"],
      [{ outcome: "not_found" }, 404, "NOT_FOUND"],
      [
        { outcome: "invalid", reason: "Question q0 has no option x" },
        400,
        "BAD_REQUEST",
      ],
    ];
    for (const [result, status, code] of cases) {
      expect(await errorOf(answer(result).response)).toEqual({ status, code });
    }
  });

  test("POST names why an answer was refused when the store says so, and only then", async () => {
    const detailsOf = async (result: AnswerRequestResult) =>
      (
        (await (await answer(result).response).json()) as {
          error: { details: unknown };
        }
      ).error.details;
    expect(
      await detailsOf({
        outcome: "invalid",
        reason: "This session's worker cannot hand an approval note",
        reasonCode: "note_not_accepted",
      }),
    ).toEqual({ reason_code: "note_not_accepted" });
    expect(
      await detailsOf({
        outcome: "invalid",
        reason: "answer with less text",
        reasonCode: "answer_too_long",
      }),
    ).toEqual({ reason_code: "answer_too_long" });
    expect(
      await detailsOf({
        outcome: "emergency_stopped",
        reason: "agent_emergency_stopped",
      }),
    ).toEqual({ reason_code: "agent_emergency_stopped" });
    // A request its workspace's stop cancelled says so, not its agent's.
    const workspaceStopped = await (
      await answer({
        outcome: "emergency_stopped",
        reason: "workspace_emergency_stopped",
      }).response
    ).json();
    expect(workspaceStopped).toMatchObject({
      error: {
        code: "REQUEST_EXPIRED",
        message:
          "An emergency stop of the workspace cancelled this request; it takes no answer",
        details: { reason_code: "workspace_emergency_stopped" },
      },
    });
    expect(
      await (
        await answer({ outcome: "emergency_stopped", reason: "agent_deleted" })
          .response
      ).json(),
    ).toMatchObject({
      error: {
        code: "REQUEST_EXPIRED",
        message:
          "The deletion of the agent cancelled this request; it takes no answer",
        details: { reason_code: "agent_deleted" },
      },
    });
    expect(
      await detailsOf({
        outcome: "invalid",
        reason: "Question q0 has no option x",
      }),
    ).toBeNull();
  });

  test("POST needs an Idempotency-Key and a well-formed answer", async () => {
    const accepted: AnswerRequestResult = { outcome: "not_found" };
    expect(await errorOf(answer(accepted, undefined, {}).response)).toEqual({
      status: 400,
      code: "BAD_REQUEST",
    });
    // A reason is optional, a denial included: it reaches the store as is.
    const unexplained = answer(accepted, {
      request_id: "req_1",
      kind: "permission",
      action: "deny",
    });
    expect(await errorOf(unexplained.response)).toEqual({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(unexplained.seen[0]?.answer).toEqual({
      request_id: "req_1",
      kind: "permission",
      decision: "deny",
    });
    const oversized = answer(accepted, {
      request_id: "req_1",
      kind: "permission",
      action: "deny",
      reason: "x".repeat(65 * 1024),
    });
    expect(await errorOf(oversized.response)).toEqual({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
    expect(oversized.seen).toHaveLength(0);
  });

  test("POST refuses a reason or free text of whitespace alone or over its byte cap", async () => {
    const accepted: AnswerRequestResult = { outcome: "not_found" };
    const permission = (reason: string) => ({
      request_id: "req_1",
      kind: "permission",
      action: "deny",
      reason,
    });
    const question = (free_text: string) => ({
      request_id: "req_1",
      kind: "question",
      answers: [{ question_id: "q0", selected_option_ids: [], free_text }],
    });
    // Three bytes a character: under the body limit, over the text cap.
    const overCap = "가".repeat(Math.floor(ANSWER_TEXT_MAX_BYTES / 3) + 1);
    for (const body of [
      permission(" \n "),
      permission(overCap),
      question("\t"),
      question(overCap),
    ]) {
      const refused = answer(accepted, body);
      expect(await errorOf(refused.response)).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
      expect(refused.seen).toHaveLength(0);
    }
    // Padding is kept as sent: only text that is nothing but whitespace goes.
    const padded = answer(accepted, question(" use the second option "));
    expect((await padded.response).status).toBe(404);
    expect(padded.seen[0]?.answer).toMatchObject({
      answers: [{ free_text: " use the second option " }],
    });
  });

  test("the service refuses the same text for a writer that skips the route, as Slack does", async () => {
    let reached = 0;
    const service = createPendingRequestService({
      authorization: {
        authorize: async () => ({
          outcome: "allow",
          reason_code: "ok",
          decision_id: "019a0000-0000-7000-8000-0000000000d1",
        }),
      } as unknown as AuthorizationPolicy,
      store: {
        listOpen: async () => null,
        listStopCancelled: async () => [],
        listSettled: async () => [],
        listOpenAcross: async () => [],
        confirmOf: async () => undefined,
        answerAtomic: async () => {
          reached += 1;
          return { outcome: "not_found" };
        },
        recordSelfApproval: async () => {
          throw new Error("not reached");
        },
        requestOutcome: async () => null,
      },
    });
    const overCap = "가".repeat(Math.floor(ANSWER_TEXT_MAX_BYTES / 3) + 1);
    for (const free_text of [overCap, " \n "]) {
      const refused = await service
        .answer({ ownerId: "owner-a", requestId: "r-1" } as Caller, SESSION, {
          idempotencyKey: "slack:req_1:U1",
          body: {
            request_id: "req_1",
            kind: "question",
            answers: [
              { question_id: "q0", selected_option_ids: [], free_text },
            ],
          },
        })
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect((refused as SessionServiceError).code).toBe("BAD_REQUEST");
    }
    expect(reached).toBe(0);
  });

  test("POST refuses the old decision name, both names, or neither, with 400", async () => {
    const accepted: AnswerRequestResult = { outcome: "not_found" };
    const base = {
      request_id: "req_1",
      kind: "permission" as const,
      reason: "no",
    };
    for (const body of [
      { ...base, decision: "deny" },
      { ...base, action: "deny", decision: "deny" },
      base,
    ]) {
      const refused = answer(accepted, body);
      expect(await errorOf(refused.response)).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
      expect(refused.seen).toHaveLength(0);
    }
  });
});
