import { describe, expect, test } from "bun:test";
import {
  readSessionAccess,
  TurnBlockedError,
  waitForPushRequest,
  waitForReceipt,
  waitForTurn,
} from "./index.ts";
import { apiError, fakeApi, json, werft } from "./testing/fake-api.ts";

const NOW = "2026-10-21T00:00:00.000Z";

test("the session view keeps feature availability, scopes, budget and queue pressure independent", async () => {
  const api = fakeApi(({ path }) => {
    if (path === "/v1/auth/me")
      return json(200, { permissions: [], scopes: ["sessions:read"] });
    if (path === "/v1/sessions/s1")
      return json(200, {
        revision: 2,
        start_fresh_available: true,
        egress_accesses_readable: false,
        wait_reason: "waiting_for_slot",
      });
    if (path === "/v1/sessions/s1/usage")
      return json(200, {
        cost_limit_usd: "1",
        cost: { amount_usd: "0.9999", complete: false },
        budget_exceeded: false,
        token_limit: null,
      });
    return apiError(404, "NOT_FOUND");
  });
  const view = await readSessionAccess(werft(api.fetch), "s1");
  expect(view).toMatchObject({
    permissions: [],
    scopes: ["sessions:read"],
    features: { start_fresh_available: true, egress_accesses_readable: false },
    availability: { revision: 2, wait_reason: "waiting_for_slot" },
    usage: {
      budget_exceeded: false,
      cost_limit_usd: "1",
      cost: { amount_usd: "0.9999", complete: false },
      token_limit: null,
    },
  });
  expect(api.seen).toHaveLength(3);
  expect(api.seen.every((r) => r.method === "GET")).toBe(true);
});

test("an inaccessible usage record fails the read instead of reporting an empty budget", async () => {
  const api = fakeApi(({ path }) =>
    path.endsWith("/usage") ? apiError(403, "FORBIDDEN") : json(200, {}),
  );
  await expect(readSessionAccess(werft(api.fetch), "s1")).rejects.toMatchObject(
    { code: "FORBIDDEN" },
  );
});

function turn(status: string, ended = false) {
  return {
    turn_id: "t1",
    session_id: "s1",
    status,
    message: "hi",
    terminal_reason: null,
    checkpoint_revision: null,
    created_at: NOW,
    started_at: NOW,
    ended_at: ended ? NOW : null,
    result: null,
    usage: null,
    attempts: [],
  };
}

/** A session with one turn that ends on its `reads`-th read. */
function session(reads: number, admission: () => string) {
  let read = 0;
  return fakeApi(({ path }) => {
    if (path === "/v1/sessions/s1/turns/t1")
      return json(
        200,
        ++read >= reads ? turn("completed", true) : turn("needs_input"),
      );
    if (path === "/v1/sessions/s1")
      return json(200, { admission_state: admission(), attention: null });
    return apiError(404, "NOT_FOUND");
  });
}

describe("waitForTurn", () => {
  test("fails with TurnBlockedError once the session leaves active for a state that needs someone", async () => {
    const api = session(Number.POSITIVE_INFINITY, () => "paused");
    const error = await waitForTurn(werft(api.fetch), "s1", "t1", {
      pollIntervalMs: 5,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TurnBlockedError);
    expect((error as TurnBlockedError).code).toBe("TURN_BLOCKED");
    expect((error as TurnBlockedError).details).toEqual({
      admission_state: "paused",
    });
  });

  test("a turn that ended just before the session closed is returned, not reported blocked", async () => {
    let turnReads = 0;
    const api = fakeApi(({ path }) =>
      path === "/v1/sessions/s1"
        ? json(200, { admission_state: "closed", attention: null })
        : json(
            200,
            ++turnReads === 1 ? turn("running") : turn("completed", true),
          ),
    );
    const ended = await waitForTurn(werft(api.fetch), "s1", "t1", {
      pollIntervalMs: 5,
    });
    expect(ended.status).toBe("completed");
    expect(turnReads).toBe(2);
  });

  test("keeps waiting through a state that passes on its own", async () => {
    const states = ["closing", "pausing", "active"];
    const api = session(4, () => states.shift() ?? "active");
    const ended = await waitForTurn(werft(api.fetch), "s1", "t1", {
      pollIntervalMs: 5,
    });
    expect(ended.status).toBe("completed");
    expect(states).toEqual([]);
  });

  test("a turn status newer than this SDK still ends the wait when ended_at is set", async () => {
    const api = fakeApi(() => json(200, turn("brand_new_terminal", true)));
    const ended = await waitForTurn(werft(api.fetch), "s1", "t1");
    expect(ended.status).toBe("brand_new_terminal");
  });

  test("a retryable read failure waits for the next poll; a 403 ends the wait", async () => {
    let calls = 0;
    const flaky = fakeApi(() =>
      ++calls === 1
        ? apiError(503, "BACKEND_UNAVAILABLE", { retryable: true })
        : json(200, turn("completed", true)),
    );
    const ended = await waitForTurn(
      werft(flaky.fetch, { maxRetries: 0 }),
      "s1",
      "t1",
      { pollIntervalMs: 5 },
    );
    expect(ended.status).toBe("completed");

    const forbidden = fakeApi(() => apiError(403, "FORBIDDEN"));
    const error = await waitForTurn(werft(forbidden.fetch), "s1", "t1", {
      pollIntervalMs: 5,
    }).catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("FORBIDDEN");
  });
});

describe("waitForReceipt and waitForPushRequest", () => {
  test("poll until the receipt leaves accepted", async () => {
    const statuses = ["accepted", "accepted", "succeeded"];
    const api = fakeApi(() =>
      json(200, { id: "r1", operation: "close", status: statuses.shift() }),
    );
    const receipt = await waitForReceipt(werft(api.fetch), "r1", {
      pollIntervalMs: 5,
    });
    expect(receipt.status).toBe("succeeded");
    expect(api.seen).toHaveLength(3);
  });

  for (const status of ["failed", "unknown"] as const) {
    test(`ends on a receipt that is ${status}, not only succeeded`, async () => {
      const api = fakeApi(() =>
        json(200, {
          id: "r1",
          operation: "create_session",
          status,
          error: { code: "INTERNAL_ERROR", message: "x" },
        }),
      );
      const receipt = await waitForReceipt(werft(api.fetch), "r1", {
        pollIntervalMs: 5,
      });
      expect(receipt.status).toBe(status);
      expect(api.seen).toHaveLength(1);
    }, 2_000);
  }

  test("poll until the push request is pushed, failed or rejected", async () => {
    const states = ["requested", "approved", "pushing", "pushed"];
    const api = fakeApi(() => json(200, { id: "pr1", state: states.shift() }));
    const push = await waitForPushRequest(werft(api.fetch), "s1", "pr1", {
      pollIntervalMs: 5,
    });
    expect(push.state).toBe("pushed");
    expect(api.seen[0]?.path).toBe("/v1/sessions/s1/push-requests/pr1");
  });

  test("the next poll waits out a Retry-After the request itself would not wait for", async () => {
    const at: number[] = [];
    const api = fakeApi(() => {
      at.push(Date.now());
      return at.length === 1
        ? apiError(
            429,
            "RATE_LIMITED",
            { retryable: true },
            { "retry-after": "1" },
          )
        : json(200, { id: "r1", operation: "close", status: "succeeded" });
    });
    const receipt = await waitForReceipt(
      werft(api.fetch, { maxRetryDelayMs: 10 }),
      "r1",
      { pollIntervalMs: 5 },
    );
    expect(receipt.status).toBe("succeeded");
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(990);
  });
});
