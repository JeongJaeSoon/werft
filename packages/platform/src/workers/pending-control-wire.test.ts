import { describe, expect, test } from "bun:test";
import {
  type PendingControlRequest,
  pendingControlRequestSchema,
  pendingControlResponseSchema,
} from "@werft-ai/contracts";

import type { WorkerFence } from "../ports/worker-unit-of-work.ts";
import {
  controlIntentOf,
  pendingControlInputOf,
} from "./pending-control-wire.ts";

const fence: WorkerFence = {
  sessionId: crypto.randomUUID(),
  attemptId: "att_1",
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 1,
};

function poll(extra: Partial<PendingControlRequest> = {}) {
  return pendingControlRequestSchema.parse({
    session_id: fence.sessionId,
    turn_id: "1",
    attempt_id: fence.attemptId,
    lease_epoch: 1,
    execution_generation: 1,
    auth_revision: 1,
    answers_after: 0,
    ...extra,
  });
}

describe("pendingControlInputOf", () => {
  test("a poll that announces no boundary stop is given none to read", () => {
    expect(pendingControlInputOf(fence, poll()).boundaryStop).toBeUndefined();
    expect(
      pendingControlInputOf(fence, poll({ capabilities: {} })).boundaryStop,
    ).toBeUndefined();
  });

  test("a decline from a poll that announces no boundary stop is not read", () => {
    expect(
      pendingControlInputOf(fence, poll({ boundary_stop_declined: "1" }))
        .boundaryStop,
    ).toBeUndefined();
  });

  test("a poll that announces the boundary stop reads one, and carries its decline", () => {
    const capabilities = { boundary_stop: true } as const;
    expect(
      pendingControlInputOf(fence, poll({ capabilities })).boundaryStop,
    ).toEqual({});
    expect(
      pendingControlInputOf(
        fence,
        poll({ capabilities, boundary_stop_declined: "1" }),
      ).boundaryStop,
    ).toEqual({ declined: "1" });
  });
});

describe("controlIntentOf", () => {
  const issuedAt = new Date("2026-12-06T00:00:00.000Z");
  const response = (control: ReturnType<typeof controlIntentOf>) =>
    pendingControlResponseSchema.parse({ answers: [], control });

  test("a boundary stop goes out with its turn and its reason", () => {
    const control = controlIntentOf({
      controlId: "boundary_stop:1",
      kind: "boundary_stop",
      turnId: "1",
      issuedAt,
      reason: "yield",
    });

    expect(response(control).control).toEqual({
      control_id: "boundary_stop:1",
      kind: "boundary_stop",
      target_turn_id: "1",
      issued_at: issuedAt.toISOString(),
      reason: "yield",
    });
  });

  test("no control goes out as null", () => {
    expect(controlIntentOf(null)).toBeNull();
  });
});
