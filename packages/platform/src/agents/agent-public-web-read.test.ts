import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  type AuthorizationPolicy,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAgentPublicWebReadService } from "./agent-public-web-read.ts";
import type {
  AgentPublicWebReadStore,
  SetAgentPublicWebReadResult,
} from "./ports/agent-public-web-read-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "owner");
const agentAdmin = user(AGENT_ADMIN, "member");
const member = user(crypto.randomUUID(), "member");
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
  result: SetAgentPublicWebReadResult = { outcome: "saved", receiptId: null },
) {
  const calls: unknown[] = [];
  let enabled = false;
  const store: AgentPublicWebReadStore = {
    async read(workspaceId, agentId) {
      return workspaceId === WORKSPACE && agentId === AGENT
        ? { public_web_read: enabled, workspace_public_web_read: false }
        : null;
    },
    async set({ principal: _, ...input }) {
      calls.push(input);
      if (result.outcome === "saved") enabled = input.enabled;
      return result;
    },
  };
  return {
    calls,
    service: createAgentPublicWebReadService({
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

const on = async () => ({ public_web_read: true });

describe("one agent's public web read", () => {
  test("[보안] an owner turns it on for the agent asked", async () => {
    const { service, calls } = serviceWith();
    expect(await outcome(service.putAgentPublicWebRead(admin, AGENT, on))).toBe(
      '{"public_web_read":true,"workspace_public_web_read":false}',
    );
    expect(calls).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        actorUserId: ADMIN,
        enabled: true,
      },
    ]);
  });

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
          service.putAgentPublicWebRead(caller, AGENT, async () => {
            read.push(who);
            return { public_web_read: true };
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

  test("[보안] a key is refused even by a policy that allows it", async () => {
    const service = createAgentPublicWebReadService({
      authorization: {
        authorize: async () => ({ outcome: "allow", reason_code: "role" }),
      } as unknown as AuthorizationPolicy,
      store: {} as AgentPublicWebReadStore,
    });
    expect(
      await outcome(service.putAgentPublicWebRead(adminKey, AGENT, on)),
    ).toBe('FORBIDDEN {"reason_code":"person_required"}');
  });

  test("the agent's manager reads the value; a member who does not manage it does not", async () => {
    const { service } = serviceWith();
    expect(
      await outcome(service.getAgentPublicWebRead(agentAdmin, AGENT)),
    ).toBe('{"public_web_read":false,"workspace_public_web_read":false}');
    expect(await outcome(service.getAgentPublicWebRead(member, AGENT))).toMatch(
      /^NOT_FOUND|^FORBIDDEN/,
    );
  });

  test("an agent the store does not find, or an owner who left, is answered as such", async () => {
    expect(
      await outcome(
        serviceWith({ outcome: "not_found" }).service.putAgentPublicWebRead(
          admin,
          AGENT,
          on,
        ),
      ),
    ).toMatch(/^NOT_FOUND/);
    expect(
      await outcome(
        serviceWith({
          outcome: "actor_inactive",
        }).service.putAgentPublicWebRead(admin, AGENT, on),
      ),
    ).toMatch(/^FORBIDDEN|^UNAUTHORIZED/);
    expect(
      await outcome(
        serviceWith().service.getAgentPublicWebRead(admin, "other"),
      ),
    ).toMatch(/^NOT_FOUND|^FORBIDDEN/);
  });
});
