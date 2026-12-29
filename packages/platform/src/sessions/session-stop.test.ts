import { describe, expect, test } from "bun:test";
import type { AuthorizationReason } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
  type Caller,
  SessionServiceError,
} from "../access-control/index.ts";
import { createAuthorizationPolicy } from "../access-control/policy.ts";
import type {
  StopQueuedInput,
  StopQueuedResult,
} from "./ports/session-stops.ts";
import { createSessionStop } from "./session-stop.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";

function policy(
  outcome: "allow" | "deny",
  reason: AuthorizationReason = outcome === "allow" ? "ok" : "role",
): AuthorizationPolicy {
  return {
    authorize: async () => ({
      outcome,
      reason_code: reason,
      effective_scopes: [],
    }),
  } as unknown as AuthorizationPolicy;
}

// Allows everything and keeps which action it was asked about, for a test that
// a refusing policy cannot tell: it refuses whatever is asked.
function recording(): { policy: AuthorizationPolicy; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    policy: {
      authorize: async (request: { action: string }) => {
        asked.push(request.action);
        return { outcome: "allow", reason_code: "ok", effective_scopes: [] };
      },
    } as unknown as AuthorizationPolicy,
  };
}

// Called the way any input path calls it: no Slack event, no thread.
function stopWith(
  queued: StopQueuedResult,
  options: {
    authorization?: AuthorizationPolicy;
    caller?: Caller;
    interrupt?: () => Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  const cancels: StopQueuedInput[] = [];
  const interrupts: unknown[] = [];
  const stop = createSessionStop({
    authorization: options.authorization ?? policy("allow"),
    stops: {
      cancelQueued: async (input) => {
        calls.push("cancel");
        cancels.push(input);
        return queued;
      },
      stoppedIn: async () => {
        throw new Error("not asked here");
      },
    },
    interrupts: {
      interrupt: async (_actor, sessionId, input) => {
        calls.push("interrupt");
        interrupts.push({ sessionId, ...input });
        await options.interrupt?.();
        return { receipt_id: "r", receipt_status: "accepted" };
      },
    },
  });
  const caller = options.caller ?? testCaller("owner-a");
  const result = stop.stop(caller, SESSION, { idempotencyKey: "stop-1" });
  const restarted = (refusals?: "thrown", discardUnsaved?: true) =>
    stop.restart(caller, SESSION, {
      idempotencyKey: "stop-1",
      ...(refusals ? { refusals } : {}),
      ...(discardUnsaved ? { discardUnsaved } : {}),
    });
  return { result, restarted, calls, cancels, interrupts };
}

describe("createSessionStop", () => {
  test("cancels the queued input before the request, then interrupts the running turn", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 2,
      waits: 0,
      runningTurnId: "3",
      closed: false,
    });
    expect(await run.result).toEqual({
      outcome: "stopped",
      interrupted: true,
      cancelled: 2,
      closed: false,
    });
    expect(run.calls).toEqual(["cancel", "interrupt"]);
    expect(run.cancels.map((cancel) => cancel.sessionId)).toEqual([SESSION]);
    expect(run.interrupts).toEqual([
      {
        sessionId: SESSION,
        idempotencyKey: "stop-1",
        body: { target_turn_id: "3" },
      },
    ]);
  });

  test("queued input alone is stopped too", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    expect(await run.result).toEqual({
      outcome: "stopped",
      interrupted: false,
      cancelled: 1,
      closed: false,
    });
    expect(run.calls).toEqual(["cancel"]);
  });

  test("a task the stop closed before its first turn says so", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: true,
    });
    expect(await run.result).toEqual({
      outcome: "stopped",
      interrupted: false,
      cancelled: 1,
      closed: true,
    });
    expect(run.calls).toEqual(["cancel"]);
  });

  test("nothing running and nothing queued", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 0,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    expect(await run.result).toEqual({ outcome: "nothing_running" });
  });

  test("a turn put back in the queue since it was read is nothing to interrupt", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 0,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      {
        interrupt: async () => {
          throw new SessionServiceError("TURN_NOT_STARTED", "queued");
        },
      },
    );
    expect(await run.result).toEqual({ outcome: "nothing_running" });
  });

  test("a caller who may not control the session stops nothing", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization: policy("deny") },
    );
    expect(await run.result).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual([]);
  });

  test("asks whether the caller may control the session, not whether they may read it", async () => {
    const { policy: authorization, asked } = recording();
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization },
    );
    await run.result;
    expect(asked).toEqual(["session.control"]);
  });

  test("a caller an owner denied this is told apart from one who never could", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization: policy("deny", "restricted_by_policy") },
    );
    expect(await run.result).toEqual({ outcome: "restricted" });
    expect(run.calls).toEqual([]);
  });

  test("a caller who may only view the session is told so, whether the policy or the store finds it, and one that answers errors gets the policy's", async () => {
    const cancelled = {
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: "3",
      closed: false,
    } as const;
    for (const run of [
      stopWith(cancelled, { authorization: policy("deny", "share_view_only") }),
      stopWith({ outcome: "view_only" }),
    ]) {
      expect(await run.result).toEqual({ outcome: "view_only" });
      expect(await run.restarted()).toEqual({ outcome: "view_only" });
      await expect(run.restarted("thrown")).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: { reason_code: "share_view_only" },
      });
      expect(run.calls).not.toContain("interrupt");
    }
  });

  test("a viewer who holds sessions:read alone stops nothing", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      {
        authorization: createAuthorizationPolicy(),
        caller: testCaller("viewer-a", ["sessions:read"]),
      },
    );
    expect(await run.result).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual([]);
  });

  test("a caller who may not even see the session stops nothing, and is not asked again", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization: policy("deny", "not_found") },
    );
    expect(await run.result).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual([]);
  });

  test("an authorization that could not be decided is passed on, to be retried", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      {
        authorization: {
          authorize: async () => {
            throw new AuthorizationUndecidedError(new Error("store down"));
          },
        } as unknown as AuthorizationPolicy,
      },
    );
    await expect(run.result).rejects.toBeInstanceOf(
      AuthorizationUndecidedError,
    );
    expect(run.calls).toEqual([]);
  });

  test("a closed session is left as it is", async () => {
    const run = stopWith({ outcome: "closed" });
    expect(await run.result).toEqual({ outcome: "closed" });
    expect(run.calls).toEqual(["cancel"]);
  });
});

