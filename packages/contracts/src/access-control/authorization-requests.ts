import { z } from "zod";

import { toolNameSchema } from "../agents/agents.ts";
import {
  surfaceCeilingSchema,
  surfaceChannelKindSchema,
  surfaceKindSchema,
} from "../agents/surfaces.ts";
import {
  agentIdSchema,
  agentReleaseIdSchema,
  attemptIdSchema,
  grantIdSchema,
  INT4_MAX,
  opaqueIdSchema,
  ownerScopeSchema,
  requestIdSchema,
  revisionSchema,
  sessionIdSchema,
  surfaceBindingIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import {
  AUDIT_READ_CATEGORY_VALUES,
  type AuthorizationAction,
  authorizationActionSchema,
  INSTALLATION_SESSION_SCOPE_VALUES,
  principalRefSchema,
  principalSchema,
  type ResourceKind,
  resourceKindSchema,
  resourceRefSchema,
  scopesExceeding,
  sessionScopeSchema,
  slackUserKindSchema,
} from "./authorization.ts";

// What the server asks and decides about an authorization; no API answer
// carries these. Apart from authorization.ts so a browser that only reads
// answers does not download them.

export const ACTOR_KIND_VALUES = ["user", "service"] as const;
export const actorKindSchema = z.enum(ACTOR_KIND_VALUES);
export const actorRefSchema = z
  .object({ kind: actorKindSchema, id: opaqueIdSchema })
  .strict();
// Where a field means one or the other and swapping them would move
// authority, name which one it is rather than accept either.
export const humanActorSchema = actorRefSchema.extend({
  kind: z.literal("user"),
});
export const serviceActorSchema = actorRefSchema.extend({
  kind: z.literal("service"),
});

/**
 * What every route hands to a domain service.
 *
 * `owner_scope` is alpha's partition key: every legacy consumer authorizes on
 * it alone, so an API key request keeps behaving exactly as it did before
 * workspaces existed.
 */
export const authorizationContextSchema = z
  .object({
    principal: principalRefSchema,
    /** The human behind the request when the principal is not itself one. */
    actor_user_id: userIdSchema.optional(),
    /**
     * The installation or app carrying the request. It lends no authority of
     * its own; a grant match compares it, so a context assembled without it
     * cannot ask about a grant that names one.
     */
    service_principal: serviceActorSchema.optional(),
    owner_scope: ownerScopeSchema,
    workspace_id: workspaceIdSchema.optional(),
    /** The ceiling carried with the context, never re-derived downstream. */
    scopes: z.array(sessionScopeSchema),
  })
  .strict()
  .superRefine((ctx_, ctx) => {
    // Middleware assembles a context by hand, so the relationships between
    // its parts are stated here. What a schema cannot check is whether the
    // user really belongs to that workspace or whether the scopes match their
    // role — the context carries no role, and membership is a row. It can
    // check that the parts agree with each other, which is
    // what stops a hand-built context from authorizing against another
    // tenant's partition.
    if (ctx_.principal.kind === "installation") {
      // What this cannot reach: whether `owner_scope` and `workspace_id` are
      // the ones the authenticated installation actually belongs to. Unlike a
      // user — whose partition IS its workspace, so the two must agree — an
      // installation's owner is a separate service owner, and no relation
      // between the three is checkable from the context alone. Closing it
      // means carrying the whole principal here instead of a ref, which is a
      // different contract from this schema.
      //
      // What authenticated is also what acts for the human, so a context
      // claiming installation A must not match grants naming service B.
      if (ctx_.service_principal?.id !== ctx_.principal.id) {
        ctx.addIssue({
          code: "custom",
          path: ["service_principal"],
          message: "an installation is its own service principal",
        });
      }
      if (ctx_.workspace_id === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["workspace_id"],
          message: "an installation always has a workspace",
        });
      }
      // The context's `scopes` is the general vocabulary, so the ceiling
      // `principalSchema` puts on an installation has to be repeated where a
      // context is validated directly — otherwise middleware hands a chat app
      // operator-only recovery and nothing objects.
      for (const scope of scopesExceeding(
        ctx_.scopes,
        INSTALLATION_SESSION_SCOPE_VALUES,
      )) {
        ctx.addIssue({
          code: "custom",
          path: ["scopes"],
          message: `an installation cannot hold ${scope}`,
        });
      }
      return;
    }
    if (ctx_.principal.kind !== "user") return;
    if (ctx_.actor_user_id !== ctx_.principal.id) {
      ctx.addIssue({
        code: "custom",
        path: ["actor_user_id"],
        message: "a user principal acts as itself",
      });
    }
    if (ctx_.workspace_id === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["workspace_id"],
        message: "a user principal always has a workspace",
      });
      return;
    }
    if (ctx_.owner_scope !== ctx_.workspace_id) {
      ctx.addIssue({
        code: "custom",
        path: ["owner_scope"],
        message: "a user's owner partition is their workspace",
      });
    }
  });

