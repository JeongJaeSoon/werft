import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  actionAppliesTo,
  type PermissionSource,
} from "@werft-ai/contracts";
import {
  COLUMNS,
  type Column,
  on,
  onAgent,
  onSession,
  onWorkspace,
  PEOPLE,
  type Person,
  PLACE,
  reason,
  roleOf,
  type Target,
  type World,
} from "../testing/decision-world.ts";
import { actionsHeld, needsOf } from "./action-rules.ts";
import { permissionMatrix } from "./permission-policy.ts";

const id = () => crypto.randomUUID();

const PRIMARY_OWNER = "o.......";
const MANAGERS = "oo......";
const AGENT_ADMINS = "ooo.....";
const STAFF = "oooo....";
const INSIDE = "ooooo...";
const PEOPLE_ONLY = "oooooo..";
const EVERYONE = "oooooooo";
const NOBODY = "........";

// o allowed, . refused, in the order of COLUMNS: primary owner, owner, the
// agent's manager, a member of its team, one of the team that only holds it, a
// member outside it, its key, the primary owner's personal key. One row per action, so a change of who may do what is a
// change of its row here.
const MATRIX: Record<AuthorizationAction, [Target, string]> = {
  "workspace.read": [onWorkspace, PEOPLE_ONLY],
  "workspace.manage": [onWorkspace, MANAGERS],
  "workspace.emergency_stop": [onWorkspace, MANAGERS],
  "audit_retention.manage": [onWorkspace, PRIMARY_OWNER],
  "audit_log.read": [onWorkspace, MANAGERS],
  "member.manage": [onWorkspace, MANAGERS],
  "team.manage": [onWorkspace, MANAGERS],
  "team.members.manage": [on("team"), AGENT_ADMINS],
  "team.channel.manage": [on("team"), STAFF],
  "api_key.manage": [onAgent, AGENT_ADMINS],
  "api_key.manage_own": [onWorkspace, PEOPLE_ONLY],
  "account.link": [onWorkspace, PEOPLE_ONLY],
  "agent.create": [onWorkspace, PEOPLE_ONLY],
  "agent.read": [onAgent, INSIDE],
  "agent.settings_read": [onAgent, INSIDE],
  "agent.manage": [onAgent, AGENT_ADMINS],
  "agent.emergency_stop": [onAgent, STAFF],
  "agent.emergency_resume": [onAgent, AGENT_ADMINS],
  "agent.managers.manage": [onAgent, AGENT_ADMINS],
  "agent.without_manager.assign": [onWorkspace, MANAGERS],
  "agent.usage.manage": [onAgent, AGENT_ADMINS],
  "agent.budget_read": [onAgent, STAFF],
  "agent.budget.manage": [onAgent, MANAGERS],
  "api_connection.manage": [onWorkspace, MANAGERS],
  "binding.manage": [onAgent, AGENT_ADMINS],
  "binding.approve": [onAgent, "..o....."],
  // By being in the channel alone, as everyone here is.
  "binding.reenable": [on("surface_binding"), PEOPLE_ONLY],
  "routine.manage": [onAgent, AGENT_ADMINS],
  "routine.pause": [onAgent, STAFF],
  "routine.resume": [onAgent, AGENT_ADMINS],
  "session.read": [onSession, EVERYONE],
  "session.submit": [onSession, EVERYONE],
  "session.approve": [onSession, "oooo..oo"],
  "session.control": [onSession, EVERYONE],
  "session.recover": [onSession, "oo....oo"],
  "session.share": [onSession, STAFF],
  "session.rename": [onSession, STAFF],
  "session.audit_read": [onSession, "o......."],
  "session.workspace_list": [onWorkspace, MANAGERS],
  "session.cleanup_restore": [onWorkspace, MANAGERS],
  "conversation.hide": [onWorkspace, MANAGERS],
  "conversation.hide_request": [onWorkspace, PEOPLE_ONLY],
  "conversation.delete": [onWorkspace, PRIMARY_OWNER],
  "session.execution_revoke": [onSession, MANAGERS],
  "session.close_pull_requests": [onSession, MANAGERS],
  "conversation.view": [on("conversation"), PEOPLE_ONLY],
  "conversation.post": [on("conversation"), PEOPLE_ONLY],
  "task.spawn": [on("conversation"), PEOPLE_ONLY],
  "usage.installation_read": [onWorkspace, MANAGERS],
  "usage.agent_read": [onAgent, INSIDE],
  "usage.people_read": [onAgent, MANAGERS],
  "judgment.read": [onAgent, STAFF],
  "conversation_turn.read": [onAgent, INSIDE],
  "egress_denial.read": [onAgent, STAFF],
  "egress_access.read": [onAgent, STAFF],
  "launch_record.read": [onAgent, STAFF],
  "egress_destination.read": [onAgent, STAFF],
  "egress_request.create": [onAgent, AGENT_ADMINS],
  "installation.settings.manage": [onWorkspace, MANAGERS],
  "login_method.manage": [onWorkspace, PRIMARY_OWNER],
  "session_cleanup.manage": [onWorkspace, PRIMARY_OWNER],
  "audit_target.list": [on("user"), PRIMARY_OWNER],
  "audit_slack_text.manage": [onWorkspace, PRIMARY_OWNER],
  "primary_owner.transfer": [onWorkspace, PRIMARY_OWNER],
  "achievement_rule.manage": [onWorkspace, MANAGERS],
  "achievement.review": [onAgent, STAFF],
};

