import { expect, test } from "bun:test";
import { REQUEST_DEADLINE_MS } from "../api/deadline.ts";
import { SECRET_SCAN_TIMEOUT_MS } from "./secret-scan.ts";
import { SKILL_GATE_TIMEOUT_MS } from "./skill-gate.ts";

// The gate and then the secret scan run inside one request: a slow check has
// to end as "gate gave no answer" before the request's own deadline turns it
// into the general storage 503.
test("the skill gate and the secret scan time out well before the request deadline", () => {
  expect(SKILL_GATE_TIMEOUT_MS).toBe(11_000);
  expect(SECRET_SCAN_TIMEOUT_MS).toBe(4_000);
  expect(REQUEST_DEADLINE_MS).toBe(30_000);
  expect(SKILL_GATE_TIMEOUT_MS + SECRET_SCAN_TIMEOUT_MS).toBeLessThanOrEqual(
    REQUEST_DEADLINE_MS - 5_000,
  );
});