export type AuthorizationContext = z.infer<typeof authorizationContextSchema>;

export const AUDIENCE_KIND_VALUES = [
  "workspace",
  "surface_binding",
  "session_link",
  "session",
] as const;
export const audienceKindSchema = z.enum(AUDIENCE_KIND_VALUES);
export const audienceRefSchema = z
  .object({ kind: audienceKindSchema, id: z.string().min(1).max(512) })
  .strict();

// Ported from Kollegium v1 `core/src/schema.ts`: an action can only ever be
// granted on a resource type it makes sense for, so a `session.read` grant
// cannot be widened into workspace-wide reads by swapping the resource.
const ACTION_RESOURCE_KINDS: Record<
  AuthorizationAction,
  ReadonlySet<ResourceKind>
> = {
  "workspace.read": new Set(["workspace"]),
  "workspace.manage": new Set(["workspace"]),
  "workspace.emergency_stop": new Set(["workspace"]),
  "audit_retention.manage": new Set(["workspace"]),
  "audit_log.read": new Set(["workspace"]),
  "member.manage": new Set(["workspace", "session"]),
  "team.manage": new Set(["workspace"]),
  "api_key.manage": new Set(["workspace", "agent"]),
  "api_key.manage_own": new Set(["workspace"]),
  "account.link": new Set(["workspace"]),
  "agent.create": new Set(["workspace"]),
  "agent.read": new Set(["workspace", "agent"]),
  "agent.settings_read": new Set(["agent"]),
  "agent.manage": new Set(["workspace", "agent"]),
  "agent.emergency_stop": new Set(["agent"]),
  "agent.admin.manage": new Set(["agent"]),
  "agent.ownerless.manage": new Set(["workspace"]),
  "agent.usage.manage": new Set(["agent"]),
  "agent.budget_read": new Set(["agent", "workspace"]),
  // On the workspace: a budget given with a new agent.
  "agent.budget.manage": new Set(["workspace", "agent"]),
  "api_connection.manage": new Set(["workspace"]),
  "binding.manage": new Set(["workspace", "agent", "surface_binding"]),
  "binding.approve": new Set(["workspace", "agent", "surface_binding"]),
  "binding.reenable": new Set(["surface_binding"]),
  "routine.manage": new Set(["workspace", "agent", "routine"]),
  "routine.resume": new Set(["agent"]),
  "session.read": new Set(["session", "session_link"]),
  "session.submit": new Set(["session", "session_link", "surface_binding"]),
  "session.approve": new Set(["session", "session_link"]),
  "session.control": new Set(["session", "session_link"]),
  "session.recover": new Set(["session"]),
  "session.share": new Set(["session"]),
  "session.rename": new Set(["session"]),
  "session.audit_read": new Set(["session", "conversation"]),
  "session.admin_list": new Set(["workspace"]),
  "audit_target.list": new Set(["user"]),
  "audit_slack_text.manage": new Set(["workspace"]),
  "session.cleanup_restore": new Set(["workspace"]),
  "conversation.hide": new Set(["workspace"]),
  "conversation.hide_request": new Set(["workspace"]),
  "conversation.delete": new Set(["workspace"]),
  "session.execution_revoke": new Set(["workspace"]),
  "session.admin_close_pull_requests": new Set(["session"]),
  "conversation.view": new Set(["conversation"]),
  "conversation.post": new Set(["conversation"]),
  "task.spawn": new Set(["conversation"]),
  "usage.installation_read": new Set(["workspace"]),
  "usage.agent_read": new Set(["agent"]),
  "usage.people_read": new Set(["workspace", "agent"]),
  "judgment.read": new Set(["agent"]),
  "conversation_turn.read": new Set(["workspace", "agent"]),
  "egress_denial.read": new Set(["workspace", "agent"]),
  "egress_access.read": new Set(["workspace", "agent"]),
  "launch_record.read": new Set(["workspace", "agent"]),
  "egress_destination.read": new Set(["agent"]),
  "egress_request.create": new Set(["agent"]),
  "installation.settings.manage": new Set(["workspace"]),
  "login_method.manage": new Set(["workspace"]),
  "session_cleanup.manage": new Set(["workspace"]),
  "primary_owner.transfer": new Set(["workspace"]),
  "achievement_rule.manage": new Set(["workspace"]),
  "achievement.review": new Set(["agent"]),
  "memory.read": new Set(["workspace", "agent", "memory"]),
  "memory.write": new Set(["workspace", "agent", "memory"]),
  "artifact.read": new Set(["artifact", "session"]),
  "delivery.send": new Set(["session", "session_link", "surface_binding"]),
  "mcp.use": new Set(["mcp_server"]),
};

