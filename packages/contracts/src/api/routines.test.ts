import { expect, test } from "bun:test";
import { editPersonRoutineRequestSchema } from "./person-routines.ts";
import { editRoutineRequestSchema, routineRunSchema } from "./routines.ts";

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

test("an edited name is held to its length, unless what was read had hidden parts, whose marks the server does not count", () => {
  const edit = {
    instructions: "정리",
    schedule: { kind: "daily", time: "09:00" },
    time_zone: "Asia/Seoul",
    revision: 1,
  };
  const digest = { hidden_digest: "a".repeat(64) };
  const long = "가".repeat(81);
  for (const schema of [
    editRoutineRequestSchema,
    editPersonRoutineRequestSchema,
  ]) {
    const takes = (over: object) =>
      schema.safeParse({ ...edit, ...over }).success;
    expect(takes({ name: "가".repeat(80) })).toBe(true);
    expect(takes({ name: long })).toBe(false);
    expect(takes({ name: long, ...digest })).toBe(true);
    expect(takes({ name: "", ...digest })).toBe(false);
    expect(takes({ name: "가".repeat(1025), ...digest })).toBe(false);
  }
});
