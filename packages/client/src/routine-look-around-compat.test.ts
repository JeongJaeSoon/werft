import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { routineSchema } from "@werft-ai/contracts";

test("a new client reads a routine from a server that predates look-around as a task one without sources", () => {
  const beforeLookAround = {
    id: randomUUID(),
    agent_id: randomUUID(),
    revision: 1,
    name: "monday pull requests",
    instructions: null,
    schedule: { kind: "daily", time: "09:00" },
    time_zone: "Asia/Seoul",
    channel_id: "C1",
    thread_ts: null,
    run_token_max: null,
    state: "on",
    paused_reason: null,
    next_run_at: null,
    consecutive_misses: 0,
    created_by_user_id: null,
    created_at: "2026-12-17T00:00:00Z",
  };
  const read = routineSchema.parse(beforeLookAround);
  expect(read.kind).toBe("task");
  expect(read.sources).toBeNull();
});
