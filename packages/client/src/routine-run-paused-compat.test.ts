import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { routineDetailSchema, routineRunSchema } from "@werft-ai/contracts";
import { createApiClient } from "./client.ts";
import { unwrap } from "./errors.ts";

const routineId = randomUUID();
const run = {
  id: randomUUID(),
  scheduled_at: "2026-12-18T00:00:00Z",
  state: "open",
  reason: null,
  missed_count: 0,
  session_id: randomUUID(),
  tokens_used: 1_500,
  ended_at: null,
} as const;
const detail = (runs: readonly object[]) => ({
  routine: {
    id: routineId,
    agent_id: randomUUID(),
    revision: 1,
    name: "monday pull requests",
    instructions: null,
    schedule: { kind: "daily", time: "09:00" } as const,
    time_zone: "Asia/Seoul",
    channel_id: "C1",
    thread_ts: null,
    run_token_max: 1_000,
    state: "on",
    paused_reason: null,
    next_run_at: null,
    consecutive_misses: 0,
    created_by_user_id: null,
    created_at: "2026-12-17T00:00:00Z",
  },
  runs,
  next_cursor: null,
});
const newRun = { ...run, paused_for_tokens: true };

test("a new web reads a run with paused_for_tokens, and one from an older server without it", () => {
  expect(routineDetailSchema.safeParse(detail([newRun])).success).toBe(true);
  expect(routineDetailSchema.safeParse(detail([run])).success).toBe(true);
});

test("a new web reads a run with paused_for_input, and a run from a server older than it, which keeps the earlier github_write_blocked_at", () => {
  const withInput = { ...run, paused_for_input: true };
  const earlier = { ...run, github_write_blocked_at: "2026-12-18T00:01:00Z" };
  for (const body of [withInput, earlier]) {
    expect(routineDetailSchema.safeParse(detail([body])).success).toBe(true);
  }
  expect(
    routineRunSchema.parse({ ...run, github_write_blocked_at: null })
      .paused_for_input,
  ).toBeUndefined();
});

test("an old web keeps a run with paused_for_tokens as it came: off and warn (production) pass it on, warn reports it once; only strict (development) refuses", async () => {
  const oldSchema = routineDetailSchema.extend({
    runs: routineRunSchema.omit({ paused_for_tokens: true }).array(),
  });
  expect(oldSchema.safeParse(detail([run])).success).toBe(true);
  const body = detail([newRun]);
  const mismatches: unknown[] = [];
  for (const validate of ["off", "warn", "strict"] as const) {
    const client = createApiClient({
      baseUrl: "https://example.invalid",
      validate,
      fetch: async () => Response.json(body),
      validators: {
        responses: {
          "GET /v1/routines/{id}": (value) => {
            const result = oldSchema.safeParse(value);
            return result.success
              ? []
              : result.error.issues.map((issue) => ({
                  path: issue.path.join("."),
                  message: issue.code,
                }));
          },
        },
      },
      onContractMismatch: (mismatch) => mismatches.push(mismatch),
    });
    const call = unwrap(
      client.GET("/v1/routines/{id}", {
        params: { path: { id: routineId }, query: { limit: 50 } },
      }),
    );
    if (validate === "strict") {
      await expect(call).rejects.toMatchObject({
        code: "CLIENT_CONTRACT_MISMATCH",
      });
    } else {
      expect<unknown>(await call).toEqual(body);
    }
  }
  expect(mismatches).toEqual([
    {
      operation: "GET /v1/routines/{id}",
      issues: [{ path: "runs.0", message: "unrecognized_keys" }],
    },
  ]);
});
