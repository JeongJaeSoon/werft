import { describe, expect, test } from "bun:test";
import {
  type Principal,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { createAgentAdminService } from "./agent-admin-service.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
  MANAGEMENT_ROLES,
} from "./policy.ts";
import type {
  AgentAdminStore,
  AgentAdminSubject,
} from "./ports/agent-admin-store.ts";
import type { DecisionLog } from "./ports/decision-log.ts";
import type {
  Team,
  TeamBudgetUsage,
  TeamListItem,
  TeamMember,
  TeamStore,
} from "./ports/team-store.ts";
import { SessionServiceError } from "./service-errors.ts";
import { createTeamService, type TeamService } from "./team-service.ts";

// Only an owner or an admin changes a team. An agent's
// admin — directly or through a team — and a team's own members do not.

// The store calls the tests below never reach.
const NO_OWNERLESS = {
  async listOwnerless() {
    return { items: [], count: 0 };
  },
  async assignOwnerless() {
    return { outcome: "not_found" as const };
  },
};

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const TEAM = "019a0000-0000-7000-8000-00000000b0a1";
const PAGE = { limit: 50 };
const USERS = {
  owner: "019a0000-0000-7000-8000-0000000000c1",
  admin: "019a0000-0000-7000-8000-0000000000c2",
  member: "019a0000-0000-7000-8000-0000000000c3",
  agent_admin: "019a0000-0000-7000-8000-0000000000c4",
  team_member: "019a0000-0000-7000-8000-0000000000c5",
} as const;
type Who = keyof typeof USERS;
const ROLE: Record<Who, WorkspaceRole> = {
  owner: "admin",
  admin: "admin",
  member: "member",
  agent_admin: "member",
  team_member: "member",
};

// The team member administers AGENT through TEAM; the agent admin directly.
const agents: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    return resource.kind === "agent" ? resource.id : null;
  },
  async isAdmin(_workspaceId, agentId, userId) {
    return (
      agentId === AGENT &&
      (userId === USERS.agent_admin || userId === USERS.team_member)
    );
  },
};

function caller(who: Who): Caller {
  const principal: Principal = {
    kind: "user",
    id: USERS[who],
    workspace_id: WORKSPACE,
    role: ROLE[who],
    scopes: [...scopesForRole(ROLE[who])],
  };
  return callerFor(principal, { kind: "web" }, crypto.randomUUID());
}

function keyCaller(): Caller {
  return callerFor(
    {
      kind: "api_key",
      id: "019a0000-0000-7000-8000-0000000000f1",
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    crypto.randomUUID(),
  );
}

/** A key `who` made, or AGENT's key when no one is named. */
function storedKeyCaller(who?: Who): Caller {
  return callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read"],
    },
    { kind: "api" },
    crypto.randomUUID(),
    who === undefined
      ? { creatorId: null, agentId: AGENT, kind: "agent" }
      : { creatorId: USERS[who], kind: "personal" },
  );
}

// As authentication reads a stored key: a personal key as the person who
// made it, any other as AGENT's.
const keys: IdentityReader = {
  async reread(subject) {
    const { principal } = subject;
    if (principal.kind !== "api_key") return { status: "ok", principal };
    const creator = Object.entries(USERS).find(
      ([, id]) => id === subject.actor_user_id,
    )?.[0] as Who | undefined;
    return creator === undefined
      ? { status: "ok", principal, keyAgentId: AGENT }
      : {
          status: "ok",
          principal,
          keyCreator: { userId: USERS[creator], role: ROLE[creator] },
        };
  },
};

const USAGE: TeamBudgetUsage = {
  periodStart: "2026-12-01",
  timeZone: "UTC",
  agentStopPercent: 80,
  estimatedCallCount: 2,
  costUsd: { spent: 41.6, reserved: 0.5, agentStopped: true },
  tokens: { spent: 1200, reserved: 30, agentStopped: null },
};

const TEAM_ROW: Team = {
  id: TEAM,
  workspaceId: WORKSPACE,
  name: "research",
  createdBy: USERS.owner,
  createdAt: new Date("2026-10-11T00:00:00Z"),
  revision: 1,
  memberCount: 1,
  managingSlackChannelId: null,
};

// The list line also names the team's active leads: a name, never an email.
const LISTED_ROW: TeamListItem = {
  ...TEAM_ROW,
  leads: [{ userId: USERS.team_member, displayName: "Lead" }],
};

// The team lead is active; the other's workspace membership is off.
const PEOPLE: TeamMember[] = [
  {
    userId: USERS.team_member,
    email: "lead@example.com",
    displayName: "Lead",
    role: "lead",
    addedBy: USERS.owner,
    addedAt: new Date("2026-10-12T00:00:00Z"),
    disabledAt: null,
  },
  {
    userId: USERS.agent_admin,
    email: "off@example.com",
    displayName: null,
    role: "member",
    addedBy: USERS.admin,
    addedAt: new Date("2026-10-13T00:00:00Z"),
    disabledAt: new Date("2026-10-14T00:00:00Z"),
  },
];