export function actionAppliesTo(
  action: AuthorizationAction,
  kind: ResourceKind,
): boolean {
  return ACTION_RESOURCE_KINDS[action]?.has(kind) ?? false;
}

// ---------------------------------------------------------------------------
// Grant
// ---------------------------------------------------------------------------

export const grantSchema = z
  .object({
    grant_id: grantIdSchema,
    workspace_id: workspaceIdSchema,
    actor: actorRefSchema,
    /** The installation or app acting for the actor; null for direct use. */
    service_principal: serviceActorSchema.nullable(),
    actions: z.array(authorizationActionSchema).min(1),
    resource: resourceRefSchema,
    audience: audienceRefSchema,
    /** Never widens the key scope; it can only narrow it. */
    scopes: z.array(sessionScopeSchema),
    revision: revisionSchema,
    revoked_at: timestampSchema.nullable(),
    expires_at: timestampSchema.nullable(),
  })
  .strict()
  .superRefine((grant, ctx) => {
    for (const action of grant.actions) {
      if (!ACTION_RESOURCE_KINDS[action].has(grant.resource.kind)) {
        ctx.addIssue({
          code: "custom",
          path: ["actions"],
          message: `${action} cannot grant access to ${grant.resource.kind}`,
        });
      }
    }
    // A grant stored under workspace A must not name workspace B as what it
    // covers: a grant match compares the request's workspace against
    // `workspace_id`, so an inconsistent row plus a request carrying those
    // same B references would otherwise match across the boundary.
    for (const field of ["resource", "audience"] as const) {
      const ref = grant[field];
      if (ref.kind === "workspace" && ref.id !== grant.workspace_id) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "a grant cannot name another workspace",
        });
      }
    }
  });

export type Grant = z.infer<typeof grantSchema>;

// ---------------------------------------------------------------------------
// The authorize() decision
// ---------------------------------------------------------------------------

export const AUTHORIZATION_OUTCOME_VALUES = [
  "allow",
  "deny",
  "redact",
  "require_approval",
] as const;
export const authorizationOutcomeSchema = z.enum(AUTHORIZATION_OUTCOME_VALUES);

