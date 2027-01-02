import { describe, expect, test } from "bun:test";
import {
  type SessionOwnAccountWork,
  sessionOwnAccountWorkSchema,
} from "@werft-ai/contracts";
import {
  type SessionOwnAccountWorkService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerOwnAccountWorkRoutes } from "./own-account-work.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/own-account-work.test.ts",
);
const session = crypto.randomUUID();
const get = (list: SessionOwnAccountWorkService["list"], id = session) =>
  createApiApp({
    registerRoutes: (router) => registerOwnAccountWorkRoutes(router, { list }),
  }).request(`/v1/sessions/${id}/own-account-work`, {
    headers: { Authorization: bearerFor(crypto.randomUUID()) },
  });

describe("GET /v1/sessions/{id}/own-account-work", () => {
  test("answers the session's work and posts", async () => {
    const requester = { user_id: crypto.randomUUID(), name: "Ada" };
    const work: SessionOwnAccountWork = {
      items: [
        { turn_id: "3", status: "asked", rest: false, requester, yours: null },
      ],
      posts: [
        {
          id: crypto.randomUUID(),
          turn_id: "1",
          requester,
          text: "Two items are open.",
          server_names: ["notion"],
          posted_at: new Date().toISOString(),
        },
      ],
    };
    const asked: string[] = [];
    const response = await get(async (_caller, id) => {
      asked.push(id);
      return work;
    });
    expect(response.status).toBe(200);
    expect(sessionOwnAccountWorkSchema.parse(await response.json())).toEqual(
      work,
    );
    expect(asked).toEqual([session]);
  });

  test("keeps the service's refusals", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await get(async () => {
        throw new SessionServiceError(code, "refused");
      });
      expect(response.status).toBe(status);
    }
  });
});
