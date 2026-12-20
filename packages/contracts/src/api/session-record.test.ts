import { describe, expect, test } from "bun:test";
import { sessionTaskSchema } from "./session.ts";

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
