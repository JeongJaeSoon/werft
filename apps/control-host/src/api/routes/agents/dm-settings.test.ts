import { describe, expect, test } from "bun:test";
import {
  type AgentDmSettings,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type DmSettingsService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerDmSettingsRoutes } from "./dm-settings.ts";

const createApiApp = recordRouteErrors("routes/agents/dm-settings.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/dm/settings`;

const app = (putAgentDmSettings: DmSettingsService["putAgentDmSettings"]) =>
  createApiApp({
    registerRoutes: (router) =>
      registerDmSettingsRoutes(router, { putAgentDmSettings }),
  });

const put = (body: unknown) => ({
  method: "PUT",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const reading: DmSettingsService["putAgentDmSettings"] = async (
  _caller,
  _agentId,
  read,
) => read();

describe("PUT /v1/agents/{id}/dm/settings", () => {
  test("hands the service the agent and the body's value, read only when it asks", async () => {
    const saved: [string, AgentDmSettings][] = [];
    const response = await app(async (_caller, agentId, read) => {
      saved.push([agentId, await read()]);
      return { dm_enabled: false };
    }).request(path, put({ dm_enabled: false }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ dm_enabled: false });
    expect(saved).toEqual([[AGENT, { dm_enabled: false }]]);
  });

  test("a value not true or false, another field, or no field is 400; a body too large 413", async () => {
    const statuses: number[] = [];
    for (const body of [
      { dm_enabled: "off" },
      { dm_enabled: true, mode: "on" },
      {},
    ]) {
      statuses.push((await app(reading).request(path, put(body))).status);
    }
    statuses.push(
      (
        await app(reading).request(
          path,
          put({ dm_enabled: true, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
        )
      ).status,
    );
    expect(statuses).toEqual([400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: [number, string][] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const response = await app(async () => {
        throw new SessionServiceError(code, "refused");
      }).request(path, put({ dm_enabled: true }));
      const body = (await response.json()) as { error: { code: string } };
      seen.push([response.status, body.error.code]);
    }
    expect(seen).toEqual([
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
    ]);
  });
});
