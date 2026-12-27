import { describe, expect, test } from "bun:test";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxSettle,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createRowDelivery, slackOutboxSettleFor } from "./outbox-delivery.ts";
import {
  createSlackBotApi,
  type SlackBotSender,
  type SlackSendResponse,
} from "./slack-config-api.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import {
  slackInstructionFallbackText,
  slackOutboxPresentation,
  slackOutboxText,
} from "./slack-outbox-render.ts";

const TABLE_REPLY = [
  "저장소는 2개입니다.",
  "",
  "| 저장소 | 상태 |",
  "| --- | --- |",
  "| acme/web | 기본 저장소 |",
  "| acme/api | 붙일 수 있음 |",
].join("\n");
const response = (
  over: Partial<SlackSendResponse> = {},
): SlackSendResponse => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "200.000200" },
  ...over,
});
const claim = (over: Partial<SurfaceOutboxClaim> = {}): SurfaceOutboxClaim => ({
  id: "outbox-1",
  claimToken: "claim-1",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "installation-1",
  kind: "reply",
  channelId: "C0OPS",
  threadTs: "100.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: { text: "hi" },
  dedupeKey: "reply:link-1:1",
  attempts: 1,
  ...over,
});

describe("slackOutboxSettleFor", () => {
  // Retry-After is read as today: whole seconds only, anything else waits
  // 1 s (an HTTP date too), capped unless the row is a progress update.
  const retryAfterHeader = fc.oneof(
    fc.constant(null),
    fc.nat({ max: 100_000 }).map(String),
    fc.nat({ max: 600 }).map((seconds) => ` ${seconds} `),
    fc.constantFrom(
      "",
      "0",
      "-3",
      "1e3",
      "1.5",
      "0x10",
      "9".repeat(20),
      "Wed, 21 Oct 2026 07:28:00 GMT",
    ),
    fc.string({ maxLength: 8 }),
  );
  const rateLimited = fc.oneof(
    fc.record({
      httpStatus: fc.constant(429),
      body: fc.constantFrom(
        null,
        { ok: false, error: "ratelimited" },
        { ok: false, error: "internal_error" },
        { ok: true, ts: "200.000200" },
      ),
    }),
    fc.record({
      httpStatus: fc.integer({ min: 200, max: 599 }),
      body: fc.constant({ ok: false, error: "ratelimited" }),
    }),
  );
  const limitedExample = (
    attempts: number,
    progress: boolean,
    httpStatus: number,
    header: string | null,
  ): [
    number,
    boolean,
    { httpStatus: number; body: unknown },
    string | null,
  ] => [
    attempts,
    progress,
    {
      httpStatus,
      body: httpStatus === 429 ? null : { ok: false, error: "ratelimited" },
    },
    header,
  ];

  test("a rate limit never fails the row, however many attempts came before, and waits its whole-second Retry-After within the cap", () => {
    assertProperty(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.boolean(),
        rateLimited,
        retryAfterHeader,
        (attempts, progress, limited, header) => {
          const trimmed = header?.trim() ?? "";
          const asked = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : 0;
          const wait = asked > 0 && Number.isSafeInteger(asked) ? asked : 1_000;
          expect(
            slackOutboxSettleFor(
              attempts,
              response({ ...limited, retryAfterHeader: header }),
              progress,
            ),
          ).toEqual({
            status: "pending",
            errorCode: "ratelimited",
            retryInMs: progress ? wait : Math.min(wait, 300_000),
          });
        },
      ),
      {
        examples: [
          limitedExample(1, false, 429, "3"),
          limitedExample(1, false, 429, "300"),
          limitedExample(1, false, 429, "86400"),
          limitedExample(1, false, 429, null),
          limitedExample(1, false, 429, "0"),
          limitedExample(1, false, 429, "-3"),
          limitedExample(1, false, 429, "1e3"),
          limitedExample(1, false, 429, "1.5"),
          limitedExample(10, false, 200, "7"),
          limitedExample(11, true, 429, "7"),
          limitedExample(100, false, 200, "7"),
        ],
      },
    );
  });

  const permanentErrors = [
    "account_inactive",
    "channel_not_found",
    "invalid_auth",
    "invalid_blocks",
    "invalid_blocks_format",
    "is_archived",
    "missing_scope",
    "msg_too_long",
    "msg_blocks_too_long",
    "no_permission",
    "not_in_channel",
    "restricted_action",
    "token_revoked",
  ];
  const transientError = fc.oneof(
    fc.constantFrom("internal_error", "fatal_error", "request_timeout"),
    fc
      .string({ minLength: 1, maxLength: 12 })
      .filter(
        (error) => error !== "ratelimited" && !permanentErrors.includes(error),
      ),
  );

  test("a transient failure waits 30 s, then twice as long each time, and the fifth gives up; a permanent one gives up at once", () => {
    assertProperty(
      fc.property(
        transientError,
        fc.constantFrom(...permanentErrors),
        fc.integer({ min: 5, max: 1_000_000 }),
        (error, permanent, late) => {
          const failing = response({ body: { ok: false, error } });
          const waits = [1, 2, 3, 4].map((attempts) =>
            slackOutboxSettleFor(attempts, failing),
          );
          expect(waits).toEqual(
            [30_000, 60_000, 120_000, 240_000].map((retryInMs) => ({
              status: "pending",
              errorCode: error,
              retryInMs,
            })),
          );
          for (const attempts of [5, late])
            expect(slackOutboxSettleFor(attempts, failing)).toEqual({
              status: "failed",
              errorCode: error,
            });
          for (const attempts of [1, late])
            expect(
              slackOutboxSettleFor(
                attempts,
                response({ body: { ok: false, error: permanent } }),
              ),
            ).toEqual({ status: "failed", errorCode: permanent });
        },
      ),
      {
        examples: [["internal_error", "not_in_channel", 5]],
      },
    );
  });

  test("an answer that could not be read is uncertain at 2xx and 5xx whatever the attempt; any other status follows ordinary retry policy", () => {
    assertProperty(
      fc.property(
        fc.oneof(
          fc.constantFrom(
            199,
            200,
            204,
            299,
            300,
            400,
            429,
            499,
            500,
            503,
            599,
          ),
          fc.integer({ min: 100, max: 599 }),
        ),
        fc.integer({ min: 1, max: 1_000 }),
        (httpStatus, attempts) => {
          const settled = slackOutboxSettleFor(
            attempts,
            response({ httpStatus, retryAfterHeader: "3", body: null }),
          );
          if ((httpStatus >= 200 && httpStatus < 300) || httpStatus >= 500)
            expect(settled).toEqual({
              status: "uncertain",
              errorCode: "unreadable_answer",
            });
          else if (httpStatus === 429)
            expect(settled).toEqual({
              status: "pending",
              errorCode: "ratelimited",
              retryInMs: 3_000,
            });
          else
            expect(settled).toEqual(
              attempts < 5
                ? {
                    status: "pending",
                    errorCode: `http_${httpStatus}`,
                    retryInMs: Math.min(300_000, 30_000 * 2 ** (attempts - 1)),
                  }
                : { status: "failed", errorCode: `http_${httpStatus}` },
            );
        },
      ),
      {
        examples: [
          [200, 10],
          [204, 10],
          [299, 10],
          [500, 10],
          [503, 10],
          [400, 1],
        ],
      },
    );
  });

  test("the fifth transient failure gives up; a permanent failure gives up immediately", () => {
    expect(
      slackOutboxSettleFor(
        5,
        response({ body: { ok: false, error: "internal_error" } }),
      ),
    ).toEqual({ status: "failed", errorCode: "internal_error" });
    expect(
      slackOutboxSettleFor(
        1,
        response({ body: { ok: false, error: "not_in_channel" } }),
      ),
    ).toEqual({ status: "failed", errorCode: "not_in_channel" });
    expect(slackOutboxSettleFor(1, response({ body: { ok: true } }))).toEqual({
      status: "failed",
      errorCode: "missing_ts",
    });
    expect(slackOutboxSettleFor(1, response())).toEqual({
      status: "sent",
      slackTs: "200.000200",
    });
  });
});

