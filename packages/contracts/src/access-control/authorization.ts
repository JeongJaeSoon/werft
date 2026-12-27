import { z } from "zod";

import {
  agentIdSchema,
  installationIdSchema,
  opaqueIdSchema,
  ownerScopeSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";

// ---------------------------------------------------------------------------
// Scopes and roles
// ---------------------------------------------------------------------------

// API keys and users share this scope vocabulary; users derive it from a role
// so one ceiling check covers both authentication paths.
export const SESSION_SCOPE_VALUES = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
  "sessions:recover",
] as const;
export const sessionScopeSchema = z.enum(SESSION_SCOPE_VALUES);

export const WORKSPACE_ROLE_VALUES = ["owner", "member"] as const;
export const workspaceRoleSchema = z.enum(WORKSPACE_ROLE_VALUES);
/** The roles that manage the workspace and everything in it. */
export const WORKSPACE_MANAGER_ROLES = [
  "owner",
] as const satisfies readonly (typeof WORKSPACE_ROLE_VALUES)[number][];
export function isWorkspaceManager(role: string | null | undefined): boolean {
  return WORKSPACE_MANAGER_ROLES.some((manager) => manager === role);
}

export type SessionScope = z.infer<typeof sessionScopeSchema>;
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

// An owner gets everything; a member everything but recovery.
const MEMBER_SCOPES = SESSION_SCOPE_VALUES.filter(
  (scope) => scope !== "sessions:recover",
);

export function scopesForRole(role: WorkspaceRole): readonly SessionScope[] {
  return role === "owner" ? SESSION_SCOPE_VALUES : MEMBER_SCOPES;
}

/**
 * The scopes in `held` that `ceiling` does not allow. Every schema that
 * carries a scope list next to the thing that bounds it — a role, a
 * principal — checks itself with this, so no response can describe an
 * authority its own ceiling refuses.
 */
export function scopesExceeding(
  held: readonly SessionScope[],
  ceiling: readonly SessionScope[],
): SessionScope[] {
  const allowed = new Set(ceiling);
  return held.filter((scope) => !allowed.has(scope));
}

// ---------------------------------------------------------------------------
// Principal and authorization context
// ---------------------------------------------------------------------------

export const PRINCIPAL_KIND_VALUES = [
  "api_key",
  "user",
  "installation",
] as const;
export const principalKindSchema = z.enum(PRINCIPAL_KIND_VALUES);

/**
 * A chat installation's ceiling. Recovery is an operator power and a chat
 * app is not an operator, so it is not in the vocabulary an installation
 * can even name.
 */
export const INSTALLATION_SESSION_SCOPE_VALUES = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
] as const;
export const installationSessionScopeSchema = z.enum(
  INSTALLATION_SESSION_SCOPE_VALUES,
);

/**
 * Just enough to name who is acting; the full principal carries the ceiling.
 * The id is uncapped because each kind mints its own: a legacy api key is
 * named by the owner partition, which is unconstrained `text`. A ref narrower
 * than the thing it names would reject an existing tenant outright.
 */
export const principalRefSchema = z
  .object({ kind: principalKindSchema, id: z.string().min(1) })
  .strict();

