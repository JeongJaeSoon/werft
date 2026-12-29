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
import { permissionMatrix } from "./permission-policy.ts";

const id = () => crypto.randomUUID();

const PRIMARY_OWNER = "o......";
const MANAGERS = "oo.....";
const AGENT_ADMINS = "ooo....";
const INSIDE = "oooo...";
const PEOPLE_ONLY = "ooooo..";
const EVERYONE = "ooooooo";
const NOBODY = ".......";

// o allowed, . refused, in the order of COLUMNS: primary owner, owner, the
// agent's manager, its team, a member outside it, its key, the primary owner's
// personal key. One row per action, so a change of who may do what is a
// change of its row here.
const MATRIX: Record<AuthorizationAction, [Target, string]> = {
  "workspace.read": [onWorkspace, PEOPLE_ONLY],
  "workspace.manage": [onWorkspace, MANAGERS],
  "workspace.emergency_stop": [onWorkspace, MANAGERS],
  "audit_retention.manage": [onWorkspace, PRIMARY_OWNER],
  "audit_log.read": [onWorkspace, MANAGERS],
  "member.manage": [onWorkspace, MANAGERS],
  "team.manage": [onWorkspace, MANAGERS],
  "api_key.manage": [onAgent, AGENT_ADMINS],
  "api_key.manage_own": [onWorkspace, PEOPLE_ONLY],
  "account.link": [onWorkspace, PEOPLE_ONLY],
  "agent.create": [onWorkspace, PEOPLE_ONLY],
  "agent.read": [onAgent, INSIDE],
  "agent.settings_read": [onAgent, INSIDE],
  "agent.manage": [onAgent, AGENT_ADMINS],
  "agent.emergency_stop": [onAgent, AGENT_ADMINS],
  "agent.admin.manage": [onAgent, AGENT_ADMINS],
  "agent.ownerless.manage": [onWorkspace, MANAGERS],
  "agent.usage.manage": [onAgent, AGENT_ADMINS],
  "agent.budget_read": [onAgent, AGENT_ADMINS],
  "agent.budget.manage": [onAgent, MANAGERS],
  "api_connection.manage": [onWorkspace, MANAGERS],
  "binding.manage": [onAgent, AGENT_ADMINS],
  "binding.approve": [onAgent, "..o...."],
  // By being in the channel alone, as everyone here is.
  "binding.reenable": [on("surface_binding"), PEOPLE_ONLY],
  "routine.manage": [onAgent, AGENT_ADMINS],
  "routine.resume": [onAgent, AGENT_ADMINS],
  "session.read": [onSession, EVERYONE],
  "session.submit": [onSession, EVERYONE],
  "session.approve": [onSession, "ooo..oo"],
  "session.control": [onSession, EVERYONE],
  "session.recover": [onSession, "oo...oo"],
  "session.share": [onSession, AGENT_ADMINS],
  "session.rename": [onSession, AGENT_ADMINS],
  "session.audit_read": [onSession, "o......"],
  "session.admin_list": [onWorkspace, MANAGERS],
  "session.cleanup_restore": [onWorkspace, MANAGERS],
  "conversation.hide": [onWorkspace, MANAGERS],
  "conversation.hide_request": [onWorkspace, PEOPLE_ONLY],
  "conversation.delete": [onWorkspace, PRIMARY_OWNER],
  "session.execution_revoke": [onSession, MANAGERS],
  "session.admin_close_pull_requests": [onSession, MANAGERS],
  "conversation.view": [on("conversation"), PEOPLE_ONLY],
  "conversation.post": [on("conversation"), PEOPLE_ONLY],
  "task.spawn": [on("conversation"), PEOPLE_ONLY],
  "usage.installation_read": [onWorkspace, MANAGERS],
  "usage.agent_read": [onAgent, INSIDE],
  "usage.people_read": [onAgent, MANAGERS],
  "judgment.read": [onAgent, AGENT_ADMINS],
  "conversation_turn.read": [onAgent, INSIDE],
  "egress_denial.read": [onAgent, AGENT_ADMINS],
  "egress_access.read": [onAgent, AGENT_ADMINS],
  "launch_record.read": [onAgent, AGENT_ADMINS],
  "egress_destination.read": [onAgent, AGENT_ADMINS],
  "egress_request.create": [onAgent, AGENT_ADMINS],
  "installation.settings.manage": [onWorkspace, MANAGERS],
  "login_method.manage": [onWorkspace, PRIMARY_OWNER],
  "session_cleanup.manage": [onWorkspace, PRIMARY_OWNER],
  "audit_target.list": [on("user"), PRIMARY_OWNER],
  "audit_slack_text.manage": [onWorkspace, PRIMARY_OWNER],
  "primary_owner.transfer": [onWorkspace, PRIMARY_OWNER],
  "achievement_rule.manage": [onWorkspace, MANAGERS],
  "achievement.review": [onAgent, AGENT_ADMINS],
  "memory.read": [on("memory"), NOBODY],
  "memory.write": [on("memory"), NOBODY],
  "artifact.read": [on("artifact"), NOBODY],
  "delivery.send": [onSession, NOBODY],
  "mcp.use": [on("mcp_server"), NOBODY],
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
  group_id: null,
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
      if (row.check === "unavailable") expect(got).toBe(NOBODY);
      if (row.check === "role") {
        expect({
          action: row.action,
          admin: holds("admin"),
          primary: holds("primary"),
          agent_admin: holds("agent_admin"),
          team: holds("team"),
          outside: holds("outside"),
        }).toEqual({
          action: row.action,
          admin: row.roles.includes("admin") && !row.primary_owner,
          primary: row.roles.includes("admin"),
          agent_admin:
            row.agent_admin || row.agent_inside || row.roles.includes("member"),
          team: row.agent_inside || row.roles.includes("member"),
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
      expect([action, denied]).toEqual([action, `.....${key}.`]);
      expect([action, granted.slice(0, 5)]).toEqual([action, "ooooo"]);
      expect(granted.slice(5)).toBe(before.slice(5));
    }
  });

  test("an agent's manager or team holds nothing on what no agent owns", async () => {
    const agents = {
      agentOf: async () => null,
      isAdmin: async () => true,
      isInside: async () => true,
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
