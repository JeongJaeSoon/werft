import { describe, expect, test } from "bun:test";
import {
  caughtWaitMs,
  errorTypeOf,
  heldInLine,
  lineGradeOf,
  lineWait,
  lineWaited,
  providerBusy,
  ReadAnswer,
  tooLargeIfMinuteFree,
  undecidedOf,
  withErrorType,
} from "./provider-line-hold.ts";
import { requestFacts } from "./request-facts.ts";

type Answer =
  | { kind: "granted" }
  | { kind: "refused"; status: number }
  | { kind: "undecided"; reasonCode?: string; askAgainMs?: number };

const uncachedTextBytes = (body: string) =>
  requestFacts(new TextEncoder().encode(body)).uncachedTextBytes;
const bytesOf = (value: unknown) => uncachedTextBytes(JSON.stringify(value));

describe("uncachedTextBytes", () => {
  test("counts the characters of every string, keys left out", () => {
    expect(
      bytesOf({
        model: "m",
        system: "abc",
        messages: [
          { role: "user", content: [{ type: "text", text: "12345" }] },
        ],
      }),
    ).toBe("m".length + "abc".length + "user".length + "text".length + 5);
  });

  test("leaves out a picture's and a document's base64 data, which the provider does not count by its length", () => {
    const text = { type: "text", text: "see" };
    const picture = {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: "A".repeat(90_000),
      },
    };
    const withPicture = bytesOf({ messages: [{ content: [text, picture] }] });
    expect(withPicture).toBeLessThan(100);
    // A text block's own `data`-named string is text like any other.
    expect(bytesOf({ type: "text", data: "A".repeat(500) })).toBe(504);
  });

  test("tells nothing of a request with a part marked for the provider's cache, at any depth, or of one that is not JSON", () => {
    expect(
      bytesOf({
        system: [
          { type: "text", text: "long", cache_control: { type: "ephemeral" } },
        ],
      }),
    ).toBeNull();
    expect(
      bytesOf({ cache_control: { type: "ephemeral" }, messages: [] }),
    ).toBeNull();
    expect(uncachedTextBytes("{not json")).toBeNull();
  });

  test("reads a body nested as deep as its sender chose", () => {
    const depth = 200_000;
    const nested = `${"[".repeat(depth)}"x"${"]".repeat(depth)}`;
    let parses = true;
    try {
      JSON.parse(nested);
    } catch {
      // The runtime's own parser gave up first: nothing is told of it.
      parses = false;
    }
    expect(uncachedTextBytes(nested)).toBe(parses ? 1 : null);
  });
});

