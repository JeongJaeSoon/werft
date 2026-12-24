import { describe, expect, test } from "bun:test";
import type { EndedModelCall } from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import { createEgressAuthorizer } from "./egress-authorizer.ts";
import { EGRESS_MODEL_CALLS_PATH } from "./model-calls.ts";

const BEARER = crypto.randomUUID();
const OWNERS = {
  session: { session_id: crypto.randomUUID(), attempt_id: "att-1" },
  judgment: { judgment_id: crypto.randomUUID() },
  conversation: { conversation_call_id: crypto.randomUUID() },
};
const SEEN = {
  exchange_id: crypto.randomUUID(),
  model: "claude-opus-5",
  ended_as: "succeeded",
  http_status: 200,
  stream_error: null,
  provider_request_id: "req_01-Ab",
  provider_message_id: "msg_01-Ab",
  tokens: {
    input_tokens: 1,
    output_tokens: 2,
    cache_creation_input_tokens: 3,
    cache_read_input_tokens: 4,
  },
  first_header_ms: 700,
  duration_ms: 9_000,
  ended_ago_ms: 5,
  dropped: 0,
};

/** One report, what the authorizer answered and what it handed on. */
async function told(
  report: Record<string, unknown>,
  options: {
    bearer?: string;
    record?: () => Promise<"recorded" | "unknown_call">;
    off?: boolean;
  } = {},
) {
  const kept: EndedModelCall[] = [];
  const dropped: number[] = [];
  const modelCalls = {
    record: async (call: EndedModelCall) => {
      kept.push(call);
      return (await options.record?.()) ?? ("recorded" as const);
    },
    dropped: (count: number) => void dropped.push(count),
  };
  const response = await createEgressAuthorizer({
    gateway: {} as never,
    logger: createLogger({ sinks: [] }),
    token: BEARER,
    ...(options.off ? {} : { modelCalls }),
  })(
    new Request(`http://authorizer.invalid${EGRESS_MODEL_CALLS_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.bearer ?? BEARER}`,
      },
      body: JSON.stringify(report),
    }),
  );
  return { status: response.status, kept, dropped };
}

describe("the route the proxies tell how a model call ended", () => {
  test("hands on whose call it was and what the proxy saw, for each kind of owner", async () => {
    const { session_id: sessionId, attempt_id: attemptId } = OWNERS.session;
    const owners = [
      [OWNERS.session, { sessionId, attemptId, title: false }],
      [
        { ...OWNERS.session, title: true },
        { sessionId, attemptId, title: true },
      ],
      [OWNERS.judgment, { judgmentId: OWNERS.judgment.judgment_id }],
      [
        OWNERS.conversation,
        { conversationCallId: OWNERS.conversation.conversation_call_id },
      ],
    ] as const;
    for (const [ids, owner] of owners) {
      const { status, kept } = await told({ ...SEEN, ...ids });
      expect(status).toBe(200);
      expect(kept).toEqual([
        {
          exchangeId: SEEN.exchange_id,
          owner,
          model: "claude-opus-5",
          endedAs: "succeeded",
          httpStatus: 200,
          streamError: null,
          providerRequestId: "req_01-Ab",
          providerMessageId: "msg_01-Ab",
          inputTokens: 1,
          outputTokens: 2,
          cacheCreationInputTokens: 3,
          cacheReadInputTokens: 4,
          firstHeaderMs: 700,
          durationMs: 9_000,
          endedAgoMs: 5,
        },
      ]);
    }
    const none = await told({ ...SEEN, ...OWNERS.session, tokens: null });
    expect(none.status).toBe(200);
    expect(none.kept[0]).not.toHaveProperty("inputTokens");
  });

  test("without the proxy's bearer it keeps nothing, and without a store there is no route", async () => {
    const report = { ...SEEN, ...OWNERS.session };
    const stranger = await told(report, { bearer: crypto.randomUUID() });
    expect(stranger).toEqual({ status: 401, kept: [], dropped: [] });
    expect((await told(report, { off: true })).status).toBe(404);
  });

  test("a call its owner does not hold is 404, and a store that fails is asked again later", async () => {
    const report = { ...SEEN, ...OWNERS.session, dropped: 2 };
    const unknown = await told(report, { record: async () => "unknown_call" });
    expect(unknown).toMatchObject({ status: 404, dropped: [] });
    const failed = await told(report, {
      record: async () => {
        throw new Error("no connection");
      },
    });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    // The proxy tells the count again with the next record.
    expect(failed.dropped).toEqual([]);
    expect((await told(report)).dropped).toEqual([2]);
  });

  test("a newer proxy's unknown field is left out and its unknown stream error is `other`", async () => {
    const { status, kept } = await told({
      ...SEEN,
      ...OWNERS.session,
      ended_as: "broken",
      stream_error: "new_kind_of_error",
      error_message: "the provider's own words",
    });
    expect(status).toBe(200);
    expect(kept).toMatchObject([{ endedAs: "broken", streamError: "other" }]);
    expect(JSON.stringify(kept)).not.toContain("words");
  });

  test("a model name no column holds is kept as unknown", async () => {
    for (const model of ["", "a\u0000b", "\ud800", "m".repeat(257)]) {
      const { kept } = await told({ ...SEEN, ...OWNERS.session, model });
      expect(kept.map((call) => call.model)).toEqual(["unknown"]);
    }
  });

  test("a provider's number for the request or the message is kept up to 128 letters, digits, _ and -, and left empty otherwise", async () => {
    const longest = "r".repeat(128);
    for (const [given, id] of [
      [longest, longest],
      [`${longest}r`, null],
      ["", null],
      ["req 1", null],
      ["req.1", null],
      ["요청", null],
      [null, null],
    ] as const) {
      const { status, kept } = await told({
        ...SEEN,
        ...OWNERS.session,
        provider_request_id: given,
        provider_message_id: given,
      });
      expect(status).toBe(200);
      expect(kept).toMatchObject([
        { providerRequestId: id, providerMessageId: id },
      ]);
    }
  });

  test("a report that is none, or says what only the store may, is 400", async () => {
    for (const bad of [
      SEEN,
      { ...SEEN, ...OWNERS.session, exchange_id: "x" },
      { ...SEEN, ...OWNERS.session, ended_as: "stopped" },
      { ...SEEN, ...OWNERS.session, ended_as: "unreported" },
      { ...SEEN, ...OWNERS.session, http_status: 99 },
      {
        ...SEEN,
        ...OWNERS.session,
        tokens: { ...SEEN.tokens, input_tokens: 500_000_001 },
      },
      { ...SEEN, ...OWNERS.session, duration_ms: -1 },
      { ...SEEN, ...OWNERS.session, duration_ms: 1_000_000_000 },
    ]) {
      expect(await told(bad)).toEqual({ status: 400, kept: [], dropped: [] });
    }
  });
});
