import {
  type AuthorizationAction,
  type RelationKind,
  type RelationTo,
  relationHolds,
  type SessionScope,
} from "@werft-ai/contracts";

/**
 * The relations an action asks for, by the kind of resource they are to: any
 * one of them, or one that holds it, is enough. An action on an agent names
 * who the person is to its workspace and to the agent itself.
 */
export type Needs = { readonly [K in RelationKind]?: RelationTo<K> };

/**
 * How the policy judges one action. An action judged by none of `scope`,
 * `sharedScope`, `needs` or `judged` is refused.
 */
type ActionRule = {
  /**
   * The session scope it needs. Each scope names one action: the edge
   * records a refusal of that scope under it.
   */
  scope?: SessionScope;
  /** A scope it needs without being the action that scope names. */
  sharedScope?: SessionScope;
  /** Who may do it. An API key has no relation, whatever its scopes. */
  needs?: Needs;
  /** Judged by its own lines of the policy, not by a scope or a relation. */
  judged?:
    | "share"
    | "workspace_read"
    | "reenable"
    | "agent_read"
    | "conversation";
  /** What an admin may do on a session outside its share, given a reason. */
  outOfShare?: true;
  /** Of the sessions, only a frozen one, so a relation alone does not settle it. */
  frozenOnly?: true;
  /** Recorded when allowed, besides every action with needs or a conversation's. */
  recordAllowed?: true;
  /**
   * An ordinary allow of it changes nothing, so the same one again within
   * the hour is counted on one row. Left out, every allow has its own row.
   */
  readOnly?: true;
};

