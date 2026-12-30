import { describe, expect, test } from "bun:test";
import {
  type AuthorizationAction,
  type Principal,
  scopesForRole,
  type TeamView,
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
} from "./policy.ts";
import type {
  AgentAdminStore,
  AgentAdminSubject,
  AgentAdmins,
} from "./ports/agent-admin-store.ts";
import type { DecisionLog } from "./ports/decision-log.ts";
import type {
  Team,
  TeamListItem,
  TeamMember,
  TeamStore,
} from "./ports/team-store.ts";
import { SessionServiceError } from "./service-errors.ts";
import {
  createTeamService,
  type ManagingChannels,
  type TeamService,
} from "./team-service.ts";

// An owner makes, deletes and changes any team; its own manager changes that
// one. An agent's manager and a team's plain members do not.

// The store calls the tests below never reach.
const NO_CANDIDATES = { items: [], nextCursor: null };
const NO_OWNERLESS = {
  async managerCandidates() {
    return NO_CANDIDATES;
  },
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
const NO_ADMINS: AgentAdmins = {
  users: [],
  teams: [],
  managingTeam: { teamId: TEAM, name: "team", managerNames: [] },
};
const PAGE = { limit: 50 };
const USERS = {
  owner: "019a0000-0000-7000-8000-0000000000c1",
  admin: "019a0000-0000-7000-8000-0000000000c2",
  member: "019a0000-0000-7000-8000-0000000000c3",
  agent_admin: "019a0000-0000-7000-8000-0000000000c4",
  team_member: "019a0000-0000-7000-8000-0000000000c5",
  team_manager: "019a0000-0000-7000-8000-0000000000c6",
} as const;
type Who = keyof typeof USERS;
const ROLE: Record<Who, WorkspaceRole> = {
  owner: "owner",
  admin: "owner",
  member: "member",
  agent_admin: "member",
  team_member: "member",
  team_manager: "member",
};

// TEAM manages AGENT, which the agent manager manages directly.
const agents: AgentAuthority = {
  async agentOf(_workspaceId, resource) {
    return resource.kind === "agent" ? resource.id : null;
  },
  relationTo: async (_workspaceId, agentId, userId) =>
    agentId === AGENT &&
    (userId === USERS.agent_admin || userId === USERS.team_manager)
      ? "manager"
      : agentId === AGENT && userId === USERS.team_member
        ? "team_member"
        : null,
  relationToTeam: async (_workspaceId, teamId, userId) =>
    teamId !== TEAM
      ? null
      : userId === USERS.team_manager
        ? "manager"
        : userId === USERS.team_member
          ? "member"
          : null,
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

// The list line also names the team's active managers: a name, never an email.
const LISTED_ROW: TeamListItem = {
  ...TEAM_ROW,
  managers: [{ userId: USERS.team_member, displayName: "Lead" }],
};

// The team manager is active; the other's workspace membership is off.
const PEOPLE: TeamMember[] = [
  {
    userId: USERS.team_member,
    email: "lead@example.com",
    displayName: "Lead",
    role: "manager",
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
    async memberCandidates(_workspaceId, teamId) {
      calls.push(`candidates:${teamId}`);
      return NO_CANDIDATES;
    },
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
      return { items: [LISTED_ROW], nextCursor: "next", total: 5 };
    },
    async get(_workspaceId, teamId) {
      calls.push(`get:${teamId}`);
      return { ...TEAM_ROW, members: PEOPLE, hasAssignment: true };
    },
    async listJoined(workspaceId, userId, query) {
      calls.push(`joined:${workspaceId}:${userId}:${JSON.stringify(query)}`);
      return { items: [{ ...TEAM_ROW, role: "manager" }], nextCursor: null };
    },
    async workspaceAdmins(workspaceId) {
      calls.push(`admins:${workspaceId}`);
      return [{ displayName: "Owner", primaryOwner: true }];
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
    s.teams.addTeamMember(c, TEAM, { user_id: USERS.member }),
  remove: (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.removeTeamMember(c, TEAM, USERS.team_member),
};

const ACTION_OF = (name: string) =>
  name === "create" || name === "delete"
    ? "team.manage"
    : "team.members.manage";

describe("changing a team by role", () => {
  for (const [name, run] of Object.entries(CHANGES)) {
    const action = ACTION_OF(name);
    const managers =
      action === "team.manage"
        ? (["admin"] as const)
        : (["admin", "team_manager"] as const);
    for (const who of managers) {
      test(`${who} may ${name} a team`, async () => {
        const s = services();
        expect(await refusal(run(s, caller(who)))).toBe("allowed");
        expect(s.calls).toHaveLength(1);
        // A management action is recorded even when it is allowed.
        expect(s.recorded).toEqual([
          { action, outcome: "allow", reason: "ok" },
        ]);
      });
    }
    for (const who of [
      "member",
      "agent_admin",
      "team_member",
      ...(action === "team.manage" ? (["team_manager"] as const) : []),
    ] as const) {
      test(`${who} may not ${name} a team`, async () => {
        const s = services();
        expect(await refusal(run(s, caller(who)))).toEqual({
          code: "FORBIDDEN",
          details: { reason_code: "role" },
        });
        expect(s.calls).toEqual([]);
        expect(s.recorded).toEqual([
          { action, outcome: "deny", reason: "role" },
        ]);
      });
    }
    // Reading teams is every member's; no key reads or changes one, an
    // owner's personal key included.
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

  test("a team's manager changes no other team", async () => {
    const other = "019a0000-0000-7000-8000-00000000b0b1";
    const s = services();
    const manager = caller("team_manager");
    for (const work of [
      s.teams.renameTeam(manager, other, { name: "x" }),
      s.teams.addTeamMember(manager, other, { user_id: USERS.member }),
      s.teams.removeTeamMember(manager, other, USERS.member),
      s.teams.setTeamMemberRole(manager, other, USERS.member, {
        role: "manager",
      }),
      s.teams.setManagingChannel(manager, other, { channel_id: null }),
    ]) {
      expect(await refusal(work)).toEqual({
        code: "FORBIDDEN",
        details: { reason_code: "role" },
      });
    }
    expect(s.calls).toEqual([]);
  });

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
      await refusal(
        teams.addTeamMember(owner, TEAM, { user_id: USERS.member }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await refusal(teams.removeTeamMember(owner, TEAM, USERS.member)),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    expect(
      await refusal(
        teams.setTeamMemberRole(owner, TEAM, USERS.member, { role: "manager" }),
      ),
    ).toMatchObject({ code: "MEMBER_DISABLED" });
    expect(
      await teams.renameTeam(owner, TEAM, { name: "research" }),
    ).toMatchObject({ receipt_id: null });
  });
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

describe("agent.managers.manage by role", () => {
  function agentAdmins() {
    const changed: AgentAdminSubject[] = [];
    const store: AgentAdminStore = {
      async list() {
        return NO_ADMINS;
      },
      async add(input) {
        changed.push(input.subject);
        return { outcome: "added", admins: NO_ADMINS };
      },
      async remove(input) {
        changed.push(input.subject);
        return { outcome: "removed", admins: NO_ADMINS };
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
    return { service, changed, store };
  }

  for (const who of ["admin"] as const) {
    test(`${who} may name a team the agent's manager`, async () => {
      const { service, changed } = agentAdmins();
      const result = await service.addAgentAdditionalTeam(
        caller(who),
        AGENT,
        TEAM,
      );
      expect(result.receipt_id).not.toBeNull();
      expect(changed).toEqual([{ kind: "team", id: TEAM }]);
    });
  }

  // A team lends every member to the agent, so naming one is for the people who
  // manage teams. The agent's manager only takes one off.
  for (const who of ["agent_admin", "team_manager"] as const) {
    test(`${who} is refused naming a team, and may still take one off or name a person`, async () => {
      const { service, changed } = agentAdmins();
      expect(
        await refusal(service.addAgentAdditionalTeam(caller(who), AGENT, TEAM)),
      ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
      expect(changed).toEqual([]);

      await service.removeAgentAdditionalTeam(caller(who), AGENT, TEAM);
      await service.addAgentManager(caller(who), AGENT, USERS.member);
      expect(changed).toEqual([
        { kind: "team", id: TEAM },
        { kind: "user", id: USERS.member },
      ]);
    });
  }

  test("a role lost after the check is refused by the store as team_not_allowed", async () => {
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        async list() {
          return NO_ADMINS;
        },
        async add() {
          return { outcome: "team_not_allowed" };
        },
        async remove() {
          return { outcome: "removed", admins: NO_ADMINS };
        },
        async listAdministered() {
          return [];
        },
        ...NO_OWNERLESS,
      },
    });
    expect(
      await refusal(
        service.addAgentAdditionalTeam(caller("admin"), AGENT, TEAM),
      ),
    ).toEqual({
      code: "FORBIDDEN",
      details: { reason_code: "team_not_allowed" },
    });
  });

  test("a plain member may not, and an agent's manager only on that agent", async () => {
    const { service, changed } = agentAdmins();
    expect(
      await refusal(
        service.addAgentManager(caller("member"), AGENT, USERS.member),
      ),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    expect(
      await refusal(
        service.addAgentManager(caller("team_member"), AGENT, USERS.member),
      ),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    const other = "019a0000-0000-7000-8000-00000000a0b1";
    expect(
      await refusal(
        service.removeAgentAdditionalTeam(caller("agent_admin"), other, TEAM),
      ),
    ).toEqual({ code: "FORBIDDEN", details: { reason_code: "role" } });
    expect(changed).toEqual([]);
  });

  test("the emails of an agent's managers are an owner's to read, whatever is asked", async () => {
    const admins = {
      ...NO_ADMINS,
      users: [
        {
          userId: USERS.agent_admin,
          email: "named@example.com",
          displayName: null,
          createdBy: null,
          createdAt: new Date("2026-10-11T00:00:00Z"),
        },
      ],
    };
    const { store } = agentAdmins();
    const changed = async () => ({ outcome: "added" as const, admins });
    const service = createAgentAdminService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        ...store,
        list: async () => admins,
        add: changed,
        remove: changed,
      },
    });
    for (const [who, email] of [
      ["admin", "named@example.com"],
      ["agent_admin", undefined],
      ["team_manager", undefined],
    ] as const) {
      for (const read of [
        service.listAgentManagers(caller(who), AGENT),
        service.addAgentManager(caller(who), AGENT, USERS.member),
        service.removeAgentManager(caller(who), AGENT, USERS.member),
      ]) {
        const { managers } = await read;
        expect(managers.map((one) => one.email)).toEqual([email]);
      }
    }
  });

  test("only a person lists the agents they administer", async () => {
    const { service } = agentAdmins();
    expect(await service.listAssignedAgents(caller("member"))).toEqual({
      items: [],
    });
    expect(
      await refusal(service.listAssignedAgents(keyCaller())),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

test("a team manager refused for the team's assignment is told why and whom to ask", async () => {
  const { store } = recordingStore();
  const refused = async () => ({ outcome: "team_has_assignment" as const });
  const teams = createTeamService({
    authorization: createAuthorizationPolicy({ agents, identity: keys }),
    store: { ...store, addMember: refused, removeMember: refused },
  });
  const who = caller("team_manager");
  for (const call of [
    () => teams.addTeamMember(who, TEAM, { user_id: USERS.member }),
    () => teams.removeTeamMember(who, TEAM, USERS.member),
  ]) {
    const error = await call().catch((thrown) => thrown);
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "team_has_assignment" },
    });
    expect(error.message).toContain("ask an owner");
  }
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
    managing_slack_channel: null,
  };
  const WHOLE = {
    ...TEAM_VIEW,
    members: [
      {
        user_id: USERS.team_member,
        email: "lead@example.com",
        display_name: "Lead",
        role: "manager" as const,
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
  const IN_TEAM = {
    ...WHOLE,
    members: WHOLE.members.map(({ email: _, ...member }) => member),
  };
  const PUBLIC = {
    ...TEAM_VIEW,
    members: [
      {
        user_id: USERS.team_member,
        display_name: "Lead",
        role: "manager" as const,
      },
    ],
  };

  test("an owner reads the whole team, and its own people all but the emails", async () => {
    const actions: AuthorizationAction[] = [
      "team.members.manage",
      "team.channel.manage",
    ];
    // `team_member` is the first of the team's people here, its manager.
    for (const [who, view] of [
      ["admin", WHOLE],
      ["team_member", IN_TEAM],
    ] as const) {
      const s = services();
      const read = await s.teams.getTeam(caller(who), TEAM);
      expect(read).toEqual({ ...view, actions, has_assignment: true });
      expect(JSON.stringify(read).includes("@example.com")).toBe(
        who === "admin",
      );
      expect(s.calls).toEqual([`get:${TEAM}`]);
    }
  });

  test("any other member reads names and team roles of the active people only", async () => {
    const s = services();
    const read = await s.teams.getTeam(caller("member"), TEAM);
    expect(read).toEqual({ ...PUBLIC, actions: [] });
    expect(JSON.stringify(read)).not.toContain("@example.com");
    expect(JSON.stringify(read)).not.toContain(USERS.agent_admin);
    // Probing for team.manage is no refusal to record; the read itself is.
    expect(s.recorded).toEqual([
      { action: "workspace.read", outcome: "allow", reason: "ok" },
    ]);
  });

  test("a personal key is 403 on a team and the list, whoever made it, and reaches no store", async () => {
    for (const who of ["member", "team_member", "admin"] as const) {
      const s = services();
      const key = storedKeyCaller(who);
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

  test("the list is every member's, the same page for each", async () => {
    const query = { limit: 2, cursor: "c" };
    for (const who of [caller("admin"), caller("member")]) {
      const s = services();
      expect(await s.teams.listTeams(who, query)).toEqual({
        items: [
          {
            ...TEAM_VIEW,
            managers: [{ user_id: USERS.team_member, display_name: "Lead" }],
          },
        ],
        next_cursor: "next",
        total: 5,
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
        list: async () => ({ items: rows, nextCursor: null, total: 3 }),
        get: async (_workspaceId, teamId) => ({
          ...TEAM_ROW,
          id: teamId,
          members: PEOPLE,
          hasAssignment: true,
        }),
        isMember: async (_workspaceId, teamId, userId) =>
          userId === USERS.member && teamId !== THIRD,
      },
    });
    const person = caller("member");
    expect(
      (await teams.listTeams(person, PAGE)).items.map((team) => team.id),
    ).toEqual([TEAM, SECOND, THIRD]);
    // The rows of this store do not name them, and `actions` reads the rows.
    expect(await teams.getTeam(person, TEAM)).toEqual({
      ...IN_TEAM,
      actions: [],
    });
    expect(await teams.getTeam(person, SECOND)).toEqual({
      ...IN_TEAM,
      actions: [],
      id: SECOND,
    });
    expect(await teams.getTeam(person, THIRD)).toEqual({
      ...PUBLIC,
      actions: [],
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
      items: [{ id: TEAM_ROW.id, name: TEAM_ROW.name, role: "manager" }],
      next_cursor: null,
      owners: [{ display_name: "Owner", primary_owner: true }],
    });
    expect(s.calls).toEqual([
      `joined:${WORKSPACE}:${USERS.member}:${JSON.stringify(PAGE)}`,
      `admins:${WORKSPACE}`,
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

describe("agent.without_manager.assign: the workspace's owners only", () => {
  function ownerlessService(
    assigned: Awaited<ReturnType<AgentAdminStore["assignOwnerless"]>> = {
      outcome: "assigned",
      agent: {} as never,
      admins: NO_ADMINS,
    },
  ) {
    const calls: AgentAdminSubject[] = [];
    let listed = 0;
    const store: AgentAdminStore = {
      ...NO_OWNERLESS,
      async list() {
        return NO_ADMINS;
      },
      async add() {
        return { outcome: "not_found" };
      },
      async remove() {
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
        calls.push(input.subject);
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
    test(`${who} lists them and names an owner, with a receipt`, async () => {
      const { service, calls, listed } = ownerlessService();
      expect(await service.listAgentsWithoutManager(caller(who))).toEqual({
        items: [],
        count: 0,
      });
      expect(listed()).toBe(1);
      const assigned = await service.assignAgentManager(caller(who), AGENT, {
        kind: "team",
        id: TEAM,
      });
      expect(assigned.receipt_id).toBe("019a0000-0000-7000-8000-00000000e0a1");
      expect(calls).toEqual([{ kind: "team", id: TEAM }]);
    });
  }

  test("a member, an agent's own manager and an API key are 403 and reach no store", async () => {
    const { service, calls, listed } = ownerlessService();
    for (const who of ["member", "agent_admin", "team_member"] as const) {
      expect(
        await refusal(service.listAgentsWithoutManager(caller(who))),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await refusal(
          service.assignAgentManager(caller(who), AGENT, {
            kind: "user",
            id: USERS.member,
          }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(
      await refusal(service.listAgentsWithoutManager(keyCaller())),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await refusal(
        service.assignAgentManager(keyCaller(), AGENT, {
          kind: "user",
          id: USERS.member,
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(listed()).toBe(0);
    expect(calls).toEqual([]);
  });

  test("the store's refusals become their error codes", async () => {
    const cases = [
      [
        { outcome: "subject_inactive", reason: "team_without_manager" },
        {
          code: "MANAGER_SUBJECT_INACTIVE",
          details: { reason_code: "team_without_manager" },
        },
      ],
      [
        { outcome: "subject_inactive", reason: "user_disabled" },
        {
          code: "MANAGER_SUBJECT_INACTIVE",
          details: { reason_code: "user_disabled" },
        },
      ],
      [{ outcome: "not_ownerless" }, { code: "AGENT_HAS_MANAGER" }],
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
          service.assignAgentManager(caller("owner"), AGENT, {
            kind: "team",
            id: TEAM,
          }),
        ),
      ).toMatchObject(error);
    }
  });
});

describe("naming the channel a team's agents announce themselves in", () => {
  const name = (s: ReturnType<typeof services>, c: Caller) =>
    s.teams.setManagingChannel(c, TEAM, { channel_id: "C0123ABCD" });

  test("an owner may", async () => {
    const s = services();
    expect(await refusal(name(s, caller("admin")))).toBe("allowed");
    expect(s.calls).toEqual([`channel:${USERS.admin}:C0123ABCD`]);
    expect(s.recorded).toEqual([
      { action: "team.channel.manage", outcome: "allow", reason: "ok" },
    ]);
  });

  test("a member of the team may, manager or not", async () => {
    const s = services();
    expect(await refusal(name(s, caller("team_member")))).toBe("allowed");
    expect(s.calls).toEqual([`channel:${USERS.team_member}:C0123ABCD`]);
    expect(s.recorded).toEqual([
      { action: "team.channel.manage", outcome: "allow", reason: "ok" },
    ]);
    expect(await refusal(name(services(), caller("team_manager")))).toBe(
      "allowed",
    );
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
        { action: "team.channel.manage", outcome: "deny", reason: "role" },
      ]);
    }
  });

  test("no API key may, an owner's personal key included", async () => {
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
});

describe("every answer names a team's managing channel as its reader may see it", () => {
  const ID = "C0123ABCD";
  const OPEN_ID = "C0456EFGH";
  const OPEN = { name: "ops", is_private: false };
  const PRIVATE = { name: "deals", is_private: true };
  const HIDDEN = { name: null, is_private: true };
  const UNKNOWN = { name: null, is_private: null };

  /**
   * Every answer that carries the team, read by one owner: the list has it
   * after one of a public channel and one of none.
   */
  async function answers(channels?: ManagingChannels) {
    const { store } = recordingStore();
    const team = { ...TEAM_ROW, managingSlackChannelId: ID };
    const teams = createTeamService({
      authorization: createAuthorizationPolicy({ agents }),
      store: {
        ...store,
        create: async () => ({ outcome: "created", team }),
        rename: async () => ({ outcome: "renamed", team }),
        addMember: async () => ({ outcome: "added", team }),
        removeMember: async () => ({ outcome: "removed", team }),
        setMemberRole: async () => ({ outcome: "changed", team }),
        list: async () => ({
          items: [
            { ...LISTED_ROW, managingSlackChannelId: OPEN_ID },
            LISTED_ROW,
            { ...LISTED_ROW, managingSlackChannelId: ID },
          ],
          nextCursor: null,
          total: 3,
        }),
        get: async () => ({ ...team, members: PEOPLE, hasAssignment: true }),
      },
      ...(channels && { channels }),
    });
    const who = caller("admin");
    const person = USERS.member;
    const changes = await Promise.all([
      teams.createTeam(who, { name: "research" }),
      teams.renameTeam(who, TEAM, { name: "research" }),
      teams.setManagingChannel(who, TEAM, { channel_id: ID }),
      teams.addTeamMember(who, TEAM, { user_id: person }),
      teams.removeTeamMember(who, TEAM, person),
      teams.setTeamMemberRole(who, TEAM, person, { role: "member" }),
    ]);
    const [open, none, listed] = (await teams.listTeams(who, PAGE)).items;
    const read = [
      listed,
      await teams.getTeam(who, TEAM),
      await teams.getTeam(caller("member"), TEAM),
      ...changes.map((change) => change.team),
    ];
    return { read, beside: [open, none].map(told) };
  }
  const told = (team?: TeamView) => [
    team?.managing_slack_channel,
    team?.managing_slack_channel_id,
  ];

  for (const [what, channel, id] of [
    ["a public channel", OPEN, ID],
    ["a private channel they are in", PRIVATE, ID],
    ["a private channel they are not in", HIDDEN, undefined],
    ["a channel Slack could say nothing of", null, undefined],
  ] as const) {
    test(what, async () => {
      const { read, beside } = await answers(async (_caller, ids) =>
        ids.map((asked) => (asked === OPEN_ID ? OPEN : channel)),
      );
      expect(read.map(told)).toEqual(read.map(() => [channel ?? UNKNOWN, id]));
      if (id === undefined) expect(JSON.stringify(read)).not.toContain(ID);
      expect(beside).toEqual([
        [OPEN, OPEN_ID],
        [null, null],
      ]);
    });
  }

  test("with nothing to ask, the channel is told of as unknown", async () => {
    const { read } = await answers();
    expect(read.map((team) => team?.managing_slack_channel)).toEqual(
      read.map(() => UNKNOWN),
    );
    expect(JSON.stringify(read)).not.toContain(ID);
  });

  test("the list alone waits only so long for Slack", async () => {
    const waits: [asked: number, waitMs: number | undefined][] = [];
    await answers(async (_caller, ids, waitMs) => {
      waits.push([ids.length, waitMs]);
      return ids.map(() => OPEN);
    });
    expect(waits.filter(([, waitMs]) => waitMs !== undefined)).toEqual([
      [2, 2_000],
    ]);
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
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  }

  test("an owner and a member of the team may", async () => {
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

  test("a team that is not there, or is another workspace's, is not found even for an owner", async () => {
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
      (t: TeamService, c: Caller) =>
        t.addTeamMember(c, TEAM, { user_id: USERS.member }),
    ],
    remove: [
      "removeMember",
      (t: TeamService, c: Caller) => t.removeTeamMember(c, TEAM, USERS.member),
    ],
    role: [
      "setMemberRole",
      (t: TeamService, c: Caller) =>
        t.setTeamMemberRole(c, TEAM, USERS.member, { role: "manager" }),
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
    "The caller may no longer change this team",
    403,
    { reason_code: "role" },
  );
  const NOT_TEAM_MEMBER = error(
    "FORBIDDEN",
    "The caller is no longer a team member or an owner",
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
  const LAST_MANAGER = error(
    "LAST_TEAM_MANAGER",
    "This is the team's last manager; make someone else in it a manager first",
    409,
  );
  const EMPTIED = error(
    "LAST_AGENT_MANAGER",
    "No active member would be left in the managing team of these agents; add one first",
    409,
    { agent_ids: AGENT_IDS },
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
        [method, { outcome: "last_team_manager" }, LAST_MANAGER],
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
    ["role", { outcome: "last_team_manager" }, LAST_MANAGER],
    [
      "role",
      { outcome: "managing_team_emptied", agentIds: AGENT_IDS },
      EMPTIED,
    ],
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
