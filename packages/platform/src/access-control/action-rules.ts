import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  actionAppliesTo,
  type Principal,
  type RelationKind,
  type RelationTo,
  relationHolds,
  type SessionScope,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";

/**
 * The relations an action asks for, by the kind of resource they are to: any
 * one of them, or one that holds it, is enough. An action on an agent names
 * who the person is to its workspace and to the agent itself.
 */
export type Needs = { readonly [K in RelationKind]?: RelationTo<K> };

/** How the policy judges one action. */
type Rule = {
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
  /** What an owner may do on a session outside its share, given a reason. */
  outOfShare?: true;
  /** Refused to one whom the session's share lets only read it. */
  viewOnlyRefused?: true;
  /** Of the sessions, only a frozen one, so a relation alone does not settle it. */
  frozenOnly?: true;
  /**
   * Refused to a guest and another organization's person, whatever relation
   * they hold; with `or_owner`, save an owner of the workspace.
   */
  membersOnly?: true | "or_owner";
  /** Recorded when allowed, besides every action with needs or a conversation's. */
  recordAllowed?: true;
  /**
   * An ordinary allow of it changes nothing, so the same one again within
   * the hour is counted on one row. Left out, every allow has its own row.
   */
  readOnly?: true;
};
/** Every action names at least one way to judge it. */
type ActionRule = Rule &
  (
    | Required<Pick<Rule, "scope">>
    | Required<Pick<Rule, "sharedScope">>
    | Required<Pick<Rule, "needs">>
    | Required<Pick<Rule, "judged">>
  );

// One row per action, so adding an action is adding its row.
const ACTION_RULES: Record<AuthorizationAction, ActionRule> = {
  "workspace.read": { judged: "workspace_read", readOnly: true },
  "workspace.manage": { needs: { workspace: "owner" } },
  "workspace.emergency_stop": { needs: { workspace: "owner" } },
  "audit_retention.manage": { needs: { workspace: "primary_owner" } },
  "audit_log.read": { needs: { workspace: "owner" } },
  "member.manage": { needs: { workspace: "owner" } },
  "team.manage": { needs: { workspace: "owner" } },
  "team.members.manage": { needs: { workspace: "owner", team: "manager" } },
  "team.channel.manage": { needs: { workspace: "owner", team: "member" } },
  "api_key.manage": { needs: { workspace: "owner", agent: "manager" } },
  "api_key.manage_own": { needs: { workspace: "member" } },
  "account.link": { needs: { workspace: "member" } },
  "agent.create": { needs: { workspace: "member" } },
  // Judged by who is inside the agent rather than by role, and an ordinary
  // allow when allowed: they change nothing.
  "agent.read": { judged: "agent_read", readOnly: true },
  "agent.settings_read": { judged: "agent_read", readOnly: true },
  "agent.manage": { needs: { workspace: "owner", agent: "manager" } },
  "agent.emergency_stop": {
    needs: { workspace: "owner", agent: "team_member" },
  },
  // Stopping is for more people than undoing a stop.
  "agent.emergency_resume": { needs: { workspace: "owner", agent: "manager" } },
  "agent.managers.manage": { needs: { workspace: "owner", agent: "manager" } },
  "agent.without_manager.assign": { needs: { workspace: "owner" } },
  "agent.usage.manage": { needs: { workspace: "owner", agent: "manager" } },
  "agent.budget_read": { needs: { workspace: "owner", agent: "team_member" } },
  "agent.budget.manage": { needs: { workspace: "owner" } },
  "api_connection.manage": { needs: { workspace: "owner" } },
  "binding.manage": { needs: { workspace: "owner", agent: "manager" } },
  // The workspace's owners approve only where they manage the agent.
  "binding.approve": { needs: { agent: "manager" } },
  "binding.reenable": { judged: "reenable", recordAllowed: true },
  // Making a routine is judged as a start in its channel, which also pauses
  // it; this deletes it, beside the one who made it.
  "routine.manage": {
    needs: { workspace: "owner", agent: "manager" },
    recordAllowed: true,
  },
  "routine.pause": {
    needs: { workspace: "owner", agent: "team_member" },
    recordAllowed: true,
  },
  // Who manages it turns one on again; this alone is let through on Slack.
  "routine.resume": {
    needs: { workspace: "owner", agent: "manager" },
    recordAllowed: true,
  },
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
    needs: { workspace: "primary_owner" },
    outOfShare: true,
  },
  "session.workspace_list": { needs: { workspace: "owner" } },
  "audit_target.list": { needs: { workspace: "primary_owner" } },
  "audit_slack_text.manage": { needs: { workspace: "primary_owner" } },
  "session.cleanup_restore": { needs: { workspace: "owner" } },
  "conversation.hide": { needs: { workspace: "member" } },
  "conversation.delete": { needs: { workspace: "owner" } },
  "session.execution_revoke": { needs: { workspace: "owner" } },
  "session.close_pull_requests": {
    needs: { workspace: "owner" },
    outOfShare: true,
    frozenOnly: true,
  },
  // Each judged on its own, so seeing a conversation never lets anyone write
  // to it. No role or scope grants them, so they stay out of the console's
  // permission list.
  "conversation.view": { judged: "conversation" },
  "conversation.post": { judged: "conversation" },
  "task.spawn": { judged: "conversation" },
  "usage.installation_read": { needs: { workspace: "owner" } },
  "usage.agent_read": { needs: { workspace: "owner", agent: "team_member" } },
  "usage.people_read": { needs: { workspace: "owner" } },
  "judgment.read": { needs: { workspace: "owner", agent: "team_member" } },
  // Opens the list; which turns are in it is conversation.view's.
  "conversation_turn.read": {
    needs: { workspace: "owner", agent: "team_member" },
  },
  // An owner reads them whoever they are: someone has to decide the requests.
  "egress_denial.read": {
    needs: { workspace: "owner", agent: "team_member" },
    membersOnly: "or_owner",
  },
  "egress_access.read": {
    needs: { workspace: "owner", agent: "team_member" },
    membersOnly: "or_owner",
  },
  "launch_record.read": { needs: { workspace: "owner", agent: "team_member" } },
  "egress_destination.read": {
    needs: { workspace: "owner", agent: "team_member" },
  },
  "egress_request.create": {
    needs: { workspace: "owner", agent: "manager" },
    membersOnly: true,
  },
  "installation.settings.manage": { needs: { workspace: "owner" } },
  "login_method.manage": { needs: { workspace: "primary_owner" } },
  "session_cleanup.manage": { needs: { workspace: "primary_owner" } },
  "primary_owner.transfer": { needs: { workspace: "primary_owner" } },
  "achievement_rule.manage": { needs: { workspace: "owner" } },
  "achievement.review": { needs: { workspace: "owner", agent: "team_member" } },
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
 * Who a member of a role is to the workspace. The primary owner is an owner
 * named on the workspace itself, never someone the role alone makes.
 */
