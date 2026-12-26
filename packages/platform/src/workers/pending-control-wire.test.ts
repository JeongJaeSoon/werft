import { describe, expect, test } from "bun:test";
import {
  type PendingControlRequest,
  pendingControlRequestSchema,
  pendingControlResponseSchema,
} from "@werft-ai/contracts";

import type {
  PendingControlQuiet,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import { testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import {
  controlIntentOf,
  pendingControlInputOf,
  pendingControlResponseOf,
} from "./pending-control-wire.ts";
import type {
  WorkerFence,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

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

describe("pendingControlResponseOf", () => {
  const response = (result: { cancelled?: string[] }) =>
    pendingControlResponseSchema.parse(
      pendingControlResponseOf(
        { outcome: "ok", control: null, answers: [], ...result },
        poll(),
        undefined,
      ),
    );

  test("each request the platform cancelled goes out with why", () => {
    const { cancelled } = response({ cancelled: ["req_1", "req_2"] });
    expect(cancelled?.map((request) => request.request_id)).toEqual([
      "req_1",
      "req_2",
    ]);
    for (const { message } of cancelled ?? []) {
      expect(message).toContain("managing team changed");
    }
  });

  test("a poll with nothing cancelled does not say so", () => {
    for (const none of [{}, { cancelled: [] }]) {
      expect(response(none)).toEqual({ control: null, answers: [] });
    }
  });
});

describe("quietPendingControl", () => {
  /** A gateway whose store answers `quiet`, counting what the old path costs. */
  function gatewayAnswering(quiet: PendingControlQuiet) {
    const calls = { resolveCredential: 0, pendingControlAtomic: 0 };
    const work = {
      resolveCredential: async () => {
        calls.resolveCredential += 1;
        return {
          kind: "session",
          attemptId: fence.attemptId,
          sessionId: fence.sessionId,
          leaseEpoch: fence.leaseEpoch,
          executionGeneration: fence.executionGeneration,
          authRevision: fence.authRevision,
        };
      },
    } as unknown as WorkerUnitOfWork;
    const pending = {
      pendingControlQuiet: async () => quiet,
      pendingControlAtomic: async () => {
        calls.pendingControlAtomic += 1;
        return { outcome: "ok", control: null, answers: [] };
      },
    } as unknown as WorkerPendingStore;
    const gateway = createWorkerGateway({
      work,
      pending,
      catalog: testCatalog({}),
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 2_000,
      },
    });
    return { gateway, calls };
  }

  test("a stale verdict is the fenced read's 409 STALE_EPOCH, asked of nothing else", async () => {
    const { gateway, calls } = gatewayAnswering("stale");
    await expect(
      gateway.quietPendingControl("wsc_token", poll()),
    ).rejects.toMatchObject({
      status: 409,
      code: "STALE_EPOCH",
      message: "Another epoch owns this session",
    });
    expect(calls).toEqual({ resolveCredential: 0, pendingControlAtomic: 0 });
  });

  test("an empty verdict is the empty answer, asked of nothing else", async () => {
    const { gateway, calls } = gatewayAnswering("empty");
    expect(await gateway.quietPendingControl("wsc_token", poll())).toEqual({
      control: null,
      answers: [],
    });
    expect(calls).toEqual({ resolveCredential: 0, pendingControlAtomic: 0 });
  });

  test("an ask verdict is left to the old path, which authenticates once and reads once", async () => {
    const { gateway, calls } = gatewayAnswering("ask");
    const request = poll();
    expect(await gateway.quietPendingControl("wsc_token", request)).toBeNull();
    const principal = await gateway.authenticate("wsc_token");
    await gateway.pendingControl(principal, request, true);
    expect(calls).toEqual({ resolveCredential: 1, pendingControlAtomic: 1 });
  });

  test("a poll that reports is never asked quietly", async () => {
    const { gateway } = gatewayAnswering("stale");
    expect(
      await gateway.quietPendingControl(
        "wsc_token",
        poll({ settled: [{ request_id: "req_1", outcome: "expired" }] }),
      ),
    ).toBeNull();
  });
});
