import { expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentBuiltinToolsService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentBuiltinToolsRoutes } from "./builtin-tools.ts";

const createApiApp = recordRouteErrors("routes/agents/builtin-tools.test.ts");

const AGENT = crypto.randomUUID();
const ALLOWED = { shell: "allow", file_edit: "allow", web: "allow" } as const;
const CHANGE = {
  permissions: { web: "ask" },
  expected_permissions: { web: "allow" },
};

const request = (
  service: Partial<AgentBuiltinToolsService>,
  method: "GET" | "PUT",
  body?: unknown,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentBuiltinToolsRoutes(
        router,
        service as AgentBuiltinToolsService,
      ),
  }).request(`/v1/agents/${AGENT}/builtin-tools`, {
    method,
    headers: {
      Authorization: bearerFor(crypto.randomUUID()),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const reading: AgentBuiltinToolsService["put"] = async (_, agentId, read) => {
  expect(agentId).toBe(AGENT);
  const { permissions } = await read();
  return { permissions: { ...ALLOWED, web: permissions.web ?? "allow" } };
};

test("reads the three values, and saves the ones named", async () => {
  const read = await request(
    { get: async () => ({ permissions: ALLOWED }) },
    "GET",
  );
  expect(await read.json()).toEqual({ permissions: ALLOWED });
  const saved = await request({ put: reading }, "PUT", CHANGE);
  expect(await saved.json()).toEqual({
    permissions: { ...ALLOWED, web: "ask" },
  });
});

test("a value or a group there is none of, one without its last read, and too large a body are refused", async () => {
  const statuses: number[] = [];
  for (const body of [
    { ...CHANGE, permissions: { web: "off" } },
    {
      permissions: { Read: "ask" },
      expected_permissions: { Read: "allow" },
    },
    { permissions: { web: "ask" } },
    { ...CHANGE, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
  ]) {
    statuses.push((await request({ put: reading }, "PUT", body)).status);
  }
  expect(statuses).toEqual([400, 400, 400, 413]);
});

test("the service's refusals keep their status", async () => {
  const seen: number[] = [];
  for (const code of ["FORBIDDEN", "NOT_FOUND", "VERSION_MISMATCH"] as const) {
    const refuse = async () => {
      throw new SessionServiceError(code, "refused");
    };
    seen.push((await request({ put: refuse }, "PUT", CHANGE)).status);
    if (code !== "VERSION_MISMATCH") {
      seen.push((await request({ get: refuse }, "GET")).status);
    }
  }
  expect(seen).toEqual([403, 403, 404, 404, 412]);
});