export const RESTRICTED_BY_ADMIN_REASON = "restricted_by_admin";
export const AUTHORIZATION_REASON_VALUES = [
  "ok",
  "not_found",
  "unlinked",
  // An agent starting work with no person or key asking: there are no
  // autonomous runs, so this is always a refusal.
  "no_requester",
  "role",
  // A workspace admin denied the act to this person in the permission policy,
  // whatever their role holds.
  RESTRICTED_BY_ADMIN_REASON,
  "surface_ceiling",
  // A Slack press whose value names a session or a link other than the
  // ones of the message pressed: judged before the policy, kept as its deny.
  "surface_mismatch",
  // Asked for in a Slack channel another organization shares, where the
  // workspace's admins let no agent be called. Kept as the policy's deny too.
  "shared_channel_off",
  "agent_ceiling",
  // A private agent used by someone outside its teams, admins and managers.
  // A start is answered as a missing release instead.
  "agent_private",
  "caller_limited",
  "disabled",
  "stale_link",
  "credential_unbound",
  "guest_disabled",
  // Whether the person's linked Slack account is a guest's could not be asked
  // now, or Slack refuses the installed apps' tokens: held to the guest
  // setting until it is told.
  "slack_account_unconfirmed",
  "slack_account_unreadable",
  // An approval that is only for a member to give, whatever rights the
  // person asking holds.
  "member_approval_only",
  // An answer to work in a code channel, by someone not known to be in both
  // that channel and the one the work came from.
  "code_channel_only",
  // A choice that goes on past the call on an MCP server's side, by someone
  // who does not manage the account it would hold for.
  "lasting_choice",
  // A Slack Connect user from another organization, whatever the guest
  // setting says: they are no member of this workspace to link.
  "external_user",
  // An audit read, or a manager's action on a session outside its share,
  // that gave no reason.
  "justification_required",
  // An approval by the very key that started the session.
  "self_approval",
  // A key, a person's or an agent's, on a private_channel session: only
  // the channel's current members see it, and a key is no member. Answered
  // as not_found, so the session's existence stays hidden.
  "private_channel_key",
  // A session the cleanup of unused sessions hid or purged. Answered as
  // not_found; one who could have seen it is told when it was cleaned up.
  "cleaned_up",
  // Input, control, recovery or a rename by someone the session's share lets
  // only read it.
  "share_view_only",
  // A session hidden with its conversation by an admin. Answered as
  // not_found; one who could have seen it is told that an admin hid it.
  "conversation_hidden",
  // A member rule the store decides under its row locks, after the role
  // allowed the act: nobody turns off or demotes themselves; the last live
  // admin stays; the emergency admin stays an enabled admin; the primary
  // owner stays one too; a key holds no scope its issuer lacks.
  "self_protected",
  "last_admin",
  "emergency_admin",
  "primary_owner",
  "scope_not_grantable",
  // Access decisions.
  // A workspace rule refused, or the policy could not be read.
  "access_policy_denied",
  "access_policy_unavailable",
  // The requester's authentication basis is absent, or present and no
  // longer valid: a revoked or expired key, a changed link, a disabled user.
  "requester_unresolved",
  "requester_revoked",
  // An IdP group membership the decision needs is older than its max age.
  "membership_stale",
  "personal_scope_unavailable",
  "personal_connection_unavailable",
  "delivery_audience_outside",
  // A post to an archived channel, or to one whose listening is off.
  "conversation_archived",
  "listening_off",
  // binding.reenable: a channel that is no private one (a public channel,
  // the DM binding), a person Slack says is not in it now, and one Slack
  // could not be asked about.
  "not_private_channel",
  "not_channel_member",
  "channel_member_unconfirmed",
  // Fail-closed: a throw, a storage error, a malformed request or an
  // action/resource pair the policy has no rule for.
  "error",
] as const;
export const authorizationReasonSchema = z.enum(AUTHORIZATION_REASON_VALUES);

export const authorizationSurfaceSchema = z
  .object({
    kind: surfaceKindSchema,
    binding_id: surfaceBindingIdSchema.optional(),
    channel_kind: surfaceChannelKindSchema.optional(),
    slack_user_kind: slackUserKindSchema.optional(),
    // The channel's stored binding's ceiling. It can only narrow: a slack
    // request without one is refused.
    ceiling: surfaceCeilingSchema.optional(),
    // The agent whose Slack app received the input. An installation speaks
    // for that agent alone, so a slack request without one is refused.
    agent_id: agentIdSchema.optional(),
    channel_id: opaqueIdSchema.optional(),
    // The Slack bot user whose direct mention this is. It names no person:
    // the agent's allow list is read again instead of a linked account.
    slack_bot_user_id: opaqueIdSchema.optional(),
    // The routine whose run this is. It names no person and no bot: the
    // routine is read again, and its agent is who acts.
    routine_id: z.uuid().optional(),
    // No event of now: what one said earlier, judged again. Set by
    // `givenSubjectSchema`, and where a woken turn reads who asked.
    judged_again: z.literal(true).optional(),
  })
  .strict()
  .superRefine((surface, ctx) => {
    if (surface.kind === "slack") return;
    for (const key of [
      "slack_user_kind",
      "ceiling",
      "agent_id",
      "channel_id",
      "slack_bot_user_id",
      "routine_id",
      "judged_again",
    ] as const) {
      if (surface[key] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `only a slack surface carries ${key}`,
        });
      }
    }
  });

/**
 * Who is asking. The whole authenticated principal travels here rather than
 * a ref, so the policy judges the ceiling that authenticated instead of
 * one a caller restated. `null` is an autonomous run: no person or key
 * asked for it.
 */
