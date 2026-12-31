import { z } from "zod";

import { CONVERSATION_DELETE_REASON_VALUES } from "../domain/hidden-conversations.ts";
import {
  personSchema,
  photoUrlSchema,
  receiptIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import { newSessionShareScopeSchema } from "../shared/session-share-scope.ts";
import {
  authorizationActionSchema,
  principalSchema,
  scopesExceeding,
  scopesForRole,
  sessionScopeSchema,
  workspaceRoleSchema,
} from "./authorization.ts";
import {
  loginProviderTestResultSchema,
  passwordLoginSchema,
} from "./login-providers.ts";
import { webSessionIdSchema } from "./turn-requester.ts";
import {
  DISPLAY_NAME_MAX,
  displayNameInputSchema,
  displayNameSchema,
  emailSchema,
  inviteTokenSchema,
  isPlainDisplayName,
  workspaceNameInputSchema,
  workspaceSchema,
  workspaceSlugSchema,
} from "./workspaces.ts";

/**
 * What keeps a Slack app from reading any channel's members, as far as Werft
 * could tell; `unknown` when it could not. Never a claim about Slack itself.
 */
export const SLACK_MEMBER_CHECK_CAUSES = [
  "unreachable",
  "timeout",
  "rate_limited",
  "disconnected",
  "credentials",
  "missing_scope",
  "unreadable",
  "unknown",
] as const;
export type SlackMemberCheckCause = (typeof SLACK_MEMBER_CHECK_CAUSES)[number];

/**
 * Cookie the web surface authenticates with: HttpOnly, Secure, SameSite=Lax.
 * The `__Host-` prefix makes browsers refuse it with a Domain attribute or a
 * Path other than `/`, so a sibling subdomain cannot plant a same-named
 * cookie that shadows the real one (fixation or a lasting 401).
 */
export const WEB_SESSION_COOKIE_NAME = "__Host-werft_session";
/** Cookie-path mutations must also carry this header (CSRF). */
export const CSRF_HEADER_NAME = "x-requested-with";
export const CSRF_HEADER_VALUE = "werft-web";
/** On an answer to a request whose written reason had a key in it, stored masked. */
export const MASKED_HEADER_NAME = "x-werft-masked";
/**
 * On every /v1 answer of a server that serves the console: the build it
 * serves, `<ms it was built at>-<digest>`, as the page's own meta tag has it.
 */
export const WEB_BUILD_HEADER_NAME = "x-werft-web-build";
export const WEB_BUILD_META_NAME = "werft-build";

export const LOGIN_LOCKOUT_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_WINDOW_MINUTES = 15;

/**
 * What a sign-in attempt window counts: failed password guesses per account
 * and per client network, and requests to the token routes per client network.
 */
export const AUTH_ATTEMPT_KIND_VALUES = [
  "account_failure",
  "ip_failure",
  "ip_request",
] as const;
export type AuthAttemptKind = (typeof AUTH_ATTEMPT_KIND_VALUES)[number];

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 1024;
const utf8 = new TextEncoder();

/**
 * A password crosses this boundary exactly twice — login and the two places
 * that set one. It is argon2id-hashed on arrival and appears in no stored,
 * response or projection schema.
 */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .refine(
    (value) => utf8.encode(value).length <= PASSWORD_MAX_BYTES,
    `Password exceeds ${PASSWORD_MAX_BYTES} UTF-8 bytes`,
  );

/**
 * The secret in a setup link: issued by the setup-link command only while no
 * live owner exists, valid for SETUP_LINK_TTL_HOURS, consumed once.
 */
export const setupTokenSchema = z.string().min(32).max(256);
export const SETUP_LINK_TTL_HOURS = 24;

export const setupLinkCheckRequestSchema = z
  .object({ setup_token: setupTokenSchema })
  .strict();

export const bootstrapRequestSchema = z
  .object({
    setup_token: setupTokenSchema,
    email: emailSchema,
    password: passwordSchema,
    display_name: displayNameInputSchema,
    workspace_name: workspaceNameInputSchema,
    workspace_slug: workspaceSlugSchema,
  })
  .strict();
export const bootstrapResponseSchema = z
  .object({
    user_id: userIdSchema,
    workspace: workspaceSchema,
    /** Bootstrap makes the first owner; a workspace nobody can manage or
     * recover is not a workspace this operation is allowed to leave behind. */
    role: z.literal("owner"),
  })
  .strict();

export const loginRequestSchema = z
  .object({ email: emailSchema, password: passwordSchema })
  .strict();
// A response is where a client builds its own idea of what it may do, so the
// role ceiling has to hold here too — not only on the principal the server
// keeps. Otherwise a cached login body describes a member with recovery.
export const loginResponseSchema = z
  .object({
    user_id: userIdSchema,
    workspace_id: workspaceSchema.shape.id,
    role: workspaceRoleSchema,
    scopes: z.array(sessionScopeSchema),
    expires_at: timestampSchema,
  })
  .strict()
  .superRefine((response, ctx) => {
    for (const scope of scopesExceeding(
      response.scopes,
      scopesForRole(response.role),
    )) {
      ctx.addIssue({
        code: "custom",
        path: ["scopes"],
        message: `${response.role} cannot hold ${scope}`,
      });
    }
  });

/**
 * Holds one provider sign-in flow, sealed: its state, nonce and PKCE
 * verifier, and which provider and settings it was started for. `__Host-`
 * for the reason given at WEB_SESSION_COOKIE_NAME.
 */
export const LOGIN_FLOW_COOKIE_NAME = "__Host-werft_login_flow";
export const LOGIN_FLOW_TTL_MINUTES = 10;
export const loginProviderParamsSchema = z.object({ id: z.uuid() }).strict();
export const startProviderLoginResponseSchema = z
  .object({ authorization_url: z.url() })
  .strict();
/**
 * `details.reason_code` of a callback's 401 when the browser brought back no
 * flow cookie, or no session of the test it started: the usual cause is a
 * flow started on another origin than the redirect URI's.
 */
export const PROVIDER_FLOW_ELSEWHERE = "flow_elsewhere";
/**
 * `details.reason_code` of a callback's 401 that an owner of the workspace has
 * to settle, and trying again does not. It says nothing of whose the address
 * is. Every other 401 of the callback has no details.
 */
export const PROVIDER_ASK_OWNER = "ask_owner";
export const providerLoginCallbackRequestSchema = z
  .object({
    /** From the path the provider sent the browser back to. */
    provider_id: z.uuid(),
    code: z.string().min(1).max(2048),
    state: z.string().min(1).max(256),
    /** The authorization response's `iss`, when the provider sent one. */
    iss: z.string().min(1).max(2048).optional(),
  })
  .strict();
/** A sign-up through a provider starts from the invite's token. */
export const startProviderInviteRequestSchema = z
  .object({
    /** In the body, never the URL, as when a password redeems it. */
    invite_token: inviteTokenSchema,
  })
  .strict();
/** The deletion of a hidden conversation, as the person was shown it. */
const conversationDeletionSchema = z.object({
  reason: z.enum(CONVERSATION_DELETE_REASON_VALUES),
  /** How many sessions they saw go with it; another number books nothing. */
  session_count: z.number().int().nonnegative(),
  /**
   * Whether the memory lines written or edited in it are deleted with it. Left
   * out, they stay hidden until it is deleted and are in use again after.
   */
  delete_memory: z.boolean().optional(),
});
/** What signing in again does, in the request that ends it. */
export const provenActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("transfer_primary_owner"),
      /** Who becomes the primary owner. */
      user_id: userIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("delete_conversation"),
      /** The hidden conversation whose deletion is booked. */
      hidden_id: z.uuid(),
      ...conversationDeletionSchema.shape,
    })
    .strict(),
  /** The first password of an account that has none. */
  z
    .object({ kind: z.literal("create_password") })
    .strict(),
]);
/**
 * What a person without a password signs in again at their provider to do.
 * The flow carries it, sealed, so what the callback does is what was asked.
 */
