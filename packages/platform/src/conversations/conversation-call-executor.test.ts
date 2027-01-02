import { describe, expect, test } from "bun:test";
import {
  budgetAccountIdSchema,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import { REDACTED } from "@werft-ai/system";
import { fakeSecret, whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import {
  OutboundRefusedError,
  type OutboundRequest,
  type OutboundResponse,
} from "../ports/outbound-http.ts";
import {
  CONVERSATION_CALL_TIMEOUT_MS,
  type ConversationCallRequest,
  createConversationCallExecutor,
  SCHEMA_LEFT_OUT_MS,
  worthAskingAgain,
} from "./conversation-call-executor.ts";
import type { ConversationCalls } from "./conversation-calls.ts";

const CALL_ID = conversationCallIdSchema.parse(crypto.randomUUID());
const TOKEN = `wec_${crypto.randomUUID()}`;
// Words that must reach no log: the prompt's and the answer's.
const PROMPT = "prompt-text-that-stays-private";
const ANSWER = "answer-text-that-stays-private";

type Issue = Awaited<ReturnType<ConversationCalls["issue"]>>;

const answered = (status: number, body: unknown): OutboundResponse => ({
  status,
  text: typeof body === "string" ? body : JSON.stringify(body),
  headers: new Headers(),
});

const messagesAnswer = (text: string) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
});

type GiveUp = Awaited<ReturnType<ConversationCalls["giveUp"]>>;

