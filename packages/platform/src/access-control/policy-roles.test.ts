import { describe, expect, test } from "bun:test";
import {
  type AuthorizationAction,
  type AuthorizationRequest,
  type AuthorizationResource,
  authorizationDecisionSchema,
  type PermissionSource,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SessionScope,
  scopesForRole,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { ASSIGNABLE_ACTIONS } from "./permission-policy.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
  workspaceWideSessions,
} from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";

// Design 4.1, the role table: one row per action, one column per subject.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT_A = "019a0000-0000-7000-8000-00000000a0a1";
const AGENT_B = "019a0000-0000-7000-8000-00000000a0b1";
const SESSION_A = "019a0000-0000-7000-8000-00000000e0a1";
const SESSION_B = "019a0000-0000-7000-8000-00000000e0b1";
const SESSION_NONE = "019a0000-0000-7000-8000-00000000e0c1";
const KEY = "019a0000-0000-7000-8000-0000000000f1";
const OTHER_KEY = "019a0000-0000-7000-8000-0000000000f2";

const USERS: Record<WorkspaceRole | "agent_admin", string> = {
  admin: "019a0000-0000-7000-8000-0000000000c2",
  member: "019a0000-0000-7000-8000-0000000000c3",
  agent_admin: "019a0000-0000-7000-8000-0000000000c4",
};

const AGENT_OF: Record<string, string> = {
  [SESSION_A]: AGENT_A,
  [SESSION_B]: AGENT_B,
};

// The agent admin is a member who administers AGENT_A only.
const agents: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    if (resource.kind === "agent") return resource.id;
    return AGENT_OF[resource.id] ?? null;
  },
  async isAdmin(workspaceId, agentId, userId) {
    return (
      workspaceId === WORKSPACE &&
      agentId === AGENT_A &&
      userId === USERS.agent_admin
    );
  },
};

function user(role: WorkspaceRole, id: string): Principal {
  return {
    kind: "user",
    id,
    workspace_id: WORKSPACE,
    role,
    scopes: [...scopesForRole(role)],
  };
}

function key(
  scopes: readonly SessionScope[] = SESSION_SCOPE_VALUES,
): Extract<Principal, { kind: "api_key" }> {
  return {
    kind: "api_key",
    id: KEY,
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopes],
  };
}

type Column =
  | "admin"
  | "member"
  | "agent_admin"
  | "service_key"
  | "personal_key";
const COLUMNS: Column[] = [
  "admin",
  "member",
  "agent_admin",
  "service_key",
  "personal_key",
];

function subject(column: Column): { caller: Caller; identity: IdentityReader } {
  const plain: IdentityReader = {
    reread: async (s) => ({ status: "ok", principal: s.principal }),
  };
  switch (column) {
    case "admin":
    case "member":
      return {
        caller: callerFor(user(column, USERS[column]), { kind: "web" }, "r"),
        identity: plain,
      };
    case "agent_admin":
      return {
        caller: callerFor(
          user("member", USERS.agent_admin),
          { kind: "web" },
          "r",
        ),
        identity: plain,
      };
    case "service_key":
      return {
        caller: callerFor(key(), { kind: "api" }, "r", { creatorId: null }),
        identity: plain,
      };
    case "personal_key":
      // An admin's personal key: still a key, so no management action.
      return {
        caller: callerFor(key(), { kind: "api" }, "r", {
          creatorId: USERS.admin,
        }),
        identity: {
          reread: async (s) => ({
            status: "ok",
            principal: s.principal,
            keyCreator: { userId: USERS.admin, role: "admin" },
          }),
        },
      };
  }
}