export const reauthActionSchema = z.discriminatedUnion("kind", [
  ...provenActionSchema.options,
  /** Goes on to the provider being connected instead of ending there. */
  z
    .object({ kind: z.literal("link_login_method"), provider_id: z.uuid() })
    .strict(),
]);
export const startReauthRequestSchema = z
  .object({
    action: reauthActionSchema,
    /** With `create_password` alone, which sets it. No answer repeats it. */
    new_password: passwordSchema.optional(),
  })
  .strict()
  .refine(
    ({ action, new_password }) =>
      (action.kind === "create_password") === (new_password !== undefined),
    {
      message: "create_password, and nothing else, takes new_password",
      path: ["new_password"],
    },
  );
/**
 * `details.reason_code` of a refused reauthentication. The first is the
 * start's, the second is either's, the others the callback's.
 */
export const REAUTH_REASONS = {
  /** The account has a password, which is what proves it. */
  passwordRequired: "password_required",
  /** The session's way to sign in was connected without being confirmed. */
  methodUnconfirmed: "method_unconfirmed",
  /** The provider did not say when the person signed in (no `auth_time`). */
  loginTimeMissing: "login_time_missing",
  /** The provider sent back a sign-in made before this was asked. */
  loginTimeStale: "login_time_stale",
  /** Another account than the one the session was signed in with. */
  otherAccount: "other_account",
  /** An account outside the provider's allowed domains, whatever the flow. */
  domainNotAllowed: "domain_not_allowed",
} as const;
/**
 * What a flow ended in. A sign-in flow and an invite's sign-up end signed
 * in; an owner's test of a provider ends in what the provider answered, a
 * link in one more way to sign in, and a reauthentication in the action it
 * was started for, done, or in the link it was started for, begun at the next
 * provider: none of these signs anybody in.
 */
