import { describe, expect, test } from "bun:test";
import {
  type AuthorizationRequest,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SessionScope,
} from "@werft-ai/contracts";
import type { UsageDecision } from "./agent-usage-decision.ts";
import {
  type AgentAuthority,
  type AuthorizationPolicy,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
  type UsageRequester,
} from "./policy.ts";
import type { DecisionLog } from "./ports/decision-log.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000c1";
const KEY = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-00000000b0c1";
const OTHER_AGENT = "019a0000-0000-7000-8000-00000000b0c2";
const SESSION = "019a0000-0000-7000-8000-0000000000e1";
const RELEASE = "rel-1";

const without = (scope: SessionScope) =>
  SESSION_SCOPE_VALUES.filter((held) => held !== scope);

const member: Principal = {
  kind: "user",
  id: USER,
  workspace_id: WORKSPACE,
  role: "member",
  scopes: without("sessions:recover"),
};

const OPEN: UsageDecision = { allowed: true, basis: "public", teamId: null };
const CLOSED: UsageDecision = { allowed: false };

// Records who each usage question was asked for, and answers with `answer`.
function authority(
  answer: UsageDecision,
  overrides: Partial<AgentAuthority> = {},
) {
  const asked: { agentId: string; who: UsageRequester }[] = [];
  const agents: AgentAuthority = {
    agentOf: async (_workspace, resource) =>
      resource.kind === "session" ? AGENT : resource.id,
    relationTo: async () => "team_member",
    agentOfRelease: async () => AGENT,
    usageOf: async (_workspace, agentId, who) => {
      asked.push({ agentId, who });
      return answer;
    },
    ...overrides,
  };
  return { agents, asked };
}

function policyOf(
  agents: AgentAuthority,
  extra: {
    identity?: IdentityReader;
    decisions?: DecisionLog;
  } = {},
): AuthorizationPolicy {
  return createAuthorizationPolicy({
    agents,
    ...(extra.identity ? { identity: extra.identity } : {}),
    ...(extra.decisions ? { decisions: extra.decisions } : {}),
  });
}

const web = callerFor(member, { kind: "web" }, "req-1");

function starting(caller = web): AuthorizationRequest {
  return {
    subject: caller.subject,
    action: "session.submit",
    resource: {
      kind: "session",
      id: null,
      owner_scope: caller.ownerId,
      agent_id: AGENT,
      release_id: RELEASE,
    },
    request_id: caller.requestId,
  };
}

function feeding(caller = web): AuthorizationRequest {
  return {
    subject: caller.subject,
    action: "session.submit",
    resource: { kind: "session", id: SESSION, owner_scope: caller.ownerId },
    request_id: caller.requestId,
  };
}

