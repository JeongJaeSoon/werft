import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { createEnvVariableService } from "./env-variable-service.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "./policy.ts";
import type {
  DeleteEnvVariableResult,
  EnvVariableStore,
} from "./ports/env-variable-store.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const OWNER = "019a0000-0000-7000-8000-0000000000a1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a2";
const MEMBER = "019a0000-0000-7000-8000-0000000000a3";
const AGENT_ADMIN = "019a0000-0000-7000-8000-0000000000a4";
const AGENT = "019a0000-0000-7000-8000-00000000b0a1";
const OTHER_AGENT = "019a0000-0000-7000-8000-00000000b0a2";
const KEY = "019a0000-0000-7000-8000-0000000000e1";

// The agent admin is a member who administers AGENT only.
const agents: AgentAuthority = {
  agentOf: async (_ws, resource) => resource.id,
  isAdmin: async (_ws, agentId, userId) =>
    agentId === AGENT && userId === AGENT_ADMIN,
};

function user(id: string, role: WorkspaceRole): Caller {
  return callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const owner = user(OWNER, "admin");
const admin = user(ADMIN, "admin");
const member = user(MEMBER, "member");
const agentAdmin = user(AGENT_ADMIN, "member");
// A key made by an owner is still a key: it holds no management action.
const ownerKey = callerFor(
  {
    kind: "api_key",
    id: KEY,
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: ["sessions:read", "sessions:write"],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: OWNER },
);

function serviceOver(answer?: DeleteEnvVariableResult) {
  const calls: unknown[] = [];
  const store: EnvVariableStore = {
    delete: async (input) => {
      calls.push(input);
      return (
        answer ?? {
          outcome: "deleted",
          affectedAgents: 2,
          openSessions: 1,
          receiptId: "r",
        }
      );
    },
  };
  const service = createEnvVariableService({
    authorization: createAuthorizationPolicy({ agents }),
    store,
  });
  return { service, calls };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) return error.code;
    throw error;
  }
  return "ok";
}

type Delete = (
  service: ReturnType<typeof serviceOver>["service"],
  caller: Caller,
  agentId: string,
) => Promise<unknown>;

const DELETES: Record<string, Delete> = {
  workspace: (s, c) => s.deleteWorkspace(c, "REGION", "3"),
  agent: (s, c, a) => s.deleteAgent(c, a, "REGION", "3"),
};

describe("who may delete a variable", () => {
  test("a member, and a key of an owner, are refused before the store is touched", async () => {
    for (const caller of [member, ownerKey]) {
      for (const [label, run] of Object.entries(DELETES)) {
        const { service, calls } = serviceOver();
        expect(await codeOf(run(service, caller, AGENT)), label).toBe(
          "FORBIDDEN",
        );
        expect(calls, label).toEqual([]);
      }
    }
  });

  test("owners and admins delete the workspace's own and every agent's", async () => {
    for (const caller of [owner, admin]) {
      for (const [label, run] of Object.entries(DELETES)) {
        const { service } = serviceOver();
        expect(await codeOf(run(service, caller, OTHER_AGENT)), label).toBe(
          "ok",
        );
      }
    }
  });

  test("an agent's admin deletes that agent's and nothing else", async () => {
    const { service, calls } = serviceOver();
    expect(
      await codeOf(service.deleteAgent(agentAdmin, AGENT, "REGION", "3")),
    ).toBe("ok");
    expect(
      await codeOf(service.deleteAgent(agentAdmin, OTHER_AGENT, "REGION", "3")),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(service.deleteWorkspace(agentAdmin, "REGION", "3")),
    ).toBe("FORBIDDEN");
    expect(calls).toHaveLength(1);
  });
});

describe("what a delete does", () => {
  test("the store gets the scope the route names, in the caller's workspace, and the version sent", async () => {
    const { service, calls } = serviceOver();
    await service.deleteWorkspace(owner, "REGION", "3");
    await service.deleteAgent(owner, AGENT.toUpperCase(), "REGION", '"7"');
    expect(
      calls.map((call) => {
        const { scope, name, ifMatch } = call as {
          scope: unknown;
          name: string;
          ifMatch: number;
        };
        return { scope, name, ifMatch };
      }),
    ).toEqual([
      {
        scope: { workspaceId: WORKSPACE, agentId: null },
        name: "REGION",
        ifMatch: 3,
      },
      {
        // The path takes any UUID case; stored ids are lower case.
        scope: { workspaceId: WORKSPACE, agentId: AGENT },
        name: "REGION",
        ifMatch: 7,
      },
    ]);
  });

  test("a delete that names no version, or a malformed one, is refused before the store", async () => {
    const { service, calls } = serviceOver();
    expect(
      await codeOf(service.deleteWorkspace(owner, "REGION", undefined)),
    ).toBe("PRECONDITION_REQUIRED");
    expect(
      await codeOf(service.deleteAgent(owner, AGENT, "REGION", "latest")),
    ).toBe("BAD_REQUEST");
    expect(calls).toEqual([]);
  });

  test("the store's answer becomes the counts, a stale version, or a missing variable", async () => {
    expect(
      await serviceOver().service.deleteWorkspace(owner, "REGION", "3"),
    ).toEqual({ affected_agents: 2, open_sessions: 1 });

    const stale = serviceOver({ outcome: "version_mismatch", current: 8 });
    await expect(
      stale.service.deleteWorkspace(owner, "REGION", "3"),
    ).rejects.toMatchObject({
      code: "VERSION_MISMATCH",
      details: { current_version: 8 },
    });

    const missing = serviceOver({ outcome: "not_found" });
    expect(
      await codeOf(missing.service.deleteAgent(owner, AGENT, "REGION", "3")),
    ).toBe("NOT_FOUND");
  });
});