export const providerLoginCallbackResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({ outcome: z.literal("signed_in"), ...loginResponseSchema.shape })
      .strict(),
    z
      .object({
        outcome: z.literal("tested"),
        provider_id: z.uuid(),
        test: loginProviderTestResultSchema,
      })
      .strict(),
    z.object({ outcome: z.literal("linked"), provider_id: z.uuid() }).strict(),
    z
      .object({
        outcome: z.literal("reauthenticated"),
        action: provenActionSchema,
      })
      .strict(),
    z
      .object({
        outcome: z.literal("link_started"),
        /** The provider being connected, whose sign-in is next. */
        provider_id: z.uuid(),
        authorization_url: z.url(),
      })
      .strict(),
  ],
);

/** The kinds of `login_methods` row a person signs in with. */
export const LOGIN_METHOD_VALUES = ["password", "oidc"] as const;
export const loginMethodSchema = z.enum(LOGIN_METHOD_VALUES);
/** A provider's sign-in button: nothing here is secret. */
export const loginProviderButtonSchema = z
  .object({ id: z.uuid(), display_name: z.string().min(1).max(64) })
  .strict();
/** How a person can sign in on this installation; the login page offers these. */
export const loginMethodsResponseSchema = z
  .object({
    /** `emergency_only`: the form is for the primary owner alone. */
    password: passwordLoginSchema,
    /** Only the providers that are turned on. */
    providers: z.array(loginProviderButtonSchema),
  })
  .strict();

/**
 * One of the caller's own live sign-ins. Neither the address it came from
 * nor a place is stored, so neither is here.
 */
export const loginSessionSchema = z
  .object({
    id: webSessionIdSchema,
    /** The session that sent this request. */
    current: z.boolean(),
    /** As the browser sent it at sign-in, cut to 512 characters. */
    user_agent: z.string().nullable(),
    /** Null for a session made before sessions recorded how they began. */
    login_method: z
      .object({
        kind: loginMethodSchema,
        /** Null for a password, and for a provider since deleted. */
        provider_display_name: z.string().nullable(),
      })
      .strict()
      .nullable(),
    created_at: timestampSchema,
    /** Moves at most once an hour; null until it first does. */
    last_seen_at: timestampSchema.nullable(),
    expires_at: timestampSchema,
  })
  .strict();
export const listLoginSessionsResponseSchema = z
  .object({ sessions: z.array(loginSessionSchema) })
  .strict();
export const loginSessionParamsSchema = z
  .object({ id: webSessionIdSchema })
  .strict();
export const revokeOtherLoginSessionsResponseSchema = z
  .object({ sessions_revoked: z.number().int().nonnegative() })
  .strict();

