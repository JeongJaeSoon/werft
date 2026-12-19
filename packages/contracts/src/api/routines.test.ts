import { expect, test } from "bun:test";
import { routineRunSchema } from "./routines.ts";

test("a run from a server older than github_write_blocked_at reads as null", () => {
  const old = {
    id: crypto.randomUUID(),
    scheduled_at: "2026-12-18T00:00:00Z",
    state: "open",
    reason: null,
    missed_count: 0,
    session_id: crypto.randomUUID(),
    tokens_used: null,
    ended_at: null,
  };
  const parsed = routineRunSchema.parse(old);
  expect(parsed.github_write_blocked_at).toBeNull();
});
