import { describe, expect, test } from "bun:test";
import {
  PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
  PROVIDER_LINE_ASK_STEP_MS,
  PROVIDER_LINE_HEAD_QUIET_MS,
  providerLineAnswer,
} from "./provider-line.ts";

const head = { grade: "first", waitLeftMs: 0, ahead: 0 } as const;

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
      askAgainMs: 3 * PROVIDER_LINE_ASK_STEP_MS,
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

  test("a wait almost over still asks again a step later", () => {
    expect(
      providerLineAnswer({ ...head, waitLeftMs: 10, headOutMs: null }),
    ).toEqual({
      go: false,
      grade: "first",
      askAgainMs: PROVIDER_LINE_ASK_STEP_MS,
    });
  });
});
