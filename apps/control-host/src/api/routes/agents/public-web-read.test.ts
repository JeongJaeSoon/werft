import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentPublicWebReadService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentPublicWebReadRoutes } from "./public-web-read.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/public-web-read.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/public-web-read`;

const app = (service: Partial<AgentPublicWebReadService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentPublicWebReadRoutes(
        router,
        service as AgentPublicWebReadService,
      ),
  });

const put = (body: unknown) => ({
  method: "PUT",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const refusing = (code: "FORBIDDEN" | "NOT_FOUND") => async () => {
  throw new SessionServiceError(code, "refused");
};

const saving: AgentPublicWebReadService["putAgentPublicWebRead"] = async (
  _caller,
  _agentId,
  read,
) => ({ ...(await read()), workspace_public_web_read: false });

describe("/v1/agents/{id}/public-web-read", () => {
  test("GET answers the agent's switch and its workspace's; PUT hands the service the body", async () => {
    const read = { public_web_read: false, workspace_public_web_read: true };
    const got = await app({
      getAgentPublicWebRead: async () => read,
    }).request(path, { headers: owner });
    expect([got.status, await got.json()]).toEqual([200, read]);
    const saved = await app({ putAgentPublicWebRead: saving }).request(
      path,
      put({ public_web_read: true }),
    );
    expect([saved.status, await saved.json()]).toEqual([
      200,
      { public_web_read: true, workspace_public_web_read: false },
    ]);
  });

  test("a value not true or false, another field, or no field is 400; a body too large 413", async () => {
    const statuses: number[] = [];
    for (const body of [
      { public_web_read: "yes" },
      { public_web_read: true, scope: "all" },
      {},
      { public_web_read: true, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    ]) {
      statuses.push(
        (await app({ putAgentPublicWebRead: saving }).request(path, put(body)))
          .status,
      );
    }
    expect(statuses).toEqual([400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: number[] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const refused = app({
        getAgentPublicWebRead: refusing(code),
        putAgentPublicWebRead: refusing(code),
      });
      seen.push((await refused.request(path, { headers: owner })).status);
      seen.push(
        (await refused.request(path, put({ public_web_read: true }))).status,
      );
    }
    expect(seen).toEqual([403, 403, 404, 404]);
  });
});