export const authorizationSubjectSchema = z
  .object({
    principal: principalSchema.nullable(),
    actor_user_id: userIdSchema.optional(),
    linked_account: z
      .object({ id: opaqueIdSchema, revision: revisionSchema })
      .strict()
      .optional(),
    /** The agent acting for the requester, whose ceiling also applies. */
    agent: z
      .object({ agent_id: agentIdSchema, release_id: agentReleaseIdSchema })
      .strict()
      .optional(),
    surface: authorizationSurfaceSchema,
    justification: z.string().min(1).max(1000).optional(),
    /** An audit read's kind of reason and its record kept outside Werft. */
    justification_category: z.enum(AUDIT_READ_CATEGORY_VALUES).optional(),
    justification_reference: z.string().min(1).max(200).optional(),
    /**
     * The request changes nothing (an HTTP GET or HEAD) and takes no copy out
     * (an export). It decides nothing; it only tells the record apart from a
     * change under the same action.
     */
    read_only: z.literal(true).optional(),
  })
  .strict();

/**
 * The subject kept with an answer, read to judge its giver again as they
 * stand now. Their Slack event is over: its channel no longer stands in for
 * the member check, nor what it said of them for their linked accounts.
 */
export const givenSubjectSchema = authorizationSubjectSchema.transform(
  ({ surface: { channel_id: _clicked, ...surface }, ...subject }) => ({
    ...subject,
    surface:
      surface.kind === "slack"
        ? { ...surface, judged_again: true as const }
        : surface,
  }),
);

/**
 * What the action is on. `id` is null for something not yet identified: a
 * session about to be created, a list, or a receipt whose session the store
 * has not read yet. `owner_scope` is the partition the resource lives in;
 * a subject from another partition is told it does not exist.
 */
export const authorizationResourceSchema = z
  .object({
    kind: resourceKindSchema,
    id: z.string().min(1).max(512).nullable(),
    owner_scope: ownerScopeSchema,
    /**
     * The agent a resource not yet identified will belong to: a session about
     * to be created on one of its releases. A resource that exists is read
     * for its agent instead, never told.
     */
    agent_id: agentIdSchema.optional(),
    /**
     * The release that session is to run, so the decision sees the
     * credentials it names are still bound. A stored binding
     * is identified and still starts one.
     */
    release_id: agentReleaseIdSchema.optional(),
    /**
     * The session's turn an audit read of tool calls opens. It decides
     * nothing; the decision row keeps it.
     */
    turn_id: z.number().int().positive().max(INT4_MAX).optional(),
    /**
     * The push request a `session.approve` decides: on a private channel's
     * session, the channel's members decide a push whose requester left.
     */
    push_request_id: z.string().min(1).optional(),
    /**
     * The `session.submit`, or the `session.approve` asked in its place,
     * writes to GitHub, not only to the session.
     */
    github_write: z.literal(true).optional(),
    /**
     * The `session.submit` on a channel's binding changes how the agent works
     * there (a routine, its listening), which asks more of the person than
     * starting one session.
     */
    channel_change: z.literal(true).optional(),
    /**
     * What the act does to the session, where that is not its action's own: a
     * `session.control` that only stops the running turn, or pauses or ends
     * the session (`stop`), or a `session.submit` that is no message, as a
     * decision on a recovery.
     */
    session_act: z.enum(["interrupt", "stop", "control"]).optional(),
    /**
     * The `session.control` is an admin ending the session with a reason, and
     * not a pause, an interrupt or a resume.
     */
    admin_end: z.literal(true).optional(),
    /**
     * The permission or question request a `session.approve` answers: the
     * same rule as a push's, for a requester who left a private channel.
     */
    pending_request_id: requestIdSchema.optional(),
    /** The allow asked for is kept past the one call it answers. */
    lasting: z.literal(true).optional(),
    /**
     * Whose account at an MCP server the allow changes for good: only those
     * who manage that account may.
     */
    lasting_account: z
      .discriminatedUnion("owner", [
        z.object({ owner: z.literal("workspace") }).strict(),
        z.object({ owner: z.literal("agent") }).strict(),
        z.object({ owner: z.literal("user"), user_id: userIdSchema }).strict(),
      ])
      .optional(),
  })
  .strict()
  .superRefine((resource, ctx) => {
    for (const key of [
      "push_request_id",
      "pending_request_id",
      "github_write",
      "session_act",
      "admin_end",
    ] as const) {
      if (
        resource[key] !== undefined &&
        (resource.kind !== "session" || resource.id === null)
      ) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "decided on its session",
        });
      }
    }
    if (
      resource.push_request_id !== undefined &&
      resource.pending_request_id !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["pending_request_id"],
        message: "a decision answers one request",
      });
    }
    if (
      resource.lasting !== undefined &&
      resource.pending_request_id === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["lasting"],
        message: "only an answer to a request is kept",
      });
    }
    if (
      resource.lasting_account !== undefined &&
      resource.lasting === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["lasting_account"],
        message: "only a lasting allow names an account",
      });
    }
    for (const key of ["agent_id", "release_id"] as const) {
      if (key === "release_id" && resource.kind === "surface_binding") {
        continue;
      }
      if (resource[key] !== undefined && resource.id !== null) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "an identified resource is read for its agent",
        });
      }
    }
  });

