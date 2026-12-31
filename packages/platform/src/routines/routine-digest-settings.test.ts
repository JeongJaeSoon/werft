import { describe, expect, test } from "bun:test";
import {
  AGENT_ROUTINE_DIGEST_DEFAULT,
  type AgentRoutineDigest,
  type AgentRoutineDigestRequest,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { withChange } from "../list-change.ts";
import type { SetAgentRoutineDigestResult } from "./ports/routine-digest-store.ts";
import { createAgentRoutineDigestService } from "./routine-digest-settings.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const MANAGER = crypto.randomUUID();
const TEAM_MEMBER = crypto.randomUUID();
const OUTSIDER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const owner = user(OWNER, "owner");
const manager = user(MANAGER, "member");
const teamMember = user(TEAM_MEMBER, "member");
const outsider = user(OUTSIDER, "member");
// A key an owner made, holding every scope an owner has.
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
  async agentOf(workspaceId, resource) {
    return workspaceId === WORKSPACE &&
      resource.kind === "agent" &&
      resource.id === AGENT
      ? AGENT
      : null;
  },
  async relationTo(_workspaceId, agentId, userId) {
    if (agentId !== AGENT) return null;
    if (userId === MANAGER) return "manager";
    return userId === TEAM_MEMBER ? "team_member" : null;
  },
};

const ON = {
  enabled: true,
  starts_at: "21:00",
  ends_at: "08:30",
  time_zone: "asia/seoul",
};

function setup(outcome: SetAgentRoutineDigestResult["outcome"] = "saved") {
  const saved: { agentId: string; change: AgentRoutineDigestRequest }[] = [];
  const service = createAgentRoutineDigestService({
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
      read: async (_workspaceId, agentId) =>
        agentId === AGENT ? AGENT_ROUTINE_DIGEST_DEFAULT : null,
      async set({ agentId, change }) {
        saved.push({ agentId, change });
        return outcome === "saved"
          ? {
              outcome,
              digest: withChange<AgentRoutineDigest>(
                AGENT_ROUTINE_DIGEST_DEFAULT,
                change,
              ),
            }
          : { outcome };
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
    for (const caller of [owner, manager]) {
      const { saved, service } = setup();
      const digest = { ...ON, time_zone: "Asia/Seoul" };
      expect(
        await service.putAgentRoutineDigest(caller, AGENT, async () => ON),
      ).toEqual(digest);
      expect(saved).toEqual([{ agentId: AGENT, change: digest }]);
    }
  });

  test("what the request leaves out is left out of the save", async () => {
    const { saved, service } = setup();
    await service.putAgentRoutineDigest(owner, AGENT, async () => ({
      ends_at: "08:00",
    }));
    expect(saved).toEqual([{ agentId: AGENT, change: { ends_at: "08:00" } }]);
    expect(Object.keys(saved[0]?.change ?? {})).toEqual(["ends_at"]);
  });

  test("[보안] a team member of the agent reads it, someone outside does not", async () => {
    const { service } = setup();
    expect(await service.getAgentRoutineDigest(teamMember, AGENT)).toEqual(
      AGENT_ROUTINE_DIGEST_DEFAULT,
    );
    expect(
      await codeOf(service.getAgentRoutineDigest(outsider, AGENT)),
    ).not.toBe("ok");
  });

  test("[보안] a team member, someone outside and an owner's key save nothing and are refused before the body is read", async () => {
    const { saved, service } = setup();
    let reads = 0;
    const read = async () => {
      reads += 1;
      return ON;
    };
    for (const caller of [teamMember, outsider, ownerKey]) {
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
        service.putAgentRoutineDigest(owner, AGENT, async () => ({
          ...ON,
          time_zone: "Mars/Base",
        })),
      ),
    ).toBe("BAD_REQUEST bad_time_zone");
    expect(saved).toEqual([]);
    for (const [outcome, code] of [
      ["no_time_zone", "BAD_REQUEST bad_time_zone"],
      ["no_hours", "BAD_REQUEST"],
      ["not_found", "NOT_FOUND"],
      ["actor_inactive", "FORBIDDEN"],
      ["outranked", "FORBIDDEN"],
    ] as const) {
      expect(
        await codeOf(
          setup(outcome).service.putAgentRoutineDigest(
            owner,
            AGENT,
            async () => ON,
          ),
        ),
      ).toStartWith(code);
    }
  });

  test("off until someone turns it on", async () => {
    const { service } = setup();
    expect(await service.getAgentRoutineDigest(owner, AGENT)).toEqual({
      enabled: false,
      starts_at: "20:00",
      ends_at: "09:00",
      time_zone: null,
    });
    expect(
      await codeOf(service.getAgentRoutineDigest(owner, crypto.randomUUID())),
    ).toBe("NOT_FOUND");
  });
});