describe("heldInLine", () => {
  /** A clock only the waits move. */
  function clocked() {
    let now = 0;
    return {
      at: () => now,
      clock: {
        now: () => now,
        sleep: async (ms: number) => {
          now += ms;
        },
        ended: () => false,
      },
    };
  }
  const waiting = (askAgainMs: number): Answer & { kind: "undecided" } =>
    lineWait("second", askAgainMs);

  test("asks again when each answer says, and goes on the grant", async () => {
    const time = clocked();
    const asks: number[] = [];
    const answers: Answer[] = [waiting(700), waiting(250), { kind: "granted" }];
    const result = await heldInLine<Answer>(
      async () => {
        asks.push(time.at());
        return answers.shift() as Answer;
      },
      waiting(3_000),
      120_000,
      time.clock,
    );
    expect(result).toEqual({ kind: "granted" });
    expect(asks).toEqual([3_000, 3_700, 3_950]);
  });

  test("a call told the time to its send waits just that long, be it a few milliseconds, and those waits are part of its hold", async () => {
    const time = clocked();
    const asks: Array<{ at: number; within: number }> = [];
    const result = await heldInLine<Answer>(
      async (within) => {
        asks.push({ at: time.at(), within });
        return waiting(191);
      },
      waiting(37),
      300,
      time.clock,
    );
    expect(asks).toEqual([
      { at: 37, within: 263 },
      { at: 228, within: 72 },
    ]);
    expect(result).toEqual(waiting(191));
    expect(time.at()).toBe(300);
  });

  test("ends on the last waiting answer when the hold is over, no ask sent past it", async () => {
    const time = clocked();
    const asks: Array<{ at: number; within: number }> = [];
    const result = await heldInLine<Answer>(
      async (within) => {
        asks.push({ at: time.at(), within });
        return waiting(4_000);
      },
      waiting(4_000),
      10_000,
      time.clock,
    );
    expect(result).toEqual(waiting(4_000));
    expect(asks).toEqual([
      { at: 4_000, within: 6_000 },
      { at: 8_000, within: 2_000 },
    ]);
  });

  test("an authorizer that cannot decide meanwhile is asked again a second later inside the same hold, and the wait it ends on is the line's", async () => {
    const time = clocked();
    const asks: number[] = [];
    const answers: Answer[] = [
      { kind: "undecided" },
      { kind: "undecided", reasonCode: "store_unavailable" },
    ];
    const result = await heldInLine<Answer>(
      async () => {
        asks.push(time.at());
        return answers.shift() ?? { kind: "undecided" };
      },
      waiting(500),
      3_000,
      time.clock,
    );
    expect(asks).toEqual([500, 1_500, 2_500]);
    expect(result).toEqual(waiting(500));
  });

  test("a refusal ends the hold at once", async () => {
    const time = clocked();
    const result = await heldInLine<Answer>(
      async () => ({ kind: "refused", status: 403 }),
      waiting(100),
      60_000,
      time.clock,
    );
    expect(result).toEqual({ kind: "refused", status: 403 });
    expect(time.at()).toBe(100);
  });
});

describe("lineWaited", () => {
  const clocked = () => {
    let now = 0;
    return {
      clock: {
        now: () => now,
        sleep: async (ms: number) => {
          now += ms;
        },
        ended: () => false,
      },
    };
  };
  const waiting = (askAgainMs: number): Answer & { kind: "undecided" } =>
    lineWait("second", askAgainMs);
  const hold = (
    waited: ReturnType<typeof lineWaited>,
    time: ReturnType<typeof clocked>,
    grade: "first" | "second",
    askAgainMs: number,
  ) => {
    const answers: Answer[] = [{ kind: "granted" }];
    return waited.hold<Answer>(
      grade,
      async () => answers.shift() as Answer,
      waiting(askAgainMs),
      120_000,
      time.clock,
    );
  };

  test("takes the milliseconds a hold lasted and its grade, in the two names a log line carries, and nothing else", async () => {
    const waited = lineWaited();
    const time = clocked();

    expect(await hold(waited, time, "first", 3_250)).toEqual({
      kind: "granted",
    });

    const taken = waited.take();
    expect(Object.keys(taken).sort()).toEqual(["line_grade", "line_wait_ms"]);
    expect(taken).toEqual({ line_grade: "first", line_wait_ms: 3_250 });
  });

  test("hands the time over once: a call that stood again takes only its own wait, and a call that never stood takes nothing", async () => {
    const waited = lineWaited();
    const time = clocked();
    expect(waited.take()).toEqual({});

    await hold(waited, time, "second", 400);
    expect(waited.take()).toEqual({ line_grade: "second", line_wait_ms: 400 });
    expect(waited.take()).toEqual({});

    await hold(waited, time, "second", 700);
    expect(waited.take()).toEqual({ line_grade: "second", line_wait_ms: 700 });
  });

  test("holds that follow each other without a take add up, in the grade of the last", async () => {
    const waited = lineWaited();
    const time = clocked();

    await hold(waited, time, "second", 400);
    await hold(waited, time, "first", 600);

    expect(waited.take()).toEqual({ line_grade: "first", line_wait_ms: 1_000 });
  });

  test("a hold that ends on the last waiting answer is timed too, and gives that answer back as heldInLine does", async () => {
    const waited = lineWaited();
    const time = clocked();

    const result = await waited.hold<Answer>(
      "second",
      async () => waiting(4_000),
      waiting(4_000),
      10_000,
      time.clock,
    );

    expect(result).toEqual(waiting(4_000));
    expect(waited.take()).toEqual({
      line_grade: "second",
      line_wait_ms: 10_000,
    });
  });
});