async function cells(
  action: AuthorizationAction,
  sources: PermissionSource[] = [],
) {
  const [resource] = MATRIX[action];
  const got = await Promise.all(
    COLUMNS.map((column) =>
      // Frozen, or the owner's pull request close has no one to let in.
      reason(column, action, resource, {
        sources,
        sessions: { frozen: async () => true },
      }),
    ),
  );
  return got.map((r) => (r === "ok" ? "o" : ".")).join("");
}

const rule = (
  action: AuthorizationAction,
  effect: PermissionSource["effect"],
): PermissionSource => ({
  action,
  effect,
  target: { kind: "team", id: id() },
  role_id: null,
});

describe("the permission matrix", () => {
  test("has a row for every action, on a kind of target the action has", () => {
    expect(Object.keys(MATRIX).sort()).toEqual(
      [...AUTHORIZATION_ACTION_VALUES].sort(),
    );
    for (const action of AUTHORIZATION_ACTION_VALUES) {
      expect(actionAppliesTo(action, MATRIX[action][0].kind)).toBe(true);
    }
  });

  test("is what the policy decides for each action", async () => {
    const got: Record<string, string> = {};
    for (const action of AUTHORIZATION_ACTION_VALUES) {
      got[action] = await cells(action);
    }
    expect(got).toEqual(
      Object.fromEntries(
        AUTHORIZATION_ACTION_VALUES.map((a) => [a, MATRIX[a][1]]),
      ),
    );
  });

  test("agrees with the published role table wherever a role or a scope decides", () => {
    const compared: string[] = [];
    for (const row of permissionMatrix) {
      const [, got] = MATRIX[row.action];
      const holds = (column: Column) => got[COLUMNS.indexOf(column)] === "o";
      const needs = needsOf(row.action);
      if (row.check === "role") {
        expect({
          action: row.action,
          admin: holds("admin"),
          primary: holds("primary"),
          agent_admin: holds("agent_admin"),
          team_member: holds("team_member"),
          team: holds("team"),
          outside: holds("outside"),
        }).toEqual({
          action: row.action,
          admin: row.roles.includes("owner") && !row.primary_owner,
          primary: row.roles.includes("owner"),
          agent_admin: row.team_manager || row.roles.includes("member"),
          team_member: row.team_member || row.roles.includes("member"),
          team: needs?.agent === "team_viewer" || row.roles.includes("member"),
          outside: row.roles.includes("member"),
        });
      }
      // A scope is necessary, never enough: no one without it is let in.
      if (row.check === "scope") {
        for (const person of Object.keys(PEOPLE) as Person[]) {
          if (holds(person)) expect(row.roles).toContain(roleOf(person));
        }
      }
      compared.push(row.action);
    }
    expect(compared).toEqual([...AUTHORIZATION_ACTION_VALUES]);
  });

  test("the actions an answer lists are those the policy allows each person on it", async () => {
    const RELATIONS = {
      agent: {
        agent_admin: "manager",
        team_member: "team_member",
        team: "team_viewer",
      },
      team: { agent_admin: "manager", team_member: "member" },
    } as Record<"agent" | "team", Partial<Record<Person, string>>>;
    for (const kind of ["agent", "team"] as const) {
      for (const person of Object.keys(PEOPLE) as Person[]) {
        const listed = actionsHeld(
          kind,
          roleOf(person),
          RELATIONS[kind][person] ?? null,
        );
        const judged: AuthorizationAction[] = [];
        for (const action of AUTHORIZATION_ACTION_VALUES) {
          if (!actionAppliesTo(action, kind) || !needsOf(action)) continue;
          const target = kind === "agent" ? onAgent : on("team");
          if ((await reason(person, action, target)) === "ok")
            judged.push(action);
        }
        expect([kind, person, listed]).toEqual([kind, person, judged]);
      }
    }
    expect(actionsHeld("agent", "member", "team_member")).toContain(
      "agent.emergency_stop",
    );
  });

  test("a role or a relation that is not known holds no action", () => {
    for (const kind of ["agent", "team"] as const) {
      for (const unknown of ["", "admin", "lead", "constructor"]) {
        expect(actionsHeld(kind, unknown, unknown)).toEqual([]);
      }
    }
  });

  test("a grant and a denial change only the assignable actions, for people and their keys", async () => {
    for (const { action, assignable } of permissionMatrix) {
      const before = MATRIX[action][1];
      const denied = await cells(action, [rule(action, "deny")]);
      const granted = await cells(action, [rule(action, "allow")]);
      if (!assignable) {
        expect([action, granted, denied]).toEqual([action, before, before]);
        continue;
      }
      // Only the agent's own key has no person to assign anything to.
      const key = before[COLUMNS.indexOf("agent_key")];
      expect([action, denied]).toEqual([action, `......${key}.`]);
      expect([action, granted.slice(0, 6)]).toEqual([action, "oooooo"]);
      expect(granted.slice(6)).toBe(before.slice(6));
    }
  });

  test("an agent's manager or team holds nothing on what no agent owns", async () => {
    const agents = {
      agentOf: async () => null,
      relationTo: async () => "manager" as const,
    };
    for (const action of ["agent.manage", "usage.agent_read"] as const) {
      expect(await reason("team", action, onAgent, { agents })).toBe("role");
    }
  });

  test("an emergency stop reaches a session no one but its members sees, for a manager alone", async () => {
    const unseen: NonNullable<World["sessions"]>[] = [
      { visibleTo: async () => false },
      { visibleTo: async () => false, privateChannels: async () => [PLACE] },
    ];
    for (const sessions of unseen) {
      const got = await Promise.all(
        COLUMNS.map((column) =>
          reason(column, "session.execution_revoke", onSession, { sessions }),
        ),
      );
      expect(got.map((r) => (r === "ok" ? "o" : ".")).join("")).toBe(MANAGERS);
      // The same owner is told of no such session by anything that opens it.
      expect(
        await reason("admin", "session.read", onSession, { sessions }),
      ).toBe("not_found");
    }
    expect(
      await reason("admin", "session.execution_revoke", onSession, {
        ownerScope: id(),
      }),
    ).toBe("not_found");
  });

  test("a denial of sending also stops a start from a conversation", async () => {
    expect(await cells("task.spawn", [rule("session.submit", "deny")])).toBe(
      NOBODY,
    );
  });
});