/** The console views that remember when their reader last saw them. */
export const VIEW_MARK_VALUES = ["home"] as const;
export const viewMarkSchema = z.enum(VIEW_MARK_VALUES);
export const viewMarkParamsSchema = z.object({ view: viewMarkSchema }).strict();
export const markViewSeenRequestSchema = z
  // PostgreSQL has no year 0.
  .object({ seen_at: timestampSchema.refine((value) => value >= "0001") })
  .strict();
export const viewMarkResponseSchema = z
  .object({
    view: viewMarkSchema,
    /** Null until the reader first marks the view seen. */
    seen_at: timestampSchema.nullable(),
  })
  .strict();

/** The language a person reads the console and their Slack notices in. */
export const USER_LOCALE_VALUES = ["ko", "ja", "en"] as const;
export const userLocaleSchema = z.enum(USER_LOCALE_VALUES);
/** What a reader with no language of their own is told in. */
export const DEFAULT_USER_LOCALE = "en" satisfies UserLocale;

/** What the web app boots from: who is authenticated and under which key. */
export const authMeResponseSchema = z
  .object({
    principal: principalSchema,
    user: z
      .object({
        id: userIdSchema,
        email: emailSchema,
        display_name: displayNameSchema,
        photo_url: photoUrlSchema,
        /** Null until the person picks one; the console then sets it. */
        locale: userLocaleSchema.nullable(),
        /**
         * Whether they are the workspace's primary owner: an owner, and the
         * only one who may audit read others' sessions and conversations.
         * Absent from a server that has no such role.
         */
        primary_owner: z.boolean().exactOptional(),
        /**
         * When a transfer or the operator made them the primary owner, for
         * 14 days after it. The console shows a notice from it.
         */
        primary_owner_since: z.iso.datetime().exactOptional(),
        /**
         * With it, the deletions of conversations booked by then or since,
         * which they may still call off, and when the first begins.
         */
        booked_deletions: z
          .object({
            count: z.number().int().positive(),
            first_at: z.iso.datetime(),
          })
          .strict()
          .exactOptional(),
        /**
         * For the primary owner: the hidden conversations whose booked
         * deletion was let go in the last 14 days, as after a restore from a
         * backup, and not booked again, and when the last one was. The
         * console shows a notice from it.
         */
        deletions_released: z
          .object({
            count: z.number().int().positive(),
            at: z.iso.datetime(),
          })
          .strict()
          .exactOptional(),
        /**
         * The personal keys of theirs another owner revoked in the last 14
         * days, newest first. The console shows a notice from it.
         */
        api_keys_revoked: z
          .array(
            z
              .object({
                name: z.string().nullable(),
                revoked_at: z.iso.datetime(),
              })
              .strict(),
          )
          .exactOptional(),
        /**
         * Their own transfer of the primary owner role in the last 14 days,
         * the latest. The console shows a notice from it, so that they learn
         * of one they did not make.
         */
        primary_owner_given: z
          .object({
            at: z.iso.datetime(),
            to_name: displayNameSchema,
            /** Whether they sign in with a password, which they could change. */
            password: z.boolean(),
          })
          .strict()
          .exactOptional(),
        /**
         * For the primary owner: when the workspace's Slack app last stopped
         * sending notices in the last 14 days, unless they took it out.
         * `by_name` is null when Slack ended the app's token.
         */
        slack_notices_ended: z
          .object({
            at: z.iso.datetime(),
            by_name: displayNameSchema.nullable(),
          })
          .strict()
          .exactOptional(),
        /**
         * The ways to sign in connected to their account or removed from it
         * in the last 14 days, newest first, by whoever used the account. The
         * console shows a notice from it. `method` is the sign-in service's
         * name, null for the password.
         */
        login_methods_changed: z
          .array(
            z
              .object({
                at: z.iso.datetime(),
                change: z.enum(["linked", "unlinked"]),
                method: z.string().nullable(),
              })
              .strict(),
          )
          .exactOptional(),
        /**
         * For whoever manages the workspace's teams: when the upgrade made
         * everyone in them a team manager, for 14 days after it. The console
         * shows a notice from it.
         */
        team_managers_made_at: z.iso.datetime().exactOptional(),
        /**
         * For an owner: the owners added in the last 14 days, newest first,
         * but a role they changed, their own joining by an invite and those
         * from before they were an owner. The console shows a notice from it.
         * `by_name` is who changed the role or sent the invite, null for the
         * server's operator. `own_invite` is an invite they sent; `you_by_…`
         * is of themselves made an owner.
         */
        owners_added: z
          .array(
            z
              .object({
                at: z.iso.datetime(),
                owner_name: displayNameSchema,
                by_name: displayNameSchema.nullable(),
                via: z.enum([
                  "role_change",
                  "invite",
                  "own_invite",
                  "operator",
                  "you_by_role_change",
                  "you_by_operator",
                ]),
              })
              .strict(),
          )
          .exactOptional(),
        /**
         * The login that sent this request. A notice of what was done with
         * the person's account is closed for one login alone.
         */
        login_session_id: webSessionIdSchema.exactOptional(),
      })
      .strict()
      .nullable(),
    workspace: workspaceSchema.nullable(),
    workspace_primary_owner: personSchema.nullable().exactOptional().meta({
      description:
        "The workspace's primary owner, for its owners; null while nobody is. Absent for anyone else, and from a server before the field.",
    }),
    /** The effective ceiling; it can narrow the principal's, never widen it. */
    scopes: z.array(sessionScopeSchema),
    /**
     * The management actions the principal's role holds on its workspace
     * now, so a screen can hide a menu it could never use. An agent's manager
     * holds more on that agent than this says; an API key holds none.
     */
    permissions: z.array(authorizationActionSchema),
    /**
     * The actions a workspace owner denied this person in the permission
     * policy, so a screen can say that in place of a missing role. Absent
     * when there are none.
     */
    restricted: z.array(authorizationActionSchema).exactOptional(),
    /**
     * What a new session from the console starts with, as the person last
     * chose it in this workspace. Present for a person signed in to the
     * console; `workspace` until they first choose.
     */
    session_defaults: z
      .object({ share_scope: newSessionShareScopeSchema })
      .strict()
      .exactOptional(),
    /**
     * Why the person's linked Slack account could not be checked, while the
     * workspace's guest setting applies to them for it: `unconfirmed` for now,
     * `unreadable` when Slack refuses the installed apps' tokens. Absent
     * otherwise.
     */
    slack_account: z.enum(["unconfirmed", "unreadable"]).exactOptional(),
    /**
     * Why a Slack app of the workspace cannot tell who is in its channels,
     * for as long as it cannot: the same for everyone with a linked account,
     * whether or not a conversation is kept from them. `not_linked` in its
     * place for a person with no account linked in the app's Slack team.
     */
    slack_channel_members: z
      .object({
        cause: z.enum([...SLACK_MEMBER_CHECK_CAUSES, "not_linked"]),
        /** When Slack may be asked again; with `rate_limited` alone. */
        check_again_at: z.iso.datetime().exactOptional(),
      })
      .strict()
      .exactOptional(),
  })
  .strict()
  .superRefine((response, ctx) => {
    for (const scope of scopesExceeding(
      response.scopes,
      response.principal.scopes,
    )) {
      ctx.addIssue({
        code: "custom",
        path: ["scopes"],
        message: `the principal does not hold ${scope}`,
      });
    }
    // The projection is assembled from joins, so say that it must describe
    // the principal that was authenticated — otherwise a mismatched join
    // hands the web client someone else's identity or tenant and it looks
    // valid. The schema cannot know whether the join was correct; it can
    // insist the three parts agree with each other.
    const { principal, user, workspace } = response;
    if (principal.kind === "user") {
      if (user === null || user.id !== principal.id) {
        ctx.addIssue({
          code: "custom",
          path: ["user"],
          message: "must be the authenticated user",
        });
      }
      if (workspace === null || workspace.id !== principal.workspace_id) {
        ctx.addIssue({
          code: "custom",
          path: ["workspace"],
          message: "must be the principal's workspace",
        });
      }
      return;
    }
    // An API key has no human behind it, and a legacy key has no workspace
    // until an explicit mapping exists.
    if (user !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["user"],
        message: "an api key principal has no user",
      });
    }
    if (response.permissions.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["permissions"],
        message: "an api key principal holds no management action",
      });
    }
    const expected = principal.workspace_id;
    if (expected === null ? workspace !== null : workspace?.id !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["workspace"],
        message: "must be the workspace the key is mapped to",
      });
    }
  });