function harness(options: {
  issue?: () => Issue | Promise<Issue>;
  answer?: () => OutboundResponse | Promise<OutboundResponse>;
  giveUp?: () => GiveUp | Promise<GiveUp>;
  countMalformed?: () => void;
  now?: () => number;
}) {
  const counted: string[] = [];
  const issues: Parameters<ConversationCalls["issue"]>[0][] = [];
  const givenUp: string[] = [];
  const requests: OutboundRequest[] = [];
  const logs: unknown[] = [];
  const executor = createConversationCallExecutor({
    calls: {
      async issue(input) {
        issues.push(input);
        return options.issue
          ? options.issue()
          : {
              outcome: "issued",
              callId: CALL_ID,
              token: TOKEN,
              expiresAt: new Date(Date.now() + 120_000),
            };
      },
      async giveUp(callId) {
        givenUp.push(callId);
        return options.giveUp
          ? options.giveUp()
          : { outcome: "timed_out" as const };
      },
      async countMalformed(callId) {
        counted.push(callId);
        options.countMalformed?.();
      },
    },
    egressUrl: "http://egress-proxy:3129/",
    http: async (request) => {
      requests.push(request);
      return options.answer
        ? options.answer()
        : answered(200, messagesAnswer(`<decision>${ANSWER}</decision>`));
    },
    logger: {
      info: (message, fields) => logs.push({ message, fields }),
      warn: (message, fields) => logs.push({ message, fields }),
    },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { executor, issues, requests, logs, givenUp, counted };
}

const request: ConversationCallRequest<string> = {
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  conversationId: conversationIdSchema.parse(crypto.randomUUID()),
  topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
  callClass: "m1",
  releaseId: "release-1",
  callKey: conversationCallKeySchema.parse(`${crypto.randomUUID()}:m1`),
  attempt: 2,
  root: { kind: "none" },
  connectionId: "conn-1",
  model: "claude-haiku-5",
  maxTokens: 64,
  system: "Answer inside <decision></decision>.",
  messages: [{ role: "user", content: PROMPT }],
  parse: (text) => /^<decision>(.+)<\/decision>$/.exec(text)?.[1] ?? null,
};

describe("createConversationCallExecutor", () => {
  test("an answered call returns the parsed answer, sent once with its token to the proxy's provider route", async () => {
    const { executor, issues, requests, logs, givenUp } = harness({});
    expect(await executor.run(request)).toEqual({
      outcome: "answered",
      callId: CALL_ID,
      value: ANSWER,
    });
    expect(requests).toHaveLength(1);
    const [sent] = requests;
    expect(sent?.url).toBe("http://egress-proxy:3129/provider/v1/messages");
    expect(sent?.method).toBe("POST");
    expect(sent?.headers?.["x-api-key"]).toBe(TOKEN);
    expect(sent?.timeoutMs).toBe(CONVERSATION_CALL_TIMEOUT_MS);
    expect(JSON.parse(sent?.body ?? "")).toEqual({
      model: request.model,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: request.messages,
    });
    // Reserved for the very request sent.
    expect(issues).toEqual([
      {
        workspaceId: request.workspaceId,
        agentId: request.agentId,
        conversationId: request.conversationId,
        topicId: request.topicId,
        callClass: request.callClass,
        releaseId: request.releaseId,
        callKey: request.callKey,
        attempt: request.attempt,
        root: request.root,
        connectionId: request.connectionId,
        model: request.model,
        maxTokens: request.maxTokens,
        maxRequestBytes: Buffer.byteLength(sent?.body ?? ""),
      },
    ]);
    expect(logs).toEqual([]);
    expect(givenUp).toEqual([]);
  });

  test("a secret in an answer is hidden before anyone keeps it", async () => {
    const pat = fakeSecret("github-pat");
    const { executor } = harness({
      answer: () =>
        answered(
          200,
          messagesAnswer(`<decision>쓸 키는 ${pat}입니다</decision>`),
        ),
    });
    const answer = await executor.run(request);
    expect(JSON.stringify(answer).includes(pat)).toBe(false);
    expect(answer).toEqual({
      outcome: "answered",
      callId: CALL_ID,
      value: "쓸 키는 [가린 키: GitHub]입니다",
    });
  });

  test("a mark the agent repeats is the reader's", async () => {
    const { executor } = harness({
      answer: () =>
        answered(
          200,
          messagesAnswer(`<decision>암호는 ${REDACTED}입니다</decision>`),
        ),
    });
    expect(await executor.run(request)).toMatchObject({
      value: "암호는 [가린 값]입니다",
    });
  });

  test("an answer there was no time to check here is given, with its secret hidden", async () => {
    const pat = fakeSecret("github-pat");
    const prose = "An ordinary line of an answer.\n".repeat(200);
    const { executor, requests, logs } = harness({});
    const long = { ...request, parse: () => `${prose}${pat}` };
    const answer = await whileChecksFail(() => executor.run(long));
    expect(JSON.stringify(answer).includes(pat)).toBe(false);
    expect(answer).toEqual({
      outcome: "answered",
      callId: CALL_ID,
      value: `${prose}[Hidden key: GitHub]`,
    });
    // The model was not asked a second time for it.
    expect(requests).toHaveLength(1);
    expect(logs).toEqual([]);
  });

  test("an answer that could not be checked reaches nobody and is asked for again", async () => {
    // Past the size the filter takes, which it answers with an error.
    const { executor, logs, counted } = harness({});
    const unread = { ...request, parse: () => "a ".repeat(17 * 1024 * 1024) };
    expect(await executor.run(unread)).toEqual({
      outcome: "malformed",
      callId: CALL_ID,
      retryable: true,
    });
    expect(counted).toEqual([CALL_ID]);
    expect(logs[0]).toEqual({
      message: "Conversation answer not checked for secrets",
      fields: {
        call_id: CALL_ID,
        error: expect.objectContaining({ code: "INPUT_TOO_LARGE" }),
      },
    });
  });

  for (const by of ["budget", "unknown_price_tokens"] as const)
    test(`a reservation refused by ${by} never calls the provider, and the log says what refused it`, async () => {
      const accountId = budgetAccountIdSchema.parse(crypto.randomUUID());
      const refused = {
        outcome: "refused",
        rootKind: "user",
        accountId,
        by,
      } as const;
      const { executor, requests, logs } = harness({ issue: () => refused });
      expect(await executor.run(request)).toEqual(refused);
      expect(requests).toHaveLength(0);
      expect(logs).toEqual([
        {
          message: "Conversation call refused",
          fields: {
            agent_id: request.agentId,
            conversation_id: request.conversationId,
            call_class: "m1",
            reason_code: by,
            budget_root_kind: "user",
            budget_account_id: accountId,
          },
        },
      ]);
    });

  test("no such agent, a connection the catalog lacks, and a failed reservation never call the provider", async () => {
    for (const [issue, outcome] of [
      [() => ({ outcome: "unknown_agent" }) as const, "unknown_agent"],
      [
        () => ({ outcome: "unknown_conversation" }) as const,
        "unknown_conversation",
      ],
      [() => ({ outcome: "already_issued" }) as const, "already_issued"],
      [
        () =>
          ({ outcome: "unavailable", reason: "connection_missing" }) as const,
        "unavailable",
      ],
      [
        () => {
          throw new Error("connection reset");
        },
        "issue_failed",
      ],
    ] as const) {
      const { executor, requests } = harness({ issue });
      expect(await executor.run(request)).toMatchObject({ outcome });
      expect(requests).toHaveLength(0);
    }
  });

  test("a parser that throws makes the answer malformed, and its error is not logged", async () => {
    const { executor, logs } = harness({});
    expect(
      await executor.run({
        ...request,
        parse: (text) => {
          throw new SyntaxError(`not JSON: ${text}`);
        },
      }),
    ).toEqual({ outcome: "malformed", callId: CALL_ID, retryable: true });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(ANSWER);
  });

  test("each way a call goes wrong is a named result, and no log holds the prompt or the answer", async () => {
    const cases: Array<{
      answer: () => OutboundResponse;
      result: Record<string, unknown>;
    }> = [
      {
        answer: () => {
          throw new OutboundRefusedError("unreachable", "Request failed", {
            timedOut: true,
          });
        },
        result: { outcome: "timed_out", retryable: true },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("unreachable", "Request failed");
        },
        result: { outcome: "unreachable", retryable: true },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 529", {
            status: 529,
          });
        },
        result: { outcome: "provider_error", status: 529, retryable: true },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 529", {
            status: 529,
            headers: new Headers({ "retry-after": "4" }),
            text: "",
          });
        },
        result: {
          outcome: "provider_error",
          status: 529,
          retryable: true,
          retryAfterMs: 4_000,
        },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 503", {
            status: 503,
            headers: new Headers({ "retry-after": "6" }),
            text: "",
          });
        },
        result: {
          outcome: "provider_error",
          status: 503,
          retryable: true,
          busy: true,
          retryAfterMs: 6_000,
        },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 503", {
            status: 503,
            headers: new Headers(),
            text: '{"type":"error","error":{"type":"overloaded_error"}}',
          });
        },
        result: {
          outcome: "provider_error",
          status: 503,
          retryable: true,
          busy: true,
        },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 503", {
            status: 503,
            headers: new Headers(),
            text: '{"type":"error","error":{"type":"api_error"}}',
          });
        },
        result: { outcome: "provider_error", status: 503, retryable: true },
      },
      {
        answer: () => {
          throw new OutboundRefusedError("answered", "Server answered 503", {
            status: 503,
          });
        },
        result: { outcome: "provider_error", status: 503, retryable: true },
      },
      {
        answer: () => answered(500, { error: { message: ANSWER } }),
        result: { outcome: "provider_error", status: 500, retryable: true },
      },
      {
        answer: () => answered(429, { error: { message: ANSWER } }),
        result: { outcome: "provider_error", status: 429, retryable: true },
      },
      {
        answer: () => ({
          ...answered(429, { error: { message: ANSWER } }),
          headers: new Headers({ "retry-after": "7" }),
        }),
        result: {
          outcome: "provider_error",
          status: 429,
          retryable: true,
          retryAfterMs: 7_000,
        },
      },
      {
        answer: () => ({
          ...answered(429, { error: { message: ANSWER } }),
          headers: new Headers({
            "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT",
          }),
        }),
        result: { outcome: "provider_error", status: 429, retryable: true },
      },
      {
        answer: () => answered(400, { error: { message: ANSWER } }),
        result: { outcome: "provider_error", status: 400, retryable: false },
      },
      {
        answer: () =>
          answered(200, `{"content":[{"type":"text","text":"${ANSWER}`),
        result: { outcome: "malformed", retryable: true },
      },
      {
        answer: () => answered(200, { content: [{ type: "tool_use" }] }),
        result: { outcome: "malformed", retryable: true },
      },
      {
        answer: () => answered(200, messagesAnswer(`no tag: ${ANSWER}`)),
        result: { outcome: "malformed", retryable: true },
      },
    ];
    for (const { answer, result } of cases) {
      const { executor, requests, logs, givenUp, counted } = harness({
        answer,
      });
      expect(await executor.run(request)).toEqual({
        ...result,
        callId: CALL_ID,
      } as never);
      expect(requests).toHaveLength(1);
      expect(logs).toHaveLength(1);
      const logged = JSON.stringify(logs);
      expect(logged).not.toContain(ANSWER);
      expect(logged).not.toContain(PROMPT);
      expect(logged).not.toContain(TOKEN);
      // Its place is free for the next try, a malformed answer's too.
      expect(givenUp).toEqual([CALL_ID]);
      expect(counted).toEqual(result.outcome === "malformed" ? [CALL_ID] : []);
    }
  });

  test("an answer not in its shape that cannot be counted is malformed all the same", async () => {
    const { executor } = harness({
      answer: () => answered(200, messagesAnswer("no tag")),
      countMalformed: () => {
        throw new Error("database gone");
      },
    });
    expect(await executor.run(request)).toEqual({
      outcome: "malformed",
      callId: CALL_ID,
      retryable: true,
    });
  });

  describe("the answer's schema", () => {
    const answerSchema = { type: "object", additionalProperties: false };
    const formatsOf = (requests: OutboundRequest[]) =>
      requests.map(
        (sent) => JSON.parse(sent.body ?? "").output_config?.format ?? null,
      );
    const format = { type: "json_schema", schema: answerSchema };

    test("goes with the request, and is reserved for", async () => {
      const { executor, requests, issues } = harness({});
      await executor.run({ ...request, answerSchema });
      expect(formatsOf(requests)).toEqual([format]);
      expect(issues[0]?.maxRequestBytes).toBe(
        Buffer.byteLength(requests[0]?.body ?? ""),
      );
    });

    const refusal = (status: number) => () =>
      answered(status, { type: "error", error: { message: ANSWER } });
    const refusedUnread = () => {
      throw new OutboundRefusedError("answered", "Server answered 503", {
        status: 503,
      });
    };
    test.each([
      ["400", refusal(400)],
      ["404", refusal(404)],
      ["422", refusal(422)],
      ["500", refusal(500)],
      ["501", refusal(501)],
      ["503, its body unread", refusedUnread],
      ["200 with an error for its body", refusal(200)],
    ])(
      "a model that fails for it (%s) is asked again without it, then not with it for a while; another model still is",
      async (_name, refuse) => {
        let at = 1_000;
        const { executor, requests } = harness({
          now: () => at,
          answer: () =>
            formatsOf(requests).at(-1) === null
              ? answered(200, messagesAnswer(`<decision>${ANSWER}</decision>`))
              : refuse(),
        });
        const run = (model = request.model) =>
          executor.run({ ...request, answerSchema, model });
        const refused = await run();
        expect(refused).toMatchObject({ retryable: true });
        expect(worthAskingAgain(refused)).toBe(true);
        expect((await run()).outcome).toBe("answered");
        at += SCHEMA_LEFT_OUT_MS - 1;
        expect((await run()).outcome).toBe("answered");
        await run("claude-other");
        expect(formatsOf(requests)).toEqual([format, null, null, format]);
        // The failure may have been a passing one: the schema is tried again.
        at += 1;
        await run();
        expect(formatsOf(requests).at(-1)).toEqual(format);
      },
    );

    test("a limit is not the schema's doing: the next request has it still", async () => {
      const { executor, requests } = harness({ answer: refusal(429) });
      const limited = await executor.run({ ...request, answerSchema });
      expect(worthAskingAgain(limited)).toBe(false);
      await executor.run({ ...request, answerSchema });
      expect(formatsOf(requests)).toEqual([format, format]);
    });

    test("a request refused without it too was not refused for it: no third try, and the next request has it again", async () => {
      const { executor, requests } = harness({
        answer: () => answered(400, { error: { message: ANSWER } }),
      });
      await executor.run({ ...request, answerSchema });
      const plain = await executor.run({ ...request, answerSchema });
      expect(worthAskingAgain(plain)).toBe(false);
      await executor.run({ ...request, answerSchema });
      expect(formatsOf(requests)).toEqual([format, null, format]);
    });
  });

  test("a 429 with no retry-after gives the soonest rate limit reset still ahead as its wait, and none when every reset is past", async () => {
    const reset = (headers: Record<string, string>) =>
      harness({
        answer: () => ({
          ...answered(429, { error: { message: ANSWER } }),
          headers: new Headers(headers),
        }),
      });
    const soon = new Date(Date.now() + 40_000).toISOString();
    const later = new Date(Date.now() + 90_000).toISOString();
    const ahead = await reset({
      "anthropic-ratelimit-tokens-reset": later,
      "anthropic-ratelimit-requests-reset": soon,
    }).executor.run(request);
    if (ahead.outcome !== "provider_error") throw new Error("not a 429");
    expect(ahead.retryAfterMs).toBeGreaterThan(30_000);
    expect(ahead.retryAfterMs).toBeLessThanOrEqual(40_000);
    const past = await reset({
      "anthropic-ratelimit-requests-reset": new Date(
        Date.now() - 60_000,
      ).toISOString(),
    }).executor.run(request);
    expect(past).toEqual({
      outcome: "provider_error",
      callId: CALL_ID,
      status: 429,
      retryable: true,
    });
  });

  test("a 429 whose retry-after or reset is far past five minutes is read as five minutes, a wait that still comes to a date", async () => {
    const far = (headers: Record<string, string>) =>
      harness({
        answer: () => ({
          ...answered(429, { error: { message: ANSWER } }),
          headers: new Headers(headers),
        }),
      }).executor.run(request);
    for (const headers of [
      { "retry-after": "9000000000000" },
      { "anthropic-ratelimit-requests-reset": "9999-12-31T00:00:00Z" },
    ]) {
      const read = await far(headers);
      if (read.outcome !== "provider_error") throw new Error("not a 429");
      expect(read.retryAfterMs).toBe(300_000);
      expect(
        new Date(Date.now() + (read.retryAfterMs ?? 0)).toISOString(),
      ).toBeString();
    }
  });

  test("a call that ends with no answer gives its place up, and says how; a give-up that throws still returns the result", async () => {
    const timedOut = () => {
      throw new OutboundRefusedError("unreachable", "Request failed", {
        timedOut: true,
      });
    };
    const ended = harness({ answer: timedOut });
    expect(await ended.executor.run(request)).toEqual({
      outcome: "timed_out",
      callId: CALL_ID,
      retryable: true,
    });
    expect(ended.givenUp).toEqual([CALL_ID]);
    expect(ended.logs).toEqual([
      {
        message: "Conversation call failed",
        fields: {
          call_id: CALL_ID,
          outcome: "timed_out",
          given_up: "timed_out",
        },
      },
    ]);
    const broken = harness({
      answer: timedOut,
      giveUp: () => {
        throw new TypeError("database gone");
      },
    });
    expect(await broken.executor.run(request)).toEqual({
      outcome: "timed_out",
      callId: CALL_ID,
      retryable: true,
    });
    expect(broken.logs).toEqual([
      {
        message: "Conversation call failed",
        fields: {
          call_id: CALL_ID,
          outcome: "timed_out",
          given_up: "failed:TypeError",
        },
      },
    ]);
  });
});
