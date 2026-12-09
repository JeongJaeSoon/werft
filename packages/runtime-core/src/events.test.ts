import { describe, expect, test } from "bun:test";

import {
  mayBeEgressRefusal,
  type RuntimeEvent,
  type RuntimeEventHandlers,
  routeRuntimeEvent,
  type TurnEnded,
} from "./events.ts";

function ended(overrides: Partial<TurnEnded> = {}): TurnEnded {
  return {
    isError: true,
    abortedByStop: false,
    budgetExceeded: false,
    failure: { reason: "api_error", httpStatus: 403 },
    engineResult: {},
    cost: { countRestarted: false, unknown: true },
    inputs: [],
    ...overrides,
  };
}

describe("mayBeEgressRefusal", () => {
  test("an error turn the provider refused with a 403", () => {
    expect(mayBeEgressRefusal(ended())).toBe(true);
  });

  test("any other status, or none, is not one", () => {
    for (const httpStatus of [401, 402, 404, 429, 500]) {
      expect(
        mayBeEgressRefusal(ended({ failure: { reason: "x", httpStatus } })),
      ).toBe(false);
    }
    expect(mayBeEgressRefusal(ended({ failure: { reason: "x" } }))).toBe(false);
    const { failure: _, ...withoutFailure } = ended();
    expect(mayBeEgressRefusal(withoutFailure)).toBe(false);
  });

  test("a turn that did not fail, or that a stop aborted, is not one", () => {
    expect(mayBeEgressRefusal(ended({ isError: false }))).toBe(false);
    expect(mayBeEgressRefusal(ended({ abortedByStop: true }))).toBe(false);
  });
});

describe("routeRuntimeEvent", () => {
  const seen: string[] = [];
  const handlers: RuntimeEventHandlers = {
    public: (event) => void seen.push(`public:${event.event.id}`),
    "inputs.named": (event) => void seen.push(`named:${event.inputs.join()}`),
    "model.activity": () => void seen.push("activity"),
    "tool.called": (event) => void seen.push(`called:${event.toolCallId}`),
    "tool.admitted": (event) => void seen.push(`admitted:${event.toolCallId}`),
    "approval.requested": (event) =>
      void seen.push(`requested:${event.request.localId}`),
    "approval.resolved": (event) => void seen.push(`resolved:${event.localId}`),
    "runtime.warning": (event) => void seen.push(`warning:${event.kind}`),
    "turn.ended": () => {
      seen.push("ended");
      return Promise.resolve();
    },
  };

  test("hands each event to its own type's handler, once", () => {
    seen.length = 0;
    const events: RuntimeEvent[] = [
      { type: "inputs.named", inputs: ["a", "b"] },
      { type: "model.activity" },
      { type: "tool.called", toolCallId: "t1", tool: "Bash" },
      { type: "tool.admitted", toolCallId: "t1" },
      { type: "approval.resolved", localId: "l1", outcome: "withdrawn" },
      { type: "runtime.warning", kind: "api_retry", detail: {} },
    ];
    for (const event of events) routeRuntimeEvent(event, handlers);
    expect(seen).toEqual([
      "named:a,b",
      "activity",
      "called:t1",
      "admitted:t1",
      "resolved:l1",
      "warning:api_retry",
    ]);
  });

  test("gives back the handler's promise, and nothing for a handler that returns none", async () => {
    seen.length = 0;
    const settling = routeRuntimeEvent(
      { type: "turn.ended", turn: ended() },
      handlers,
    );
    expect(settling).toBeInstanceOf(Promise);
    await settling;
    expect(
      routeRuntimeEvent({ type: "model.activity" }, handlers),
    ).toBeUndefined();
    expect(seen).toEqual(["ended", "activity"]);
  });
});