/** A cookie session's own settings; a field left out stays as it is. */
export const updateAuthMeRequestSchema = z
  .object({
    locale: userLocaleSchema.optional(),
    display_name: displayNameInputSchema.optional(),
  })
  .strict()
  .refine(
    (body) => body.locale !== undefined || body.display_name !== undefined,
    { message: "name at least one of locale and display_name" },
  );

/**
 * Redeeming an invite. It never touches an existing account's password: a known
 * email proves it and joins the workspace, an unknown one gets an account with
 * it.
 */
export const acceptInviteRequestSchema = z
  .object({
    /** In the body, never the URL, for the same reason as a reset token. */
    token: inviteTokenSchema,
    password: passwordSchema,
    /** Whitespace alone counts as absent: the email's local part is used. */
    display_name: z
      .string()
      .trim()
      .max(DISPLAY_NAME_MAX)
      .refine(
        (name) => name === "" || isPlainDisplayName(name),
        "must be visible text on one line",
      )
      .transform((name) => name || undefined)
      .optional(),
  })
  .strict();
export const acceptInviteResponseSchema = z
  .object({
    user_id: userIdSchema,
    workspace: workspaceSchema,
    role: workspaceRoleSchema,
  })
  .strict();

/**
 * Account recovery without email: an owner issues a one-time link
 * and hands it over; redeeming it sets the password and ends the user's
 * sessions. The token travels in the body, never the URL, so no access log
 * or proxy on the way records it.
 */
