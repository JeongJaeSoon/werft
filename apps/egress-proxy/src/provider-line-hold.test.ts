import { describe, expect, test } from "bun:test";
import {
  caughtWaitMs,
  heldInLine,
  lineGradeOf,
  lineWait,
  tooLargeIfMinuteFree,
  uncachedTextBytes,
  undecidedOf,
} from "./provider-line-hold.ts";

type Answer =
  | { kind: "granted" }
  | { kind: "refused"; status: number }
  | { kind: "undecided"; reasonCode?: string; askAgainMs?: number };

const bytesOf = (value: unknown) =>
  uncachedTextBytes(new TextEncoder().encode(JSON.stringify(value)));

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
    expect(uncachedTextBytes(new TextEncoder().encode("{not json"))).toBeNull();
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
    expect(uncachedTextBytes(new TextEncoder().encode(nested))).toBe(
      parses ? 1 : null,
    );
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

describe("caughtWaitMs", () => {
  const answer = (status: number, retryAfter?: string) =>
    new Response(null, {
      status,
      headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
    });

  test("a 429 with a wait in seconds that ends inside the hold is kept; any other answer is handed on", () => {
    expect(caughtWaitMs(answer(429, "7"), "second", 60_000)).toBe(7_000);
    for (const [response, grade, leftMs] of [
      // No grade on the grant: its authorizer keeps no line.
      [answer(429, "7"), undefined, 60_000],
      // The wait would end at or past the hold's end.
      [answer(429, "7"), "first", 7_000],
      // A spend limit's 429 names no wait; a date is not seconds.
      [answer(429), "first", 60_000],
      [answer(429, "Wed, 21 Oct 2026 07:28:00 GMT"), "first", 60_000],
      [answer(529, "7"), "first", 60_000],
      [answer(200), "first", 60_000],
    ] as const) {
      expect([
        response.status,
        grade,
        leftMs,
        caughtWaitMs(response, grade, leftMs),
      ]).toEqual([response.status, grade, leftMs, null]);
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