export const principalSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("api_key"),
        // Uncapped for the reason principalRefSchema gives.
        id: z.string().min(1),
        owner_id: ownerScopeSchema,
        // Legacy keys predate workspaces and are not backfilled into one.
        workspace_id: workspaceIdSchema.nullable(),
        scopes: z.array(sessionScopeSchema),
      })
      .strict(),
    z
      .object({
        kind: z.literal("user"),
        id: userIdSchema,
        workspace_id: workspaceIdSchema,
        role: workspaceRoleSchema,
        scopes: z.array(sessionScopeSchema),
      })
      .strict(),
    // A signed chat webhook carries no bearer key, so what authenticated is
    // the installation, not the person who typed. The human stays
    // the actor: the app's authority is never inherited by them, and theirs is
    // never lent to the app. A Slack user with no internal mapping still
    // produces a representable context — it simply has no `actor_user_id`, and
    // admission fails on identity rather than on a malformed principal.
    z
      .object({
        kind: z.literal("installation"),
        id: installationIdSchema,
        /** The workspace's server-issued service owner, never the chat team id. */
        owner_id: ownerScopeSchema,
        workspace_id: workspaceIdSchema,
        scopes: z.array(installationSessionScopeSchema),
      })
      .strict(),
  ])
  .superRefine((principal, ctx) => {
    if (principal.kind !== "user") return;
    // The role is the ceiling, not a label beside it: a membership may hand a
    // user fewer scopes than the role allows, never more. Without this a
    // `member` row carrying `sessions:recover` would walk straight into
    // admin-only recovery.
    for (const scope of scopesExceeding(
      principal.scopes,
      scopesForRole(principal.role),
    )) {
      ctx.addIssue({
        code: "custom",
        path: ["scopes"],
        message: `${principal.role} cannot hold ${scope}`,
      });
    }
  });

export type PrincipalRef = z.infer<typeof principalRefSchema>;
export type Principal = z.infer<typeof principalSchema>;

// ---------------------------------------------------------------------------
// Actors, resources and audiences
// ---------------------------------------------------------------------------

// The resource vocabulary the receipt target union and Grant share.
export const RESOURCE_KIND_VALUES = [
  "workspace",
  "session",
  "invite",
  "agent",
  "agent_release",
  "surface_binding",
  "session_link",
  "dispatch",
  "memory",
  "routine",
  "artifact",
  // A workspace MCP server; its id is the server's uuid.
  "mcp_server",
  // Receipt targets only: no action is granted on a key.
  "api_key",
  "team",
  // Receipt targets only: a stored extension bundle.
  "extension_bundle",
  // An agent's main conversation: a channel it is in, or a person's DM.
  "conversation",
  // A person whose audit targets were listed; no grant is made on one.
  "user",
] as const;
export const resourceKindSchema = z.enum(RESOURCE_KIND_VALUES);
export const resourceRefSchema = z
  .object({ kind: resourceKindSchema, id: z.string().min(1).max(512) })
  .strict();

