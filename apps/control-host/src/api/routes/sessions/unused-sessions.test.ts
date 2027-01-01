import { describe, expect, test } from "bun:test";
import type { AuthorizationPolicy, SessionCleanup } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerUnusedSessionRoutes } from "./unused-sessions.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/unused-sessions.test.ts",
);
const WORKSPACE = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

function app(
  unused: SessionCleanup["unused"],
  outcome: "allow" | "deny" = "allow",
) {
  const judged: unknown[] = [];
  const authorization = {
    authorize: async ({
      action,
      resource,
    }: Parameters<AuthorizationPolicy["authorize"]>[0]) => {
      judged.push([action, resource.kind, resource.id]);
      return { outcome, reason_code: outcome === "allow" ? "allowed" : "role" };
    },
  } as unknown as AuthorizationPolicy;
  return {
    judged,
    api: createApiApp({
      registerRoutes: (router) =>
        registerUnusedSessionRoutes(router, authorization, { unused }),
    }),
  };
}
const ask = (api: ReturnType<typeof app>["api"], query: string) =>
  api.request(`/v1/workspace/unused-sessions${query}`, { headers: owner });

describe("GET /v1/workspace/unused-sessions", () => {
  test("counts in the caller's workspace what the period asked for would delete", async () => {
    const asked: unknown[] = [];
    const { api, judged } = app(async (input) => {
      asked.push(input);
      return { due: 12, more: false, booked: 1 };
    });
    const response = await ask(api, "?after_days=60");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ due: 12, more: false, booked: 1 });
    expect(asked).toEqual([
      { workspaceId: WORKSPACE, periodDays: 60, atMost: 1000 },
    ]);
    expect(judged).toEqual([
      ["session_cleanup.manage", "workspace", WORKSPACE],
    ]);
  });

  test("refuses a period that cannot be saved", async () => {
    const { api } = app(async () => {
      throw new Error("must not be asked");
    });
    for (const query of [
      "",
      "?after_days=0",
      "?after_days=29",
      "?after_days=3651",
      "?after_days=x",
    ]) {
      expect((await ask(api, query)).status, query).toBe(400);
    }
  });

  test("[보안] counts nothing for who may not save the period", async () => {
    const { api } = app(async () => {
      throw new Error("must not be asked");
    }, "deny");
    expect((await ask(api, "?after_days=60")).status).toBe(403);
  });

  test("says so while the database is unavailable", async () => {
    const { api } = app(async () => {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
      });
    });
    expect((await ask(api, "?after_days=60")).status).toBe(503);
  });
});
