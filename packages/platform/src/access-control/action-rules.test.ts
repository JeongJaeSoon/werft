import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
} from "@werft-ai/contracts";
import {
  ACTION_SCOPES,
  AGENT_READ_ACTIONS,
  CONVERSATION_ACTIONS,
  judgedAction,
  needsOf,
  OUT_OF_SHARE_ACTIONS,
  RECORDED_ALLOW_ACTIONS,
  RELATION_ACTIONS,
  readOnlyAction,
  scopeOf,
} from "./action-rules.ts";

const sorted = (actions: ReadonlySet<AuthorizationAction>) =>
  [...actions].sort();

// The values each table held before they were read off one row per action.
describe("the tables read off the action rules", () => {
  test("ACTION_SCOPES names one action per scope", () => {
    expect(ACTION_SCOPES).toEqual({
      "session.read": "sessions:read",
      "session.submit": "sessions:write",
      "session.approve": "sessions:approve",
      "session.control": "sessions:control",
      "session.recover": "sessions:recover",
    });
  });

  test("renaming needs the sending scope without naming it", () => {
    expect(scopeOf("session.rename")).toBe("sessions:write");
    expect(ACTION_SCOPES["session.rename"]).toBeUndefined();
    expect(scopeOf("workspace.manage")).toBeUndefined();
  });

  test("needsOf: who may do each action, in the console's order", () => {
    expect(
      [...RELATION_ACTIONS].map((action) => [action, needsOf(action)]),
    ).toEqual([
      ["workspace.manage", { workspace: "owner" }],
      ["workspace.emergency_stop", { workspace: "owner" }],
      ["audit_retention.manage", { workspace: "primary_owner" }],
      ["audit_log.read", { workspace: "owner" }],
      ["member.manage", { workspace: "owner" }],
      ["team.manage", { workspace: "owner" }],
      ["team.members.manage", { workspace: "owner", team: "manager" }],
      ["team.channel.manage", { workspace: "owner", team: "member" }],
      ["api_key.manage", { workspace: "owner", agent: "manager" }],
      ["api_key.manage_own", { workspace: "member" }],
      ["account.link", { workspace: "member" }],
      ["agent.create", { workspace: "member" }],
      ["agent.manage", { workspace: "owner", agent: "manager" }],
      ["agent.emergency_stop", { workspace: "owner", agent: "team_member" }],
      ["agent.emergency_resume", { workspace: "owner", agent: "manager" }],
      ["agent.admin.manage", { workspace: "owner", agent: "manager" }],
      ["agent.ownerless.manage", { workspace: "owner" }],
      ["agent.usage.manage", { workspace: "owner", agent: "manager" }],
      ["agent.budget_read", { workspace: "owner", agent: "team_member" }],
      ["agent.budget.manage", { workspace: "owner" }],
      ["api_connection.manage", { workspace: "owner" }],
      ["binding.manage", { workspace: "owner", agent: "manager" }],
      ["binding.approve", { agent: "manager" }],
      ["routine.manage", { workspace: "owner", agent: "manager" }],
      ["routine.pause", { workspace: "owner", agent: "team_member" }],
      ["routine.resume", { workspace: "owner", agent: "manager" }],
      ["session.audit_read", { workspace: "primary_owner" }],
      ["session.admin_list", { workspace: "owner" }],
      ["audit_target.list", { workspace: "primary_owner" }],
      ["audit_slack_text.manage", { workspace: "primary_owner" }],
      ["session.cleanup_restore", { workspace: "owner" }],
      ["conversation.hide", { workspace: "owner" }],
      ["conversation.hide_request", { workspace: "member" }],
      ["conversation.delete", { workspace: "primary_owner" }],
      ["session.execution_revoke", { workspace: "owner" }],
      ["session.admin_close_pull_requests", { workspace: "owner" }],
      ["usage.installation_read", { workspace: "owner" }],
      ["usage.agent_read", { workspace: "owner", agent: "team_viewer" }],
      ["usage.people_read", { workspace: "owner" }],
      ["judgment.read", { workspace: "owner", agent: "team_member" }],
      ["conversation_turn.read", { workspace: "owner", agent: "team_viewer" }],
      ["egress_denial.read", { workspace: "owner", agent: "team_member" }],
      ["egress_access.read", { workspace: "owner", agent: "team_member" }],
      ["launch_record.read", { workspace: "owner", agent: "team_member" }],
      ["egress_destination.read", { workspace: "owner", agent: "team_member" }],
      ["egress_request.create", { workspace: "owner", agent: "manager" }],
      ["installation.settings.manage", { workspace: "owner" }],
      ["login_method.manage", { workspace: "primary_owner" }],
      ["session_cleanup.manage", { workspace: "primary_owner" }],
      ["primary_owner.transfer", { workspace: "primary_owner" }],
      ["achievement_rule.manage", { workspace: "owner" }],
      ["achievement.review", { workspace: "owner", agent: "team_member" }],
    ]);
  });

  test("OUT_OF_SHARE_ACTIONS", () => {
    expect(sorted(OUT_OF_SHARE_ACTIONS)).toEqual([
      "session.admin_close_pull_requests",
      "session.audit_read",
      "session.control",
      "session.recover",
    ]);
  });

  test("AGENT_READ_ACTIONS", () => {
    expect(sorted(AGENT_READ_ACTIONS)).toEqual([
      "agent.read",
      "agent.settings_read",
    ]);
  });

  test("CONVERSATION_ACTIONS", () => {
    expect(sorted(CONVERSATION_ACTIONS)).toEqual([
      "conversation.post",
      "conversation.view",
      "task.spawn",
    ]);
  });

  test("RECORDED_ALLOW_ACTIONS: every relation action, the conversation ones and four more", () => {
    expect(sorted(RECORDED_ALLOW_ACTIONS)).toEqual([
      "account.link",
      "achievement.review",
      "achievement_rule.manage",
      "agent.admin.manage",
      "agent.budget.manage",
      "agent.budget_read",
      "agent.create",
      "agent.emergency_resume",
      "agent.emergency_stop",
      "agent.manage",
      "agent.ownerless.manage",
      "agent.usage.manage",
      "api_connection.manage",
      "api_key.manage",
      "api_key.manage_own",
      "audit_log.read",
      "audit_retention.manage",
      "audit_slack_text.manage",
      "audit_target.list",
      "binding.approve",
      "binding.manage",
      "binding.reenable",
      "conversation.delete",
      "conversation.hide",
      "conversation.hide_request",
      "conversation.post",
      "conversation.view",
      "conversation_turn.read",
      "egress_access.read",
      "egress_denial.read",
      "egress_destination.read",
      "egress_request.create",
      "installation.settings.manage",
      "judgment.read",
      "launch_record.read",
      "login_method.manage",
      "member.manage",
      "primary_owner.transfer",
      "routine.manage",
      "routine.pause",
      "routine.resume",
      "session.admin_close_pull_requests",
      "session.admin_list",
      "session.approve",
      "session.audit_read",
      "session.cleanup_restore",
      "session.execution_revoke",
      "session.share",
      "session_cleanup.manage",
      "task.spawn",
      "team.channel.manage",
      "team.manage",
      "team.members.manage",
      "usage.agent_read",
      "usage.installation_read",
      "usage.people_read",
      "workspace.emergency_stop",
      "workspace.manage",
    ]);
  });
});

describe("readOnlyAction", () => {
  test("four reads, and no action that changes anything", () => {
    expect(AUTHORIZATION_ACTION_VALUES.filter(readOnlyAction).sort()).toEqual([
      "agent.read",
      "agent.settings_read",
      "session.read",
      "workspace.read",
    ]);
  });

  test("an action it does not know is a change, whatever its name says", () => {
    for (const action of ["session.peek", "workspace.read.all", "", "read"]) {
      expect(readOnlyAction(action)).toBe(false);
    }
  });
});

describe("judgedAction", () => {
  test("the actions the policy has no way to judge, and only those", () => {
    expect(
      AUTHORIZATION_ACTION_VALUES.filter((action) => !judgedAction(action)),
    ).toEqual([
      "memory.read",
      "memory.write",
      "artifact.read",
      "delivery.send",
      "mcp.use",
    ]);
  });
});