describe("a private agent's usage", () => {
  test("an outsider's start and input are agent_private", async () => {
    const { agents } = authority(CLOSED);
    const policy = policyOf(agents);
    expect(await policy.authorize(starting())).toMatchObject({
      outcome: "deny",
      reason_code: "agent_private",
    });
    expect(await policy.authorize(feeding())).toMatchObject({
      outcome: "deny",
      reason_code: "agent_private",
    });
  });

  test("who may not send its session a message writes nothing to GitHub from it", async () => {
    const write = (): AuthorizationRequest => ({
      ...feeding(),
      action: "session.approve",
      resource: { ...feeding().resource, github_write: true },
    });
    const deny = { action: "session.submit", effect: "deny" } as const;
    for (const [usage, sources, reason] of [
      [OPEN, [], "ok"],
      [CLOSED, [], "agent_private"],
      [OPEN, [deny], "restricted_by_policy"],
    ] as const) {
      const policy = createAuthorizationPolicy({
        agents: authority(usage).agents,
        sessions: {
          visibleTo: async () => true,
          // Theirs, so that nothing else is in the way.
          originOf: async () => ({
            creatorUserId: USER,
            creatorApiKeyId: null,
          }),
          cleanedUp: async () => null,
          hiddenByAdmin: async () => false,
        },
        permissions: { sources: async () => [...sources] as never },
      });
      for (const request of [feeding(), write()]) {
        expect((await policy.authorize(request)).reason_code).toBe(reason);
      }
    }
  });

  test("a person with a basis starts and feeds, whichever it is", async () => {
    for (const basis of [
      "public",
      "team",
      "workspace",
      "manager",
      "team_member",
    ] as const) {
      const { agents } = authority({ allowed: true, basis, teamId: null });
      const policy = policyOf(agents);
      expect(await policy.authorize(starting())).toMatchObject({
        outcome: "allow",
      });
      expect(await policy.authorize(feeding())).toMatchObject({
        outcome: "allow",
      });
    }
  });

  // What turns a routine on, in the console and from a draft card's [Start].
  test("a person who may use the agent but is not on its managing team starts work on a channel binding, not a routine", async () => {
    const start: AuthorizationRequest = {
      ...starting(),
      resource: {
        kind: "surface_binding",
        id: SESSION,
        owner_scope: web.ownerId,
      },
    };
    const onBinding: AuthorizationRequest = {
      ...start,
      resource: { ...start.resource, channel_change: true },
    };
    const basis: UsageDecision = {
      allowed: true,
      basis: "public",
      teamId: null,
    };
    const outside = authority(basis, { relationTo: async () => null });
    expect(await policyOf(outside.agents).authorize(start)).toMatchObject({
      outcome: "allow",
    });
    expect(await policyOf(outside.agents).authorize(onBinding)).toMatchObject({
      outcome: "deny",
      reason_code: "role",
    });
    expect(
      await policyOf(authority(basis).agents).authorize(onBinding),
    ).toMatchObject({ outcome: "allow" });
  });

  test("asks about the person, their role and the agent the release names", async () => {
    const { agents, asked } = authority(OPEN);
    await policyOf(agents).authorize(starting());
    expect(asked).toEqual([
      {
        agentId: AGENT,
        who: { userId: USER, role: "member", keyAgentId: null },
      },
    ]);
  });

  test("the refusal is kept under agent_private", async () => {
    const kept: Parameters<DecisionLog["record"]>[0][] = [];
    const { agents } = authority(CLOSED);
    const policy = createAuthorizationPolicy({
      agents,
      decisions: {
        async record(entry) {
          kept.push(entry);
        },
      },
    });
    await policy.authorize(starting());
    expect(kept.map((entry) => entry.decision.reason_code)).toEqual([
      "agent_private",
    ]);
  });

  test("a decision log that fails still refuses, and the failure is logged", async () => {
    const warned: [string, unknown][] = [];
    const { agents } = authority(CLOSED);
    const policy = createAuthorizationPolicy({
      agents,
      decisions: {
        async record() {
          throw new TypeError("log down");
        },
      },
      logger: {
        info() {},
        warn: (message, fields) => warned.push([message, fields]),
      },
    });
    expect(await policy.authorize(starting())).toMatchObject({
      outcome: "deny",
      reason_code: "agent_private",
    });
    expect(warned).toEqual([
      [
        "Authorization decision could not be recorded",
        expect.objectContaining({ outcome: "deny", error_name: "TypeError" }),
      ],
    ]);
  });

  test("a decision that throws is a refusal, and the failure is logged", async () => {
    const warned: [string, unknown][] = [];
    const policy = createAuthorizationPolicy({
      agents: authority(OPEN, {
        usageOf: async () => {
          throw new RangeError("usage down");
        },
      }).agents,
      logger: {
        info() {},
        warn: (message, fields) => warned.push([message, fields]),
      },
    });
    expect(await policy.authorize(starting())).toMatchObject({
      outcome: "deny",
      reason_code: "error",
    });
    expect(warned).toEqual([
      [
        "Authorization could not decide; refusing",
        expect.objectContaining({ error_name: "RangeError" }),
      ],
    ]);
  });

  test("a refusal that is the same for a public agent keeps its reason", async () => {
    const { agents, asked } = authority(CLOSED);
    const policy = policyOf(agents);
    const reader = callerFor(
      {
        ...member,
        scopes: without("sessions:write").filter(
          (s) => s !== "sessions:recover",
        ),
      },
      { kind: "web" },
      "req-2",
    );
    expect(await policy.authorize(starting(reader))).toMatchObject({
      reason_code: "role",
    });
    expect(asked).toEqual([]);

    const boundElsewhere = (): IdentityReader => ({
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal as Principal,
        keyAgentId: OTHER_AGENT,
      }),
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      "req-3",
      { creatorId: null, agentId: OTHER_AGENT },
    );
    expect(
      await policyOf(agents, { identity: boundElsewhere() }).authorize(
        starting(key),
      ),
    ).toMatchObject({ reason_code: "agent_ceiling" });
    expect(asked).toEqual([]);
  });

  test("a key with no person and no agent is asked as personless", async () => {
    const { agents, asked } = authority(CLOSED);
    const key = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      "req-4",
      { creatorId: null },
    );
    const identity: IdentityReader = {
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal as Principal,
      }),
    };
    expect(
      await policyOf(agents, { identity }).authorize(starting(key)),
    ).toMatchObject({ reason_code: "agent_private" });
    expect(asked[0]?.who).toEqual({
      userId: null,
      role: null,
      keyAgentId: null,
    });
  });

  test("a key without a workspace is held to it like any other", async () => {
    const { agents } = authority(CLOSED);
    const policy = policyOf(agents, {
      identity: {
        reread: async (subject) => ({
          status: "ok",
          principal: subject.principal as Principal,
        }),
      },
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: null,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      "req-5",
    );
    expect(await policy.authorize(feeding(key))).toMatchObject({
      reason_code: "agent_private",
    });
    expect(
      await policy.usageOfRelease?.(key.subject, WORKSPACE, RELEASE),
    ).toEqual({ agentId: AGENT, relation: null });
  });

  test("an approval does not read usage", async () => {
    const { agents, asked } = authority(CLOSED, {
      // The creator answers for their own session.
    });
    const policy = createAuthorizationPolicy({
      agents,
      sessions: {
        visibleTo: async () => true,
        originOf: async () => ({
          creatorUserId: USER,
          creatorApiKeyId: null,
        }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
      },
    });
    expect(
      await policy.authorize({
        subject: web.subject,
        action: "session.approve",
        resource: { kind: "session", id: SESSION, owner_scope: web.ownerId },
        request_id: web.requestId,
      }),
    ).toMatchObject({ outcome: "allow" });
    expect(asked).toEqual([]);
  });

  test("a deployment with no usage reader opens every agent", async () => {
    const { agents: withReader } = authority(CLOSED);
    const { usageOf: _unused, ...agents } = withReader;
    expect(await policyOf(agents).authorize(starting())).toMatchObject({
      outcome: "allow",
    });
  });
});