export const AUTHORIZATION_ACTION_VALUES = [
  "workspace.read",
  "workspace.manage",
  // Stopping all of a workspace's work at once, and turning it on again.
  "workspace.emergency_stop",
  "audit_retention.manage",
  // Listing and exporting the workspace's decision rows and receipts: each
  // read is itself on record.
  "audit_log.read",
  // Invites, roles, offboarding and taking over what a member leaves behind.
  "member.manage",
  // Making a team, deleting one, and adding one to an agent.
  "team.manage",
  // One team's name, who is in it and who of them manages it.
  "team.members.manage",
  // The Slack channel one team's agents announce themselves in.
  "team.channel.manage",
  // Issuing and revoking agent keys: on the workspace, any agent's; on an
  // agent, that agent's.
  "api_key.manage",
  // Issuing and revoking the caller's own personal keys.
  "api_key.manage_own",
  // Linking and unlinking the caller's own account on another service.
  "account.link",
  // Any member may create an agent and becomes its admin.
  "agent.create",
  // An agent's information (name, slug, description, managing team, status,
  // active release id): its list row. On the workspace, listing at all.
  "agent.read",
  // An agent's settings (card, versions, releases, admins, credential bindings,
  // GitHub, Slack) read without changing them.
  "agent.settings_read",
  "agent.manage",
  // Stopping all of an agent's work at once.
  "agent.emergency_stop",
  // Turning a stopped agent on again.
  "agent.emergency_resume",
  "agent.admin.manage",
  // The workspace's agents no one administers, and naming an admin of one:
  // the workspace's admins.
  "agent.ownerless.manage",
  // Who may use an agent: its scope and teams.
  "agent.usage.manage",
  // An agent's monthly budget limit and this month's account: read by the
  // workspace's managers and the agent's admins, set by the managers alone.
  "agent.budget_read",
  "agent.budget.manage",
  "api_connection.manage",
  "binding.manage",
  "binding.approve",
  // Turning an emergency-stopped private channel on again as one of its
  // members now; a manager's way is binding.manage.
  "binding.reenable",
  "routine.manage",
  // Pausing a routine, and ending a watch or a follow-up someone else asked for.
  "routine.pause",
  // Turning a paused routine on again, the one routine move Slack may make.
  "routine.resume",
  "session.read",
  "session.submit",
  "session.approve",
  "session.control",
  "session.recover",
  // Changing who sees a session: its creator, or for a key's session the
  // workspace's managers and the agent's admins.
  "session.share",
  // Renaming a session: whoever answers its requests and nobody
  // who only sees it through its share.
  "session.rename",
  // Reading a session outside its share, read-only and with a reason.
  "session.audit_read",
  // Every session's metadata, none of its content.
  "session.admin_list",
  // One person's conversations and sessions an audit read can open, none of
  // their content. The primary owner's alone.
  "audit_target.list",
  // Whether audit reads leave out what people wrote in Slack.
  "audit_slack_text.manage",
  // Bringing back, as it was, a session the cleanup of unused sessions hid.
  "session.cleanup_restore",
  // Hiding a conversation with its sessions, stopping what runs in them, and
  // bringing it back. Which ones an admin finds is judged for each: it opens
  // no content.
  "conversation.hide",
  // Asking the admins to hide a conversation one started.
  "conversation.hide_request",
  // Deleting a hidden conversation, and hiding or bringing back one nobody
  // else may. The primary owner's alone.
  "conversation.delete",
  // Revoking and restoring any session's execution Grant by its id, share
  // and private channel aside: it stops the run and opens no content.
  "session.execution_revoke",
  // Closing a frozen session's open pull requests; it opens no content.
  "session.admin_close_pull_requests",
  // A conversation's topics, threads, summary and turns.
  "conversation.view",
  // A new topic or a thread reply from the web, posted under the person.
  "conversation.post",
  // Starting a task from a conversation.
  "task.spawn",
  // Figures summed over every owner: GET /v1/limits and the installation
  // usage summary (the workspace's admins).
  "usage.installation_read",
  // One agent's summed usage: its workspace's managers and its admins,
  // recorded under its own name rather than agent.manage.
  "usage.agent_read",
  // What each person's own conversation calls cost, no text: the workspace's
  // admins for all of it, an agent's admins for that agent's share.
  // Apart from installation_read so its readers can move alone.
  "usage.people_read",
  // One agent's M1 judgment records in its Slack channels: its workspace's
  // managers and its admins, private channels' included.
  "judgment.read",
  // One agent's conversation turns, no text: the same readers as judgment.read,
  // every place's turns alike.
  "conversation_turn.read",
  // Destinations the egress proxy refused an agent's sessions: the same
  // readers as judgment.read.
  "egress_denial.read",
  // Addresses an agent's sessions reached outside, allowed: the same readers.
  "egress_access.read",
  // How an agent's workers were launched, one record each: the same readers.
  "launch_record.read",
  // The allowed addresses that apply to one agent, read only: the same
  // readers as egress_denial.read. Changing them stays workspace.manage.
  "egress_destination.read",
  // Asking owners and admins to allow an address one agent was refused: the
  // same people as egress_denial.read. Deciding stays workspace.manage.
  "egress_request.create",
  // The installation's connections, repositories and remote MCP servers,
  // and the settings document that exports and imports them.
  "installation.settings.manage",
  // How people sign in: login providers, closing password sign-in and the
  // emergency login. The primary owner's alone.
  "login_method.manage",
  // Turning on the cleanup of unused sessions and its period: it deletes what
  // an audit would read, so it is the primary owner's alone.
  "session_cleanup.manage",
  // Hand the primary owner role to another admin: its holder alone.
  "primary_owner.transfer",
  // Achievement categories, types, rules and the judge settings.
  "achievement_rule.manage",
  // Confirming or rejecting an achievement: managers and its agent's admins.
  "achievement.review",
  "memory.read",
  "memory.write",
  "artifact.read",
  "delivery.send",
  // A run's call to a workspace MCP server, and which connection it uses.
  "mcp.use",
] as const;
export const authorizationActionSchema = z.enum(AUTHORIZATION_ACTION_VALUES);

