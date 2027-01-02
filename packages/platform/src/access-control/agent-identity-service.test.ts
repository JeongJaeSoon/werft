import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { createAgentIdentityService } from "./agent-identity-service.ts";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "./policy.ts";
import type {
  AgentIdentityRecord,
  AgentIdentityStore,
  RevokeAgentIdentityResult,
} from "./ports/agent-identity-store.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const PERSON = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000b1";
const OTHER_AGENT = "019a0000-0000-7000-8000-0000000000b2";
const IDENTITY = "019a0000-0000-7000-8000-0000000000d1";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const KEY = "019a0000-0000-7000-8000-0000000000c1";

const record: AgentIdentityRecord = {
  id: IDENTITY,
  workspaceId: WORKSPACE,
  agentId: AGENT,
  provider: "slack_bot",
  installationId: "019a0000-0000-7000-8000-000000000011",
  appId: "A0APP",
  teamId: "T0TEAM",
  externalPrincipalId: "B0BOT",
  credentialRef: "slack-bot-token",
  status: "active",
  revision: 1,
  createdBy: PERSON,
  createdAt: new Date("2026-10-11T00:00:00Z"),
  revokedAt: null,
};

// PERSON administers AGENT and nothing else.
const agents: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    return resource.kind === "agent" ? resource.id : null;
  },
  relationTo: async (_workspaceId, agentId, userId) =>
    agentId === AGENT && userId === PERSON ? "manager" : null,
};

function serviceWith(overrides: Partial<AgentIdentityStore> = {}) {
  const calls: unknown[] = [];
  const store: AgentIdentityStore = {
    link: async (input) => {
      calls.push(input);
      return { outcome: "linked", identity: record, receiptId: RECEIPT };
    },
    revoke: async (input) => {
      calls.push(input);
      return {
        outcome: "revoked",
        identity: { ...record, status: "revoked", revision: 2 },
        receiptId: RECEIPT,
      };
    },
    list: async (workspaceId, agentId, limit) => {
      calls.push({ workspaceId, agentId, limit });
      return [record];
    },
    resolveSlackEvent: async () => ({
      status: "dropped",
      reason: "not_installed",
    }),
    ...overrides,
  };
  return {
    service: createAgentIdentityService({
      authorization: createAuthorizationPolicy({ agents }),
      store,
    }),
    calls,
  };
}

const asPerson = (role: WorkspaceRole, id = PERSON) =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role,
      scopes: ["sessions:read"],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const asServiceKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: KEY,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "api" },
    crypto.randomUUID(),
    { creatorId: null },
  );

describe("listing and revoking", () => {
  test("the workspace's owners and the agent's manager revoke; another member and a key cannot", async () => {
    const stranger = "019a0000-0000-7000-8000-0000000000a2";
    for (const caller of [asPerson("owner", stranger), asPerson("member")]) {
      const { service } = serviceWith();
      expect(
        (await service.revokeAgentIdentity(caller, AGENT, IDENTITY)).receipt_id,
      ).toBe(RECEIPT);
    }
    const { service, calls } = serviceWith();
    await expect(
      service.revokeAgentIdentity(asPerson("member"), OTHER_AGENT, IDENTITY),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    await expect(
      service.revokeAgentIdentity(asServiceKey(), AGENT, IDENTITY),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  test("lists the agent's identities for whoever may manage it", async () => {
    const { service, calls } = serviceWith();
    expect(
      (await service.listAgentIdentities(asPerson("member"), AGENT)).items,
    ).toHaveLength(1);
    expect(calls).toEqual([
      { workspaceId: WORKSPACE, agentId: AGENT, limit: 50 },
    ]);
    await expect(
      service.listAgentIdentities(asPerson("member"), OTHER_AGENT),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("revokes once with a receipt, then answers a null receipt", async () => {
    const { service } = serviceWith();
    const revoked = await service.revokeAgentIdentity(
      asPerson("owner"),
      AGENT,
      IDENTITY,
    );
    expect(revoked).toMatchObject({
      agent_identity: { status: "revoked", revision: 2 },
      receipt_id: RECEIPT,
    });
    const { service: again } = serviceWith({
      revoke: async () => ({ outcome: "already_revoked", identity: record }),
    });
    expect(
      await again.revokeAgentIdentity(asPerson("owner"), AGENT, IDENTITY),
    ).toMatchObject({ receipt_id: null });
    const refusals: [RevokeAgentIdentityResult, string][] = [
      [{ outcome: "not_found" }, "NOT_FOUND"],
      [{ outcome: "outranked" }, "FORBIDDEN"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN"],
    ];
    for (const [result, code] of refusals) {
      const { service: refused } = serviceWith({ revoke: async () => result });
      await expect(
        refused.revokeAgentIdentity(asPerson("owner"), AGENT, IDENTITY),
      ).rejects.toMatchObject({ code });
    }
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT_ID = crypto.randomUUID();
  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const answered = (receipt_id: string | null) => ({
    agent_identity: IDENTITY,
    receipt_id,
  });
  // A kind outside every result type, and names every object inherits.
  const ODD = ["mystery", "toString", "constructor", "__proto__"];

  const ROWS: [Record<string, unknown>, unknown][] = [
    [
      { outcome: "revoked", identity: record, receiptId: RECEIPT_ID },
      answered(RECEIPT_ID),
    ],
    [{ outcome: "already_revoked", identity: record }, answered(null)],
    [{ outcome: "not_found" }, NOT_FOUND],
    [{ outcome: "actor_inactive" }, INACTIVE],
    [{ outcome: "outranked" }, OUTRANKED],
    ...ODD.map((outcome): [Record<string, unknown>, unknown] => [
      { outcome, identity: record, receiptId: RECEIPT_ID },
      INACTIVE,
    ]),
  ];

  for (const [result, expected] of ROWS) {
    test(`revoke → ${result.outcome}`, async () => {
      const { service } = serviceWith({
        revoke: async () => result as RevokeAgentIdentityResult,
      });
      let seen: unknown;
      try {
        const answer = await service.revokeAgentIdentity(
          asPerson("owner"),
          AGENT,
          IDENTITY,
        );
        seen = {
          agent_identity: answer.agent_identity.id,
          receipt_id: answer.receipt_id,
        };
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }
});
