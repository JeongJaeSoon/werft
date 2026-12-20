import { describe, expect, test } from "bun:test";
import { sessionTaskSchema } from "./session.ts";
import { turnSummarySchema } from "./turn.ts";

/*
 * The values the session record reads. Each is added to a response an older
 * server sends without it and an older web reads without knowing it, so the
 * old shape must still parse and the new one must come through whole.
 */

const TASK = {
  closing: { event_rules: true, idle_days: 7, quiet_after_limit_days: 2 },
  limits: null,
  turns: 1,
  worked_ms: 1000,
  limits_reached: false,
  last_activity_at: "2027-01-15T08:00:00.000Z",
  estimated_close_at: null,
  estimated_close_rule: null,
  closed_reason: "completed",
  closed_by: "requester",
};

describe("task.closed_at", () => {
  test("a task from a server before the field parses, with no closed_at", () => {
    expect(sessionTaskSchema.parse(TASK).closed_at).toBeUndefined();
  });

  test("a time, and null for a task closed before the time was kept, parse", () => {
    const at = "2027-01-15T09:00:00.000Z";
    expect(sessionTaskSchema.parse({ ...TASK, closed_at: at }).closed_at).toBe(
      at,
    );
    expect(
      sessionTaskSchema.parse({ ...TASK, closed_at: null }).closed_at,
    ).toBeNull();
  });
});

const TURN = {
  turn_id: "1",
  session_id: "3f5c1c52-0c5a-4a52-9b0c-6f6f2f0c8a11",
  status: "completed",
  message: "run",
  terminal_reason: null,
  checkpoint_revision: null,
  created_at: "2027-01-15T08:00:00.000Z",
  started_at: null,
  ended_at: null,
};

describe("turn.routine", () => {
  test("a turn from a server before the field reads as no routine", () => {
    expect(turnSummarySchema.parse(TURN).routine).toBeNull();
  });

  test("a routine with its name parses, and one without a name does not", () => {
    const routine = {
      id: "0b1f7d1e-6a53-4e0b-8a43-0d3f2c9a7e55",
      name: "monday pull requests",
    };
    expect(turnSummarySchema.parse({ ...TURN, routine }).routine).toEqual(
      routine,
    );
    expect(
      turnSummarySchema.safeParse({
        ...TURN,
        routine: { ...routine, name: "" },
      }).success,
    ).toBe(false);
  });
});
