import {
  type AuthorizationAction,
  type SessionScope,
  WORKSPACE_MANAGER_ROLES,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";

/**
 * How the policy judges one action. An action judged by none of `scope`,
 * `sharedScope`, `roles` or `judged` is refused.
 */
type ActionRule = {
  /**
   * The session scope it needs. Each scope names one action: the edge
   * records a refusal of that scope under it.
   */
  scope?: SessionScope;
  /** A scope it needs without being the action that scope names. */
  sharedScope?: SessionScope;
  /** The roles that may do it. An API key never holds one, whatever its scopes. */
  roles?: readonly WorkspaceRole[];
  /** Judged by its own lines of the policy, not by a scope or a role. */
  judged?:
    | "share"
    | "workspace_read"
    | "reenable"
    | "agent_read"
    | "conversation";
  /** What a manager may do on a session outside its share, given a reason. */
  outOfShare?: true;
  /** Refused to one whom the session's share lets only read it. */
  viewOnlyRefused?: true;
  /** What an agent's manager may also do on that agent, whatever their role. */
  agentAdmin?: true;
  /**
   * What everyone inside the agent may do on it: its owners and its managing
   * team's members as they are now.
   */
  agentInside?: true;
  /** Of those `roles` names, only the workspace's primary owner. */
  primaryOwner?: true;
  /** Of the sessions, only a frozen one, so a role alone does not settle it. */
  frozenOnly?: true;
  /** Recorded when allowed, besides every action with roles or a conversation's. */
  recordAllowed?: true;
  /**
   * An ordinary allow of it changes nothing, so the same one again within
   * the hour is counted on one row. Left out, every allow has its own row.
   */
  readOnly?: true;
};

const MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;
const EVERY_ROLE: readonly WorkspaceRole[] = WORKSPACE_ROLE_VALUES;

// One row per action, so adding an action is adding its row.
const ACTION_RULES: Record<AuthorizationAction, ActionRule> = {
  "workspace.read": { judged: "workspace_read", readOnly: true },
  "workspace.manage": { roles: MANAGERS },
  "workspace.emergency_stop": { roles: MANAGERS },
  "audit_retention.manage": { roles: MANAGERS, primaryOwner: true },
  "audit_log.read": { roles: MANAGERS },
  "member.manage": { roles: MANAGERS },
  "team.manage": { roles: MANAGERS },
  "api_key.manage": { roles: MANAGERS, agentAdmin: true },
  "api_key.manage_own": { roles: EVERY_ROLE },
  "account.link": { roles: EVERY_ROLE },
  "agent.create": { roles: EVERY_ROLE },
  // Judged by who is inside the agent rather than by role, and an ordinary
  // allow when allowed: they change nothing.
  "agent.read": { judged: "agent_read", readOnly: true },
  "agent.settings_read": { judged: "agent_read", readOnly: true },
  "agent.manage": { roles: MANAGERS, agentAdmin: true },
  "agent.emergency_stop": { roles: MANAGERS, agentAdmin: true },
  "agent.admin.manage": { roles: MANAGERS, agentAdmin: true },
  "agent.ownerless.manage": { roles: MANAGERS },
  "agent.usage.manage": { roles: MANAGERS, agentAdmin: true },
  "agent.budget_read": { roles: MANAGERS, agentAdmin: true },
  "agent.budget.manage": { roles: MANAGERS },
  "api_connection.manage": { roles: MANAGERS },
  "binding.manage": { roles: MANAGERS, agentAdmin: true },
  // No role approves: only the agent's own managers do, workspace owners
  // included only when they administer the agent.
  "binding.approve": { roles: [], agentAdmin: true },
  "binding.reenable": { judged: "reenable", recordAllowed: true },
  // Making a routine and stopping it are judged as a start in its channel;
  // this turns one on again or deletes it, beside the one who made it.
  "routine.manage": { roles: MANAGERS, agentAdmin: true, recordAllowed: true },
  // The same people turn one on again; this alone is let through on Slack.
  "routine.resume": { roles: MANAGERS, agentAdmin: true, recordAllowed: true },
  "session.read": { scope: "sessions:read", readOnly: true },
  "session.submit": { scope: "sessions:write", viewOnlyRefused: true },
  "session.approve": { scope: "sessions:approve", recordAllowed: true },
  "session.control": {
    scope: "sessions:control",
    outOfShare: true,
    viewOnlyRefused: true,
  },
  "session.recover": {
    scope: "sessions:recover",
    outOfShare: true,
    viewOnlyRefused: true,
  },
  "session.share": { judged: "share", recordAllowed: true },
  "session.rename": { sharedScope: "sessions:write", viewOnlyRefused: true },
  "session.audit_read": {
    roles: MANAGERS,
    primaryOwner: true,
    outOfShare: true,
  },
  "session.admin_list": { roles: MANAGERS },
  "audit_target.list": { roles: MANAGERS, primaryOwner: true },
  "audit_slack_text.manage": { roles: MANAGERS, primaryOwner: true },
  "session.cleanup_restore": { roles: MANAGERS },
  "conversation.hide": { roles: MANAGERS },
  "conversation.hide_request": { roles: EVERY_ROLE },
  "conversation.delete": { roles: MANAGERS, primaryOwner: true },
  "session.execution_revoke": { roles: MANAGERS },
  "session.admin_close_pull_requests": {
    roles: MANAGERS,
    outOfShare: true,
    frozenOnly: true,
  },
  // Each judged on its own, so seeing a conversation never lets anyone write
  // to it. No role or scope grants them, so they stay out of the console's
  // permission list.
  "conversation.view": { judged: "conversation" },
  "conversation.post": { judged: "conversation" },
  "task.spawn": { judged: "conversation" },
  "usage.installation_read": { roles: MANAGERS },
  "usage.agent_read": { roles: MANAGERS, agentInside: true },
  "usage.people_read": { roles: MANAGERS },
  "judgment.read": { roles: MANAGERS, agentAdmin: true },
  // Opens the list; which turns are in it is conversation.view's.
  "conversation_turn.read": { roles: MANAGERS, agentInside: true },
  "egress_denial.read": { roles: MANAGERS, agentAdmin: true },
  "egress_access.read": { roles: MANAGERS, agentAdmin: true },
  "launch_record.read": { roles: MANAGERS, agentAdmin: true },
  "egress_destination.read": { roles: MANAGERS, agentAdmin: true },
  "egress_request.create": { roles: MANAGERS, agentAdmin: true },
  "installation.settings.manage": { roles: MANAGERS },
  "login_method.manage": { roles: MANAGERS, primaryOwner: true },
  "session_cleanup.manage": { roles: MANAGERS, primaryOwner: true },
  "primary_owner.transfer": { roles: MANAGERS, primaryOwner: true },
  "achievement_rule.manage": { roles: MANAGERS },
  "achievement.review": { roles: MANAGERS, agentAdmin: true },
  "memory.read": {},
  "memory.write": {},
  "artifact.read": {},
  "delivery.send": {},
  "mcp.use": {},
};

const RULES = Object.entries(ACTION_RULES) as [
  AuthorizationAction,
  ActionRule,
][];

const actionsWhere = (
  holds: (rule: ActionRule) => boolean,
): ReadonlySet<AuthorizationAction> =>
  new Set(RULES.filter(([, rule]) => holds(rule)).map(([action]) => action));

export const ACTION_SCOPES: Partial<Record<AuthorizationAction, SessionScope>> =
  Object.fromEntries(
    RULES.flatMap(([action, rule]) =>
      rule.scope === undefined ? [] : [[action, rule.scope]],
    ),
  );

export function scopeOf(action: AuthorizationAction): SessionScope | undefined {
  const rule = ACTION_RULES[action];
  return rule.scope ?? rule.sharedScope;
}

export const MANAGEMENT_ROLES: Partial<
  Record<AuthorizationAction, readonly WorkspaceRole[]>
> = Object.fromEntries(
  RULES.flatMap(([action, rule]) =>
    rule.roles === undefined ? [] : [[action, rule.roles]],
  ),
);

export const OUT_OF_SHARE_ACTIONS = actionsWhere(
  (rule) => rule.outOfShare === true,
);
export const VIEW_ONLY_REFUSED_ACTIONS = actionsWhere(
  (rule) => rule.viewOnlyRefused === true,
);
export const AGENT_ADMIN_ACTIONS = actionsWhere(
  (rule) => rule.agentAdmin === true,
);
export const AGENT_INSIDE_ACTIONS = actionsWhere(
  (rule) => rule.agentInside === true,
);
export const PRIMARY_OWNER_ACTIONS = actionsWhere(
  (rule) => rule.primaryOwner === true,
);
export const FROZEN_ONLY_ACTIONS = actionsWhere(
  (rule) => rule.frozenOnly === true,
);
export const AGENT_READ_ACTIONS = actionsWhere(
  (rule) => rule.judged === "agent_read",
);
export const CONVERSATION_ACTIONS = actionsWhere(
  (rule) => rule.judged === "conversation",
);
export const RECORDED_ALLOW_ACTIONS = actionsWhere(
  (rule) =>
    rule.roles !== undefined ||
    rule.judged === "conversation" ||
    rule.recordAllowed === true,
);

const READ_ONLY_ACTIONS: ReadonlySet<string> = actionsWhere(
  (rule) => rule.readOnly === true,
);

/**
 * The one line between reads and changes in the record of ordinary allows.
 * An action it does not know is a change.
 */
export function readOnlyAction(action: string): boolean {
  return READ_ONLY_ACTIONS.has(action);
}

/**
 * Whether a role action names a change. Its allow on a request that only
 * reads is the right to open that screen, not a change that was made; the
 * actions named for a read or a list are kept as what they say.
 */
export function namesChange(action: AuthorizationAction): boolean {
  return (
    ACTION_RULES[action].roles !== undefined && !/(read|list)$/.test(action)
  );
}

/** Whether the policy has a way to judge the action at all. */
export function judgedAction(action: AuthorizationAction): boolean {
  const rule = ACTION_RULES[action];
  return (
    scopeOf(action) !== undefined ||
    rule.roles !== undefined ||
    rule.judged !== undefined
  );
}