// One row per action, so adding an action is adding its row.
const ACTION_RULES: Record<AuthorizationAction, ActionRule> = {
  "workspace.read": { judged: "workspace_read", readOnly: true },
  "workspace.manage": { needs: { workspace: "admin" } },
  "workspace.emergency_stop": { needs: { workspace: "admin" } },
  "audit_retention.manage": { needs: { workspace: "primary_owner" } },
  "audit_log.read": { needs: { workspace: "admin" } },
  "member.manage": { needs: { workspace: "admin" } },
  "team.manage": { needs: { workspace: "admin" } },
  "api_key.manage": { needs: { workspace: "admin", agent: "manager" } },
  "api_key.manage_own": { needs: { workspace: "member" } },
  "account.link": { needs: { workspace: "member" } },
  "agent.create": { needs: { workspace: "member" } },
  // Judged by who is inside the agent rather than by role, and an ordinary
  // allow when allowed: they change nothing.
  "agent.read": { judged: "agent_read", readOnly: true },
  "agent.settings_read": { judged: "agent_read", readOnly: true },
  "agent.manage": { needs: { workspace: "admin", agent: "manager" } },
  "agent.emergency_stop": {
    needs: { workspace: "admin", agent: "team_member" },
  },
  "agent.admin.manage": { needs: { workspace: "admin", agent: "manager" } },
  "agent.ownerless.manage": { needs: { workspace: "admin" } },
  "agent.usage.manage": { needs: { workspace: "admin", agent: "manager" } },
  "agent.budget_read": { needs: { workspace: "admin", agent: "team_member" } },
  "agent.budget.manage": { needs: { workspace: "admin" } },
  "api_connection.manage": { needs: { workspace: "admin" } },
  "binding.manage": { needs: { workspace: "admin", agent: "manager" } },
  // The workspace's admins approve only where they manage the agent.
  "binding.approve": { needs: { agent: "manager" } },
  "binding.reenable": { judged: "reenable", recordAllowed: true },
  // Making a routine and stopping it are judged as a start in its channel;
  // this turns one on again or deletes it, beside the one who made it.
  "routine.manage": {
    needs: { workspace: "admin", agent: "manager" },
    recordAllowed: true,
  },
  // The same people turn one on again; this alone is let through on Slack.
  "routine.resume": {
    needs: { workspace: "admin", agent: "manager" },
    recordAllowed: true,
  },
  "session.read": { scope: "sessions:read", readOnly: true },
  "session.submit": { scope: "sessions:write" },
  "session.approve": { scope: "sessions:approve", recordAllowed: true },
  "session.control": { scope: "sessions:control", outOfShare: true },
  "session.recover": { scope: "sessions:recover", outOfShare: true },
  "session.share": { judged: "share", recordAllowed: true },
  "session.rename": { sharedScope: "sessions:write" },
  "session.audit_read": {
    needs: { workspace: "primary_owner" },
    outOfShare: true,
  },
  "session.admin_list": { needs: { workspace: "admin" } },
  "audit_target.list": { needs: { workspace: "primary_owner" } },
  "audit_slack_text.manage": { needs: { workspace: "primary_owner" } },
  "session.cleanup_restore": { needs: { workspace: "admin" } },
  "conversation.hide": { needs: { workspace: "admin" } },
  "conversation.hide_request": { needs: { workspace: "member" } },
  "conversation.delete": { needs: { workspace: "primary_owner" } },
  "session.execution_revoke": { needs: { workspace: "admin" } },
  "session.admin_close_pull_requests": {
    needs: { workspace: "admin" },
    outOfShare: true,
    frozenOnly: true,
  },
  // Each judged on its own, so seeing a conversation never lets anyone write
  // to it. No role or scope grants them, so they stay out of the console's
  // permission list.
  "conversation.view": { judged: "conversation" },
  "conversation.post": { judged: "conversation" },
  "task.spawn": { judged: "conversation" },
  "usage.installation_read": { needs: { workspace: "admin" } },
  "usage.agent_read": { needs: { workspace: "admin", agent: "team_viewer" } },
  "usage.people_read": { needs: { workspace: "admin" } },
  "judgment.read": { needs: { workspace: "admin", agent: "team_member" } },
  // Opens the list; which turns are in it is conversation.view's.
  "conversation_turn.read": {
    needs: { workspace: "admin", agent: "team_viewer" },
  },
  "egress_denial.read": { needs: { workspace: "admin", agent: "team_member" } },
  "egress_access.read": { needs: { workspace: "admin", agent: "team_member" } },
  "launch_record.read": { needs: { workspace: "admin", agent: "team_member" } },
  "egress_destination.read": {
    needs: { workspace: "admin", agent: "team_member" },
  },
  "egress_request.create": { needs: { workspace: "admin", agent: "manager" } },
  "installation.settings.manage": { needs: { workspace: "admin" } },
  "login_method.manage": { needs: { workspace: "primary_owner" } },
  "session_cleanup.manage": { needs: { workspace: "primary_owner" } },
  "primary_owner.transfer": { needs: { workspace: "primary_owner" } },
  "achievement_rule.manage": { needs: { workspace: "admin" } },
  "achievement.review": { needs: { workspace: "admin", agent: "team_member" } },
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

/** Who may do the action; undefined where its scope or its own lines say. */
export const needsOf = (action: AuthorizationAction): Needs | undefined =>
  ACTION_RULES[action].needs;

/**
 * Who a member of a role is to the workspace. The primary owner is an admin
 * named on the workspace itself, never someone the role alone makes.
 */
export const workspaceRelation = (role: string, primaryOwner: boolean) =>
  primaryOwner && relationHolds("workspace", role, "admin")
    ? "primary_owner"
    : role;

/** The actions settled by who the person is, not by a scope or a place. */
export const RELATION_ACTIONS = actionsWhere(
  (rule) => rule.needs !== undefined,
);
export const OUT_OF_SHARE_ACTIONS = actionsWhere(
  (rule) => rule.outOfShare === true,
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
    rule.needs !== undefined ||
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

/** Whether the policy has a way to judge the action at all. */
export function judgedAction(action: AuthorizationAction): boolean {
  const rule = ACTION_RULES[action];
  return (
    scopeOf(action) !== undefined ||
    rule.needs !== undefined ||
    rule.judged !== undefined
  );
}