async function allowed(
  column: Column,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
  sources: readonly PermissionSource[] = [],
): Promise<boolean> {
  const { caller, identity } = subject(column);
  const policy = createAuthorizationPolicy({
    identity,
    agents,
    permissions: {
      async sources(workspaceId, userId) {
        expect(workspaceId).toBe(WORKSPACE);
        if (column === "service_key")
          throw new Error("service key has no user");
        expect(userId).toBe(
          USERS[column === "personal_key" ? "admin" : column],
        );
        return [...sources];
      },
    },
  });
  const request: AuthorizationRequest = {
    subject: caller.subject,
    action,
    resource: { ...resource, owner_scope: WORKSPACE },
    request_id: caller.requestId,
  };
  const decision = authorizationDecisionSchema.parse(
    await policy.authorize(request),
  );
  return decision.outcome === "allow";
}

const onWorkspace = { kind: "workspace", id: WORKSPACE } as const;
const onAgentA = { kind: "agent", id: AGENT_A } as const;

// o allowed, x refused. Columns: admin, member, member + admin of
// AGENT_A, service key, personal key.
const TABLE: [
  string,
  AuthorizationAction,
  Omit<AuthorizationResource, "owner_scope">,
  string,
][] = [
  ["설정·비용 상한 변경", "workspace.manage", onWorkspace, "oxxxx"],
  ["멤버 초대·역할 변경", "member.manage", onWorkspace, "oxxxx"],
  ["Slack guest 사용 켜기·끄기", "workspace.manage", onWorkspace, "oxxxx"],
  [
    "개인 연결 결과 모두 검토 켜기·끄기",
    "workspace.manage",
    onWorkspace,
    "oxxxx",
  ],
  // Figures summed over every admin, the personal keys included in the
  // refusal.
  [
    "설치 전체 사용량·한도 읽기",
    "usage.installation_read",
    onWorkspace,
    "oxxxx",
  ],
  // Each person's conversation cost: the workspace's managers alone, one
  // agent's share included.
  ["사람별 사용량 읽기(전체)", "usage.people_read", onWorkspace, "oxxxx"],
  ["그 에이전트의 사람별 사용량 읽기", "usage.people_read", onAgentA, "oxxxx"],
  [
    "설치 설정 내보내기·가져오기",
    "installation.settings.manage",
    onWorkspace,
    "oxxxx",
  ],
  ["팀 만들기·구성원 관리", "team.manage", onWorkspace, "oxxxx"],
  ["모든 에이전트의 key 발급·폐기", "api_key.manage", onWorkspace, "oxxxx"],
  ["그 에이전트의 key 발급·폐기", "api_key.manage", onAgentA, "oxoxx"],
  ["개인 key 발급·폐기(자기 것)", "api_key.manage_own", onWorkspace, "oooxx"],
  ["에이전트 만들기", "agent.create", onWorkspace, "oooxx"],
  ["외부 계정 연결(자기 것)", "account.link", onWorkspace, "oooxx"],
  ["정의 수정·release·활성화", "agent.manage", onAgentA, "oxoxx"],
  ["도구 권한 정책 변경", "agent.manage", onAgentA, "oxoxx"],
  ["자격 참조 연결·해제", "credential.bind", onAgentA, "oxoxx"],
  [
    "워크스페이스 변수 읽기·쓰기·허락",
    "variable.workspace.manage",
    onWorkspace,
    "oxxxx",
  ],
  ["그 에이전트의 변수 읽기·쓰기", "variable.agent.manage", onAgentA, "oxoxx"],
  [
    "다른 에이전트의 변수 (에이전트 admin)",
    "variable.agent.manage",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  ["에이전트 관리자 지정", "agent.admin.manage", onAgentA, "oxoxx"],
  ["에이전트 사용 범위 편집", "agent.usage.manage", onAgentA, "oxoxx"],
  ["그 에이전트의 월 예산 읽기", "agent.budget_read", onAgentA, "oxoxx"],
  [
    "다른 에이전트의 월 예산 읽기 (에이전트 admin)",
    "agent.budget_read",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  // Set by the workspace's managers alone, never by the agent's admins.
  ["에이전트 월 예산 정하기", "agent.budget.manage", onAgentA, "oxxxx"],
  // Every agent at once: an agent's admin reads theirs one by one.
  ["모든 에이전트의 월 예산 읽기", "agent.budget_read", onWorkspace, "oxxxx"],
  ["Slack 앱 설치·채널 설정", "binding.manage", onAgentA, "oxoxx"],
  // A private channel is that agent's admins' call alone: a workspace admin
  // who does not administer the agent is refused.
  ["비공개 채널 승인·거절", "binding.approve", onAgentA, "xxoxx"],
  [
    "다른 에이전트의 비공개 채널 승인 (에이전트 admin)",
    "binding.approve",
    { kind: "agent", id: AGENT_B },
    "xxxxx",
  ],
  ["그 에이전트의 사용량 읽기", "usage.agent_read", onAgentA, "oxoxx"],
  ["그 에이전트의 M1 판단 기록 읽기", "judgment.read", onAgentA, "oxoxx"],
  // Every agent's conversation turns at once, as the home timeline reads
  // them: the workspace's managers only, never an agent's admin.
  [
    "모든 에이전트의 대화 턴 읽기",
    "conversation_turn.read",
    onWorkspace,
    "oxxxx",
  ],
  [
    "그 에이전트의 대화 턴 목록 읽기",
    "conversation_turn.read",
    onAgentA,
    "oxoxx",
  ],
  [
    "다른 에이전트의 대화 턴 목록 (에이전트 admin)",
    "conversation_turn.read",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  ["그 에이전트의 막은 주소 읽기", "egress_denial.read", onAgentA, "oxoxx"],
  [
    "모든 에이전트의 막은 주소 읽기",
    "egress_denial.read",
    onWorkspace,
    "oxxxx",
  ],
  [
    "다른 에이전트의 막은 주소 (에이전트 admin)",
    "egress_denial.read",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  ["그 에이전트의 접속한 주소 읽기", "egress_access.read", onAgentA, "oxoxx"],
  [
    "모든 에이전트의 접속한 주소 읽기",
    "egress_access.read",
    onWorkspace,
    "oxxxx",
  ],
  [
    "다른 에이전트의 접속한 주소 (에이전트 admin)",
    "egress_access.read",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  [
    "그 에이전트에 적용되는 허용 주소 읽기",
    "egress_destination.read",
    onAgentA,
    "oxoxx",
  ],
  [
    "다른 에이전트의 허용 주소 (에이전트 admin)",
    "egress_destination.read",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  [
    "그 에이전트가 막힌 주소의 허용 요청",
    "egress_request.create",
    onAgentA,
    "oxoxx",
  ],
  [
    "다른 에이전트의 허용 요청 (에이전트 admin)",
    "egress_request.create",
    { kind: "agent", id: AGENT_B },
    "oxxxx",
  ],
  ["에이전트 보관", "agent.manage", onAgentA, "oxoxx"],
  [
    "성과 구분·type·규칙·판정 설정 읽기",
    "workspace.read",
    onWorkspace,
    "oooxx",
  ],
  ["성과 규칙·판정 설정 관리", "achievement_rule.manage", onWorkspace, "oxxxx"],
  ["그 에이전트의 성과 확인·거절", "achievement.review", onAgentA, "oxoxx"],
  ["보관한 에이전트 되살리기", "agent.restore", onAgentA, "oxxxx"],
  // Every agent, across the workspace, is the roles' alone.
  ["모든 에이전트 관리", "agent.manage", onWorkspace, "oxxxx"],
  // Not an agent's admin's: the list spans the workspace.
  [
    "관리자 없는 에이전트 목록·관리자 지정",
    "agent.ownerless.manage",
    onWorkspace,
    "oxxxx",
  ],
  // agent-rbac (b): every member lists agents, the store keeping the rows to
  // those they are inside; one agent reads only for those inside it. No key
  // reads either, an agent key only its own row through session.submit.
  ["에이전트 목록·개수", "agent.read", onWorkspace, "oooxx"],
  ["에이전트 정보 읽기", "agent.read", onAgentA, "oxoxx"],
  ["에이전트 설정 읽기", "agent.settings_read", onAgentA, "oxoxx"],
  ["복구 결정", "session.recover", { kind: "session", id: SESSION_A }, "oxxoo"],
];

describe("design 4.1 role table", () => {
  test("assignments affect only the named actions and the key creator's own access", async () => {
    const session = { kind: "session", id: SESSION_A } as const;
    const team = {
      target: { kind: "team", id: AGENT_A },
      role_id: null,
      group_id: null,
    } as const;
    const grant = {
      ...team,
      action: "audit_log.read",
      effect: "allow",
    } as const;
    const revoke = {
      ...team,
      action: "session.submit",
      effect: "deny",
    } as const;
    expect(
      await allowed("member", "audit_log.read", onWorkspace, [grant]),
    ).toBe(true);
    expect(
      await allowed("member", "audit_log.read", onWorkspace, [
        grant,
        { ...grant, effect: "deny" },
      ]),
    ).toBe(false);
    expect(
      await allowed("personal_key", "audit_log.read", onWorkspace, [grant]),
    ).toBe(false);
    for (const column of ["admin", "personal_key"] as const) {
      expect(await allowed(column, "session.submit", session, [revoke])).toBe(
        false,
      );
      expect(await allowed(column, "session.rename", session, [revoke])).toBe(
        column === "admin",
      );
    }
    expect(
      await allowed("service_key", "session.submit", session, [revoke]),
    ).toBe(true);
  });

  test("what an admin denied is refused as that, and a session hidden from the person is still not found", async () => {
    const refusalOf = (action: AuthorizationAction, visible: boolean) => {
      const { caller, identity } = subject("admin");
      const target = action.startsWith("session.")
        ? ({ kind: "session", id: SESSION_A } as const)
        : onWorkspace;
      return requirePermitted(
        createAuthorizationPolicy({
          identity,
          agents,
          permissions: {
            sources: async (_workspaceId, userId) => [
              {
                action,
                effect: "deny",
                target: { kind: "user", id: userId },
                role_id: null,
                group_id: null,
              },
            ],
          },
          sessions: {
            ...workspaceWideSessions,
            visibleTo: async () => visible,
          },
        }),
        caller,
        action,
        target,
      ).then(
        () => null,
        ({ code, message, details }) => ({ code, message, details }),
      );
    };
    for (const action of ASSIGNABLE_ACTIONS)
      expect(await refusalOf(action, true)).toEqual({
        code: "FORBIDDEN",
        message: "A workspace admin restricted this action for this principal",
        details: { reason_code: "restricted_by_admin" },
      });
    for (const action of ["session.submit", "session.control"] as const)
      expect(await refusalOf(action, false)).toMatchObject({
        code: "NOT_FOUND",
        details: null,
      });
  });

  test("ownership does not add another membership role", () => {
    expect(WORKSPACE_ROLE_VALUES).toEqual(["admin", "member"]);
  });

  test("a missing right and a hidden target stay distinct", async () => {
    const otherWorkspace = crypto.randomUUID();
    for (const [column, action, target, reason] of [
      ["member", "audit_log.read", onWorkspace, "role"],
      ["admin", "audit_log.read", onWorkspace, "ok"],
      ["personal_key", "audit_log.read", onWorkspace, "role"],
      ["member", "agent.create", onWorkspace, "ok"],
      ["service_key", "agent.create", onWorkspace, "role"],
      ["admin", "binding.approve", onAgentA, "role"],
      ["agent_admin", "binding.approve", onAgentA, "ok"],
      [
        "agent_admin",
        "agent.read",
        { kind: "agent", id: AGENT_B },
        "not_found",
      ],
      ["agent_admin", "agent.budget.manage", onAgentA, "role"],
      ["member", "session.submit", { kind: "session", id: SESSION_A }, "ok"],
      ["member", "session.recover", { kind: "session", id: SESSION_A }, "role"],
    ] as const) {
      const { caller, identity } = subject(column);
      const policy = createAuthorizationPolicy({ identity, agents });
      const decide = (owner_scope: string) =>
        policy.authorize({
          subject: caller.subject,
          action,
          resource: { ...target, owner_scope },
          request_id: caller.requestId,
        });
      expect(await decide(WORKSPACE)).toMatchObject({
        outcome: reason === "ok" ? "allow" : "deny",
        reason_code: reason,
      });
      expect(await decide(otherWorkspace)).toMatchObject({
        outcome: "deny",
        reason_code: "not_found",
      });
    }
  });

  for (const [row, action, resource, cells] of TABLE) {
    test(`${row} (${action} on ${resource.kind})`, async () => {
      const got = await Promise.all(
        COLUMNS.map(async (column) =>
          (await allowed(column, action, resource)) ? "o" : "x",
        ),
      );
      expect(got.join("")).toBe(cells);
    });
  }

  test("of the admins, only the primary owner holds the owner's actions", async () => {
    for (const action of [
      "audit_retention.manage",
      "audit_target.list",
      "audit_slack_text.manage",
      "login_method.manage",
      "session_cleanup.manage",
      "primary_owner.transfer",
    ] as const) {
      const decide = async (primaryOwner: boolean) =>
        authorizationDecisionSchema.parse(
          await createAuthorizationPolicy({
            identity: {
              reread: async (s) => ({
                status: "ok",
                principal: s.principal,
                ...(primaryOwner ? { primaryOwner } : {}),
              }),
            },
            agents,
          }).authorize({
            subject: subject("admin").caller.subject,
            action,
            resource: {
              // The target list is judged on the person looked up.
              ...(action === "audit_target.list"
                ? ({ kind: "user", id: WORKSPACE } as const)
                : onWorkspace),
              owner_scope: WORKSPACE,
            },
            request_id: "r",
          }),
        ).outcome;
      expect({ action, owner: await decide(true) }).toEqual({
        action,
        owner: "allow",
      });
      expect({ action, admin: await decide(false) }).toEqual({
        action,
        admin: "deny",
      });
    }
  });

  test("an agent's admin manages that agent and no other", async () => {
    for (const action of [
      "agent.manage",
      "credential.bind",
      "agent.admin.manage",
      "agent.usage.manage",
      "binding.manage",
      "binding.approve",
      "api_key.manage",
      "achievement.review",
    ] as const) {
      expect(await allowed("agent_admin", action, onAgentA)).toBe(true);
      expect(
        await allowed("agent_admin", action, { kind: "agent", id: AGENT_B }),
      ).toBe(false);
    }
  });

  test("a workspace admin approves a private channel only as one of the agent's admins", async () => {
    for (const role of ["admin"] as const) {
      const policy = createAuthorizationPolicy({
        identity: {
          reread: async (s) => ({ status: "ok", principal: s.principal }),
        },
        agents: {
          ...agents,
          isAdmin: async (_workspaceId, agentId, userId) =>
            agentId === AGENT_A && userId === USERS[role],
        },
      });
      const caller = callerFor(user(role, USERS[role]), { kind: "web" }, "r");
      const decide = async (agentId: string) =>
        authorizationDecisionSchema.parse(
          await policy.authorize({
            subject: caller.subject,
            action: "binding.approve",
            resource: { kind: "agent", id: agentId, owner_scope: WORKSPACE },
            request_id: caller.requestId,
          }),
        );
      expect(await decide(AGENT_A)).toMatchObject({ outcome: "allow" });
      expect(await decide(AGENT_B)).toMatchObject({
        outcome: "deny",
        reason_code: "role",
      });
    }
  });

  test("workspace.read is a person's alone: an operator key and a Slack installation get role", async () => {
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
      agents,
    });
    const operatorKey = callerFor(
      { ...key(), workspace_id: null },
      { kind: "api" },
      "r",
      { creatorId: null, kind: "operator" },
    );
    const installation = callerFor(
      {
        kind: "installation",
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:read"],
      },
      {
        kind: "slack",
        channel_kind: "public_channel",
        slack_user_kind: "member",
        agent_id: AGENT_A,
      },
      "r",
    );
    for (const caller of [operatorKey, installation]) {
      expect(
        authorizationDecisionSchema.parse(
          await policy.authorize({
            subject: caller.subject,
            action: "workspace.read",
            resource: { ...onWorkspace, owner_scope: WORKSPACE },
            request_id: caller.requestId,
          }),
        ),
      ).toMatchObject({ outcome: "deny", reason_code: "role" });
    }
  });

  test("an admin holds a member's session scopes and recovery", () => {
    expect(scopesForRole("admin")).toEqual([
      ...scopesForRole("member"),
      "sessions:recover",
    ]);
  });
});

describe("a service key bound to an agent", () => {
  const bound: IdentityReader = {
    reread: async (s) => ({
      status: "ok",
      principal: s.principal,
      keyAgentId: AGENT_A.toUpperCase(),
    }),
  };
  const caller = callerFor(key(), { kind: "api" }, "r", { creatorId: null });
  const policy = createAuthorizationPolicy({ identity: bound, agents });

  async function decide(
    action: AuthorizationAction,
    resource: Omit<AuthorizationResource, "owner_scope">,
  ) {
    return authorizationDecisionSchema.parse(
      await policy.authorize({
        subject: caller.subject,
        action,
        resource: { ...resource, owner_scope: WORKSPACE },
        request_id: "r",
      }),
    );
  }

  test("reaches its agent's sessions and refuses another's", async () => {
    expect(
      await decide("session.read", { kind: "session", id: SESSION_A }),
    ).toMatchObject({ outcome: "allow" });
    expect(
      await decide("session.read", { kind: "session", id: SESSION_B }),
    ).toMatchObject({ outcome: "deny", reason_code: "agent_ceiling" });
    expect(
      await decide("session.control", { kind: "session", id: SESSION_NONE }),
    ).toMatchObject({ outcome: "deny", reason_code: "agent_ceiling" });
  });

  test("creates a session only on its own agent", async () => {
    expect(
      await decide("session.submit", {
        kind: "session",
        id: null,
        agent_id: AGENT_A,
      }),
    ).toMatchObject({ outcome: "allow" });
    expect(
      await decide("session.submit", {
        kind: "session",
        id: null,
        agent_id: AGENT_B,
      }),
    ).toMatchObject({ outcome: "deny", reason_code: "agent_ceiling" });
    // A list, or a session that names no agent, is refused.
    expect(
      await decide("session.submit", { kind: "session", id: null }),
    ).toMatchObject({ outcome: "deny", reason_code: "agent_ceiling" });
  });

  test("approves its own agent's sessions, never one it started itself (GA-8)", async () => {
    let startedBy: string | null = OTHER_KEY;
    const approving = createAuthorizationPolicy({
      identity: bound,
      agents,
      sessions: {
        visibleTo: async () => true,
        originOf: async () => ({
          creatorUserId: null,
          creatorApiKeyId: startedBy,
        }),
        cleanedUp: async () => null,
      },
    });
    const approve = async (id: string) =>
      authorizationDecisionSchema.parse(
        await approving.authorize({
          subject: caller.subject,
          action: "session.approve",
          resource: { kind: "session", id, owner_scope: WORKSPACE },
          request_id: "r",
        }),
      );
    expect(await approve(SESSION_A)).toMatchObject({ outcome: "allow" });
    expect(await approve(SESSION_B)).toMatchObject({
      outcome: "deny",
      reason_code: "agent_ceiling",
    });
    startedBy = KEY.toUpperCase();
    const own = await approve(SESSION_A);
    expect(own).toMatchObject({
      outcome: "deny",
      reason_code: "self_approval",
    });
    expect(own.effective_scopes).toContain("sessions:approve");
  });

  test("with no session store to read who started it, approves nothing", async () => {
    expect(
      await decide("session.approve", { kind: "session", id: SESSION_A }),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
  });

  test("takes no management action, its own agent's included", async () => {
    for (const action of [
      "agent.manage",
      "api_key.manage",
      "credential.bind",
    ] as const) {
      expect(await decide(action, onAgentA)).toMatchObject({
        outcome: "deny",
        reason_code: "role",
      });
    }
  });
});

describe("the resource's agent", () => {
  test("a store that throws refuses", async () => {
    const policy = createAuthorizationPolicy({
      agents: {
        agentOf: async () => {
          throw new Error("connection terminated");
        },
        isAdmin: async () => {
          throw new Error("connection terminated");
        },
      },
    });
    const caller = callerFor(
      user("member", USERS.agent_admin),
      { kind: "web" },
      "r",
    );
    expect(
      await policy.authorize({
        subject: caller.subject,
        action: "agent.manage",
        resource: { ...onAgentA, owner_scope: WORKSPACE },
        request_id: "r",
      }),
    ).toMatchObject({ outcome: "deny", reason_code: "error" });
  });
});

describe("reading an agent: who is inside it (agent-rbac (b))", () => {
  // W: an admin. L: AGENT_A's admin. T: a member of its managing team.
  // O: a member outside it. AGENT_GONE is no agent at all.
  const TEAM_MEMBER = "019a0000-0000-7000-8000-0000000000c5";
  const AGENT_GONE = "019a0000-0000-7000-8000-00000000a0ff";
  const inside: AgentAuthority = {
    async agentOf(_workspaceId, resource) {
      return resource.kind === "agent" && resource.id !== AGENT_GONE
        ? resource.id
        : null;
    },
    isAdmin: agents.isAdmin,
    async isInside(workspaceId, agentId, userId) {
      return (
        (await agents.isAdmin(workspaceId, agentId, userId)) ||
        (agentId === AGENT_A && userId === TEAM_MEMBER)
      );
    },
  };
  const WHO = {
    W: user("admin", USERS.admin),
    L: user("member", USERS.agent_admin),
    T: user("member", TEAM_MEMBER),
    O: user("member", USERS.member),
  };

  async function reasons(action: AuthorizationAction, agentId: string) {
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
      agents: inside,
    });
    const got: Record<string, string> = {};
    for (const [who, principal] of Object.entries(WHO)) {
      const caller = callerFor(principal, { kind: "web" }, "r");
      got[who] = (
        await policy.authorize({
          subject: caller.subject,
          action,
          resource: { kind: "agent", id: agentId, owner_scope: WORKSPACE },
          request_id: "r",
        })
      ).reason_code;
    }
    return got;
  }

  test("settings: W, L and T read them; to O the agent does not exist", async () => {
    expect(await reasons("agent.settings_read", AGENT_A)).toEqual({
      W: "ok",
      L: "ok",
      T: "ok",
      O: "not_found",
    });
    // T only reads: changing the agent stays with W and L.
    expect(await reasons("agent.manage", AGENT_A)).toEqual({
      W: "ok",
      L: "ok",
      T: "role",
      O: "role",
    });
  });

  test("information: only those inside read it; O gets not_found", async () => {
    expect(await reasons("agent.read", AGENT_A)).toEqual({
      W: "ok",
      L: "ok",
      T: "ok",
      O: "not_found",
    });
  });

  test("no such agent is not_found to everyone, an admin too", async () => {
    const gone = {
      W: "not_found",
      L: "not_found",
      T: "not_found",
      O: "not_found",
    };
    expect(await reasons("agent.read", AGENT_GONE)).toEqual(gone);
    expect(await reasons("agent.settings_read", AGENT_GONE)).toEqual(gone);
  });

  test("what acts as the agent itself, its key or an allowed bot, reads no settings", async () => {
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({
          status: "ok",
          principal: s.principal,
          keyAgentId: AGENT_A,
        }),
      },
      agents: inside,
    });
    for (const principal of [
      key(),
      {
        kind: "installation" as const,
        id: KEY,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:read" as const],
      },
    ]) {
      const caller = callerFor(principal, { kind: "api" }, "r", {
        creatorId: null,
      });
      expect(
        await policy.authorize({
          subject: caller.subject,
          action: "agent.settings_read",
          resource: { ...onAgentA, owner_scope: WORKSPACE },
          request_id: "r",
        }),
      ).toMatchObject({ reason_code: "role" });
    }
  });

  test("an allowed read is recorded as an ordinary allow; a refused one as a refusal", async () => {
    const recorded: [string, boolean | undefined][] = [];
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
      agents: inside,
      decisions: {
        record: async ({ decision, ordinary }) => {
          recorded.push([decision.reason_code, ordinary]);
        },
      },
    });
    for (const principal of [WHO.T, WHO.O]) {
      const caller = callerFor(principal, { kind: "web" }, "r");
      await policy.authorize({
        subject: caller.subject,
        action: "agent.settings_read",
        resource: { ...onAgentA, owner_scope: WORKSPACE },
        request_id: "r",
      });
    }
    expect(recorded).toEqual([
      ["ok", true],
      ["not_found", false],
    ]);
  });
});