// ---------------------------------------------------------------------------
// Access decisions: memory, MCP connection and answer delivery
// ---------------------------------------------------------------------------

export const ACCESS_AXIS_VALUES = ["memory", "mcp", "delivery"] as const;
export const accessAxisSchema = z.enum(ACCESS_AXIS_VALUES);
export type AccessAxis = z.infer<typeof accessAxisSchema>;

const ACCESS_AXIS_OF_ACTION = {
  "memory.read": "memory",
  "memory.write": "memory",
  "mcp.use": "mcp",
  "delivery.send": "delivery",
} as const satisfies Partial<Record<AuthorizationAction, AccessAxis>>;

/** The access axis an action decides, or null for every other action. */
export function accessAxisOf(action: AuthorizationAction): AccessAxis | null {
  return action in ACCESS_AXIS_OF_ACTION
    ? ACCESS_AXIS_OF_ACTION[action as keyof typeof ACCESS_AXIS_OF_ACTION]
    : null;
}

/**
 * Whose data or connection: a memory scope, and an MCP connection kind
 * (`agent` is the workspace's connection, `personal` the requester's own).
 * Who may see something is the other list, SESSION_SHARE_SCOPE_VALUES.
 */
export const TARGET_SCOPE_VALUES = [
  "session",
  "personal",
  "agent",
  "workspace",
] as const;
export const targetScopeSchema = z.enum(TARGET_SCOPE_VALUES);

const distinctScopes = z
  .array(targetScopeSchema)
  .min(1)
  .refine((scopes) => new Set(scopes).size === scopes.length, {
    message: "names each scope once",
  });

// The turn's public 1-based position in its session.
const accessTurnIdSchema = z.number().int().positive().max(INT4_MAX);

/**
 * What a decision on an access axis asks for. Server code fills the ids from
 * the authenticated run (relay token, lease, running turn), never from what
 * a caller sent. A delivery names no audience: the decision reads it from
 * the session's binding and delegation.
 */
export const accessAskSchema = z.discriminatedUnion("axis", [
  z
    .object({
      axis: z.literal("memory"),
      scopes: distinctScopes,
      session_id: sessionIdSchema,
      turn_id: accessTurnIdSchema,
    })
    .strict(),
  z
    .object({
      axis: z.literal("mcp"),
      server_id: z.uuid(),
      /** The server's own tool name; null for a request that is no call. */
      tool: toolNameSchema.nullable(),
      session_id: sessionIdSchema,
      turn_id: accessTurnIdSchema,
      attempt_id: attemptIdSchema,
    })
    .strict(),
  z
    .object({
      axis: z.literal("delivery"),
      session_id: sessionIdSchema,
      turn_id: accessTurnIdSchema,
    })
    .strict(),
]);

export const authorizationRequestSchema = z
  .object({
    subject: authorizationSubjectSchema,
    action: authorizationActionSchema,
    resource: authorizationResourceSchema,
    request_id: z.string().min(1).max(512),
    access: accessAskSchema.optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    const { access, resource } = request;
    if (access === undefined) return;
    if (access.axis !== accessAxisOf(request.action)) {
      ctx.addIssue({
        code: "custom",
        path: ["access", "axis"],
        message: `${request.action} does not decide ${access.axis} access`,
      });
      return;
    }
    // The resource and the ask name one thing; a mismatch would record a
    // decision about something other than what was used.
    const named =
      access.axis === "mcp"
        ? resource.kind === "mcp_server"
          ? access.server_id
          : undefined
        : resource.kind === "session"
          ? access.session_id
          : undefined;
    if (named !== undefined && resource.id !== null && resource.id !== named) {
      ctx.addIssue({
        code: "custom",
        path: ["resource", "id"],
        message: "must be what the access ask names",
      });
    }
  });

