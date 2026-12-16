import { describe, expect, test } from "bun:test";
import {
  PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
  PROVIDER_LINE_HEAD_QUIET_MS,
  PROVIDER_LINE_LATER_BY_SENT_MS,
  PROVIDER_LINE_OUTS_KEPT_MS,
  PROVIDER_LINE_SEND_INTERVAL_MS,
  PROVIDER_REQUEST_BYTES_A_TOKEN,
  providerLineAnswer,
} from "./provider-line.ts";

const head = { grade: "first", waitLeftMs: 0, ahead: 0 } as const;

test("a second-grade row stands 10 s later for each call of its owner the line let out in the last minute", () => {
  expect(PROVIDER_LINE_LATER_BY_SENT_MS).toBe(10_000);
  expect(PROVIDER_LINE_OUTS_KEPT_MS).toBe(60_000);
});

describe("providerLineAnswer", () => {
  test("no call goes while the provider's wait runs, and it asks again when the wait is over", () => {
    expect(
      providerLineAnswer({ ...head, waitLeftMs: 3_000, headOutMs: null }),
    ).toEqual({ go: false, grade: "first", askAgainMs: 3_000 });
  });

  test("after a 429 the head is let out alone", () => {
    expect(providerLineAnswer({ ...head, headOutMs: null })).toEqual({
      go: true,
    });
  });

  test("the call next in line waits out the head's quiet time, then goes", () => {
    expect(providerLineAnswer({ ...head, headOutMs: 500 })).toEqual({
      go: false,
      grade: "first",
      askAgainMs: PROVIDER_LINE_HEAD_QUIET_MS - 500,
    });
    expect(
      providerLineAnswer({ ...head, headOutMs: PROVIDER_LINE_HEAD_QUIET_MS }),
    ).toEqual({ go: true });
  });

  test("a call with rows ahead of it waits however long the head has been out", () => {
    expect(
      providerLineAnswer({ ...head, ahead: 3, headOutMs: 60_000 }),
    ).toEqual({
      go: false,
      grade: "first",
      askAgainMs: 3 * PROVIDER_LINE_SEND_INTERVAL_MS,
    });
  });

  test("a call whose turn has come goes a send interval after the call let out before it, and is told the time left to the millisecond", () => {
    const flowing = { ...head, headOutMs: 60_000 };
    expect(providerLineAnswer({ ...flowing, sinceLastOutMs: 59.2 })).toEqual({
      go: false,
      grade: "first",
      askAgainMs: Math.ceil(PROVIDER_LINE_SEND_INTERVAL_MS - 59.2),
    });
    for (const sinceLastOutMs of [PROVIDER_LINE_SEND_INTERVAL_MS, null]) {
      expect(providerLineAnswer({ ...flowing, sinceLastOutMs })).toEqual({
        go: true,
      });
    }
  });

  test("a last send the clock puts in the future tells a call to ask again no later than the longest wait", () => {
    expect(
      providerLineAnswer({
        ...head,
        headOutMs: 60_000,
        sinceLastOutMs: -60_000,
      }),
    ).toEqual({
      go: false,
      grade: "first",
      askAgainMs: PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
    });
  });

  test("the head let out after a 429 keeps the send interval too", () => {
    expect(
      providerLineAnswer({ ...head, headOutMs: null, sinceLastOutMs: 100 }),
    ).toEqual({
      go: false,
      grade: "first",
      askAgainMs: PROVIDER_LINE_SEND_INTERVAL_MS - 100,
    });
  });

  test("a call far back is told to ask again no later than the longest wait", () => {
    expect(
      providerLineAnswer({
        grade: "second",
        waitLeftMs: 90_000,
        ahead: 400,
        headOutMs: null,
      }),
    ).toEqual({
      go: false,
      grade: "second",
      askAgainMs: PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
    });
  });

  test("a request whose text alone is more tokens than the provider gives in a minute is too large, wherever it stands; one that just fits, or whose bytes or the provider's figure is not known, waits its turn", () => {
    const waiting = { grade: "second", waitLeftMs: 9_000, ahead: 3 } as const;
    const asked = (
      uncachedBytes: number | undefined,
      minuteInputTokens: number | null,
    ) =>
      providerLineAnswer({
        ...waiting,
        headOutMs: null,
        uncachedBytes,
        minuteInputTokens,
      });
    const fits = 50_000 * PROVIDER_REQUEST_BYTES_A_TOKEN;
    expect(asked(fits + 1, 50_000)).toEqual({ go: false, tooLarge: true });
    for (const [bytes, tokens] of [
      [fits, 50_000],
      [undefined, 50_000],
      [fits + 1, null],
    ] as const) {
      expect([bytes, tokens, asked(bytes, tokens)]).toEqual([
        bytes,
        tokens,
        { go: false, grade: "second", askAgainMs: expect.any(Number) },
      ]);
    }
  });

  test("a wait almost over still asks again a step later", () => {
    expect(
      providerLineAnswer({ ...head, waitLeftMs: 10, headOutMs: null }),
    ).toEqual({
      go: false,
      grade: "first",
      askAgainMs: PROVIDER_LINE_SEND_INTERVAL_MS,
    });
  });
});