export type ResourceKind = z.infer<typeof resourceKindSchema>;
export type AuthorizationAction = z.infer<typeof authorizationActionSchema>;

// ---------------------------------------------------------------------------
// Actor provenance
// ---------------------------------------------------------------------------

/** What `receipts.actor` stores: the principal plus the human behind it. */
export const receiptActorSchema = z
  .object({
    principal: principalRefSchema,
    actor_user_id: userIdSchema.nullable(),
    agent_id: agentIdSchema.nullable(),
  })
  .strict()
  .superRefine((actor, ctx) => {
    // A receipt is the audit record. A user principal acting as itself is
    // what the context already enforces; a receipt saying otherwise would be
    // provenance that contradicts the request it describes.
    if (
      actor.principal.kind === "user" &&
      actor.actor_user_id !== actor.principal.id
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["actor_user_id"],
        message: "a user principal acts as itself",
      });
    }
  });

export type ReceiptActor = z.infer<typeof receiptActorSchema>;

// ---------------------------------------------------------------------------
// The authorize() decision
// ---------------------------------------------------------------------------

/** The partition every existing store reads and writes under. */
export function ownerScopeOf(principal: Principal): string {
  return principal.kind === "user"
    ? principal.workspace_id
    : principal.owner_id;
}

/** The kinds of reason an audit read is made for. */
export const AUDIT_READ_CATEGORY_VALUES = [
  "security_incident",
  "legal_request",
  "subject_request",
  "incident_support",
  "other",
] as const;

export const SLACK_USER_KIND_VALUES = ["member", "guest", "external"] as const;
export const slackUserKindSchema = z.enum(SLACK_USER_KIND_VALUES);

/** Who wrote a text an audit read shows; `unconfirmed` when Slack did not say. */
export const auditAuthorKindSchema = z.enum([
  ...SLACK_USER_KIND_VALUES,
  "unconfirmed",
]);
export type AuditAuthorKind = z.infer<typeof auditAuthorKindSchema>;

/**
 * The fields of a Slack user object the decision reads.
 * Not strict: Slack sends many more, and they are dropped.
 */
export const slackUserSchema = z.object({
  id: opaqueIdSchema,
  team_id: opaqueIdSchema,
  is_restricted: z.boolean().optional(),
  is_ultra_restricted: z.boolean().optional(),
  is_stranger: z.boolean().optional(),
  is_external: z.boolean().optional(),
  is_bot: z.boolean().optional(),
  /** A deleted or deactivated account. */
  deleted: z.boolean().optional(),
});

/**
 * Who a Slack user is to the workspace that installed the app in
 * `installedTeamId`. A Slack Connect user is not a guest — `is_restricted`
 * stays false for them — so they are told apart first, by the flags Slack
 * sets on strangers and by a team that is not the install's.
 */
export function slackUserKindOf(
  user: z.infer<typeof slackUserSchema>,
  installedTeamId: string,
): SlackUserKind {
  if (user.is_stranger || user.is_external || user.team_id !== installedTeamId)
    return "external";
  if (user.is_restricted || user.is_ultra_restricted) return "guest";
  return "member";
}

export type SlackUserKind = z.infer<typeof slackUserKindSchema>;
export type SlackUser = z.infer<typeof slackUserSchema>;
