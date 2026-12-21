import { expect, test } from "bun:test";
import { routineRunSchema } from "./routines.ts";

const oldRun = () => ({
  id: crypto.randomUUID(),
  scheduled_at: "2026-12-18T00:00:00Z",
  state: "open",
  reason: null,
  missed_count: 0,
  session_id: crypto.randomUUID(),
  tokens_used: null,
  ended_at: null,
});

test("a run from a server older than github_write_blocked_at reads as null", () => {
  const parsed = routineRunSchema.parse(oldRun());
  expect(parsed.github_write_blocked_at).toBeNull();
});

test("a run from a server older than paused_for_input reads without it, and one from the field's own server reads it", () => {
  expect(routineRunSchema.parse(oldRun()).paused_for_input).toBeUndefined();
  expect(
    routineRunSchema.parse({ ...oldRun(), paused_for_input: true })
      .paused_for_input,
  ).toBe(true);
});

test("a run from the server that wrote github_write_blocked_at still reads as it came", () => {
  const at = "2026-12-18T00:01:00Z";
  const parsed = routineRunSchema.parse({
    ...oldRun(),
    github_write_blocked_at: at,
  });
  expect(parsed.github_write_blocked_at).toBe(at);
});