describe("a grant against what it cannot lift", () => {
  const send = [rule("session.submit", "allow")];
  const control = [rule("session.control", "allow")];

  test("a denial wins whichever comes first", async () => {
    const both = [
      rule("audit_log.read", "allow"),
      rule("audit_log.read", "deny"),
    ];
    for (const sources of [both, [...both].reverse()]) {
      expect(await cells("audit_log.read", sources)).toBe(NOBODY);
    }
  });

  test("a key keeps to the scopes it was issued with, and holds no role", async () => {
    expect(
      await reason("personal_key", "session.submit", onSession, {
        sources: send,
        keyScopes: ["sessions:read"],
      }),
    ).toBe("role");
    expect(
      await reason("personal_key", "audit_log.read", onWorkspace, {
        sources: [rule("audit_log.read", "allow")],
      }),
    ).toBe("role");
  });

  test("a session not shared with them stays missing, to the primary owner too", async () => {
    const hidden = { visibleTo: async () => false };
    for (const column of ["outside", "primary"] as const) {
      for (const [action, sources] of [
        ["session.submit", send],
        ["session.control", control],
      ] as const) {
        expect(
          await reason(column, action, onSession, {
            sources: [...sources],
            sessions: hidden,
          }),
        ).toBe("not_found");
      }
    }
  });

  test("a private channel's session stays missing to someone out of the channel", async () => {
    const sessions: World["sessions"] = {
      privateChannels: async () => [PLACE],
      visibleTo: async (_owner, _session, viewer) =>
        (viewer.privateChannels ?? []).includes(PLACE.conversationId),
    };
    for (const column of ["primary", "outside"] as const) {
      expect(
        await reason(column, "session.submit", onSession, {
          sources: send,
          sessions,
        }),
      ).toBe("not_found");
      expect(
        await reason(column, "session.control", onSession, {
          sources: control,
          sessions,
        }),
      ).toBe("not_found");
    }
  });

  test("an agent they may not use takes nothing from them", async () => {
    expect(
      await reason("outside", "session.submit", onSession, {
        sources: send,
        agents: { usageOf: async () => ({ allowed: false }) },
      }),
    ).toBe("agent_private");
  });

  test("another workspace stays missing", async () => {
    for (const { action, assignable } of permissionMatrix) {
      if (!assignable) continue;
      expect(
        await reason("outside", action, MATRIX[action][0], {
          sources: [rule(action, "allow")],
          ownerScope: id(),
        }),
      ).toBe("not_found");
    }
  });
});
