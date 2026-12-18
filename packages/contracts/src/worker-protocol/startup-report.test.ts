import { describe, expect, test } from "bun:test";
import { INT4_MAX } from "../shared/index.ts";
import { WORKER_PROTOCOL_ROUTES } from "./index.ts";
import {
  startupReportRequestSchema,
  WORKER_START_KINDS,
} from "./startup-report.ts";

const scope = {
  session_id: crypto.randomUUID(),
  turn_id: null,
  attempt_id: `att_${crypto.randomUUID()}`,
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};

const report = (fields: Record<string, unknown>) =>
  startupReportRequestSchema.safeParse({
    ...scope,
    start_kind: "clone",
    workspace_ms: 1_200,
    engine_ms: 300,
    ...fields,
  });

describe("startup report", () => {
  test("is a worker protocol route", () => {
    expect(WORKER_PROTOCOL_ROUTES["/startup"].request).toBe(
      startupReportRequestSchema,
    );
  });

  test.each(WORKER_START_KINDS)("takes the start kind %s", (start_kind) => {
    expect(report({ start_kind }).success).toBe(true);
  });

  test("takes phases of zero", () => {
    expect(report({ workspace_ms: 0, engine_ms: 0 }).success).toBe(true);
  });

  test("takes phases up to the largest 32-bit integer", () => {
    expect(
      report({ workspace_ms: INT4_MAX, engine_ms: INT4_MAX }).success,
    ).toBe(true);
  });

  test.each([
    [
      "a workspace time past the largest 32-bit integer",
      { workspace_ms: INT4_MAX + 1 },
    ],
    [
      "an engine time past the largest 32-bit integer",
      { engine_ms: INT4_MAX + 1 },
    ],
    ["a negative workspace time", { workspace_ms: -1 }],
    ["a negative engine time", { engine_ms: -1 }],
    ["a missing workspace time", { workspace_ms: undefined }],
    ["a missing engine time", { engine_ms: undefined }],
    ["a missing start kind", { start_kind: undefined }],
    ["a fractional time", { engine_ms: 1.5 }],
    ["a refusal, which is no start", { start_kind: "refuse" }],
    ["a field it does not know", { pod_ms: 10 }],
  ])("refuses %s", (_, fields) => {
    expect(report(fields).success).toBe(false);
  });
});
