import { describe, expect, test } from "bun:test";
import { type Agent, scopesForRole } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type AgentAdminService,
  createAgentAdminService,
} from "./agent-admin-service.ts";
import {
  createManagingTeamService,
  type ManagingTeamService,
} from "./managing-team-service.ts";
import { type AuthorizationPolicy, callerFor } from "./policy.ts";
import type {
  AgentAdminStore,
  AgentAdmins,
} from "./ports/agent-admin-store.ts";
import type { ManagingTeamStore } from "./ports/managing-team-store.ts";
import { SessionServiceError } from "./service-errors.ts";

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const WORKSPACE = crypto.randomUUID();
  const USER = crypto.randomUUID();
  const AGENT = crypto.randomUUID();
  const SUBJECT = crypto.randomUUID();
  const TEAM = crypto.randomUUID();
  const RECEIPT = crypto.randomUUID();
  const AGENT_IDS = [crypto.randomUUID(), crypto.randomUUID()];
  const AT = new Date("2026-12-13T00:00:00.000Z");

  const ADMINS: AgentAdmins = {
    users: [
      {
        userId: SUBJECT,
        email: "admin@example.invalid",
        displayName: null,
        createdBy: USER,
        createdAt: AT,
      },
    ],
    teams: [
      {
        teamId: TEAM,
        name: "Finance",
        managerNames: ["Ada", null],
        createdBy: null,
        createdAt: AT,
      },
    ],
    managingTeam: { teamId: TEAM, name: "Platform", managerNames: ["Grace"] },
  };
  const MANAGERS_VIEW = {
    managers: [
      {
        user_id: SUBJECT,
        email: "admin@example.invalid",
        display_name: null,
        created_by: USER,
        created_at: AT.toISOString(),
      },
    ],
  };
  const TEAMS_VIEW = {
    additional_teams: [
      {
        team_id: TEAM,
        name: "Finance",
        manager_names: ["Ada", null],
        created_by: null,
        created_at: AT.toISOString(),
      },
    ],
    managing_team: {
      team_id: TEAM,
      name: "Platform",
      manager_names: ["Grace"],
    },
  };
  const AGENT_ROW = { id: AGENT } as Agent;

  // Every decision allows: the store's answer alone is under test.
  const allow: AuthorizationPolicy = {
    authorize: async () => ({
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
      policy_version: "test",
      decision_id: crypto.randomUUID(),
    }),
  };
  const caller = callerFor(
    {
      kind: "user",
      id: USER,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const NO_SUCH_TEAM = error(
    "NOT_FOUND",
    "No team in this workspace has that id",
    404,
  );
  const NO_LONGER_ADMIN = error(
    "FORBIDDEN",
    "The caller no longer holds agent.managers.manage",
    403,
    { reason_code: "role" },
  );
  const TEAM_NOT_ALLOWED = error(
    "FORBIDDEN",
    "The caller may not name that team here",
    403,
    { reason_code: "team_not_allowed" },
  );

  type Method = "add" | "remove" | "set" | "assignOwnerless";
  type Run = (
    service: AgentAdminService & ManagingTeamService,
  ) => Promise<unknown>;
  type Row = [
    name: string,
    method: Method,
    run: Run,
    result: unknown,
    expected: unknown,
  ];

  const RUN = {
    add:
      (kind: "users" | "teams"): Run =>
      (s) =>
        kind === "users"
          ? s.addAgentManager(caller, AGENT, SUBJECT)
          : s.addAgentAdditionalTeam(caller, AGENT, SUBJECT),
    remove:
      (kind: "users" | "teams"): Run =>
      (s) =>
        kind === "users"
          ? s.removeAgentManager(caller, AGENT, SUBJECT)
          : s.removeAgentAdditionalTeam(caller, AGENT, SUBJECT),
    team: ((s) => s.set(caller, AGENT, { team_id: TEAM })) as Run,
    assign:
      (kind: "users" | "teams"): Run =>
      (s) =>
        s.assignAgentManager(caller, AGENT, {
          kind: kind === "users" ? "user" : "team",
          id: SUBJECT,
        }),
  };

  // A kind outside every result type, and names every object inherits.
  const ODD = ["mystery", "toString", "constructor", "__proto__"];

  const changeRows = (method: "add" | "remove"): Row[] => {
    const users = RUN[method]("users");
    const done = method === "add" ? "added" : "removed";
    return [
      [
        `${method} users → ${done}`,
        method,
        users,
        { outcome: done, admins: ADMINS },
        { ...MANAGERS_VIEW, receipt_id: RECEIPT },
      ],
      [
        `${method} users → unchanged`,
        method,
        users,
        { outcome: "unchanged", admins: ADMINS },
        { ...MANAGERS_VIEW, receipt_id: null },
      ],
      [
        `${method} teams → ${done}`,
        method,
        RUN[method]("teams"),
        { outcome: done, admins: ADMINS },
        { ...TEAMS_VIEW, receipt_id: RECEIPT },
      ],
      [
        `${method} users → not_found`,
        method,
        users,
        { outcome: "not_found" },
        NOT_FOUND,
      ],
      [
        `${method} users → subject_not_found`,
        method,
        users,
        { outcome: "subject_not_found" },
        error(
          "NOT_FOUND",
          "No active member of this workspace has that user id",
          404,
        ),
      ],
      [
        `${method} teams → subject_not_found`,
        method,
        RUN[method]("teams"),
        { outcome: "subject_not_found" },
        NO_SUCH_TEAM,
      ],
      [
        `${method} users → actor_inactive`,
        method,
        users,
        { outcome: "actor_inactive" },
        NO_LONGER_ADMIN,
      ],
      [
        `${method} users → team_not_allowed`,
        method,
        users,
        { outcome: "team_not_allowed" },
        TEAM_NOT_ALLOWED,
      ],
      [
        `${method} users → last_manager`,
        method,
        users,
        { outcome: "last_manager" },
        error(
          "LAST_AGENT_MANAGER",
          "This is the agent's last manager; add another person or team first",
          409,
        ),
      ],
      ...ODD.map(
        (outcome): Row => [
          `${method} users → ${outcome}`,
          method,
          users,
          { outcome, admins: ADMINS },
          { ...MANAGERS_VIEW, receipt_id: RECEIPT },
        ],
      ),
    ];
  };

  const ROWS: Row[] = [
    ...changeRows("add"),
    ...changeRows("remove"),

    [
      "setManagingTeam → set",
      "set",
      RUN.team,
      { outcome: "set", agent: AGENT_ROW },
      { agent: AGENT_ROW, receipt_id: RECEIPT },
    ],
    [
      "setManagingTeam → unchanged",
      "set",
      RUN.team,
      { outcome: "unchanged", agent: AGENT_ROW },
      { agent: AGENT_ROW, receipt_id: null },
    ],
    [
      "setManagingTeam → not_found",
      "set",
      RUN.team,
      { outcome: "not_found" },
      NOT_FOUND,
    ],
    [
      "setManagingTeam → team_not_found",
      "set",
      RUN.team,
      { outcome: "team_not_found" },
      NO_SUCH_TEAM,
    ],
    [
      "setManagingTeam → team_not_allowed",
      "set",
      RUN.team,
      { outcome: "team_not_allowed" },
      TEAM_NOT_ALLOWED,
    ],
    [
      "setManagingTeam → team_holding",
      "set",
      RUN.team,
      { outcome: "team_holding" },
      error(
        "FORBIDDEN",
        "That team only holds agents that had no managing team; pick another team",
        403,
        { reason_code: "team_holding" },
      ),
    ],
    [
      "setManagingTeam → team_empty (0 agents)",
      "set",
      RUN.team,
      { outcome: "team_empty", agentIds: [] },
      error(
        "LAST_AGENT_MANAGER",
        "Nobody manages that team; name a team manager first",
        409,
        { reason_code: "team_without_manager", agent_ids: [] },
      ),
    ],
    [
      "setManagingTeam → team_empty (2 agents)",
      "set",
      RUN.team,
      { outcome: "team_empty", agentIds: AGENT_IDS },
      error(
        "LAST_AGENT_MANAGER",
        "Nobody manages that team; name a team manager first",
        409,
        { reason_code: "team_without_manager", agent_ids: AGENT_IDS },
      ),
    ],
    [
      "setManagingTeam → actor_inactive",
      "set",
      RUN.team,
      { outcome: "actor_inactive" },
      NO_LONGER_ADMIN,
    ],
    ...ODD.map(
      (outcome): Row => [
        `setManagingTeam → ${outcome}`,
        "set",
        RUN.team,
        { outcome, agent: AGENT_ROW },
        { agent: AGENT_ROW, receipt_id: RECEIPT },
      ],
    ),

    [
      "assignOwnerless users → assigned",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "assigned", agent: AGENT_ROW, admins: ADMINS },
      { agent: AGENT_ROW, receipt_id: RECEIPT },
    ],
    ...(
      ["user_disabled", "team_archived", "team_without_manager"] as const
    ).map(
      (reason): Row => [
        `assignOwnerless users → subject_inactive (${reason})`,
        "assignOwnerless",
        RUN.assign("users"),
        { outcome: "subject_inactive", reason },
        error(
          "MANAGER_SUBJECT_INACTIVE",
          "That person is disabled, or nobody active manages that team",
          409,
          { reason_code: reason },
        ),
      ],
    ),
    [
      "assignOwnerless users → not_found",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "not_found" },
      NOT_FOUND,
    ],
    [
      "assignOwnerless users → subject_not_found",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "subject_not_found" },
      error("NOT_FOUND", "No member of this workspace has that user id", 404),
    ],
    [
      "assignOwnerless teams → subject_not_found",
      "assignOwnerless",
      RUN.assign("teams"),
      { outcome: "subject_not_found" },
      NO_SUCH_TEAM,
    ],
    [
      "assignOwnerless users → not_ownerless",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "not_ownerless" },
      error(
        "AGENT_HAS_MANAGER",
        "The agent is archived or someone administers it now",
        409,
      ),
    ],
    [
      "assignOwnerless users → subject_changing",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "subject_changing" },
      error(
        "REVISION_CONFLICT",
        "The people in the team kept changing while it was being named; try again",
        409,
      ),
    ],
    [
      "assignOwnerless users → actor_inactive",
      "assignOwnerless",
      RUN.assign("users"),
      { outcome: "actor_inactive" },
      error(
        "FORBIDDEN",
        "The caller no longer holds agent.without_manager.assign",
        403,
        { reason_code: "role" },
      ),
    ],
    ...ODD.map(
      (outcome): Row => [
        `assignOwnerless users → ${outcome}`,
        "assignOwnerless",
        RUN.assign("users"),
        { outcome, agent: AGENT_ROW, admins: ADMINS },
        { agent: AGENT_ROW, receipt_id: RECEIPT },
      ],
    ),
  ];

  const unused = async (): Promise<never> => {
    throw new Error("not this store method");
  };

  for (const [name, method, run, result, expected] of ROWS) {
    test(name, async () => {
      const store: AgentAdminStore & ManagingTeamStore = {
        list: unused,
        managerCandidates: unused,
        add: unused,
        remove: unused,
        listOwnerless: unused,
        assignOwnerless: unused,
        listAdministered: unused,
        set: unused,
        preview: unused,
        review: unused,
        markReviewed: unused,
        [method]: async () => result,
      };
      const deps = { authorization: allow, store, newId: () => RECEIPT };
      const service = {
        ...createAgentAdminService(deps),
        ...createManagingTeamService(deps),
      };
      let seen: unknown;
      try {
        seen = await run(service);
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

  test("a look at a change of managing team is made with the channels whoever asks is in now", async () => {
    const asked: unknown[] = [];
    const guest = { publicIn: [SUBJECT], dms: true };
    let door: { guest?: typeof guest } = {};
    const service = createManagingTeamService({
      authorization: {
        ...allow,
        privateChannelsOf: async () => ({
          conversationIds: [SUBJECT],
          agentIds: [AGENT],
          pending: false,
          ...door,
        }),
      },
      store: {
        set: async () => ({ outcome: "not_found" }) as never,
        preview: async (input) => {
          asked.push(input.sees);
          return { outcome: "preview", preview: {} } as never;
        },
        review: async () => null as never,
        markReviewed: async () => null as never,
      },
      newId: () => RECEIPT,
    });
    await service.preview(caller, AGENT, TEAM);
    door = { guest };
    await service.preview(caller, AGENT, TEAM);
    const inThem = { agentIds: [AGENT], privateChannels: [SUBJECT] };
    expect(asked).toEqual([inThem, { ...inThem, guest }]);
  });
});
