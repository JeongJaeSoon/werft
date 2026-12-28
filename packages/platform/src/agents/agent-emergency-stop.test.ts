import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAgentEmergencyStopService } from "./agent-emergency-stop.ts";
import type {
  AgentEmergencyStopStore,
  EmergencyStopAgentResult,
} from "./ports/agent-emergency-stop-store.ts";

const WORKSPACE = crypto.randomUUID();
const ELSEWHERE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();
const WORKSPACE_ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const STRANGER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole, workspaceId = WORKSPACE) =>
  callerFor(
    userPrincipal(id, workspaceId, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const agentAdmin = user(AGENT_ADMIN, "member");
const workspaceAdmin = user(WORKSPACE_ADMIN, "owner");
const member = user(MEMBER, "member");
// The owner of another workspace, whose own agent shares nothing with this one.
const stranger = user(STRANGER, "owner", ELSEWHERE);
// A key the agent's manager made, holding every scope a member has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("member")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: AGENT_ADMIN },
);

// The agent is the workspace's only, and only its one owner administers it.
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
  stopped: EmergencyStopAgentResult = {
    outcome: "stopped",
    receiptId: crypto.randomUUID(),
    stopped: { sessions: 2, turns: 3, posts: 1 },
  },
) {
  const calls: string[] = [];
  const store: AgentEmergencyStopStore = {
    async preview(input) {
      calls.push(
        `preview:${input.workspaceId === WORKSPACE}:${input.agentId === AGENT}`,
      );
      return input.workspaceId === WORKSPACE
        ? { openSessions: 6, runningTurns: 1 }
        : null;
    },
    async stop(input) {
      calls.push(
        `stop:${input.workspaceId === WORKSPACE}:${input.agentId === AGENT}:${input.reason}`,
      );
      return stopped;
    },
    async reenable(input) {
      calls.push(
        `reenable:${input.workspaceId === WORKSPACE}:${input.agentId === AGENT}:${input.reason}`,
      );
      return { outcome: "reenabled", receiptId: null };
    },
  };
  return {
    calls,
    service: createAgentEmergencyStopService({
      authorization: createAuthorizationPolicy({
        agents,
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(subject.principal.kind === "api_key"
              ? { keyCreator: { userId: AGENT_ADMIN, role: "member" } }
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

const both = (caller: Caller, agentId = AGENT) => {
  const { service, calls } = serviceWith();
  return Promise.all([
    outcome(service.emergencyStopAgent(caller, agentId, { reason: "leak" })),
    outcome(service.reenableAgent(caller, agentId, { reason: "closed" })),
  ]).then((answers) => ({ answers, calls }));
};

describe("the agent's emergency stop service", () => {
  for (const [who, caller] of [
    ["the agent's manager", agentAdmin],
    ["a workspace owner who does not administer the agent", workspaceAdmin],
  ] as const) {
    test(`${who} stops it and turns it on, the store asked to let workspace owners in`, async () => {
      const { answers, calls } = await both(caller);
      expect(JSON.parse(answers[0] ?? "")).toMatchObject({
        agent_id: AGENT,
        stopped: { sessions: 2, turns: 3, posts: 1 },
      });
      expect(JSON.parse(answers[1] ?? "")).toEqual({
        agent_id: AGENT,
        receipt_id: null,
      });
      expect(calls).toEqual([
        "stop:true:true:leak",
        "reenable:true:true:closed",
      ]);
    });
  }

  test("a member who does not administer the agent is refused before the store", async () => {
    const { answers, calls } = await both(member);
    expect(answers).toEqual([
      'FORBIDDEN {"reason_code":"role"}',
      'FORBIDDEN {"reason_code":"role"}',
    ]);
    expect(calls).toEqual([]);
  });

  // Their role is their own workspace's; the store finds the agent only there.
  test("an owner of another workspace asks the store only of their own workspace", async () => {
    const { calls } = await both(stranger);
    expect(calls).toEqual([
      "stop:false:true:leak",
      "reenable:false:true:closed",
    ]);
  });

  test("an API key of the agent's manager is refused", async () => {
    const { answers, calls } = await both(adminKey);
    expect(answers).toEqual([
      'FORBIDDEN {"reason_code":"role"}',
      'FORBIDDEN {"reason_code":"role"}',
    ]);
    expect(calls).toEqual([]);
  });

  test("only whoever may stop it reads how much a stop would stop, as totals", async () => {
    const answers: Record<string, string> = {};
    const reached: Record<string, readonly string[]> = {};
    for (const [who, caller] of Object.entries({
      agentAdmin,
      workspaceAdmin,
      member,
      adminKey,
      stranger,
    })) {
      const { service, calls } = serviceWith();
      answers[who] = await outcome(
        service.previewAgentEmergencyStop(caller, AGENT),
      );
      reached[who] = calls;
    }
    const counts = JSON.stringify({
      agent_id: AGENT,
      open_sessions: 6,
      running_turns: 1,
    });
    expect(answers).toEqual({
      agentAdmin: counts,
      workspaceAdmin: counts,
      member: 'FORBIDDEN {"reason_code":"role"}',
      adminKey: 'FORBIDDEN {"reason_code":"role"}',
      stranger: "NOT_FOUND null",
    });
    expect(reached).toEqual({
      agentAdmin: ["preview:true:true"],
      workspaceAdmin: ["preview:true:true"],
      member: [],
      adminKey: [],
      stranger: ["preview:false:true"],
    });
  });

  test("an agent stopped already is a revision conflict; the store's refusals keep their errors", async () => {
    const cases: [EmergencyStopAgentResult, string][] = [
      [{ outcome: "already_stopped" }, "REVISION_CONFLICT null"],
      [{ outcome: "not_found" }, "NOT_FOUND null"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN null"],
      [{ outcome: "outranked" }, 'FORBIDDEN {"reason_code":"role"}'],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(result);
      expect(
        await outcome(
          service.emergencyStopAgent(agentAdmin, AGENT, { reason: "leak" }),
        ),
      ).toBe(expected);
    }
  });
});