describe("restart", () => {
  test("stops the work as a stop does, asking the store to mark the session in the same cancel", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 2,
      waits: 0,
      runningTurnId: "3",
      closed: false,
    });
    await run.result;
    run.calls.length = 0;
    run.cancels.length = 0;

    expect(await run.restarted()).toEqual({
      outcome: "restarted",
      interrupted: true,
      cancelled: 2,
      closed: false,
    });
    expect(run.calls).toEqual(["cancel", "interrupt"]);
    expect(run.cancels).toMatchObject([
      { sessionId: SESSION, idempotencyKey: "stop-1", restart: true },
    ]);
  });

  // Keeps the policy's refusal of a restart apart from the store's, which
  // session-writer.test.ts holds under the lock.
  test("one who may interrupt the session but not control it stops it and restarts nothing", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 0,
        waits: 0,
        runningTurnId: null,
        othersWait: true,
        closed: false,
      },
      {
        authorization: {
          authorize: async ({
            resource,
          }: {
            resource: { session_act: string };
          }) => ({
            outcome: resource.session_act === "control" ? "deny" : "allow",
            reason_code: "role",
            effective_scopes: [],
          }),
        } as unknown as AuthorizationPolicy,
      },
    );
    expect(await run.result).toEqual({
      outcome: "nothing_running",
      othersWait: true,
    });
    expect(await run.restarted()).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual(["cancel"]);
  });

  test("gives up work that could not be saved only when asked to, and says what becomes of it", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 0,
      waits: 0,
      runningTurnId: null,
      closed: false,
      unsaved: "kept",
    });
    await run.result;
    run.cancels.length = 0;
    expect(await run.restarted()).toMatchObject({ unsaved: "kept" });
    await run.restarted(undefined, true);
    expect(run.cancels.map((cancel) => cancel.discardUnsaved)).toEqual([
      undefined,
      true,
    ]);
  });

  test("a stop asks for no restart", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 1,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    await run.result;
    expect(run.cancels.map((cancel) => "restart" in cancel)).toEqual([false]);
  });

  test("is a restart with nothing running too: the next claim still starts a new context", async () => {
    const run = stopWith({
      outcome: "cancelled",
      cancelled: 0,
      waits: 0,
      runningTurnId: null,
      closed: false,
    });
    expect(await run.restarted()).toEqual({
      outcome: "restarted",
      interrupted: false,
      cancelled: 0,
      closed: false,
    });
  });

  test("a caller who may not control the session restarts nothing", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization: policy("deny") },
    );
    await run.result;
    expect(await run.restarted()).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual([]);
  });

  test("asks whether the caller may control the session, not whether they may read it", async () => {
    const { policy: authorization, asked } = recording();
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      { authorization },
    );
    await run.result;
    asked.length = 0;
    await run.restarted();
    expect(asked).toEqual(["session.control"]);
  });

  test("a viewer who holds sessions:read alone restarts nothing, and nothing is cancelled", async () => {
    const run = stopWith(
      {
        outcome: "cancelled",
        cancelled: 1,
        waits: 0,
        runningTurnId: "3",
        closed: false,
      },
      {
        authorization: createAuthorizationPolicy(),
        caller: testCaller("viewer-a", ["sessions:read"]),
      },
    );
    expect(await run.restarted()).toEqual({ outcome: "not_permitted" });
    expect(run.calls).toEqual([]);
    expect(run.cancels).toEqual([]);
    expect(run.interrupts).toEqual([]);
  });

  test("a closed session, and one an operator decides on, are left as they are", async () => {
    expect(await stopWith({ outcome: "closed" }).restarted()).toEqual({
      outcome: "closed",
    });
    const held = stopWith({ outcome: "recovery_required" });
    expect(await held.restarted()).toEqual({ outcome: "recovery_required" });
    expect(held.calls).not.toContain("interrupt");
  });

  test.each([
    ["not_found", "NOT_FOUND"],
    ["actor_inactive", "FORBIDDEN"],
  ] as const)(
    "the store's %s is not_permitted to a thread, and %s to a caller that answers errors",
    async (outcome, code) => {
      const run = stopWith({ outcome });
      expect(await run.result).toEqual({ outcome: "not_permitted" });
      expect(await run.restarted()).toEqual({ outcome: "not_permitted" });
      await expect(run.restarted("thrown")).rejects.toMatchObject({ code });
      expect(run.calls).not.toContain("interrupt");
    },
  );

  test("under a key the other of a stop and a restart used is IDEMPOTENCY_CONFLICT, with nothing interrupted", async () => {
    const run = stopWith({ outcome: "conflict" });
    for (const asked of [run.result, run.restarted()]) {
      const error = await asked.then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(SessionServiceError);
      expect((error as SessionServiceError).code).toBe("IDEMPOTENCY_CONFLICT");
    }
    expect(run.calls).toEqual(["cancel", "cancel"]);
  });
});

