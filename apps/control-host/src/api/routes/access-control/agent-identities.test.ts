import { describe, expect, test } from "bun:test";
import {
  type AgentIdentity,
  listAgentIdentitiesResponseSchema,
  revokeAgentIdentityResponseSchema,
} from "@werft-ai/contracts";
import {
  type AgentIdentityService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentIdentityRoutes } from "./agent-identities.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/agent-identities.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000b1";
const IDENTITY = "019a0000-0000-7000-8000-0000000000d1";
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};

const VIEW: AgentIdentity = {
  id: IDENTITY,
  agent_id: AGENT,
  provider: "slack_bot",
  app_id: "A0APP",
  team_id: "T0TEAM",
  bot_user_id: "B0BOT",
  credential_ref: "slack-bot-token",
  status: "active",
  revision: 1,
  created_by: "019a0000-0000-7000-8000-0000000000a1",
  created_at: "2026-10-11T00:00:00.000Z",
  revoked_at: null,
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );

function app(service: Partial<AgentIdentityService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerAgentIdentityRoutes(router, {
        service: service as AgentIdentityService,
      }),
  });
}

describe("GET /v1/agents/{id}/identities", () => {
  test("lists, refuses and fails closed", async () => {
    const listed = await app({
      listAgentIdentities: async () => ({ items: [VIEW] }),
    }).request(`/v1/agents/${AGENT}/identities`, { headers: owner });
    expect(listed.status).toBe(200);
    expect(
      listAgentIdentitiesResponseSchema.parse(await listed.json()).items,
    ).toEqual([VIEW]);

    const refused = await app({
      listAgentIdentities: async () => {
        throw new SessionServiceError("FORBIDDEN", "no");
      },
    }).request(`/v1/agents/${AGENT}/identities`, { headers: owner });
    expect(refused.status).toBe(403);

    expect(
      (
        await app({}).request("/v1/agents/not-an-agent/identities", {
          headers: owner,
        })
      ).status,
    ).toBe(404);
    const down = await app({ listAgentIdentities: outage }).request(
      `/v1/agents/${AGENT}/identities`,
      { headers: owner },
    );
    expect(down.status).toBe(503);
  });
});

describe("DELETE /v1/agents/{id}/identities/{identity_id}", () => {
  function revoke(service: Partial<AgentIdentityService>, identity = IDENTITY) {
    return app(service).request(`/v1/agents/${AGENT}/identities/${identity}`, {
      method: "DELETE",
      headers: owner,
    });
  }

  test("revokes, and a second revoke has no receipt", async () => {
    let asked: unknown;
    const response = await revoke({
      revokeAgentIdentity: async (_caller, agentId, identityId) => {
        asked = [agentId, identityId];
        return {
          agent_identity: { ...VIEW, status: "revoked", revision: 2 },
          receipt_id: null,
        };
      },
    });
    expect(response.status).toBe(200);
    expect(asked).toEqual([AGENT, IDENTITY]);
    expect(
      revokeAgentIdentityResponseSchema.parse(await response.json()),
    ).toMatchObject({
      agent_identity: { status: "revoked" },
      receipt_id: null,
    });
  });

  test("a malformed id, a refusal and an outage", async () => {
    expect((await revoke({}, "not-an-identity")).status).toBe(404);
    expect(
      (
        await revoke({
          revokeAgentIdentity: async () => {
            throw new SessionServiceError("FORBIDDEN", "no");
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await revoke({
          revokeAgentIdentity: async () => {
            throw new SessionServiceError("NOT_FOUND", "Resource not found");
          },
        })
      ).status,
    ).toBe(404);
    expect((await revoke({ revokeAgentIdentity: outage })).status).toBe(503);
  });
});
