import {
  authMeResponseSchema,
  bootstrapRequestSchema,
  bootstrapResponseSchema,
  issuePasswordResetRequestSchema,
  issuePasswordResetResponseSchema,
  linkMyLoginMethodParamsSchema,
  listMyLoginMethodsResponseSchema,
  loginMethodsResponseSchema,
  loginProviderParamsSchema,
  loginRequestSchema,
  loginResponseSchema,
  memberParamsSchema,
  myLoginMethodParamsSchema,
  providerLoginCallbackRequestSchema,
  providerLoginCallbackResponseSchema,
  setupLinkCheckRequestSchema,
  startMyLoginMethodLinkRequestSchema,
  startProviderInviteRequestSchema,
  startProviderLoginResponseSchema,
  transferPrimaryOwnerRequestSchema,
  unlinkMyLoginMethodResponseSchema,
  updateAuthMeRequestSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_USER_ID,
  EXAMPLE_WORKSPACE,
  TOKEN_REQUESTS_LIMITED,
} from "../shared.ts";

const ALL_SCOPES = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
  "sessions:recover",
];

export const authApi = defineApi({
  checkSetupLink: {
    method: "post",
    path: "/v1/auth/setup-link/check",
    tag: "Auth",
    summary: "Whether a setup link can still make the first owner",
    description:
      "The console asks this before it shows the first-admin form. A setup link is issued by the `setup-link` command only while no live owner exists, and stays valid for 24 hours, until it is used, or until the command issues a newer one. Does not spend the link.",
    auth: "public",
    body: setupLinkCheckRequestSchema,
    requestExample: {
      setup_token: "setup-link-token-from-the-setup-link-command",
    },
    success: { status: 204, description: "The link is live." },
    errors: [400, 401, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED: "The link is unknown, expired, replaced or already used.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
    },
    idempotent: false,
  },
  bootstrap: {
    method: "post",
    path: "/v1/auth/bootstrap",
    tag: "Auth",
    summary:
      "Create the first owner and default workspace, or recover an owner",
    description:
      "Allowed only with a live setup link, which the `admin bootstrap-owner` command issues for one email address only while no live owner exists (an owner whose account or membership is disabled is not live). `email` must be the address the link was issued for. The link is spent in the same transaction that makes the owner. On an empty installation it creates the workspace and writes a `bootstrap_owner` receipt naming the link. On an installation that already has users it adds or restores the owner in the existing workspace, ignores workspace_name and workspace_slug, revokes every web session in the workspace and writes a `recover_owner` receipt.",
    auth: "public",
    body: bootstrapRequestSchema,
    requestExample: {
      setup_token: "setup-link-token-from-the-setup-link-command",
      email: "owner@example.com",
      password: "correct horse battery staple",
      display_name: "Ada Owner",
      workspace_name: "Acme",
      workspace_slug: "acme",
    },
    success: {
      status: 201,
      schema: bootstrapResponseSchema,
      description:
        "The owner, the workspace and the membership are created, or the owner is restored in the existing workspace.",
      example: {
        user_id: EXAMPLE_USER_ID,
        workspace: EXAMPLE_WORKSPACE,
        role: "owner",
      },
    },
    errors: [400, 401, 403, 409, 413, 429, 503],
    errorCodes: { 409: ["BOOTSTRAP_DONE"] },
    errorNotes: {
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Password hashing also shares login's concurrency limit (\`Retry-After: 1\`).`,
      UNAUTHORIZED:
        "`setup_token` is missing, unknown, expired, replaced or already used; checked first, before the rest of the body.",
      FORBIDDEN:
        "`email` is not the address the setup link was issued for. The link stays live.",
      BOOTSTRAP_DONE:
        "The loser of two concurrent bootstraps with the same link: the other one made the owner.",
    },
    idempotent: false,
  },
  listLoginMethods: {
    method: "get",
    path: "/v1/auth/login-methods",
    tag: "Auth",
    summary: "How a person can sign in on this installation",
    description:
      "Whether password sign-in is open to everyone (`on`) or to the primary owner alone (`emergency_only`), and the sign-in providers that are turned on (id and button label only). The login page offers these.",
    auth: "public",
    success: { status: 200, schema: loginMethodsResponseSchema },
    errors: [503],
  },
  login: {
    method: "post",
    path: "/v1/auth/login",
    tag: "Auth",
    summary: "Email/password login; sets the session cookie",
    description:
      "Checks an email and password and starts a browser session: the response sets the `__Host-werft_session` cookie (HttpOnly, Secure, SameSite=Lax) for 14 days, and the expiry slides forward while the session is used, never past the installation's maximum for a sign-in counted from this login (GET /v1/credential-lifetimes, 90 days unless an owner changed it). A user keeps at most 10 live sessions; a new login drops the oldest. This is for the web app; scripts and servers use an API key.",
    auth: "public",
    csrf: "always",
    body: loginRequestSchema,
    requestExample: {
      email: "owner@example.com",
      password: "correct horse battery staple",
    },
    success: {
      status: 200,
      schema: loginResponseSchema,
      description:
        "Signed in; the response sets the session cookie. `scopes` are the ones the workspace role holds.",
      example: {
        user_id: EXAMPLE_USER_ID,
        workspace_id: EXAMPLE_WORKSPACE.id,
        role: "owner",
        scopes: ALL_SCOPES,
        expires_at: "2026-10-25T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED:
        "Unknown email, wrong password, or a user with no live workspace membership. While password sign-in is closed, also anyone but the primary owner, right password or not: the answer does not tell which.",
      RATE_LIMITED:
        "Five failed logins for this email, or 20 failed password checks from one client network (an IPv4 address or an IPv6 /64), within 15 minutes lock that email or network until the window ends (`Retry-After` is the time left); a locked network gets the same answer whatever email it sends. Or too many logins are being checked at once (`Retry-After: 1`).",
    },
    idempotent: false,
  },
  startProviderLogin: {
    method: "post",
    path: "/v1/auth/providers/{id}/start",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary:
      "Begin sign-in with a provider; answers the provider's URL to open",
    description:
      "Sets a short-lived sealed cookie that binds the flow (state, nonce, PKCE verifier, the provider and its settings) to this browser. 404 when there is no such provider or it is turned off.",
    auth: "public",
    csrf: "always",
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft&redirect_uri=https%3A%2F%2Fconsole.example.ts.net%2Fauth%2Fcallback%2F5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b&scope=openid+email+profile&state=k3F0&nonce=p9Qz&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256",
      },
    },
    errors: [403, 404, 503],
    errorNotes: {
      NOT_FOUND: "No provider has this id, or it is turned off.",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
  startProviderInvite: {
    method: "post",
    path: "/v1/auth/providers/{id}/invite/start",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary:
      "Begin an invite's sign-up with a provider; answers the provider's URL to open",
    description:
      "For the person an invite was sent to, in place of choosing a password. The token goes in the body and is not spent here: the flow cookie binds the flow to the invite, and POST /v1/auth/oidc/callback spends it when the provider vouches for an account no user has yet. The account gets the invite's address and role, whatever address the provider reports. A revoked, replaced or expired token answers 410, an accepted one 409; an unknown token answers like a revoked one.",
    auth: "public",
    csrf: "always",
    body: startProviderInviteRequestSchema,
    requestExample: {
      invite_token:
        "apv_0000000000000000000000000000000000000000000000000000000000000000",
    },
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 403, 404, 409, 410, 413, 429, 503],
    errorNotes: {
      NOT_FOUND: "No provider has this id, or it is turned off.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    errorCodes: { 409: ["INVITE_USED"], 410: ["INVITE_EXPIRED"] },
    idempotent: false,
  },
  providerLoginCallback: {
    method: "post",
    path: "/v1/auth/oidc/callback",
    tag: "Auth",
    summary: "Finish sign-in with a provider; sets the session cookie",
    description:
      'Posts what the provider returned to the redirect URI: `code`, `state`, `iss` when it sent one, and the `provider_id` from the redirect path. The flow cookie must open, match `state` and `provider_id`, be no older than ten minutes, and the provider must still be on with the settings the flow started under. The first matching rule then decides: an account already linked to the provider\'s (issuer, subject) signs in as its user; an address the provider vouches for (`email_verified` true) that already has an account is linked to that account, which signs in and gets a `link_login_method` receipt, the primary owner included, unless the account is turned off or in no workspace (401), or already has another account of this issuer (409 LOGIN_LINK_REQUIRED, nothing joined), and what is linked this way is not confirmed (`confirmed` is false in GET /v1/auth/me/login-methods); otherwise a live invite for that address, or the provider\'s JIT setting, creates the account. Anything else answers 401 without saying why or whether an account exists; only a flow the browser did not bring back is told apart (see 401). In a sign-in, invite or link flow a provider that reports `email_verified` false answers 401, and so does one that reports no address or no `email_verified` true while the provider requires a verified email (`require_verified_email`); a provider test answers `outcome: "tested"` with `test.passed: false` and `test.reason` instead. An account outside the provider\'s allowed domains answers 403. Calls to providers share a concurrency limit, past which this answers 429. A flow started for an invite ends differently: the invite it was started with, if still live, makes the account with the invite\'s address and role whatever address the provider reports; an (issuer, subject) some user already has answers 409 ALREADY_EXISTS, an account that already has the invite\'s address is linked and signs in by the same rule as above only when the provider vouches for that same address, and otherwise answers 409 LOGIN_LINK_REQUIRED; none of these spends the invite, and only the link makes a session. A flow started from POST /v1/auth/me/login-methods/{provider_id}/link/start ends only in the session it was started from: it adds the (issuer, subject) to that session\'s user, makes no new session, and answers `outcome: "linked"`; an (issuer, subject) a user already has, or a second account of the same issuer for this user, answers 409 ALREADY_EXISTS. A flow started from POST /v1/auth/me/reauth/start also ends only in its own session. The `auth_time` of the id_token must fall within the time the flow took, and the account must be the one the session was signed in with. The action the flow was started for is then done in this request, and the answer is `outcome: "reauthenticated"` with that action. For `link_login_method` nothing is done yet: the response sets a new flow cookie and answers `outcome: "link_started"` with the `authorization_url` of the provider being connected, to send the browser to next. That flow then ends as one from link/start. A provider that sends no `auth_time` does not stop a link, but what is linked is then not confirmed: `confirmed` is false in GET /v1/auth/me/login-methods, it signs the person in, and it cannot be used to sign in again for any other action. No new session is made.',
    auth: "public",
    csrf: "always",
    body: providerLoginCallbackRequestSchema,
    requestExample: {
      provider_id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
      code: "4/0AeaYSHB",
      state: "k3F0",
      iss: "https://idp.example.com",
    },
    success: {
      status: 200,
      schema: providerLoginCallbackResponseSchema,
      description:
        "Signed in; the response sets the session cookie and clears the flow cookie. `scopes` are the ones the workspace role holds.",
      example: {
        outcome: "signed_in",
        user_id: EXAMPLE_USER_ID,
        workspace_id: EXAMPLE_WORKSPACE.id,
        role: "owner",
        scopes: ALL_SCOPES,
        expires_at: "2026-10-25T09:00:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED:
        "The flow cookie is missing, does not open, is older than ten minutes or was started for another provider or other settings; or the provider's answer does not prove who is signing in; or no rule admits the account; or a reauthentication was already used. The response does not say which, but for a flow this browser did not bring back (no flow cookie that opens, or for a test not the session it was started from): that one carries `details.reason_code: \"flow_elsewhere\"`, usually a flow started on another origin than the redirect URI's.",
      NOT_FOUND:
        "The provider is gone or was turned off after the flow started.",
      FORBIDDEN:
        "The request is not from the console's origin, or the account is outside the provider's allowed domains (`details.reason_code` is `domain_not_allowed`, in any flow). In a reauthentication flow, `details.reason_code` is `login_time_missing` when the provider sent no `auth_time` (a link goes on without it), `login_time_stale` when the sign-in it reports was not made for this flow, `other_account` when another account signed in than the session's, and `method_unconfirmed` when the session's way to sign in was itself linked without being confirmed (a link goes on). A caller who may no longer do the action also gets 403. Nothing is changed in any of these cases.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Or too many sign-ins are calling providers at once (\`Retry-After: 1\`).`,
      ALREADY_EXISTS:
        "An invite or a link flow only. `details.reason_code` is `login_method_linked` when a user already has this (issuer, subject), `issuer_linked` when the user linking already has another account of this issuer.",
      REVISION_CONFLICT:
        "A reauthentication flow only: the action no longer applies. For `transfer_primary_owner`, the other person is not an active owner of the workspace (`details.reason_code: not_eligible`), or has no password while password sign-in is closed (`no_password`). For `create_password`, the account has been given one meanwhile (`has_password`).",
    },
    errorCodes: {
      409: ["LOGIN_LINK_REQUIRED", "ALREADY_EXISTS", "REVISION_CONFLICT"],
    },
    idempotent: false,
  },
  issuePasswordReset: {
    method: "post",
    path: "/v1/workspaces/{id}/members/{userId}/password-reset",
    params: memberParamsSchema,
    parameters: { userId: "The member's user id." },
    tag: "Members",
    summary: "Issue a one-time password reset link for a member (owner only)",
    description:
      "Requires the issuer's current password, counted against the issuer's login failure window. An owner cannot issue a link for themselves, nor for a member who administers another workspace. A link for the primary owner of any workspace answers 409 REVISION_CONFLICT with `details.reason_code: primary_owner`, and a link issued before they became the primary owner no longer works. The token is returned once and expires in one hour; issuing another revokes the member's open link. Writes an `issue_password_reset` receipt whose result names the target's role. While password sign-in is closed no link is issued, whoever it is for (409 REVISION_CONFLICT with `details.reason_code: password_login_closed`): only the operator's recovery command issues one then, for an owner.",
    auth: "session",
    body: issuePasswordResetRequestSchema,
    success: { status: 201, schema: issuePasswordResetResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      NOT_FOUND:
        "The workspace is not the session's, or the user is not an active member of it, is turned off, or has no password (an account that signs in only with a provider).",
      REVISION_CONFLICT:
        "Password sign-in is closed, whoever the member is (`details.reason_code: password_login_closed`), or the member is the primary owner (`primary_owner`).",
    },
    idempotent: false,
  },
  transferPrimaryOwner: {
    method: "post",
    path: "/v1/workspaces/{id}/primary-owner",
    params: workspaceParamsSchema,
    tag: "Members",
    summary:
      "Hand the primary owner role to another owner (primary owner only)",
    description:
      "Moves the role at once. The other person does not have to accept it, and you stay an owner. Send your current password, which counts against your login failure window. An account that signs in only with a provider has no password to send: it starts at POST /v1/auth/me/reauth/start with `action.kind: transfer_primary_owner` instead, and the role moves when the person has signed in again. While password sign-in is closed, the one who can still sign in with a password is the primary owner: it moves with the role in the same transaction, only to someone who has a password, and your password sessions end. If the provider does not report the sign-in time, the operator moves the role with `admin set-primary-owner`. The change is in the audit log as a `transfer_primary_owner` receipt that names both people. Naming yourself changes nothing.",
    auth: "session",
    body: transferPrimaryOwnerRequestSchema,
    requestExample: {
      user_id: "7b0c3f1a-2d4e-4f8a-9c1b-5e6d7a8b9c0d",
      current_password: "the password you sign in with",
    },
    success: { status: 204, description: "The role has moved." },
    errors: [400, 401, 403, 404, 409, 413, 429, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      FORBIDDEN:
        "You are not the workspace's primary owner, or the current password is wrong.",
      REVISION_CONFLICT:
        "The other person is not an active owner of this workspace (`details.reason_code: not_eligible`), or has no password while password sign-in is closed (`no_password`).",
    },
    idempotent: false,
  },
  logout: {
    method: "post",
    path: "/v1/auth/logout",
    tag: "Auth",
    summary: "Revoke the session cookie",
    description:
      "Revokes the cookie session that sent the request and clears the cookie. The user's other sessions stay signed in.",
    auth: "session",
    success: {
      status: 204,
      description: "The session is revoked and the cookie cleared.",
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "Also when the caller is not a cookie session (an API key).",
    },
    idempotent: false,
  },
  getAuthMe: {
    method: "get",
    path: "/v1/auth/me",
    tag: "Auth",
    summary: "The authenticated principal, user and workspace",
    description:
      "Returns the authenticated principal and workspace. The principal retains its credential scopes. Top-level `scopes` excludes `sessions:write` or `sessions:control` when the person cannot submit or control a session. For a cookie session, `permissions` lists management actions after workspace assignments and primary ownership checks. Each request still checks its target. For an API key, `user` is null and `permissions` is empty. A legacy key may have no workspace. `workspace_primary_owner` names the workspace's primary owner to its owners, null while there is none. `slack_account` is there only while the linked Slack account could not be checked and the Slack guest setting holds the person for it: `unconfirmed` when the check may pass later, `unreadable` when Slack refused every app of the workspace. `slack_channel_members` is there while a Slack app of the workspace cannot read who is in its channels, so conversations in private channels may be missing. Its `cause` is what Werft found, `unknown` when it could not tell, and is the same whether or not anything is kept from the caller; `check_again_at` comes with `rate_limited`. `not_linked` stands in for the cause when the person has no Slack account linked.",
    scope: "read",
    success: {
      status: 200,
      schema: authMeResponseSchema,
      description:
        "The caller and the actions available before resource checks.",
      example: {
        principal: {
          kind: "user",
          id: EXAMPLE_USER_ID,
          workspace_id: EXAMPLE_WORKSPACE.id,
          role: "owner",
          scopes: ALL_SCOPES,
        },
        user: {
          id: EXAMPLE_USER_ID,
          email: "owner@example.com",
          display_name: "Ada Owner",
          locale: "ko",
        },
        workspace: EXAMPLE_WORKSPACE,
        scopes: ALL_SCOPES,
        permissions: [
          "workspace.manage",
          "audit_retention.manage",
          "member.manage",
          "team.manage",
          "api_key.manage",
          "api_key.manage_own",
          "account.link",
          "agent.create",
          "agent.manage",
          "agent.managers.manage",
          "agent.without_manager.assign",
          "binding.manage",
          "session.audit_read",
          "session.workspace_list",
          "usage.installation_read",
          "usage.agent_read",
          "usage.people_read",
          "judgment.read",
          "conversation_turn.read",
          "egress_denial.read",
          "installation.settings.manage",
        ],
      },
    },
    errors: [401, 503],
    errorNotes: {
      UNAUTHORIZED: "Also when the session's workspace no longer exists.",
    },
  },
  updateAuthMe: {
    method: "patch",
    path: "/v1/auth/me",
    tag: "Auth",
    summary: "Change the signed-in user's own name and language",
    description:
      "Changes the fields that are sent, at least one, on the signed-in user and nobody else. `display_name` is the name every member of the workspace sees: 1 to 64 characters once trimmed, of visible text on one line, without control characters or characters that reorder or hide text. A name that changes writes a `rename_self` receipt with the old and the new one, and records written before keep the name they were written with. `locale` (`ko`, `ja` or `en`) is what `user.locale` in GET /v1/auth/me returns and the language the user's Slack notices are written in. Slack's ephemeral notices follow the reader's language; a thread's replies and notices follow the language of whoever started the session. A user who never saved one reads English.",
    auth: "session",
    body: updateAuthMeRequestSchema,
    requestExample: { display_name: "Ada Lovelace", locale: "en" },
    success: { status: 204, description: "What was sent is saved." },
    errors: [400, 401, 403, 413, 503],
    errorNotes: {
      FORBIDDEN:
        "Also when the caller is not a cookie session (an API key), or has just lost their membership.",
    },
    idempotent: false,
  },
  listMyLoginMethods: {
    method: "get",
    path: "/v1/auth/me/login-methods",
    tag: "Auth",
    summary: "The signed-in user's own ways to sign in",
    description:
      "The password and the provider accounts linked to the signed-in user, whether each can be used now (`usable`: a password that is set, or a provider that is on), and the providers that are on and not linked yet (`linkable`). `can_change` is false once the session is older than ten minutes: sign in again to link or remove one. `confirmed` is false for a way that was connected without the user confirming it with one they had: one linked by its address alone, from a session or a provider that could not confirm them, or by a release that did not ask. It signs the user in and confirms nothing else as them. `current` marks the way this session was signed in with. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: listMyLoginMethodsResponseSchema,
      description: "The user's ways to sign in, and what can be linked.",
      example: {
        methods: [
          {
            id: "0d6f4b1e-2a37-4c58-9e60-b1c2d3e4f5a6",
            kind: "password",
            provider: null,
            issuer: null,
            email_at_link: null,
            created_at: "2026-10-01T09:00:00Z",
            last_login_at: "2026-10-11T09:00:00Z",
            usable: true,
            confirmed: true,
            current: true,
          },
        ],
        linkable: [
          {
            id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
            display_name: "Example IdP",
          },
        ],
        can_change: true,
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
  startMyLoginMethodLink: {
    method: "post",
    path: "/v1/auth/me/login-methods/{provider_id}/link/start",
    params: linkMyLoginMethodParamsSchema,
    parameters: {
      provider_id:
        "The id of a sign-in provider that is on, from `linkable` of GET /v1/auth/me/login-methods.",
    },
    tag: "Auth",
    summary:
      "Begin linking a provider account to the signed-in user; answers the provider's URL to open",
    description:
      'For an account with a password, only from a session made within the last ten minutes. Send your current password, which counts against your login failure window: nothing is linked when it is wrong. An account that signs in only with a provider has no password to send: it starts at POST /v1/auth/me/reauth/start with `action.kind: link_login_method` instead. Sets the flow cookie, bound to this user and this session; the browser comes back to the redirect URI and POST /v1/auth/oidc/callback answers `outcome: "linked"` in the same session. A sign-in flow cannot be turned into a link, and a link cannot be ended from another session. The link writes a `link_login_method` receipt whose `confirmed_with` is `password`, `provider`, or null when the person\'s provider could not confirm them.',
    auth: "session",
    body: startMyLoginMethodLinkRequestSchema,
    requestExample: { current_password: "correct horse battery" },
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 401, 403, 404, 413, 429, 503],
    errorNotes: {
      FORBIDDEN:
        "The caller is not a cookie session, the session is older than ten minutes (`details.reason_code: session_too_old`), or the current password is wrong.",
      NOT_FOUND: "No provider has this id, or it is turned off.",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
  unlinkMyLoginMethod: {
    method: "delete",
    path: "/v1/auth/me/login-methods/{id}",
    params: myLoginMethodParamsSchema,
    parameters: {
      id: "The id of one of the caller's own ways to sign in, from GET /v1/auth/me/login-methods.",
    },
    tag: "Auth",
    summary: "Remove one of the signed-in user's ways to sign in",
    description:
      "Only from a session made within the last ten minutes, like a link. In one transaction the way to sign in is removed and every live session made with it ends, this one included when it was. Removing the password clears it, and it does not come back: a reset link is issued only to an account that has a password. Refused when no usable way to sign in would be left: a provider that is off does not count as one. A session signed in with an unconfirmed way (`confirmed: false`) removes that way alone. Writes an `unlink_login_method` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: unlinkMyLoginMethodResponseSchema,
      description: "Removed, and how many sessions ended with it.",
      example: {
        sessions_revoked: 1,
        receipt_id: "7a1c9e3b-5d2f-4a6c-8e0b-1d3f5a7c9e2b",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      UNAUTHORIZED:
        "Also when the session ended, or its user was turned off, while the request waited its turn: nothing was removed.",
      FORBIDDEN:
        "The caller is not a cookie session, the session is older than ten minutes (`details.reason_code: session_too_old`), or it was signed in with an unconfirmed way and asks to remove another (`details.reason_code: method_unconfirmed`).",
      NOT_FOUND: "The user has no way to sign in with this id.",
      REVISION_CONFLICT:
        "It is the only usable way to sign in the user has (`details.reason_code: last_login_method`): while password sign-in is closed a password counts as one only for the primary owner. Or password sign-in is closed and this is the password that still signs in (`details.reason_code: emergency_login`): open password sign-in or transfer the primary owner role first.",
    },
    idempotent: false,
  },
});