describe("stoppedBefore", () => {
  function storeWith(stopped: boolean) {
    const asked: { sessionIds: readonly string[]; idempotencyKey: string }[] =
      [];
    const stop = createSessionStop({
      // Nothing is authorized: the answer only ends a post read again.
      authorization: policy("deny"),
      stops: {
        cancelQueued: async () => {
          throw new Error("no stop is made");
        },
        stoppedIn: async (input) => {
          asked.push(input);
          return stopped;
        },
      },
      interrupts: {
        interrupt: async () => {
          throw new Error("no turn is interrupted");
        },
      },
    });
    return { stop, asked };
  }

  test("asks the store about the closed sessions under the stop's key", async () => {
    const { stop, asked } = storeWith(true);
    expect(
      await stop.stoppedBefore([SESSION], { idempotencyKey: "stop-1" }),
    ).toBe(true);
    expect(asked).toEqual([
      { sessionIds: [SESSION], idempotencyKey: "stop-1" },
    ]);
    expect(
      await storeWith(false).stop.stoppedBefore([SESSION], {
        idempotencyKey: "stop-2",
      }),
    ).toBe(false);
  });

  test("a thread with no closed session made no stop, and the store is not asked", async () => {
    const { stop, asked } = storeWith(true);
    expect(await stop.stoppedBefore([], { idempotencyKey: "stop-1" })).toBe(
      false,
    );
    expect(asked).toEqual([]);
  });
});
