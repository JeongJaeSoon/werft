import { describe, expect, test } from "bun:test";
import {
  AGENT_ROUTINE_DIGEST_DEFAULT,
  type AgentRoutineDigest,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { SetAgentRoutineDigestResult } from "./ports/routine-digest-store.ts";
import { createAgentRoutineDigestService } from "./routine-digest-settings.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();
const READER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "admin");
const agentAdmin = user(AGENT_ADMIN, "member");
const member = user(READER, "member");
// A key an owner made, holding every scope an owner has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("admin")],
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
  async isAdmin(_workspaceId, agentId, userId) {
    return agentId === AGENT && userId === AGENT_ADMIN;
  },
};

const ON = {
  enabled: true,
  starts_at: "21:00",
  ends_at: "08:30",
  time_zone: "asia/seoul",
};

function setup(outcome: SetAgentRoutineDigestResult["outcome"] = "saved") {
  const saved: { agentId: string; digest: AgentRoutineDigest }[] = [];
  const service = createAgentRoutineDigestService({
    authorization: createAuthorizationPolicy({
      agents,
      identity: {
        reread: async (subject) => ({
          status: "ok",
          principal: subject.principal,
          ...(subject.principal.kind === "api_key"
            ? { keyCreator: { userId: ADMIN, role: "admin" } }
            : {}),
        }),
      },
    }),
    store: {
      read: async (_workspaceId, agentId) =>
        agentId === AGENT ? AGENT_ROUTINE_DIGEST_DEFAULT : null,
      async set({ agentId, digest }) {
        saved.push({ agentId, digest });
        return { outcome };
      },
    },
  });
  return { saved, service };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const { code, details } = error as {
      code: string;
      details?: { reason_code?: string };
    };
    return [code, details?.reason_code].filter(Boolean).join(" ");
  }
};

describe("an agent's overnight digest setting", () => {
  test("[보안] whoever may change the agent's routines saves it, its time zone by its own name", async () => {
    for (const caller of [admin, agentAdmin]) {
      const { saved, service } = setup();
      const digest = { ...ON, time_zone: "Asia/Seoul" };
      expect(
        await service.putAgentRoutineDigest(caller, AGENT, async () => ON),
      ).toEqual(digest);
      expect(saved).toEqual([{ agentId: AGENT, digest }]);
    }
  });

  test("[보안] a member, and an admin's key, save nothing and are refused before the body is read", async () => {
    const { saved, service } = setup();
    let reads = 0;
    const read = async () => {
      reads += 1;
      return ON;
    };
    for (const caller of [member, adminKey]) {
      expect(
        await codeOf(service.putAgentRoutineDigest(caller, AGENT, read)),
      ).toStartWith("FORBIDDEN");
    }
    expect([reads, saved]).toEqual([0, []]);
  });

  test("a time zone not known here is refused, and the store's refusals are told", async () => {
    const { saved, service } = setup();
    expect(
      await codeOf(
        service.putAgentRoutineDigest(admin, AGENT, async () => ({
          ...ON,
          time_zone: "Mars/Base",
        })),
      ),
    ).toBe("BAD_REQUEST bad_time_zone");
    expect(saved).toEqual([]);
    for (const [outcome, code] of [
      ["not_found", "NOT_FOUND"],
      ["actor_inactive", "FORBIDDEN"],
      ["outranked", "FORBIDDEN"],
    ] as const) {
      expect(
        await codeOf(
          setup(outcome).service.putAgentRoutineDigest(
            admin,
            AGENT,
            async () => ON,
          ),
        ),
      ).toStartWith(code);
    }
  });

  test("off until someone turns it on", async () => {
    const { service } = setup();
    expect(await service.getAgentRoutineDigest(admin, AGENT)).toEqual({
      enabled: false,
      starts_at: "20:00",
      ends_at: "09:00",
      time_zone: null,
    });
    expect(
      await codeOf(service.getAgentRoutineDigest(admin, crypto.randomUUID())),
    ).toBe("NOT_FOUND");
  });
});
