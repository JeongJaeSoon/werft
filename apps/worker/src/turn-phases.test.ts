import { describe, expect, test } from "bun:test";
import type { RuntimeEvent } from "@werft-ai/runtime-core";

import { TurnPhases } from "./turn-phases.ts";

function clock() {
  let now = 1_000;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const called = (toolCallId: string): RuntimeEvent => ({
  type: "tool.called",
  toolCallId,
  tool: "Bash",
});
const resultOf = (data: Record<string, unknown>): RuntimeEvent => ({
  type: "public",
  event: { event: "tool_result", data } as never,
});
const asked = (localId: string): RuntimeEvent => ({
  type: "approval.requested",
  request: { localId, toolCallId: "t1", kind: "permission" } as never,
});

describe("TurnPhases", () => {
  test("time with nothing open is the model's, and run is the sum of the parts", () => {
    const time = clock();
    const phases = new TurnPhases(time.now);
    time.advance(40);

    expect(phases.report()).toEqual({
      run: 40,
      model: 40,
      tool: 0,
      approval_wait: 0,
      wrap_up: 0,
    });
  });

  test("a tool call counts from its call to its result, by either id it carries", () => {
    const time = clock();
    const phases = new TurnPhases(time.now);
    time.advance(5);
    phases.onEvent(called("t1"));
    phases.onEvent(called("t2"));
    time.advance(30);
    phases.onEvent(resultOf({ tool_use_id: "t1" }));
    time.advance(10);
    phases.onEvent(resultOf({ tool_result: { tool_call_id: "t2" } }));
    time.advance(7);

    expect(phases.report()).toMatchObject({ model: 12, tool: 40 });
  });

  test("awaiting a person's answer outranks the tool it holds back", () => {
    const time = clock();
    const phases = new TurnPhases(time.now);
    phases.onEvent(called("t1"));
    time.advance(10);
    phases.onEvent(asked("w1"));
    time.advance(1_000);
    phases.waitEnded("w1");
    time.advance(20);
    phases.onEvent(resultOf({ tool_use_id: "t1" }));

    expect(phases.report()).toMatchObject({
      model: 0,
      tool: 30,
      approval_wait: 1_000,
    });
  });

  test("a request withdrawn by the engine ends the wait too", () => {
    const time = clock();
    const phases = new TurnPhases(time.now);
    phases.onEvent(asked("w1"));
    time.advance(15);
    phases.onEvent({ type: "approval.resolved", localId: "w1" } as never);
    time.advance(5);

    expect(phases.report()).toMatchObject({ approval_wait: 15, model: 5 });
  });

  test("from the engine's result on, whatever is still open, the time is wrap-up", () => {
    const time = clock();
    const phases = new TurnPhases(time.now);
    phases.onEvent(called("t1"));
    time.advance(10);
    phases.onEvent({ type: "turn.ended", turn: {} as never });
    time.advance(25);
    phases.ending();
    time.advance(5);

    expect(phases.report()).toEqual({
      run: 40,
      model: 0,
      tool: 10,
      approval_wait: 0,
      wrap_up: 30,
    });
  });
});
