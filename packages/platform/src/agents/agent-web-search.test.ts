import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAgentWebSearchService } from "./agent-web-search.ts";
import type {
  AgentWebSearchStore,
  SetAgentWebSearchResult,
} from "./ports/agent-web-search-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "owner");
const agentAdmin = user(AGENT_ADMIN, "member");
const member = user(MEMBER, "member");
// A key an owner made, holding every scope an owner has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

const agents: AgentAuthority = {
  async agentOf(workspaceId, resource) {
    return workspaceId === WORKSPACE &&
      resource.kind === "agent" &&
      resource.id === AGENT
      ? AGENT
      : null;
  },
  relationTo: async (workspaceId, agentId, userId) =>
    workspaceId === WORKSPACE && agentId === AGENT && userId === AGENT_ADMIN
      ? "manager"
      : null,
};

function serviceWith(
  result: SetAgentWebSearchResult = { outcome: "saved", receiptId: null },
) {
  const calls: string[] = [];
  let off = false;
  const store: AgentWebSearchStore = {
    async read(workspaceId, agentId) {
      return workspaceId === WORKSPACE && agentId === AGENT
        ? { web_search_off: off, workspace_web_search: true }
        : null;
    },
    async setOff(input) {
      calls.push(
        `${input.workspaceId === WORKSPACE}:${input.agentId === AGENT}:${input.off}:${input.actorUserId === ADMIN}`,
      );
      if (result.outcome === "saved") off = input.off;
      return result;
    },
  };
  return {
    calls,
    service: createAgentWebSearchService({
      authorization: createAuthorizationPolicy({
        agents,
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(subject.principal.kind === "api_key"
              ? { keyCreator: { userId: ADMIN, role: "owner" } }
              : {}),
          }),
        },
      }),
      store,
    }),
  };
}

const outcome = async (promise: Promise<unknown>) => {
  try {
    return JSON.stringify(await promise);
  } catch (error) {
    const failure = error as { code: string; details?: unknown };
    return `${failure.code} ${JSON.stringify(failure.details ?? null)}`;
  }
};

describe("one agent's web search", () => {
  for (const [who, caller] of [["an owner", admin]] as const) {
    test(`[보안] ${who} turns it off and back on`, async () => {
      const { service, calls } = serviceWith();
      expect(
        await outcome(
          service.putAgentWebSearch(caller, AGENT, async () => ({
            web_search_off: true,
          })),
        ),
      ).toBe('{"web_search_off":true,"workspace_web_search":true}');
      expect(
        await outcome(
          service.putAgentWebSearch(caller, AGENT, async () => ({
            web_search_off: false,
          })),
        ),
      ).toBe('{"web_search_off":false,"workspace_web_search":true}');
      expect(calls).toEqual(["true:true:true:true", "true:true:false:true"]);
    });
  }

  test("[보안] the agent's manager, a member and an owner's key are refused before the body is read", async () => {
    const { service, calls } = serviceWith();
    const read: string[] = [];
    const answers = [];
    for (const [who, caller] of [
      ["agent manager", agentAdmin],
      ["member", member],
      ["owner key", adminKey],
    ] as const) {
      answers.push(
        await outcome(
          service.putAgentWebSearch(caller, AGENT, async () => {
            read.push(who);
            return { web_search_off: true };
          }),
        ),
      );
    }
    expect(answers.slice(0, 2)).toEqual([
      'FORBIDDEN {"reason_code":"role"}',
      'FORBIDDEN {"reason_code":"role"}',
    ]);
    // Even a key an owner made: the switch is a person's.
    expect(answers[2]).toMatch(/^FORBIDDEN/);
    expect(read).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("the agent's manager reads the value; a member who does not manage it does not", async () => {
    const { service } = serviceWith();
    expect(await outcome(service.getAgentWebSearch(agentAdmin, AGENT))).toBe(
      '{"web_search_off":false,"workspace_web_search":true}',
    );
    // An agent a member does not manage is one they are not shown.
    expect(await outcome(service.getAgentWebSearch(member, AGENT))).toMatch(
      /^NOT_FOUND|^FORBIDDEN/,
    );
  });

  test("an agent the store does not find, or an owner who left, is answered as such", async () => {
    expect(
      await outcome(
        serviceWith({ outcome: "not_found" }).service.putAgentWebSearch(
          admin,
          AGENT,
          async () => ({ web_search_off: true }),
        ),
      ),
    ).toMatch(/^NOT_FOUND/);
    expect(
      await outcome(
        serviceWith({ outcome: "actor_inactive" }).service.putAgentWebSearch(
          admin,
          AGENT,
          async () => ({ web_search_off: true }),
        ),
      ),
    ).toMatch(/^FORBIDDEN|^UNAUTHORIZED/);
    expect(
      await outcome(serviceWith().service.getAgentWebSearch(admin, "other")),
    ).toMatch(/^NOT_FOUND|^FORBIDDEN/);
  });
});