describe("slackOutboxPresentation", () => {
  test("instruction sender takes precedence over explicit and generated blocks", () => {
    expect(
      slackOutboxPresentation(
        claim({
          kind: "instruction",
          body: {
            text: TABLE_REPLY,
            blocks: [{ type: "divider" }],
            sender: { username: "Owner", slack_user_id: "U0OWNER" },
          },
        }),
      ),
    ).toEqual({
      kind: "instruction",
      sender: { username: "Owner", slack_user_id: "U0OWNER" },
    });
  });

  test.each(["reply", "instruction", "input_notice"] as const)(
    "explicit blocks on %s take precedence over generated tables without fallback",
    (kind) => {
      expect(
        slackOutboxPresentation(
          claim({
            kind,
            body: { text: TABLE_REPLY, blocks: [{ type: "divider" }] },
          }),
        ),
      ).toEqual({
        kind: "blocks",
        blocks: [{ type: "divider" }],
        fallback: false,
      });
    },
  );

  test("a table reply has section, table and link blocks and row-list text", () => {
    const body = {
      text: TABLE_REPLY,
      link_url: "https://console.example/sessions/s1",
    };
    const presentation = slackOutboxPresentation(claim({ body }));
    expect(presentation.kind).toBe("blocks");
    if (presentation.kind !== "blocks") throw new Error("no table blocks");
    expect(presentation.fallback).toBe(true);
    expect(
      presentation.blocks.map((block) => (block as { type: string }).type),
    ).toEqual(["section", "table", "section"]);
    expect(slackOutboxText(body)).toContain("*acme/web* — 상태: 기본 저장소");
    expect(slackOutboxText(body)).not.toContain("```");
  });

  test("a table in an instruction stays text without explicit blocks", () => {
    expect(
      slackOutboxPresentation(
        claim({ kind: "instruction", body: { text: TABLE_REPLY } }),
      ),
    ).toEqual({ kind: "text" });
  });

  test.each(["failure_notice", "notice"] as const)(
    "a table in %s is one grey line of its rows, never a table block",
    (kind) => {
      const presentation = slackOutboxPresentation(
        claim({ kind, body: { text: TABLE_REPLY } }),
      );
      expect(presentation).toEqual({
        kind: "blocks",
        blocks: [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: `ℹ️ Werft notice · ${slackOutboxText({ text: TABLE_REPLY })}`,
                verbatim: true,
              },
            ],
          },
        ],
        fallback: true,
      });
    },
  );

  test("a reply without a table stays text even with a stray sender", () => {
    expect(
      slackOutboxPresentation(
        claim({ body: { text: "hi", sender: { username: "ignored" } } }),
      ),
    ).toEqual({ kind: "text" });
  });

  test.each(["Add a test, <!here>", "owner (웹 콘솔)\nAdd a test, <!here>"])(
    "instruction fallback names the sender once for %p",
    (text) => {
      expect(
        slackInstructionFallbackText(
          { text },
          slackOutboxText({ text }),
          "owner (웹 콘솔)",
        ),
      ).toBe("owner (웹 콘솔)\nAdd a test, &lt;!here&gt;");
    },
  );
});

