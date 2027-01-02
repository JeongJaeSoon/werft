import { describe, expect, test } from "bun:test";
import { currentLineRank, type LineRank } from "@werft-ai/db/pool";
import { createLogger, noopTracer } from "@werft-ai/observability";
import {
  type ConversationRuntimeTurns,
  type EnvironmentRunStore,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import { enrolledRuntimeTokenOf } from "../testing/runtime-tokens.ts";
import { apiRoute, createApiApp } from "./app.ts";
import {
  createEgressAuthorizer,
  EGRESS_PRIVATE_DENY_PATH,
} from "./egress/egress-authorizer.ts";
import type { ApiKeyStore } from "./keys.ts";
import { INTERNAL_ROUTE_RANKS, V1_ROUTE_RANKS } from "./line-ranks.ts";
import { registerInternalApiRoutes } from "./routes/workers/internal.ts";

const RUNTIME_BEARER = crypto.randomUUID();

// Every call any family makes is refused, after noting the rank it ran in.
function internalApp(seen: LineRank[]) {
  const refuse = () => {
    seen.push(currentLineRank());
    throw new WorkerGatewayError(401, "UNAUTHORIZED", "No bearer");
  };
  const gateway = new Proxy({}, { get: () => refuse }) as WorkerGateway;
  const turns = new Proxy(
    {},
    { get: () => refuse },
  ) as ConversationRuntimeTurns;
  return createApiApp({
    registerInternalRoutes: (router) =>
      registerInternalApiRoutes(router, {
        workers: gateway,
        preparations: {
          runs: {} as EnvironmentRunStore,
          catalog: { repositories: {} },
          trusted: async () => [],
        },
        tracer: noopTracer,
        logger: createLogger({ sinks: [] }),
        conversationRuntime: {
          turns,
          readTools: { call: refuse, decide: refuse },
          runtimeTokenOf: enrolledRuntimeTokenOf([RUNTIME_BEARER]),
        },
      }),
  });
}

const post = (app: ReturnType<typeof internalApp>, path: string) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });

describe("the pool line's rank of every route", () => {
  test("every /internal endpoint names its rank, and the table names none that is gone", () => {
    const registered = internalApp([])
      .routes.filter(
        (route) =>
          route.method !== "ALL" && route.path.startsWith("/internal/"),
      )
      .map((route) => `${route.method} ${route.path}`);
    expect(registered.length).toBeGreaterThan(20);
    expect(
      registered.filter((route) => !INTERNAL_ROUTE_RANKS.has(route)),
    ).toEqual([]);
    expect(
      [...INTERNAL_ROUTE_RANKS.keys()].filter(
        (route) => !registered.includes(route),
      ),
    ).toEqual([]);
  });

  test("a worker's heartbeat, finalize and release wait ahead of its 1-second ask and its claim", async () => {
    const seen: LineRank[] = [];
    const app = internalApp(seen);
    for (const path of [
      "heartbeat",
      "finalize",
      "release",
      "append-events",
      "pending-control",
      "next-input",
      "bootstrap-claim",
    ]) {
      await post(app, `/internal/worker/${path}`);
    }
    expect(seen).toEqual([
      "finishing",
      "finishing",
      "finishing",
      "finishing",
      "other",
      "other",
      "other",
    ]);
  });

  test("Slack's signed requests are a person's, a GitHub delivery is not", () => {
    expect(V1_ROUTE_RANKS).toEqual({
      receiveSlackEvent: "person",
      receiveSlackInteraction: "person",
      receiveGitHubWebhook: "other",
    });
  });

  test("a /v1 request is a person's unless an agent's key sent it, and a listed route says its own", async () => {
    let kind: "personal" | "agent" | "operator" = "personal";
    const keyStore: ApiKeyStore = {
      async find() {
        return {
          id: "key-rank",
          ownerId: "owner-rank",
          workspaceId: null,
          kind,
          createdByUserId: kind === "personal" ? "user-rank" : null,
          creatorRole: null,
          scopes: ["sessions:read" as const],
          agentId: kind === "agent" ? "agent-rank" : null,
        };
      },
    };
    const ranked = (context: Context) => context.text(currentLineRank());
    const app = createApiApp({
      keyStore,
      registerRoutes: (router) => {
        router.get("/rank-probe", ranked);
      },
      registerPublicRoutes: (router) => {
        apiRoute(router, "receiveSlackEvent", ranked);
        apiRoute(router, "receiveGitHubWebhook", ranked);
      },
    });
    const sent = async (path: string, init?: RequestInit) => {
      const response = await app.request(path, init);
      return [response.status, await response.text()];
    };
    const byKey = () =>
      sent("/v1/rank-probe", {
        headers: { Authorization: "Bearer csp_rank_probe" },
      });
    expect(await byKey()).toEqual([200, "person"]);
    kind = "operator";
    expect(await byKey()).toEqual([200, "person"]);
    kind = "agent";
    expect(await byKey()).toEqual([200, "other"]);
    expect(
      await sent("/v1/slack/events/agent-rank", { method: "POST" }),
    ).toEqual([200, "person"]);
    expect(await sent("/v1/github/webhook", { method: "POST" })).toEqual([
      200,
      "other",
    ]);
  });

  test("the egress authorizer decides as finishing", async () => {
    const seen: LineRank[] = [];
    const bearer = crypto.randomUUID();
    const authorize = createEgressAuthorizer({
      gateway: {} as WorkerGateway,
      logger: createLogger({ sinks: [] }),
      token: bearer,
      privateDeny: async () => {
        seen.push(currentLineRank());
        return ["db.internal"];
      },
    });
    const response = await authorize(
      new Request(`http://authorizer.invalid${EGRESS_PRIVATE_DENY_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
        },
        body: "{}",
      }),
    );
    expect(response.status).toBe(200);
    expect(seen).toEqual(["finishing"]);
  });
});