function recordingStore() {
  const calls: string[] = [];
  const store: TeamStore = {
    async create(input) {
      calls.push(`create:${input.actor.userId}`);
      return { outcome: "created", team: { ...TEAM_ROW, name: input.name } };
    },
    async rename(input) {
      calls.push(`rename:${input.actor.userId}`);
      return { outcome: "renamed", team: { ...TEAM_ROW, name: input.name } };
    },
    async setManagingChannel(input) {
      calls.push(`channel:${input.actor.userId}:${input.channelId}`);
      return {
        outcome: "set",
        team: { ...TEAM_ROW, managingSlackChannelId: input.channelId },
      };
    },
    async delete(input) {
      calls.push(`delete:${input.actor.userId}`);
      return { outcome: "deleted" };
    },
    async addMember(input) {
      calls.push(`add:${input.userId}`);
      return { outcome: "added", team: TEAM_ROW };
    },
    async removeMember(input) {
      calls.push(`remove:${input.userId}`);
      return { outcome: "removed", team: TEAM_ROW };
    },
    async setMemberRole(input) {
      calls.push(`role:${input.userId}:${input.role}`);
      return { outcome: "changed", team: TEAM_ROW };
    },
    async list(_workspaceId, query) {
      calls.push(`list:${JSON.stringify(query)}`);
      return { items: [LISTED_ROW], nextCursor: "next" };
    },
    async get(_workspaceId, teamId) {
      calls.push(`get:${teamId}`);
      return { ...TEAM_ROW, members: PEOPLE };
    },
    async getBudgetLimit(_workspaceId, teamId) {
      calls.push(`budget:${teamId}`);
      return {
        limit: { costUsd: 50, tokens: null },
        revision: "1",
        usage: USAGE,
      };
    },
    async listBudgets(workspaceId, query) {
      calls.push(`budgets:${workspaceId}:${JSON.stringify(query)}`);
      return {
        items: [
          {
            id: TEAM,
            name: "research",
            limit: { costUsd: 50, tokens: null },
            revision: "1",
            usage: USAGE,
            days: [
              { date: "2026-12-01", costUsd: 40, tokens: 1000 },
              { date: "2026-12-02", costUsd: 1.6, tokens: 200 },
            ],
          },
        ],
        nextCursor: "next",
      };
    },
    async setBudgetLimit(input) {
      calls.push(`set_budget:${input.actor.userId}`);
      return { outcome: "set", limit: input.limit, revision: "2" };
    },
    async listJoined(workspaceId, userId, query) {
      calls.push(`joined:${workspaceId}:${userId}:${JSON.stringify(query)}`);
      return { items: [{ ...TEAM_ROW, role: "lead" }], nextCursor: null };
    },
    async isMember(workspaceId, teamId, userId) {
      return (
        workspaceId === WORKSPACE &&
        teamId === TEAM &&
        userId === USERS.team_member
      );
    },
  };
  return { store, calls };
}

function services() {
  const recorded: { action: string; outcome: string; reason: string }[] = [];
  const decisions: DecisionLog = {
    async record({ request, decision }) {
      recorded.push({
        action: request.action,
        outcome: decision.outcome,
        reason: decision.reason_code,
      });
    },
  };
  const authorization = createAuthorizationPolicy({
    agents,
    decisions,
    identity: keys,
  });
  const { store, calls } = recordingStore();
  return {
    teams: createTeamService({ authorization, store }),
    authorization,
    calls,
    recorded,
  };
}

async function refusal(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      return { code: error.code, details: error.details };
    }
    throw error;
  }
  return "allowed";
}