// Scripted reads and recorded effects only: SQL owns eligibility and fencing.
async function drainFixture(
  row: SurfaceOutboxClaim,
  answers: SlackSendResponse[],
) {
  const effects: unknown[] = [];
  const messages: Parameters<SlackBotSender["postMessage"]>[1][] = [];
  const settlements: SurfaceOutboxSettle[] = [];
  const notFound: string[] = [];
  const askedAt: (number | undefined)[] = [];
  const batches = [[row], []];
  const outbox: SurfaceOutboxStore = {
    enqueue: async (entry) => {
      effects.push(["enqueue", entry]);
      return "enqueued";
    },
    readerLocale: async () => null,
    aiLabelFor: async () => null,
    advanceAnswered: async () => 0,
    closeFinishedLinks: async () => 0,
    unpostedInstructions: async () => [],
    unmirroredInputs: async () => [],
    dropInputMirror: async () => false,
    unansweredTurns: async () => [],
    afterTurnReplies: async () => [],
    promptCard: async () => null,
    progressLink: async () => null,
    postedCard: async () => null,
    unpromptedRequests: async () => [],
    unpromptedOwnerRequests: async () => [],
    expireSending: async () => [],
    closeUnaddressed: async () => [],
    closeOverdueHeld: async () => 0,
    matchMirrorEcho: async () => "no_candidate",
    untoldUncertain: async () => [],
    claim: async () => batches.shift() ?? [],
    beginSend: async (fence) => {
      effects.push(["beginSend", fence.id]);
      return true;
    },
    settle: async (fence, outcome) => {
      effects.push(["settle", fence.id, outcome]);
      settlements.push(outcome);
      return true;
    },
  };
  const slack: Parameters<typeof drainSlackOutbox>[0]["slack"] = {
    setStatus: async () => {},
    openDirectMessage: async () => {
      throw new Error("no DM is opened here");
    },
    userImage: async (_token, userId) => {
      effects.push(["userImage", userId]);
      return "https://images.example/owner.png";
    },
    postMessage: async (_token, input) => {
      effects.push(["postMessage", input]);
      messages.push(input);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("no scripted response");
      return answer;
    },
    postEphemeral: async () => {
      throw new Error("unexpected ephemeral");
    },
  };
  const botToken = async () => "test-credential";
  const consoleOrigin = "https://console.example";
  const pass = await drainSlackOutbox({
    outbox,
    slack,
    botToken,
    delivery: createRowDelivery({ slack, botToken, consoleOrigin }),
    bindings: {
      channelNotFound: async (installationId, channelId, asked) => {
        notFound.push(`${installationId}:${channelId}`);
        askedAt.push(asked);
        return "gone";
      },
    },
    sharingOf: async () => "internal",
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: 1_000,
    now: () => 0,
  });
  return { pass, effects, messages, settlements, notFound, askedAt };
}