describe("starting a session: only those inside the agent (agent-rbac (b))", () => {
  const TEAM_MEMBER = "019a0000-0000-7000-8000-0000000000c5";
  const RELEASE = "019a0000-0000-7000-8000-00000000d0a1";
  const inside: AgentAuthority = {
    ...agents,
    async isInside(workspaceId, agentId, userId) {
      return (
        (await agents.isAdmin(workspaceId, agentId, userId)) ||
        (agentId === AGENT_A && userId === TEAM_MEMBER)
      );
    },
    async agentOfRelease() {
      return AGENT_A;
    },
  };
  const start = { kind: "session", id: null, agent_id: AGENT_A } as const;

  async function reason(
    principal: Principal,
    options: {
      resource?: Omit<AuthorizationResource, "owner_scope">;
      keyCreator?: { userId: string; role: WorkspaceRole };
      keyAgentId?: string;
    } = {},
  ) {
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({
          status: "ok",
          principal: s.principal,
          ...(options.keyCreator ? { keyCreator: options.keyCreator } : {}),
          ...(options.keyAgentId ? { keyAgentId: options.keyAgentId } : {}),
        }),
      },
      agents: inside,
    });
    const caller = callerFor(
      principal,
      { kind: principal.kind === "user" ? "web" : "api" },
      "r",
      principal.kind === "api_key"
        ? { creatorId: options.keyCreator?.userId ?? null }
        : undefined,
    );
    return (
      await policy.authorize({
        subject: caller.subject,
        action: "session.submit",
        resource: {
          ...(options.resource ?? { ...start, release_id: RELEASE }),
          owner_scope: WORKSPACE,
        },
        request_id: "r",
      })
    ).reason_code;
  }

  const WHO = {
    W: user("admin", USERS.admin),
    L: user("member", USERS.agent_admin),
    T: user("member", TEAM_MEMBER),
    O: user("member", USERS.member),
  };

  test("an admin, the agent's admin and its team start it; a member outside does not", async () => {
    const got: Record<string, string> = {};
    for (const [who, principal] of Object.entries(WHO)) {
      got[who] = await reason(principal);
    }
    expect(got).toEqual({ W: "ok", L: "ok", T: "ok", O: "role" });
  });

  test("a personal key starts as its creator; an agent key is inside its agent; a key with neither is outside", async () => {
    expect(
      await reason(key(), {
        keyCreator: { userId: TEAM_MEMBER, role: "member" },
      }),
    ).toBe("ok");
    expect(
      await reason(key(), {
        keyCreator: { userId: USERS.member, role: "member" },
      }),
    ).toBe("role");
    expect(await reason(key(), { keyAgentId: AGENT_A })).toBe("ok");
    expect(await reason(key())).toBe("role");
  });

  test("a message to a session already started is not a start", async () => {
    expect(
      await reason(WHO.O, {
        resource: { kind: "session", id: SESSION_A },
      }),
    ).toBe("ok");
  });
});