const CHANGES = {
  create: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.createTeam(c, { name: "new" }),
  rename: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.renameTeam(c, TEAM, { name: "renamed" }),
  delete: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.deleteTeam(c, TEAM),
  add: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.addTeamMember(c, TEAM, USERS.member),
  remove: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.removeTeamMember(c, TEAM, USERS.team_member),
  "set the budget limit of": (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.putTeamBudgetLimit(c, TEAM, { cost_usd: 50, tokens: null }),
  // A team's own members do not read what its agents may spend.
  "read the budget limit of": (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.getTeamBudgetLimit(c, TEAM),
  "list the budget and days of": (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.listTeamBudgets(c, PAGE),
};

describe("team.manage by role (design 4.1, D23)", () => {
  for (const [name, run] of Object.entries(CHANGES)) {
    for (const who of ["admin"] as const) {
      test(`${who} may ${name} a team`, async () => {
        const s = services();
        expect(await refusal(run(s, caller(who)))).toBe("allowed");
        expect(s.calls).toHaveLength(1);
        // A management action is recorded even when it is allowed.
        expect(s.recorded).toEqual([
          { action: "team.manage", outcome: "allow", reason: "ok" },
        ]);
      });
    }
    for (const who of ["member", "agent_admin", "team_member"] as const) {
      test(`${who} may not ${name} a team`, async () => {
        const s = services();
        expect(await refusal(run(s, caller(who)))).toEqual({
          code: "FORBIDDEN",
          details: { reason_code: "role" },
        });
        expect(s.calls).toEqual([]);
        expect(s.recorded).toEqual([
          { action: "team.manage", outcome: "deny", reason: "role" },
        ]);
      });
    }
    // Reading teams is every member's and their personal keys'; changing one
    // is no key's, an admin's personal key included.
    test(`an API key may not ${name} a team`, async () => {
      for (const key of [
        keyCaller(),
        storedKeyCaller(),
        storedKeyCaller("member"),
        storedKeyCaller("admin"),
      ]) {
        const s = services();
        expect(await refusal(run(s, key))).toMatchObject({
          code: "FORBIDDEN",
        });
        expect(s.calls).toEqual([]);
      }
    });
  }

  test("a store refusal maps to the API's codes", async () => {
    const { store } = recordingStore();
    const authorization = createAuthorizationPolicy({ agents });
    const teams = createTeamService({
      authorization,
      store: {
        ...store,
        async create() {
          return { outcome: "name_taken" };
        },
        async addMember() {
          return { outcome: "not_member" };
        },
        async removeMember() {
          return { outcome: "actor_inactive" };
        },
        async setMemberRole() {
          return { outcome: "member_disabled" };
        },
        async rename() {
          return { outcome: "unchanged", team: TEAM_ROW };
        },
      },
    });
    const owner = caller("admin");
    expect(await refusal(teams.createTeam(owner, { name: "x" }))).toMatchObject(
      { code: "ALREADY_EXISTS" },
    );
    expect(
      await refusal(teams.addTeamMember(owner, TEAM, USERS.member)),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await refusal(teams.removeTeamMember(owner, TEAM, USERS.member)),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    expect(
      await refusal(
        teams.setTeamMemberRole(owner, TEAM, USERS.member, { role: "lead" }),
      ),
    ).toMatchObject({ code: "MEMBER_DISABLED" });
    expect(
      await teams.renameTeam(owner, TEAM, { name: "research" }),
    ).toMatchObject({ receipt_id: null });
  });
});

test("a team's budget reads its limit and its account this month in the API's words", async () => {
  const { store } = recordingStore();
  const teams = createTeamService({
    authorization: createAuthorizationPolicy({ agents }),
    store,
  });
  expect(await teams.getTeamBudgetLimit(caller("admin"), TEAM)).toEqual({
    team_id: TEAM,
    limit: { cost_usd: 50, tokens: null },
    revision: "1",
    usage: {
      period_start: "2026-12-01",
      time_zone: "UTC",
      agent_stop_percent: 80,
      estimated_call_count: 2,
      cost_usd: { spent: 41.6, reserved: 0.5, agent_stopped: true },
      tokens: { spent: 1200, reserved: 30, agent_stopped: null },
    },
  });
});

test("every team's budget reads the caller's workspace page by page, each team with its days, in the API's words", async () => {
  const { store, calls } = recordingStore();
  const teams = createTeamService({
    authorization: createAuthorizationPolicy({ agents }),
    store,
  });
  expect(
    await teams.listTeamBudgets(caller("admin"), { limit: 2, cursor: "c" }),
  ).toEqual({
    items: [
      {
        team_id: TEAM,
        name: "research",
        limit: { cost_usd: 50, tokens: null },
        revision: "1",
        usage: {
          period_start: "2026-12-01",
          time_zone: "UTC",
          agent_stop_percent: 80,
          estimated_call_count: 2,
          cost_usd: { spent: 41.6, reserved: 0.5, agent_stopped: true },
          tokens: { spent: 1200, reserved: 30, agent_stopped: null },
        },
        days: [
          { date: "2026-12-01", cost_usd: 40, tokens: 1000 },
          { date: "2026-12-02", cost_usd: 1.6, tokens: 200 },
        ],
      },
    ],
    next_cursor: "next",
  });
  expect(calls).toEqual([
    `budgets:${WORKSPACE}:${JSON.stringify({ limit: 2, cursor: "c" })}`,
  ]);
});

test("a team's budget limit: what is set, unchanged, changed since read and a gone team", async () => {
  const { store } = recordingStore();
  let outcome:
    | "set"
    | "unchanged"
    | "not_found"
    | "actor_inactive"
    | "revision_conflict" = "set";
  const expected: unknown[] = [];
  const teams = createTeamService({
    authorization: createAuthorizationPolicy({ agents }),
    newId: () => "019a0000-0000-7000-8000-0000000000e1",
    store: {
      ...store,
      async setBudgetLimit(input) {
        expected.push(input.expectedRevision);
        return outcome === "set" || outcome === "unchanged"
          ? { outcome, limit: input.limit, revision: "7" }
          : { outcome };
      },
      async getBudgetLimit() {
        return null;
      },
    },
  });
  const owner = caller("admin");
  const ask = () =>
    teams.putTeamBudgetLimit(owner, TEAM, { cost_usd: 12.5, tokens: 1000 });
  expect(await ask()).toEqual({
    team_id: TEAM,
    limit: { cost_usd: 12.5, tokens: 1000 },
    revision: "7",
    receipt_id: "019a0000-0000-7000-8000-0000000000e1",
  });
  // The revision asked for reaches the store; left out, none is expected.
  for (const revision of ["6", null]) {
    await teams.putTeamBudgetLimit(owner, TEAM, {
      cost_usd: 1,
      tokens: null,
      expected_revision: revision,
    });
  }
  expect(expected).toEqual([undefined, "6", null]);
  outcome = "revision_conflict";
  expect(await refusal(ask())).toMatchObject({ code: "REVISION_CONFLICT" });
  outcome = "unchanged";
  expect(await ask()).toMatchObject({ receipt_id: null });
  outcome = "not_found";
  expect(await refusal(ask())).toMatchObject({ code: "NOT_FOUND" });
  outcome = "actor_inactive";
  expect(await refusal(ask())).toEqual({
    code: "FORBIDDEN",
    details: { reason_code: "role" },
  });
  expect(await refusal(teams.getTeamBudgetLimit(owner, TEAM))).toMatchObject({
    code: "NOT_FOUND",
  });
});

test("the agent's last admin's removal is LAST_AGENT_ADMIN", async () => {
  const service = createAgentAdminService({
    authorization: createAuthorizationPolicy({ agents }),
    store: {
      async list() {
        return { users: [], teams: [] };
      },
      async add() {
        return { outcome: "not_found" };
      },
      async remove() {
        return { outcome: "last_admin" };
      },
      async setManagingTeam() {
        return { outcome: "not_found" };
      },
      async listAdministered() {
        return [];
      },
      ...NO_OWNERLESS,
    },
  });
  for (const kind of ["users", "teams"] as const) {
    expect(
      await refusal(
        service.removeAgentAdmin(caller("admin"), AGENT, kind, TEAM),
      ),
    ).toMatchObject({ code: "LAST_AGENT_ADMIN" });
  }
});

test("a disabled member's removal from a team is MEMBER_DISABLED", async () => {
  const { store } = recordingStore();
  const teams = createTeamService({
    authorization: createAuthorizationPolicy({ agents }),
    store: {
      ...store,
      async removeMember() {
        return { outcome: "member_disabled" };
      },
    },
  });
  expect(
    await refusal(teams.removeTeamMember(caller("admin"), TEAM, USERS.member)),
  ).toMatchObject({ code: "MEMBER_DISABLED" });
});

describe("agent.admin.manage by role (design 4.1)", () => {
  function agentAdmins() {
    const changed: AgentAdminSubject[] = [];
    const store: AgentAdminStore = {
      async list() {
        return { users: [], teams: [] };
      },
      async add(input) {
        changed.push(input.subject);
        return { outcome: "added", admins: { users: [], teams: [] } };
      },
      async remove(input) {
        changed.push(input.subject);
        return { outcome: "removed", admins: { users: [], teams: [] } };
      },
      async setManagingTeam() {
        return { outcome: "not_found" };
      },
      async listAdministered() {
        return [];
      },
      ...NO_OWNERLESS,
    };
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store,
    });
    return { service, changed };
  }

  for (const who of ["admin"] as const) {
    test(`${who} may name a team the agent's admin`, async () => {
      const { service, changed } = agentAdmins();
      const result = await service.addAgentAdmin(
        caller(who),
        AGENT,
        "teams",
        TEAM,
      );
      expect(result.receipt_id).not.toBeNull();
      expect(changed).toEqual([{ kind: "team", id: TEAM }]);
    });
  }

  // A team lends every member to the agent, so naming one is for the people who
  // manage teams. The agent's admin only takes one off.
  for (const who of ["agent_admin", "team_member"] as const) {
    test(`${who} is refused naming a team, and may still take one off or name a person`, async () => {
      const { service, changed } = agentAdmins();
      expect(
        await refusal(service.addAgentAdmin(caller(who), AGENT, "teams", TEAM)),
      ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
      expect(changed).toEqual([]);

      await service.removeAgentAdmin(caller(who), AGENT, "teams", TEAM);
      await service.addAgentAdmin(caller(who), AGENT, "users", USERS.member);
      expect(changed).toEqual([
        { kind: "team", id: TEAM },
        { kind: "user", id: USERS.member },
      ]);
    });
  }

  test("the store is asked against the team.manage roles for a team, agent.admin.manage for the rest", async () => {
    const asked: Array<readonly string[]> = [];
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        async list() {
          return { users: [], teams: [] };
        },
        async add(input) {
          asked.push(input.managerRoles);
          return { outcome: "added", admins: { users: [], teams: [] } };
        },
        async remove() {
          return { outcome: "removed", admins: { users: [], teams: [] } };
        },
        async setManagingTeam() {
          return { outcome: "not_found" };
        },
        async listAdministered() {
          return [];
        },
        ...NO_OWNERLESS,
      },
    });
    await service.addAgentAdmin(caller("admin"), AGENT, "teams", TEAM);
    await service.addAgentAdmin(caller("admin"), AGENT, "users", USERS.member);
    // Both lists are ["admin"] today, so identity is what tells the
    // two policies apart.
    expect(asked[0]).toBe(MANAGEMENT_ROLES["team.manage"]);
    expect(asked[1]).toBe(MANAGEMENT_ROLES["agent.admin.manage"]);
  });

  test("a role lost after the check is refused by the store as team_not_allowed", async () => {
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        async list() {
          return { users: [], teams: [] };
        },
        async add() {
          return { outcome: "team_not_allowed" };
        },
        async remove() {
          return { outcome: "removed", admins: { users: [], teams: [] } };
        },
        async setManagingTeam() {
          return { outcome: "not_found" };
        },
        async listAdministered() {
          return [];
        },
        ...NO_OWNERLESS,
      },
    });
    expect(
      await refusal(
        service.addAgentAdmin(caller("admin"), AGENT, "teams", TEAM),
      ),
    ).toEqual({
      code: "FORBIDDEN",
      details: { reason_code: "team_not_allowed" },
    });
  });

  test("a plain member may not, and an agent's admin only on that agent", async () => {
    const { service, changed } = agentAdmins();
    expect(
      await refusal(
        service.addAgentAdmin(caller("member"), AGENT, "users", USERS.member),
      ),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    const other = "019a0000-0000-7000-8000-00000000a0b1";
    expect(
      await refusal(
        service.removeAgentAdmin(caller("agent_admin"), other, "teams", TEAM),
      ),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    expect(changed).toEqual([]);
  });

  test("only a person lists the agents they administer", async () => {
    const { service } = agentAdmins();
    expect(await service.listAdministeredAgents(caller("member"))).toEqual({
      items: [],
    });
    expect(
      await refusal(service.listAdministeredAgents(keyCaller())),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("every member reads the teams (item 2014)", () => {
  const TEAM_VIEW = {
    id: TEAM,
    workspace_id: WORKSPACE,
    name: "research",
    member_count: 1,
    created_by: USERS.owner,
    created_at: "2026-10-11T00:00:00.000Z",
    revision: 1,
    managing_slack_channel_id: null,
  };
  // What main answered an admin and the team's own members, byte for byte.
  const WHOLE = {
    ...TEAM_VIEW,
    members: [
      {
        user_id: USERS.team_member,
        email: "lead@example.com",
        display_name: "Lead",
        role: "lead" as const,
        added_by: USERS.owner,
        added_at: "2026-10-12T00:00:00.000Z",
        disabled_at: null,
      },
      {
        user_id: USERS.agent_admin,
        email: "off@example.com",
        display_name: null,
        role: "member" as const,
        added_by: USERS.admin,
        added_at: "2026-10-13T00:00:00.000Z",
        disabled_at: "2026-10-14T00:00:00.000Z",
      },
    ],
  };
  const PUBLIC = {
    ...TEAM_VIEW,
    members: [
      {
        user_id: USERS.team_member,
        display_name: "Lead",
        role: "lead" as const,
      },
    ],
  };

  test("an admin and the team's own member read the whole team as before", async () => {
    for (const who of ["admin", "team_member"] as const) {
      const s = services();
      expect(await s.teams.getTeam(caller(who), TEAM)).toEqual(WHOLE);
      expect(s.calls).toEqual([`get:${TEAM}`]);
    }
  });

  test("any other member reads names and team roles of the active people only", async () => {
    const s = services();
    const read = await s.teams.getTeam(caller("member"), TEAM);
    expect(read).toEqual(PUBLIC);
    expect(JSON.stringify(read)).not.toContain("@example.com");
    expect(JSON.stringify(read)).not.toContain(USERS.agent_admin);
    // Probing for team.manage is no refusal to record; the read itself is.
    expect(s.recorded).toEqual([
      { action: "workspace.read", outcome: "allow", reason: "ok" },
    ]);
  });

  test("a personal key reads the public view, also one the team's member or an admin made", async () => {
    for (const who of ["member", "team_member", "admin"] as const) {
      const s = services();
      expect(await s.teams.getTeam(storedKeyCaller(who), TEAM)).toEqual(PUBLIC);
    }
  });

  test("an agent's key and a key with no one behind it are 403 and reach no store", async () => {
    for (const key of [storedKeyCaller(), keyCaller()]) {
      const s = services();
      expect(await refusal(s.teams.getTeam(key, TEAM))).toEqual({
        code: "FORBIDDEN",
        details: { reason_code: "role" },
      });
      expect(await refusal(s.teams.listTeams(key, PAGE))).toEqual({
        code: "FORBIDDEN",
        details: { reason_code: "role" },
      });
      expect(s.calls).toEqual([]);
    }
  });

  test("the list is every member's and a personal key's, the same page for each", async () => {
    const query = { limit: 2, cursor: "c" };
    for (const who of [
      caller("admin"),
      caller("member"),
      storedKeyCaller("member"),
    ]) {
      const s = services();
      expect(await s.teams.listTeams(who, query)).toEqual({
        items: [
          {
            ...TEAM_VIEW,
            leads: [{ user_id: USERS.team_member, display_name: "Lead" }],
          },
        ],
        next_cursor: "next",
      });
      expect(s.calls).toEqual([`list:${JSON.stringify(query)}`]);
    }
  });

  test("one in two teams reads both whole and a third by its public view, the list naming all three", async () => {
    const SECOND = "019a0000-0000-7000-8000-00000000b0a2";
    const THIRD = "019a0000-0000-7000-8000-00000000b0a3";
    const rows = [TEAM, SECOND, THIRD].map((id) => ({ ...LISTED_ROW, id }));
    const { store } = recordingStore();
    const teams = createTeamService({
      authorization: createAuthorizationPolicy({ agents, identity: keys }),
      store: {
        ...store,
        list: async () => ({ items: rows, nextCursor: null }),
        get: async (_workspaceId, teamId) => ({
          ...TEAM_ROW,
          id: teamId,
          members: PEOPLE,
        }),
        isMember: async (_workspaceId, teamId, userId) =>
          userId === USERS.member && teamId !== THIRD,
      },
    });
    const person = caller("member");
    expect(
      (await teams.listTeams(person, PAGE)).items.map((team) => team.id),
    ).toEqual([TEAM, SECOND, THIRD]);
    expect(await teams.getTeam(person, TEAM)).toEqual(WHOLE);
    expect(await teams.getTeam(person, SECOND)).toEqual({
      ...WHOLE,
      id: SECOND,
    });
    expect(await teams.getTeam(person, THIRD)).toEqual({
      ...PUBLIC,
      id: THIRD,
    });
  });

  test("a team gone is 404 to whoever reads it", async () => {
    const { store } = recordingStore();
    const teams = createTeamService({
      authorization: createAuthorizationPolicy({ agents, identity: keys }),
      store: { ...store, get: async () => null },
    });
    for (const who of [caller("admin"), caller("member")]) {
      expect(await refusal(teams.getTeam(who, TEAM))).toMatchObject({
        code: "NOT_FOUND",
      });
    }
  });
});

describe("one's own teams", () => {
  test("any signed-in person reads their own, names only, asking no policy", async () => {
    const s = services();
    expect(await s.teams.listMyTeams(caller("member"), PAGE)).toEqual({
      items: [{ id: TEAM_ROW.id, name: TEAM_ROW.name, role: "lead" }],
      next_cursor: null,
    });
    expect(s.calls).toEqual([
      `joined:${WORKSPACE}:${USERS.member}:${JSON.stringify(PAGE)}`,
    ]);
    expect(s.recorded).toEqual([]);
  });

  test("an API key belongs to no team", async () => {
    const s = services();
    expect(await refusal(s.teams.listMyTeams(keyCaller(), PAGE))).toEqual({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(s.calls).toEqual([]);
  });
});

describe("agent.ownerless.manage: the workspace's admins only", () => {
  function ownerlessService(
    assigned: Awaited<ReturnType<AgentAdminStore["assignOwnerless"]>> = {
      outcome: "assigned",
      agent: {} as never,
      admins: { users: [], teams: [] },
    },
  ) {
    const calls: { roles: readonly string[]; subject: AgentAdminSubject }[] =
      [];
    let listed = 0;
    const store: AgentAdminStore = {
      async list() {
        return { users: [], teams: [] };
      },
      async add() {
        return { outcome: "not_found" };
      },
      async remove() {
        return { outcome: "not_found" };
      },
      async setManagingTeam() {
        return { outcome: "not_found" };
      },
      async listAdministered() {
        return [];
      },
      async listOwnerless() {
        listed += 1;
        return { items: [], count: 0 };
      },
      async assignOwnerless(input) {
        calls.push({ roles: input.managerRoles, subject: input.subject });
        return assigned;
      },
    };
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store,
      newId: () => "019a0000-0000-7000-8000-00000000e0a1",
    });
    return { service, calls, listed: () => listed };
  }

  for (const who of ["owner", "admin"] as const) {
    test(`${who} lists them and names an admin, with a receipt`, async () => {
      const { service, calls, listed } = ownerlessService();
      expect(await service.listOwnerlessAgents(caller(who))).toEqual({
        items: [],
        count: 0,
      });
      expect(listed()).toBe(1);
      const assigned = await service.assignOwnerlessAgentAdmin(
        caller(who),
        AGENT,
        "teams",
        TEAM,
      );
      expect(assigned.receipt_id).toBe("019a0000-0000-7000-8000-00000000e0a1");
      expect(calls).toEqual([
        { roles: ["admin"], subject: { kind: "team", id: TEAM } },
      ]);
    });
  }

  test("a member, an agent's own admin and an API key are 403 and reach no store", async () => {
    const { service, calls, listed } = ownerlessService();
    for (const who of ["member", "agent_admin", "team_member"] as const) {
      expect(
        await refusal(service.listOwnerlessAgents(caller(who))),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await refusal(
          service.assignOwnerlessAgentAdmin(
            caller(who),
            AGENT,
            "users",
            USERS.member,
          ),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(
      await refusal(service.listOwnerlessAgents(keyCaller())),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await refusal(
        service.assignOwnerlessAgentAdmin(
          keyCaller(),
          AGENT,
          "users",
          USERS.member,
        ),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(listed()).toBe(0);
    expect(calls).toEqual([]);
  });

  test("the store's refusals become their error codes", async () => {
    const cases = [
      [
        { outcome: "subject_inactive", reason: "team_no_active_member" },
        {
          code: "ADMIN_SUBJECT_INACTIVE",
          details: { reason_code: "team_no_active_member" },
        },
      ],
      [
        { outcome: "subject_inactive", reason: "user_disabled" },
        {
          code: "ADMIN_SUBJECT_INACTIVE",
          details: { reason_code: "user_disabled" },
        },
      ],
      [{ outcome: "not_ownerless" }, { code: "AGENT_NOT_OWNERLESS" }],
      [{ outcome: "subject_changing" }, { code: "REVISION_CONFLICT" }],
      [{ outcome: "subject_not_found" }, { code: "NOT_FOUND" }],
      [{ outcome: "not_found" }, { code: "NOT_FOUND" }],
      [
        { outcome: "actor_inactive" },
        { code: "FORBIDDEN", details: { reason_code: "role" } },
      ],
    ] as const;
    for (const [outcome, error] of cases) {
      const { service } = ownerlessService(outcome);
      expect(
        await refusal(
          service.assignOwnerlessAgentAdmin(
            caller("owner"),
            AGENT,
            "teams",
            TEAM,
          ),
        ),
      ).toMatchObject(error);
    }
  });
});

describe("naming the channel a team's agents announce themselves in", () => {
  const name = (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.setManagingChannel(c, TEAM, { channel_id: "C0123ABCD" });

  test("an admin may, under team.manage", async () => {
    const s = services();
    expect(await refusal(name(s, caller("admin")))).toBe("allowed");
    expect(s.calls).toEqual([`channel:${USERS.admin}:C0123ABCD`]);
    expect(s.recorded).toEqual([
      { action: "team.manage", outcome: "allow", reason: "ok" },
    ]);
  });

  test("a member of the team may, with no manager's right asked", async () => {
    const s = services();
    expect(await refusal(name(s, caller("team_member")))).toBe("allowed");
    expect(s.calls).toEqual([`channel:${USERS.team_member}:C0123ABCD`]);
    expect(s.recorded).toEqual([]);
  });

  test("a member of another team, or of none, may not", async () => {
    for (const who of ["member", "agent_admin"] as const) {
      const s = services();
      expect(await refusal(name(s, caller(who)))).toEqual({
        code: "FORBIDDEN",
        details: { reason_code: "role" },
      });
      expect(s.calls).toEqual([]);
      expect(s.recorded).toEqual([
        { action: "team.manage", outcome: "deny", reason: "role" },
      ]);
    }
  });

  test("no API key may, an admin's personal key included", async () => {
    for (const key of [
      keyCaller(),
      storedKeyCaller(),
      storedKeyCaller("team_member"),
      storedKeyCaller("admin"),
    ]) {
      const s = services();
      expect(await refusal(name(s, key))).toMatchObject({ code: "FORBIDDEN" });
      expect(s.calls).toEqual([]);
    }
  });

  test("null is passed on to take the channel off", async () => {
    const s = services();
    await s.teams.setManagingChannel(caller("admin"), TEAM, {
      channel_id: null,
    });
    expect(s.calls).toEqual([`channel:${USERS.admin}:null`]);
  });

  test("the team it answers with carries the channel", async () => {
    const s = services();
    const answer = await name(s, caller("admin"));
    expect(answer.team.managing_slack_channel_id).toBe("C0123ABCD");
  });
});

describe("who may search the channels to pick a team's managing channel from", () => {
  // The team is WORKSPACE's own, as the store answers: no one else's.
  function guard(teamIsThere = true) {
    const { store, calls } = recordingStore();
    const teams = createTeamService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        ...store,
        get: async (workspaceId, teamId) =>
          teamIsThere && workspaceId === WORKSPACE
            ? store.get(workspaceId, teamId)
            : null,
      },
    });
    return { teams, calls };
  }
  function adminOf(workspaceId: string): Caller {
    return callerFor(
      {
        kind: "user",
        id: USERS.admin,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  }

  test("an admin and a member of the team may", async () => {
    for (const who of ["admin", "team_member"] as const) {
      const { teams, calls } = guard();
      expect(await refusal(teams.requireChannelSearch(caller(who), TEAM))).toBe(
        "allowed",
      );
      expect(calls).toEqual([`get:${TEAM}`]);
    }
  });

  test("anyone who may not name the team's channel may not search for it, and the team is not even looked up", async () => {
    for (const who of ["member", "agent_admin"] as const) {
      const { teams, calls } = guard();
      expect(
        await refusal(teams.requireChannelSearch(caller(who), TEAM)),
      ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
      expect(calls).toEqual([]);
    }
    for (const key of [keyCaller(), storedKeyCaller("admin")]) {
      const { teams, calls } = guard();
      expect(
        await refusal(teams.requireChannelSearch(key, TEAM)),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(calls).toEqual([]);
    }
  });

  test("a team that is not there, or is another workspace's, is not found even for an admin", async () => {
    expect(
      await refusal(
        guard(false).teams.requireChannelSearch(caller("admin"), TEAM),
      ),
    ).toEqual({ code: "NOT_FOUND", details: null });
    expect(
      await refusal(
        guard().teams.requireChannelSearch(adminOf(crypto.randomUUID()), TEAM),
      ),
    ).toEqual({ code: "NOT_FOUND", details: null });
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const AGENT_IDS = [crypto.randomUUID(), crypto.randomUUID()];
  const RUN = {
    create: [
      "create",
      (t: TeamService, c: Caller) => t.createTeam(c, { name: "x" }),
    ],
    rename: [
      "rename",
      (t: TeamService, c: Caller) => t.renameTeam(c, TEAM, { name: "x" }),
    ],
    channel: [
      "setManagingChannel",
      (t: TeamService, c: Caller) =>
        t.setManagingChannel(c, TEAM, { channel_id: "C0123ABCD" }),
    ],
    delete: ["delete", (t: TeamService, c: Caller) => t.deleteTeam(c, TEAM)],
    add: [
      "addMember",
      (t: TeamService, c: Caller) => t.addTeamMember(c, TEAM, USERS.member),
    ],
    remove: [
      "removeMember",
      (t: TeamService, c: Caller) => t.removeTeamMember(c, TEAM, USERS.member),
    ],
    role: [
      "setMemberRole",
      (t: TeamService, c: Caller) =>
        t.setTeamMemberRole(c, TEAM, USERS.member, { role: "lead" }),
    ],
    budget: [
      "setBudgetLimit",
      (t: TeamService, c: Caller) =>
        t.putTeamBudgetLimit(c, TEAM, { cost_usd: 1, tokens: null }),
    ],
  } as const;

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({
    code,
    message,
    status,
    retry: undefined,
    details,
  });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const NO_SUCH_USER = error(
    "NOT_FOUND",
    "No active member of this workspace has that user id",
    404,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds team.manage",
    403,
    { reason_code: "role" },
  );
  const NOT_TEAM_MEMBER = error(
    "FORBIDDEN",
    "The caller is no longer a team member or an admin",
    403,
    { reason_code: "role" },
  );
  const NAME_TAKEN = error(
    "ALREADY_EXISTS",
    "A team by that name already exists in this workspace",
    409,
  );
  const DISABLED = error(
    "MEMBER_DISABLED",
    "The member is disabled; reactivate them first",
    409,
  );
  const EMPTIED_NONE = error(
    "LAST_AGENT_ADMIN",
    "The managing team has no active member; add one first",
    409,
    { agent_ids: [] },
  );
  const EMPTIED = error(
    "LAST_AGENT_ADMIN",
    "No active member would be left in the managing team of these agents; add one first",
    409,
    { agent_ids: AGENT_IDS },
  );
  const LIMIT_CHANGED = error(
    "REVISION_CONFLICT",
    "The team's budget limit changed since expected_revision; read it again",
    409,
  );
  const ARCHIVE_RACED = error(
    "REVISION_CONFLICT",
    "Agents changed who may use them while the team was archived; try again",
    409,
  );
  const MANAGES = error(
    "TEAM_MANAGES_AGENTS",
    "The team manages agents; give them another managing team first",
    409,
    { agent_ids: AGENT_IDS },
  );
  const LIMIT = { limit: { costUsd: 1, tokens: null }, revision: "2" };

  const ROWS: [keyof typeof RUN, Record<string, unknown>, unknown][] = [
    ["create", { outcome: "created", team: TEAM_ROW }, { receipt_id: RECEIPT }],
    ["create", { outcome: "name_taken" }, NAME_TAKEN],
    ["create", { outcome: "actor_inactive" }, OUTRANKED],
    ["rename", { outcome: "renamed", team: TEAM_ROW }, { receipt_id: RECEIPT }],
    ["rename", { outcome: "unchanged", team: TEAM_ROW }, { receipt_id: null }],
    ["rename", { outcome: "not_found" }, NOT_FOUND],
    ["rename", { outcome: "name_taken" }, NAME_TAKEN],
    ["rename", { outcome: "actor_inactive" }, OUTRANKED],
    ["channel", { outcome: "set", team: TEAM_ROW }, { receipt_id: RECEIPT }],
    ["channel", { outcome: "unchanged", team: TEAM_ROW }, { receipt_id: null }],
    ["channel", { outcome: "not_found" }, NOT_FOUND],
    ["channel", { outcome: "actor_inactive" }, NOT_TEAM_MEMBER],
    ["delete", { outcome: "deleted" }, { receipt_id: RECEIPT }],
    ["delete", { outcome: "not_found" }, NOT_FOUND],
    ["delete", { outcome: "actor_inactive" }, OUTRANKED],
    ["delete", { outcome: "conflict" }, ARCHIVE_RACED],
    ["delete", { outcome: "manages_agents", agentIds: AGENT_IDS }, MANAGES],
    ...(["add", "remove"] as const).flatMap(
      (method): [keyof typeof RUN, Record<string, unknown>, unknown][] => [
        [
          method,
          { outcome: method === "add" ? "added" : "removed", team: TEAM_ROW },
          { receipt_id: RECEIPT },
        ],
        [
          method,
          { outcome: "unchanged", team: TEAM_ROW },
          { receipt_id: null },
        ],
        [method, { outcome: "not_found" }, NOT_FOUND],
        [method, { outcome: "not_member" }, NO_SUCH_USER],
        [method, { outcome: "actor_inactive" }, OUTRANKED],
        [method, { outcome: "member_disabled" }, DISABLED],
        [
          method,
          { outcome: "managing_team_emptied", agentIds: [] },
          EMPTIED_NONE,
        ],
        [
          method,
          { outcome: "managing_team_emptied", agentIds: AGENT_IDS },
          EMPTIED,
        ],
      ],
    ),
    ["role", { outcome: "changed", team: TEAM_ROW }, { receipt_id: RECEIPT }],
    ["role", { outcome: "unchanged", team: TEAM_ROW }, { receipt_id: null }],
    ["role", { outcome: "not_found" }, NOT_FOUND],
    ["role", { outcome: "not_member" }, NOT_FOUND],
    ["role", { outcome: "actor_inactive" }, OUTRANKED],
    ["role", { outcome: "member_disabled" }, DISABLED],
    ["role", { outcome: "managing_team_emptied", agentIds: [] }, EMPTIED_NONE],
    [
      "role",
      { outcome: "managing_team_emptied", agentIds: AGENT_IDS },
      EMPTIED,
    ],
    ["budget", { outcome: "set", ...LIMIT }, { receipt_id: RECEIPT }],
    ["budget", { outcome: "unchanged", ...LIMIT }, { receipt_id: null }],
    ["budget", { outcome: "not_found" }, NOT_FOUND],
    ["budget", { outcome: "actor_inactive" }, OUTRANKED],
    ["budget", { outcome: "revision_conflict" }, LIMIT_CHANGED],
  ];

  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}${Array.isArray(result.agentIds) ? ` (${result.agentIds.length} agents)` : ""}`, async () => {
      const [storeMethod, run] = RUN[method];
      const { store } = recordingStore();
      const teams = createTeamService({
        authorization: createAuthorizationPolicy({ agents }),
        newId: () => RECEIPT,
        store: { ...store, [storeMethod]: async () => result },
      });
      let seen: unknown;
      try {
        const answer = await run(teams, caller("admin"));
        seen = { receipt_id: answer.receipt_id };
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

  // Only the table's own names refuse; a name every object inherits is not a kind.
  for (const outcome of ["toString", "constructor", "__proto__"]) {
    test(`delete → ${outcome} is no refusal`, async () => {
      const { store } = recordingStore();
      const teams = createTeamService({
        authorization: createAuthorizationPolicy({ agents }),
        newId: () => RECEIPT,
        store: { ...store, delete: async () => ({ outcome }) as never },
      });
      expect(await teams.deleteTeam(caller("admin"), TEAM)).toEqual({
        receipt_id: RECEIPT,
      });
    });
  }
});
