import { expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  WORKER_CALL_WINDOW_MS,
  WORKER_CALLS_PER_WINDOW,
  WORKER_PROTOCOL_ROUTES,
} from "@werft-ai/contracts";
import { type WorkerGateway, WorkerGatewayError } from "@werft-ai/platform";
import { createApiApp } from "../../app.ts";
import { workerCallsOf } from "../../rate-limit.ts";
import { registerWorkerRoutes } from "./worker.ts";

test("one attempt's calls past the pace are a retryable 429 before storage is read, on every route but the heartbeat, until the window ends, and no other attempt's", async () => {
  let at = 1_000;
  let authenticated = 0;
  const unknown = async () => {
    authenticated += 1;
    throw new WorkerGatewayError(401, "UNAUTHORIZED", "no such token");
  };
  const calls = workerCallsOf(() => at);
  const app = createApiApp({
    registerInternalRoutes: (router) =>
      registerWorkerRoutes(
        router,
        {
          authenticate: unknown,
          heartbeat: unknown,
          quietPendingControl: unknown,
        } as unknown as WorkerGateway,
        undefined,
        undefined,
        calls,
      ),
  });
  const fast = crypto.randomUUID();
  const other = crypto.randomUUID();
  const ask = (path: string, token: string, method = "POST") =>
    app.request(`/internal/worker${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      ...(method === "POST" ? { body: "{}" } : {}),
    });

  expect((await ask("/next-input", fast)).status).toBe(401);
  for (let call = 2; call < WORKER_CALLS_PER_WINDOW; call += 1) calls(fast);
  expect((await ask("/append-events", fast)).status).toBe(401);
  const before = authenticated;

  const routes = [
    ...Object.keys(WORKER_PROTOCOL_ROUTES)
      .filter((path) => path !== "/heartbeat")
      .map((path) => [path, "POST"] as const),
    ["/attempts/att_1/extensions/abc", "GET"] as const,
  ];
  for (const [path, method] of routes) {
    const refused = await ask(path, fast, method);
    expect(refused.status, path).toBe(429);
    expect(refused.headers.get("Retry-After"), path).toBe(
      String(WORKER_CALL_WINDOW_MS / 1_000),
    );
    expect(
      apiErrorResponseSchema.parse(await refused.json()).error,
      path,
    ).toMatchObject({ code: "RATE_LIMITED", retryable: true });
  }
  expect(authenticated).toBe(before);

  expect((await ask("/heartbeat", fast)).status).toBe(401);
  expect((await ask("/append-events", other)).status).toBe(401);
  at += WORKER_CALL_WINDOW_MS;
  expect((await ask("/append-events", fast)).status).toBe(401);
});