export const PASSWORD_RESET_TTL_MINUTES = 60;
export const passwordResetTokenSchema = z.string().min(1).max(256);
export const memberParamsSchema = z
  .object({ id: workspaceIdSchema, userId: userIdSchema })
  .strict();
/**
 * The issuer re-enters their own password: a stolen session cookie alone
 * must not turn into a link that takes over another account.
 */
export const issuePasswordResetRequestSchema = z
  .object({ current_password: passwordSchema })
  .strict();
/** Proved again, as a password reset link is: a session alone moves nothing. */
export const transferPrimaryOwnerRequestSchema =
  issuePasswordResetRequestSchema.extend({ user_id: userIdSchema });
export const conversationDeletionParamsSchema = z.object({ id: z.uuid() });
/** The same proof, for what cannot be undone once its days are over. */
export const scheduleConversationDeletionRequestSchema =
  issuePasswordResetRequestSchema.extend(conversationDeletionSchema.shape);
/** The same for one more way to sign in. */
export const startMyLoginMethodLinkRequestSchema =
  issuePasswordResetRequestSchema.extend({});
export const issuePasswordResetResponseSchema = z
  .object({
    user_id: userIdSchema,
    /** Shown once; only its sha256 is stored. */
    token: passwordResetTokenSchema,
    expires_at: timestampSchema,
  })
  .strict();
export const passwordResetRequestSchema = z
  .object({ token: passwordResetTokenSchema, password: passwordSchema })
  .strict();
export const passwordResetCheckRequestSchema = passwordResetRequestSchema.pick({
  token: true,
});
export const passwordResetCheckResponseSchema = z
  .object({
    /** Whether the link is for the primary owner, who also signs in with it in an emergency. */
    primary_owner: z.boolean(),
  })
  .strict();
export const passwordResetResponseSchema = z
  .object({ user_id: userIdSchema, receipt_id: receiptIdSchema })
  .strict();

export type AuthMeResponse = z.infer<typeof authMeResponseSchema>;
export type UserLocale = z.infer<typeof userLocaleSchema>;
export type ReauthAction = z.infer<typeof reauthActionSchema>;
export type ProvenAction = z.infer<typeof provenActionSchema>;
export type LoginMethodsResponse = z.infer<typeof loginMethodsResponseSchema>;
export type ListLoginSessionsResponse = z.infer<
  typeof listLoginSessionsResponseSchema
>;
export type ViewMark = z.infer<typeof viewMarkSchema>;
export type ViewMarkResponse = z.infer<typeof viewMarkResponseSchema>;
