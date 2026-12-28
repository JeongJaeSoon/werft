import { describe, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
} from "@werft-ai/contracts";
import {
  ACTION_SCOPES,
  AGENT_ADMIN_ACTIONS,
  AGENT_READ_ACTIONS,
  CONVERSATION_ACTIONS,
  judgedAction,
  MANAGEMENT_ROLES,
  OUT_OF_SHARE_ACTIONS,
  RECORDED_ALLOW_ACTIONS,
  readOnlyAction,
  scopeOf,
  VIEW_ONLY_REFUSED_ACTIONS,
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

  test("MANAGEMENT_ROLES keeps its roles and its order", () => {
    expect(Object.entries(MANAGEMENT_ROLES)).toEqual([
      ["workspace.manage", ["admin"]],
      ["workspace.emergency_stop", ["admin"]],
      ["audit_retention.manage", ["admin"]],
      ["audit_log.read", ["admin"]],
      ["member.manage", ["admin"]],
      ["team.manage", ["admin"]],
      ["api_key.manage", ["admin"]],
      ["api_key.manage_own", ["admin", "member"]],
      ["account.link", ["admin", "member"]],
      ["agent.create", ["admin", "member"]],
      ["agent.manage", ["admin"]],
      ["agent.emergency_stop", ["admin"]],
      ["agent.admin.manage", ["admin"]],
      ["agent.ownerless.manage", ["admin"]],
      ["agent.usage.manage", ["admin"]],
      ["agent.budget_read", ["admin"]],
      ["agent.budget.manage", ["admin"]],
      ["api_connection.manage", ["admin"]],
      ["binding.manage", ["admin"]],
      ["binding.approve", []],
      ["routine.manage", ["admin"]],
      ["routine.resume", ["admin"]],
      ["session.audit_read", ["admin"]],
      ["session.admin_list", ["admin"]],
      ["audit_target.list", ["admin"]],
      ["audit_slack_text.manage", ["admin"]],
      ["session.cleanup_restore", ["admin"]],
      ["conversation.hide", ["admin"]],
      ["conversation.hide_request", ["admin", "member"]],
      ["conversation.delete", ["admin"]],
      ["session.execution_revoke", ["admin"]],
      ["session.admin_close_pull_requests", ["admin"]],
      ["usage.installation_read", ["admin"]],
      ["usage.agent_read", ["admin"]],
      ["usage.people_read", ["admin"]],
      ["judgment.read", ["admin"]],
      ["conversation_turn.read", ["admin"]],
      ["egress_denial.read", ["admin"]],
      ["egress_access.read", ["admin"]],
      ["launch_record.read", ["admin"]],
      ["egress_destination.read", ["admin"]],
      ["egress_request.create", ["admin"]],
      ["installation.settings.manage", ["admin"]],
      ["login_method.manage", ["admin"]],
      ["session_cleanup.manage", ["admin"]],
      ["primary_owner.transfer", ["admin"]],
      ["achievement_rule.manage", ["admin"]],
      ["achievement.review", ["admin"]],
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

  test("VIEW_ONLY_REFUSED_ACTIONS", () => {
    expect(sorted(VIEW_ONLY_REFUSED_ACTIONS)).toEqual([
      "session.control",
      "session.recover",
      "session.rename",
      "session.submit",
    ]);
  });

  test("AGENT_ADMIN_ACTIONS", () => {
    expect(sorted(AGENT_ADMIN_ACTIONS)).toEqual([
      "achievement.review",
      "agent.admin.manage",
      "agent.budget_read",
      "agent.emergency_stop",
      "agent.manage",
      "agent.usage.manage",
      "api_key.manage",
      "binding.approve",
      "binding.manage",
      "egress_access.read",
      "egress_denial.read",
      "egress_destination.read",
      "egress_request.create",
      "judgment.read",
      "launch_record.read",
      "routine.manage",
      "routine.resume",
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

  test("RECORDED_ALLOW_ACTIONS: every role action, the conversation ones and four more", () => {
    expect(sorted(RECORDED_ALLOW_ACTIONS)).toEqual([
      "account.link",
      "achievement.review",
      "achievement_rule.manage",
      "agent.admin.manage",
      "agent.budget.manage",
      "agent.budget_read",
      "agent.create",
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
      "team.manage",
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
