import { describe, expect, test } from "bun:test";
import { APPROVAL_CHECKPOINT_FAILURE_VALUES } from "../api/event.ts";
import { INT4_MAX } from "../shared/ids.ts";
import { registerPendingRequestSchema } from "./index.ts";

const body = (extra: Record<string, unknown> = {}) => ({
  session_id: "00000000-0000-4000-8000-000000000001",
  turn_id: "1",
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 1,
  request_id: "req_1",
  input_hash: "a".repeat(64),
  request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
  ...extra,
});
const checkpoint = {
  revision: 0,
  manifest_ref: "sessions/s/checkpoints/0000000000/att_1/m/manifest.json",
  manifest_sha256: "c".repeat(64),
  answers_through: 0,
};

describe("registerPendingRequestSchema checkpoint_failure", () => {
  test("a body without either field still parses, as older workers send it", () => {
    expect(registerPendingRequestSchema.safeParse(body()).success).toBe(true);
  });

  test("carries each failure reason through", () => {
    for (const reason of APPROVAL_CHECKPOINT_FAILURE_VALUES) {
      expect(
        registerPendingRequestSchema.parse(body({ checkpoint_failure: reason }))
          .checkpoint_failure,
      ).toBe(reason);
    }
  });

  test("refuses an unknown reason", () => {
    expect(
      registerPendingRequestSchema.safeParse(
        body({ checkpoint_failure: "publish_failed" }),
      ).success,
    ).toBe(false);
  });

  test("refuses a checkpoint and a failure together", () => {
    expect(
      registerPendingRequestSchema.safeParse(body({ checkpoint })).success,
    ).toBe(true);
    expect(
      registerPendingRequestSchema.safeParse(
        body({ checkpoint, checkpoint_failure: "capture_failed" }),
      ).success,
    ).toBe(false);
  });

  test("refuses a checkpoint whose answers_through an int4 column cannot hold", () => {
    const through = (answers_through: number) =>
      registerPendingRequestSchema.safeParse(
        body({ checkpoint: { ...checkpoint, answers_through } }),
      ).success;
    expect(through(INT4_MAX)).toBe(true);
    expect(through(INT4_MAX + 1)).toBe(false);
  });
});

describe("registerPendingRequestSchema: the folder of a call", () => {
  const taken = (extra: Record<string, unknown>) =>
    registerPendingRequestSchema.safeParse(
      body({ request: { ...body().request, ...extra } }),
    ).success;

  test("is a path within the workspace, or null for a place outside it", () => {
    for (const folder of [".", "payments", "payments/api", "..hidden", null]) {
      expect([folder, taken({ folder })]).toEqual([folder, true]);
    }
    expect(taken({})).toBe(true);
  });

  test("is never a whole path, a way out of the workspace or empty", () => {
    for (const folder of ["/", "/workspace/payments", "..", "../other", ""]) {
      expect([folder, taken({ folder })]).toEqual([folder, false]);
    }
  });
});

describe("registerPendingRequestSchema: a call auto mode refused", () => {
  const request = (extra: Record<string, unknown>) => ({
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command: "ls" },
      ...extra,
    },
  });

  test("carries the verdict, its reason and the run's policy", () => {
    for (const verdict of ["blocked", "unavailable"] as const) {
      const parsed = registerPendingRequestSchema.parse(
        body(
          request({
            classifier: { verdict, reason: "r" },
            classifier_limit: { kind: "in_all", count: 20, reason: "r" },
            policy_digest: "d".repeat(64),
          }),
        ),
      );
      expect(parsed.request).toMatchObject({
        classifier: { verdict, reason: "r" },
        classifier_limit: { kind: "in_all", count: 20, reason: "r" },
        policy_digest: "d".repeat(64),
      });
    }
  });

  test("refuses another verdict, an empty or overlong reason, an extra key and a policy that is not a sha256", () => {
    for (const extra of [
      { classifier: { verdict: "allowed", reason: "r" } },
      { classifier: { verdict: "blocked", reason: "" } },
      { classifier: { verdict: "blocked", reason: "r".repeat(1001) } },
      { classifier: { verdict: "blocked", reason: "r", rule: "x" } },
      { classifier_limit: { kind: "ever", count: 3, reason: "r" } },
      { classifier_limit: { kind: "in_all", count: 0, reason: "r" } },
      { policy_digest: "D".repeat(64) },
      { policy_digest: "d".repeat(63) },
    ]) {
      expect(
        registerPendingRequestSchema.safeParse(body(request(extra))).success,
      ).toBe(false);
    }
    expect(
      registerPendingRequestSchema.safeParse(
        body(
          request({
            classifier: { verdict: "blocked", reason: "r".repeat(1000) },
          }),
        ),
      ).success,
    ).toBe(true);
  });
});