// A private agent the reader may not use reads as a missing one.
describe("reading a private agent", () => {
  const reading = (action: "agent.read" | "agent.settings_read", id: string) =>
    ({
      subject: web.subject,
      action,
      resource: { kind: "agent", id, owner_scope: web.ownerId },
      request_id: web.requestId,
    }) satisfies AuthorizationRequest;

  test("an outsider gets the decision a missing agent gets, for both read actions", async () => {
    const { agents } = authority(CLOSED, {
      agentOf: async (_workspace, resource) =>
        resource.id === AGENT ? AGENT : null,
      relationTo: async () => null,
    });
    const policy = policyOf(agents);
    for (const action of ["agent.read", "agent.settings_read"] as const) {
      const hidden = await policy.authorize(reading(action, AGENT));
      const missing = await policy.authorize(reading(action, OTHER_AGENT));
      expect(hidden).toMatchObject({
        outcome: "deny",
        reason_code: "not_found",
      });
      expect({ ...hidden, resource: null, decision_id: null }).toEqual({
        ...missing,
        resource: null,
        decision_id: null,
      });
    }
  });

  test("outside the agent even a usage grant reads it as missing", async () => {
    const { agents } = authority(OPEN, { relationTo: async () => null });
    for (const action of ["agent.read", "agent.settings_read"] as const) {
      expect(
        await policyOf(agents).authorize(reading(action, AGENT)),
      ).toMatchObject({ outcome: "deny", reason_code: "not_found" });
    }
  });
});

describe("usageOfRelease", () => {
  test("names the release's agent and who the person is to it", async () => {
    const seen = async (agents: AgentAuthority) =>
      policyOf(agents).usageOfRelease?.(web.subject, WORKSPACE, RELEASE);
    expect(await seen(authority(OPEN).agents)).toEqual({
      agentId: AGENT,
      relation: "team_member",
    });
    expect(await seen(authority(CLOSED).agents)).toEqual({
      agentId: AGENT,
      relation: null,
    });
  });

  test("says when the person is outside the agent's managing team", async () => {
    const { agents } = authority(OPEN, { relationTo: async () => null });
    expect(
      await policyOf(agents).usageOfRelease?.(web.subject, WORKSPACE, RELEASE),
    ).toEqual({ agentId: AGENT, relation: "member" });
  });

  test("is null for a release the workspace does not have", async () => {
    const { agents } = authority(CLOSED, { agentOfRelease: async () => null });
    expect(
      await policyOf(agents).usageOfRelease?.(web.subject, WORKSPACE, RELEASE),
    ).toBeNull();
  });

  test("is null for another workspace's partition", async () => {
    const { agents } = authority(CLOSED);
    expect(
      await policyOf(agents).usageOfRelease?.(web.subject, "other", RELEASE),
    ).toBeNull();
  });
});