describe("outbox policy wiring without SQL", () => {
  test.each([
    ["Add a test", "Add a test", "owner (웹 콘솔)\nAdd a test"],
    [
      // A group mention leaves a person's instruction too.
      "owner (웹 콘솔)\nAdd a test, <!here>",
      "owner (웹 콘솔)\nAdd a test,",
      "owner (웹 콘솔)\nAdd a test,",
    ],
  ])(
    "a refused sender posts %p once as the app, after image lookup and beginSend",
    async (text, initialText, fallbackText) => {
      const result = await drainFixture(
        claim({
          kind: "instruction",
          body: {
            text,
            blocks: [{ type: "divider" }],
            sender: { username: "owner (웹 콘솔)", slack_user_id: "U0OWNER" },
          },
        }),
        [response({ body: { ok: false, error: "missing_scope" } }), response()],
      );
      expect(result.pass).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
      expect(result.messages).toEqual([
        {
          channelId: "C0OPS",
          threadTs: "100.000100",
          text: initialText,
          personsWords: true,
          username: "owner (웹 콘솔)",
          iconUrl: "https://images.example/owner.png",
        },
        {
          channelId: "C0OPS",
          threadTs: "100.000100",
          personsWords: true,
          text: fallbackText,
        },
      ]);
      expect(result.effects.map((effect) => (effect as unknown[])[0])).toEqual([
        "userImage",
        "beginSend",
        "postMessage",
        "postMessage",
        "settle",
      ]);
      expect(result.settlements).toEqual([
        { status: "sent", slackTs: "200.000200" },
      ]);
    },
  );

  test("a generated table is posted with row-list fallback text", async () => {
    const result = await drainFixture(
      claim({
        body: {
          text: TABLE_REPLY,
          link_url: "https://console.example/sessions/s1",
        },
      }),
      [response()],
    );
    expect(result.pass).toMatchObject({ sent: 1, failed: 0 });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.text).toContain(
      "*acme/web* — 상태: 기본 저장소",
    );
    expect(result.messages[0]?.text).not.toContain("```");
    expect(
      result.messages[0]?.blocks?.map(
        (block) => (block as { type: string }).type,
      ),
    ).toEqual(["section", "table", "section"]);
  });

  test.each(["invalid_blocks", "msg_blocks_too_long"])(
    "generated blocks refused with %s retry as text, explicit blocks do not",
    async (error) => {
      const refused = response({ body: { ok: false, error } });
      const generated = await drainFixture(
        claim({ body: { text: TABLE_REPLY } }),
        [refused, response()],
      );
      expect(generated.pass).toMatchObject({ sent: 1, failed: 0 });
      expect(generated.messages).toHaveLength(2);
      expect(generated.messages[1]?.blocks).toBeUndefined();
      expect(generated.messages[1]?.text).toContain(
        "*acme/api* — 상태: 붙일 수 있음",
      );
      const explicit = await drainFixture(
        claim({ body: { text: TABLE_REPLY, blocks: [{ type: "divider" }] } }),
        [refused],
      );
      expect(explicit.messages).toHaveLength(1);
      expect(explicit.messages[0]?.blocks).toEqual([{ type: "divider" }]);
      expect(explicit.settlements).toEqual([
        { status: "failed", errorCode: error },
      ]);
    },
  );

  test("a send Slack answers channel_not_found fails and tells the binding store; 429, an outage or a token error does not", async () => {
    const before = Date.now() * 1000;
    const lost = await drainFixture(claim(), [
      response({ body: { ok: false, error: "channel_not_found" } }),
    ]);
    expect(lost.settlements).toEqual([
      { status: "failed", errorCode: "channel_not_found" },
    ]);
    expect(lost.notFound).toEqual(["installation-1:C0OPS"]);
    // When Slack was asked, so the store can tell a join noted since.
    expect(lost.askedAt[0]).toBeGreaterThanOrEqual(before);
    expect(lost.askedAt[0]).toBeLessThanOrEqual(Date.now() * 1000);
    // A DM has no binding of its own to change.
    const dm = await drainFixture(claim({ channelId: "D0PERSON" }), [
      response({ body: { ok: false, error: "channel_not_found" } }),
    ]);
    expect(dm.notFound).toEqual([]);
    for (const answer of [
      response({ httpStatus: 429, retryAfterHeader: "3", body: null }),
      response({ httpStatus: 503, body: null }),
      response({ body: { ok: false, error: "fatal_error" } }),
      response({ body: { ok: false, error: "invalid_auth" } }),
      response({ body: { ok: false, error: "token_revoked" } }),
      response({ body: { ok: false, error: "not_in_channel" } }),
    ]) {
      const other = await drainFixture(claim(), [answer]);
      expect(other.settlements).toHaveLength(1);
      expect(other.notFound).toEqual([]);
    }
  });

  test("an unreadable 429 defers with Retry-After; a later claim sends", async () => {
    const api = createSlackBotApi({
      apiUrl: "https://slack.example/api",
      fetch: (async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
          { status: 429, headers: { "retry-after": "3" } },
        )) as unknown as typeof fetch,
    });
    const limited = await api.postMessage("test-credential", {
      channelId: "C0OPS",
      threadTs: "100.000100",
      text: "hi",
    });
    expect(limited).toEqual({
      httpStatus: 429,
      retryAfterHeader: "3",
      body: null,
    });
    const first = await drainFixture(claim(), [limited]);
    expect(first.pass).toMatchObject({ retried: 1, uncertain: 0, sent: 0 });
    expect(first.settlements).toEqual([
      { status: "pending", errorCode: "ratelimited", retryInMs: 3_000 },
    ]);
    const later = await drainFixture(claim({ attempts: 2 }), [response()]);
    expect(later.pass).toMatchObject({ sent: 1 });
    expect(later.messages).toHaveLength(1);
  });
});