describe("what the authorizer's waiting answer says", () => {
  test("its grade and when to ask again are read from the reason and the header; another reason names no grade", () => {
    const body = (reason_code: string) => ({
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
      details: { reason_code },
    });
    const first = undecidedOf(
      body("provider_line_first"),
      new Headers({ "x-werft-ask-again-ms": "750" }),
    );
    expect(first).toEqual({
      kind: "undecided",
      reasonCode: "provider_line_first",
      askAgainMs: 750,
    });
    expect(lineGradeOf(first)).toBe("first");
    expect(
      lineGradeOf(undecidedOf(body("provider_line_second"), new Headers())),
    ).toBe("second");
    expect(
      lineGradeOf(undecidedOf(body("store_unavailable"), new Headers())),
    ).toBeNull();
    expect(lineGradeOf({ kind: "granted" })).toBeNull();
  });
});

/** An answer; with `errorType`, one whose body was read as naming it. */
const answer = (status: number, retryAfter?: string, errorType?: string) => {
  const init = {
    status,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  };
  return errorType === undefined
    ? new Response(null, init)
    : new ReadAnswer(null, init, errorType);
};

describe("caughtWaitMs", () => {
  test("a busy answer whose wait ends inside the hold is kept: for the seconds it asked, else a second", () => {
    for (const [name, response, waitMs] of [
      ["429 7s", answer(429, "7"), 7_000],
      ["429 none", answer(429), 1_000],
      ["429 a date", answer(429, "Wed, 21 Oct 2026 07:28:00 GMT"), 1_000],
      ["529 7s", answer(529, "7"), 7_000],
      ["529 none", answer(529), 1_000],
      ["503 7s", answer(503, "7"), 7_000],
      ["503 overloaded", answer(503, undefined, "overloaded_error"), 1_000],
      ["503 rate limit", answer(503, undefined, "rate_limit_error"), 1_000],
    ] as const) {
      expect([name, caughtWaitMs(response, "second", 60_000)]).toEqual([
        name,
        waitMs,
      ]);
    }
  });

  test("any other answer is handed on", () => {
    for (const [name, response, grade, leftMs] of [
      // No grade on the grant: its authorizer keeps no line.
      ["no line", answer(429, "7"), undefined, 60_000],
      ["529 no line", answer(529), undefined, 60_000],
      // The wait would end at or past the hold's end.
      ["past the hold", answer(429, "7"), "first", 7_000],
      ["529 past the hold", answer(529), "first", 1_000],
      // A 503 that says nothing of its load is a failure.
      ["503 bare", answer(503), "first", 60_000],
      ["503 api_error", answer(503, undefined, "api_error"), "first", 60_000],
      ["500", answer(500, "7"), "first", 60_000],
      ["502", answer(502, undefined, "overloaded_error"), "first", 60_000],
      ["200", answer(200), "first", 60_000],
    ] as const) {
      expect([name, caughtWaitMs(response, grade, leftMs)]).toEqual([
        name,
        null,
      ]);
    }
  });
});

