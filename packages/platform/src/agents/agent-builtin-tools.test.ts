import { describe, expect, test } from "bun:test";
import {
  type BuiltinToolPermissions,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAgentBuiltinToolsService } from "./agent-builtin-tools.ts";
import type { PutAgentBuiltinToolsResult } from "./ports/agent-builtin-tools-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const OWNER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const owner = user(OWNER, "owner");
const manager = user(MANAGER, "member");
const member = user(crypto.randomUUID(), "member");
const ownerKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: OWNER },
);

const agents: AgentAuthority = {
  agentOf: async (workspaceId, resource) =>
    workspaceId === WORKSPACE &&
    resource.kind === "agent" &&
    resource.id === AGENT
      ? AGENT
      : null,
  relationTo: async (_, agentId, userId) =>
    agentId === AGENT && userId === MANAGER ? "manager" : null,
};

function serviceWith(outcome: PutAgentBuiltinToolsResult["outcome"] = "saved") {
  let permissions: BuiltinToolPermissions = {
    shell: "allow",
    file_edit: "allow",
    web: "allow",
  };
  let bodies = 0;
  const service = createAgentBuiltinToolsService({
    authorization: createAuthorizationPolicy({
      agents,
      identity: {
        reread: async (subject) => ({
          status: "ok",
          principal: subject.principal,
          ...(subject.principal.kind === "api_key"
            ? { keyCreator: { userId: OWNER, role: "owner" } }
            : {}),
        }),
      },
    }),
    store: {
      read: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT ? permissions : null,
      async put({ change }) {
        if (outcome !== "saved") return { outcome };
        permissions = {
          ...permissions,
          ...change.permissions,
        } as BuiltinToolPermissions;
        return { outcome, receiptId: null };
      },
    },
  });
  return {
    get: (caller: typeof owner) =>
      service.get(caller, AGENT).catch((error) => error.code),
    block: (caller: typeof owner) =>
      service
        .put(caller, AGENT, async () => {
          bodies += 1;
          return {
            permissions: { shell: "block" },
            expected_permissions: { shell: "allow" },
          };
        })
        .catch((error) => error.code),
    bodies: () => bodies,
  };
}

describe("[보안] an agent's built-in tools", () => {
  test("are saved by its manager and by an owner, and read back as saved", async () => {
    for (const caller of [manager, owner]) {
      const { block, get } = serviceWith();
      const saved = {
        permissions: { shell: "block", file_edit: "allow", web: "allow" },
      };
      expect(await block(caller)).toEqual(saved);
      expect(await get(caller)).toEqual(saved);
    }
  });

  test("are saved by no one else, a key an owner made included, and their request is not read", async () => {
    const { block, bodies } = serviceWith();
    expect(await block(member)).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
    expect(await block(ownerKey)).toBe("FORBIDDEN");
    expect(bodies()).toBe(0);
  });

  test("are not read by a member who does not manage it", async () => {
    expect(await serviceWith().get(member)).toMatch(/^(NOT_FOUND|FORBIDDEN)$/);
  });

  test.each([
    ["stale", "VERSION_MISMATCH"],
    ["not_found", "NOT_FOUND"],
    ["actor_inactive", "FORBIDDEN"],
    ["outranked", "FORBIDDEN"],
  ] as const)(
    "a save the store answers %s is refused %s",
    async (outcome, code) => {
      expect(await serviceWith(outcome).block(manager)).toBe(code);
    },
  );
});