/**
 * Which rule decided an access axis: the transition mode that keeps today's
 * behaviour, the fixed table of the minimal decider, or a workspace rule.
 */
export const accessRuleSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("transition") }).strict(),
  z.object({ mode: z.literal("fixed") }).strict(),
  z
    .object({
      mode: z.literal("policy"),
      revision: revisionSchema,
      rule_id: z.uuid(),
      position: z.number().int().nonnegative().max(INT4_MAX),
    })
    .strict(),
]);

export const mcpCredentialSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent") }).strict(),
  z
    .object({
      kind: z.literal("personal"),
      user_id: userIdSchema,
      /** The connection's generation, so a later disconnect is seen. */
      generation: z.number().int().nonnegative().max(INT4_MAX),
    })
    .strict(),
]);

/** What an allow (or a delivery's summary) hands out on its axis. */
export const accessGrantedSchema = z.discriminatedUnion("axis", [
  z
    .object({
      axis: z.literal("memory"),
      /** The asked scopes this decision lets through. */
      memory_scopes: distinctScopes,
    })
    .strict(),
  z
    .object({
      axis: z.literal("mcp"),
      credential: mcpCredentialSchema,
      /** True when a personal rule fell back to the agent connection. */
      fallback: z.boolean(),
    })
    .strict(),
  // How much is delivered is the decision's outcome: allow or redact.
  z
    .object({ axis: z.literal("delivery") })
    .strict(),
]);

export const accessResultSchema = z
  .object({
    rule: accessRuleSchema,
    /** Null when nothing is handed out: every deny. */
    granted: accessGrantedSchema.nullable(),
  })
  .strict();

export const authorizationDecisionSchema = z
  .object({
    outcome: authorizationOutcomeSchema,
    reason_code: authorizationReasonSchema,
    effective_scopes: z.array(sessionScopeSchema),
    redact: z
      .object({ view: z.literal("summary") })
      .strict()
      .optional(),
    approval: z
      .object({ approvers: z.literal("session.approve") })
      .strict()
      .optional(),
    policy_version: z.string().min(1),
    decision_id: z.uuid(),
    access: accessResultSchema.optional(),
    /**
     * An allowed `session.approve` on a private channel's request whose
     * requester left the channel: a current member's role refusal was lifted
     * for it, and the store under its locks lets that answer through. A tool
     * permission or question answered by anyone then carries it, so none gives
     * it a session-wide allow.
     */
    requester_left: z.literal(true).optional(),
    /**
     * With `cleaned_up`, to one who could have seen the session: when the
     * cleanup hid it.
     */
    cleaned_up_at: timestampSchema.optional(),
  })
  .strict()
  .superRefine((decision, ctx) => {
    const ok = decision.reason_code === "ok";
    if (
      decision.outcome === "allow" ? !ok : decision.outcome === "deny" && ok
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["reason_code"],
        message: `${decision.outcome} cannot carry ${decision.reason_code}`,
      });
    }
    const granted = decision.access?.granted;
    if (granted === undefined) return;
    const handsOut =
      decision.outcome === "allow" ||
      (decision.outcome === "redact" && granted?.axis === "delivery");
    if (handsOut !== (granted !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["access", "granted"],
        message: `${decision.outcome} cannot hand out ${granted?.axis ?? "nothing"}`,
      });
    }
  });

export type AuthorizationReason = z.infer<typeof authorizationReasonSchema>;
export type AuthorizationSurface = z.infer<typeof authorizationSurfaceSchema>;
export type AuthorizationSubject = z.infer<typeof authorizationSubjectSchema>;
export type AuthorizationResource = z.infer<typeof authorizationResourceSchema>;
export type AuthorizationRequest = z.infer<typeof authorizationRequestSchema>;
export type AuthorizationDecision = z.infer<typeof authorizationDecisionSchema>;
export type AccessRule = z.infer<typeof accessRuleSchema>;
export type AccessGranted = z.infer<typeof accessGrantedSchema>;