export const workspaceRelation = (role: string, primaryOwner: boolean) =>
  primaryOwner && relationHolds("workspace", role, "owner")
    ? "primary_owner"
    : role;

/** The actions settled by who the person is, not by a scope or a place. */
export const RELATION_ACTIONS = actionsWhere(
  (rule) => rule.needs !== undefined,
);
export const OUT_OF_SHARE_ACTIONS = actionsWhere(
  (rule) => rule.outOfShare === true,
);
export const VIEW_ONLY_REFUSED_ACTIONS = actionsWhere(
  (rule) => rule.viewOnlyRefused === true,
);
export const FROZEN_ONLY_ACTIONS = actionsWhere(
  (rule) => rule.frozenOnly === true,
);
/** Who of those who are no member an action is closed to; undefined for none. */
export const membersOnlyOf = (action: AuthorizationAction) =>
  ACTION_RULES[action].membersOnly;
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

/**
 * Whether an action settled by a relation names a change. Its allow on a
 * request that only reads is the right to open that screen, not a change that
 * was made; the actions named for a read or a list are kept as what they say.
 */
export function namesChange(action: AuthorizationAction): boolean {
  return RELATION_ACTIONS.has(action) && !/(read|list)$/.test(action);
}

function within(
  scopes: readonly SessionScope[],
  role: WorkspaceRole,
): SessionScope[] {
  const ceiling = new Set(scopesForRole(role));
  return scopes.filter((scope) => ceiling.has(scope));
}

/** The caller's scopes, as far as the role of the person behind it goes now. */
export function authorityScopes(reading: {
  principal: Principal;
  keyCreator?: { role: WorkspaceRole };
}): SessionScope[] {
  const { principal, keyCreator } = reading;
  if (principal.kind === "user")
    return within(principal.scopes, principal.role);
  if (keyCreator) return within(principal.scopes, keyCreator.role);
  return [...principal.scopes];
}

/**
 * The actions a person may take on an agent or a team, by their role in the
 * workspace and what they are to that agent or team: what a screen offers,
 * never what lets an act through.
 */
export const actionsHeld = <K extends "agent" | "team">(
  kind: K,
  role: string,
  relation: string | null,
): AuthorizationAction[] =>
  AUTHORIZATION_ACTION_VALUES.filter((action) => {
    const needs = needsOf(action);
    if (needs === undefined || !actionAppliesTo(action, kind)) return false;
    const needed = needs[kind] as RelationTo<K> | undefined;
    return (
      (needs.workspace !== undefined &&
        relationHolds("workspace", role, needs.workspace)) ||
      (needed !== undefined && relationHolds(kind, relation, needed))
    );
  });