describe("withErrorType", () => {
  const said503 = (body: string, retryAfter?: string) =>
    new Response(body, {
      status: 503,
      statusText: "Service Unavailable",
      headers: {
        "content-type": "application/json",
        ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }),
      },
    });

  test("a 503 with no retry-after is read for the type its body names, and handed on with the same status, headers and body", async () => {
    const body = '{"type":"error","error":{"type":"overloaded_error"}}';
    const response = await withErrorType(said503(body), "provider");
    expect(errorTypeOf(response)).toBe("overloaded_error");
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("Service Unavailable");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(body);
  });

  test("a body that is not JSON, names no type, or names one no report may carry gives no type, and is handed on as it came", async () => {
    for (const body of [
      "upstream connect error",
      '{"type":"error"}',
      '{"type":"error","error":null}',
      '{"type":"error","error":{"type":7}}',
      '{"type":"error","error":{"type":"Overloaded Error"}}',
    ]) {
      const response = await withErrorType(said503(body), "provider");
      expect([body, errorTypeOf(response), await response.text()]).toEqual([
        body,
        undefined,
        body,
      ]);
    }
  });

  test("a 503 with a retry-after, any answer that is no 503 or 403, and a 403 that is no model provider's is not read", async () => {
    for (const [provider, purpose] of [
      [said503('{"error":{"type":"overloaded_error"}}', "3"), "provider"],
      [
        new Response('{"error":{"type":"overloaded_error"}}', { status: 529 }),
        "provider",
      ],
      [new Response("{}", { status: 429 }), "provider"],
      [Response.json({ id: "msg_1" }), "provider"],
      [
        new Response('{"error":{"type":"permission_error"}}', { status: 403 }),
        "repository",
      ],
    ] as const) {
      const read = await withErrorType(provider, purpose);
      expect(read).toBe(provider);
      expect(errorTypeOf(read)).toBeUndefined();
      expect(provider.bodyUsed).toBe(false);
    }
  });
});

describe("providerBusy", () => {
  test("a 429 and a 529 always; a 503 only with a retry-after or a body naming the overload or a rate limit", () => {
    for (const [name, response, busy] of [
      ["429", answer(429), true],
      ["529", answer(529), true],
      ["503 retry-after", answer(503, "2"), true],
      ["503 overloaded", answer(503, undefined, "overloaded_error"), true],
      ["503 rate limit", answer(503, undefined, "rate_limit_error"), true],
      ["503 bare", answer(503), false],
      ["503 api_error", answer(503, undefined, "api_error"), false],
      ["500 retry-after", answer(500, "2"), false],
      ["502 overloaded", answer(502, undefined, "overloaded_error"), false],
      ["400", answer(400, undefined, "rate_limit_error"), false],
    ] as const) {
      expect([name, providerBusy(response)]).toEqual([name, busy]);
    }
  });
});

describe("tooLargeIfMinuteFree", () => {
  const refusal = (
    figures: { gives?: string; free?: string },
    error: Record<string, unknown> = { type: "rate_limit_error" },
  ) =>
    new Response(JSON.stringify({ type: "error", error }), {
      status: 429,
      headers: {
        "retry-after": "20",
        ...(figures.gives === undefined
          ? {}
          : { "anthropic-ratelimit-input-tokens-limit": figures.gives }),
        ...(figures.free === undefined
          ? {}
          : { "anthropic-ratelimit-input-tokens-remaining": figures.free }),
      },
    });

  test("a 429 with the whole minute free is answered as too large, with no wait named", async () => {
    const answered = await tooLargeIfMinuteFree(
      refusal({ gives: "50000", free: "50000" }),
    );
    expect(answered.status).toBe(413);
    expect(answered.headers.get("retry-after")).toBeNull();
    expect(await answered.json()).toMatchObject({
      type: "error",
      error: { type: "request_too_large" },
    });
  });

  test("a 429 with some of the minute used, or naming no figures, or of a provider still raising what it gives, is handed on as it came", async () => {
    for (const provider of [
      refusal({ gives: "50000", free: "49000" }),
      refusal({ gives: "50000" }),
      refusal({}),
      refusal(
        { gives: "50000", free: "50000" },
        {
          type: "rate_limit_error",
          details: { error_code: "ramp_limit_exceeded" },
        },
      ),
    ]) {
      const said = await provider.clone().text();
      const answered = await tooLargeIfMinuteFree(provider);
      expect(answered.status).toBe(429);
      expect(answered.headers.get("retry-after")).toBe("20");
      expect(await answered.text()).toBe(said);
    }
  });

  test("an answer that is no 429 is not read", async () => {
    const ok = Response.json({ id: "msg_1" });
    expect(await tooLargeIfMinuteFree(ok)).toBe(ok);
  });
});
